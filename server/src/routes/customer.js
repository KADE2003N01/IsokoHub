import { Router } from "express";
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { authenticate } from "../middleware/auth.js";
import { requireRole } from "../middleware/roleGuard.js";
import { notify, orderEvent } from "../realtime.js";
import fs from "node:fs";
import { upload, validateImageFiles } from "../middleware/upload.js";
import { storeImage, deleteImageKitFile } from "../services/imageKit.js";
import { uniqueOrderCode, toInt, hhmm, evaluatePromo, recomputeRating, slotLoad } from "../utils/helpers.js";
import { VISIBLE_VENDOR } from "../utils/marketplace.js";
import * as settings from "../platform/settings.js";
import * as schedule from "../orders/schedule.js";
import { isDemoShopOwner, isDemoUser } from "../utils/demo.js";
import { documentsReady, captureSnapshot, recordPaymentChange, getOrderDocument } from "../orders/documentData.js";
import { parsePeriod, purchaseStatement } from "../orders/reportData.js";

const router = Router();
router.use(authenticate, requireRole("CUSTOMER"));

const PHONE_RE = /^07[2389]\d{7}$/;
const ACTIVE = ["SUBMITTED", "ACCEPTED", "PREPARING", "READY"];

const ORDER_INCLUDE = {
  vendor: { select: { id: true, shop_name: true, location: true, phone: true, image_url: true, cover_url: true } },
  items: { include: { menu_item: { select: { id: true, name: true, image_url: true } } } },
  review: { include: { photos: true } },
  schedule_events: schedule.SCHEDULE_EVENTS_INCLUDE,
};

async function vendorOwner(vendorId) {
  return (await prisma.vendor.findUnique({ where: { id: vendorId }, select: { user_id: true } }))?.user_id;
}

async function ownOrder(req) {
  const order = await prisma.order.findUnique({ where: { id: toInt(req.params.id) } });
  if (!order || order.customer_id !== req.user.id) throw new AppError("Order not found", 404);
  return order;
}

// ── Promo preview ─────────────────────────────────────────
router.post("/promos/validate", async (req, res, next) => {
  try {
    const { vendor_id, code, subtotal } = req.body;
    if (!vendor_id || !code) throw new AppError("vendor_id and code are required", 400);
    const result = await evaluatePromo(Number(vendor_id), code, Number(subtotal) || 0);
    res.json({ code: result.code, percent_off: result.promo.percent_off, discount: result.discount });
  } catch (err) {
    next(err);
  }
});

// ── Orders ────────────────────────────────────────────────
router.post("/orders", async (req, res, next) => {
  try {
    const { vendor_id, pickup_time, note, items, promo_code, payment_method = "CASH", payment_phone, checkout_seconds } = req.body;

    if (!vendor_id || !Array.isArray(items) || items.length === 0) {
      throw new AppError("vendor_id and at least one item are required", 400);
    }
    if (!["MOMO", "AIRTEL", "CASH"].includes(payment_method)) throw new AppError("Unknown payment method", 400);
    if (payment_method !== "CASH" && !PHONE_RE.test(String(payment_phone || "").replace(/\s/g, ""))) {
      throw new AppError("Enter a valid mobile money number, e.g. 0788123456", 400);
    }

    if (!(await settings.get("marketplace.ordering_enabled"))) {
      throw new AppError("Ordering is paused on IsokoHub right now. Please try again later.", 503, "ORDERING_PAUSED");
    }
    // Pending, rejected or suspended businesses (or a suspended owner) can't receive orders.
    const vendor = await prisma.vendor.findFirst({ where: { id: Number(vendor_id), ...VISIBLE_VENDOR } });
    if (!vendor) throw new AppError("Shop not found", 404);
    // Demo shops take orders only from demo customers, and demo customers order only from demo
    // shops (utils/demo.js): genuine customers and genuine shops never meet demo data.
    const [demoShop, demoCustomer] = await Promise.all([isDemoShopOwner(vendor.user_id), isDemoUser(req.user.id)]);
    if (demoShop && !demoCustomer) throw new AppError(`${vendor.shop_name} is an IsokoHub demo shop. It isn't a real business, so orders can't be placed.`, 403, "DEMO_SHOP");
    if (!demoShop && demoCustomer) throw new AppError("Demo accounts can only order from demo shops.", 403, "DEMO_LOCKED");
    if (!vendor.is_open) throw new AppError(`${vendor.shop_name} isn't taking orders right now`, 400);

    // How the customer receives the order. Older clients send no `fulfilment`: a pickup slot.
    const plan = schedule.checkoutSchedule(vendor, req.body);
    let pickup = null;
    if (plan.fulfilment === "PICKUP_SLOT") {
      if (!pickup_time) throw new AppError("Choose a pickup time", 400);
      pickup = new Date(pickup_time);
      const earliest = Date.now() + (vendor.prep_minutes - 2) * 60_000;
      if (Number.isNaN(pickup.getTime()) || pickup.getTime() < earliest) {
        throw new AppError(`Pickup must be at least ${vendor.prep_minutes} minutes from now`, 400);
      }
      if (pickup.getTime() > Date.now() + 24 * 3600_000) throw new AppError("Pickup must be within the next 24 hours", 400);
      // Shops without fixed opening hours take slot orders whenever they are switched on.
      const mins = pickup.getHours() * 60 + pickup.getMinutes();
      if (vendor.fixed_hours && (mins < hhmm(vendor.opens_at) || mins > hhmm(vendor.closes_at))) {
        throw new AppError(`Pickup must be between ${vendor.opens_at} and ${vendor.closes_at}`, 400);
      }
    }

    // merge duplicate lines
    const qty = new Map();
    for (const line of items) {
      const id = Number(line.menu_item_id);
      const q = Number(line.quantity);
      if (!id || !Number.isInteger(q) || q < 1) throw new AppError("Each item needs a menu_item_id and a quantity of at least 1", 400);
      qty.set(id, (qty.get(id) || 0) + q);
    }
    for (const q of qty.values()) if (q > 20) throw new AppError("Maximum 20 of any single item per order", 400);

    const menuItems = await prisma.menuItem.findMany({
      // Archived by the business or removed by IsokoHub: not orderable.
      where: { id: { in: [...qty.keys()] }, vendor_id: vendor.id, is_archived: false, removed_at: null },
    });
    if (menuItems.length !== qty.size) throw new AppError("Some items are no longer available from this business", 400);
    const soldOut = menuItems.filter((m) => !m.is_available);
    if (soldOut.length) throw new AppError(`Sold out: ${soldOut.map((m) => m.name).join(", ")}`, 400);

    const lines = menuItems.map((m) => ({
      menu_item_id: m.id,
      quantity: qty.get(m.id),
      unit_price: m.price,
      subtotal: m.price * qty.get(m.id),
    }));
    const subtotal = lines.reduce((s, l) => s + l.subtotal, 0);
    const promo = promo_code ? await evaluatePromo(vendor.id, promo_code, subtotal) : null;
    const discount = promo?.discount || 0;

    // Serializable so two customers can't both take the last place in a slot.
    // Explicit limits: the default 5 s interactive-transaction timeout is too short when the
    // database is far away (several round trips), which surfaced as a 500 (Prisma P2028).
    const docsReady = await documentsReady(); // order documents (Stage 1): off until migration y is applied
    const order = await prisma.$transaction(async (tx) => {
      if (pickup && (await slotLoad(vendor.id, pickup, tx)) >= vendor.slot_capacity) {
        throw new AppError("That pickup time just filled up. Please pick another slot.", 409);
      }
      if (promo) {
        // conditional increment: never exceeds max_uses even with simultaneous checkouts
        const claimed = await tx.promo.updateMany({
          where: {
            id: promo.promo.id,
            is_active: true,
            OR: [{ max_uses: null }, { used_count: { lt: promo.promo.max_uses ?? 0 } }],
          },
          data: { used_count: { increment: 1 } },
        });
        if (claimed.count !== 1) throw new AppError(`${promo.code} has just been fully used`, 409);
      }
      const created = await tx.order.create({
        data: {
          code: await uniqueOrderCode(tx),
          customer_id: req.user.id,
          vendor_id: vendor.id,
          pickup_time: pickup,
          ...plan,
          subtotal,
          discount,
          total_amount: subtotal - discount,
          promo_code: promo?.code || null,
          payment_method,
          payment_phone: payment_method === "CASH" ? null : String(payment_phone).replace(/\s/g, ""),
          note: note ? String(note).slice(0, 300) : null,
          checkout_seconds: Number.isInteger(checkout_seconds) && checkout_seconds > 0 && checkout_seconds < 7200 ? checkout_seconds : null,
          items: { create: lines },
        },
      });
      // Freeze the shop details and product names the customer saw (order documents use these).
      await captureSnapshot(tx, created.id, vendor, menuItems, docsReady);
      // The customer's original request opens the arrangement's history.
      if (plan.schedule_status) await tx.orderScheduleEvent.create({ data: schedule.requestedEvent(created, req.user) });
      return tx.order.findUnique({ where: { id: created.id }, include: ORDER_INCLUDE });
    }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 20_000 });

    notify([vendor.user_id], "order.created", orderEvent(order));
    if (plan.schedule_status) {
      const owner = await prisma.user.findUnique({ where: { id: vendor.user_id }, select: { id: true, email: true, name: true } });
      schedule.noticeNewRequest(order, owner);
    }
    res.status(201).json(order);
  } catch (err) {
    if (err?.code === "P2034") return next(new AppError("Lots of orders are coming in at once. Please try again.", 409));
    next(err);
  }
});

router.get("/orders", async (req, res, next) => {
  try {
    const where = { customer_id: req.user.id };
    if (req.query.scope === "active") where.status = { in: ACTIVE };
    if (req.query.scope === "past") where.status = { in: ["COMPLETED", "CANCELLED"] };
    const orders = await prisma.order.findMany({ where, orderBy: { created_at: "desc" }, include: ORDER_INCLUDE });
    res.json(orders);
  } catch (err) {
    next(err);
  }
});

// Customer Purchase Statement (order documents, Stage 2): own orders only, any period up to 366 days.
router.get("/orders/statement", async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, name: true } });
    res.json(await purchaseStatement(user, parsePeriod(req.query.from, req.query.to)));
  } catch (err) {
    next(err);
  }
});

router.get("/orders/:id", async (req, res, next) => {
  try {
    const order = await prisma.order.findUnique({ where: { id: toInt(req.params.id) }, include: ORDER_INCLUDE });
    if (!order || order.customer_id !== req.user.id) throw new AppError("Order not found", 404);
    res.json(order);
  } catch (err) {
    next(err);
  }
});

// Order document data (Stage 1): saved shop details and product names, money, payment history.
// Own orders only; anyone else's order is "not found".
router.get("/orders/:id/document", async (req, res, next) => {
  try {
    res.json(await getOrderDocument(req.params.id, { kind: "CUSTOMER", userId: req.user.id }));
  } catch (err) {
    next(err);
  }
});

// Simulated mobile-money confirmation (stands in for the MoMo/Airtel callback)
router.post("/orders/:id/pay", async (req, res, next) => {
  try {
    const order = await ownOrder(req);
    if (order.payment_method === "CASH") throw new AppError("This order is paid in cash at pickup", 400);
    if (order.status === "CANCELLED") throw new AppError("This order was cancelled", 400);
    if (order.payment_status === "PAID") throw new AppError("Already paid", 400);
    const docsReady = await documentsReady();
    const updated = await prisma.$transaction(async (tx) => {
      const changed = await tx.order.updateMany({
        where: { id: order.id, payment_status: "PENDING", status: { not: "CANCELLED" } },
        data: { payment_status: "PAID" },
      });
      if (changed.count !== 1) throw new AppError("This order just changed. Refresh to see its latest status.", 409);
      // Simulated: no payment provider is connected, and the record says so.
      await recordPaymentChange(tx, order, "PENDING", "PAID", "CUSTOMER", docsReady);
      return tx.order.findUnique({ where: { id: order.id }, include: ORDER_INCLUDE });
    });
    notify([req.user.id, await vendorOwner(order.vendor_id)], "order.updated", orderEvent(updated));
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

// One-tap "how easy was ordering?" answer, used to evaluate usability (brief §2.10)
router.post("/orders/:id/ease", async (req, res, next) => {
  try {
    const order = await ownOrder(req);
    const rating = parseInt(req.body.rating);
    if (!(rating >= 1 && rating <= 5)) throw new AppError("Rating must be between 1 and 5", 400);
    await prisma.order.update({ where: { id: order.id }, data: { ease_rating: rating } });
    res.json({ ease_rating: rating });
  } catch (err) {
    next(err);
  }
});

// ── Collection/delivery arrangement (arranged orders) ──────
// accept | decline: answer the shop's proposal. request: ask for a (new) date and time.
router.post("/orders/:id/schedule/:action", async (req, res, next) => {
  try {
    const order = await ownOrder(req);
    if (!["accept", "decline", "request"].includes(req.params.action)) throw new AppError("Unknown scheduling action", 400);
    await schedule.act(order, req.params.action, req.body || {}, { user: req.user, role: "CUSTOMER", vendorUserId: await vendorOwner(order.vendor_id) }, req);
    res.json(await prisma.order.findUnique({ where: { id: order.id }, include: ORDER_INCLUDE }));
  } catch (err) {
    next(err);
  }
});

router.post("/orders/:id/cancel", async (req, res, next) => {
  try {
    const order = await ownOrder(req);
    if (order.status !== "SUBMITTED") {
      throw new AppError("The business has already accepted this order. Contact them to cancel it.", 400);
    }
    const docsReady = await documentsReady();
    const updated = await prisma.$transaction(async (tx) => {
      // Only succeeds if nobody (vendor accept, a payment, a second click) changed the order meanwhile
      const changed = await tx.order.updateMany({
        where: { id: order.id, customer_id: req.user.id, status: "SUBMITTED", payment_status: order.payment_status },
        data: {
          status: "CANCELLED",
          cancelled_by: "CUSTOMER",
          cancel_reason: req.body?.reason ? String(req.body.reason).slice(0, 200) : "Cancelled by customer",
          payment_status: order.payment_status === "PAID" ? "REFUNDED" : order.payment_status,
        },
      });
      if (changed.count !== 1) throw new AppError("This order just changed. Refresh to see its latest status.", 409);
      await recordPaymentChange(tx, order, order.payment_status, order.payment_status === "PAID" ? "REFUNDED" : order.payment_status, "CUSTOMER", docsReady);
      if (order.promo_code) {
        await tx.promo.updateMany({
          where: { vendor_id: order.vendor_id, code: order.promo_code, used_count: { gt: 0 } },
          data: { used_count: { decrement: 1 } },
        });
      }
      return tx.order.findUnique({ where: { id: order.id }, include: ORDER_INCLUDE });
    });
    notify([req.user.id, await vendorOwner(order.vendor_id)], "order.updated", orderEvent(updated));
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

router.post("/orders/:id/review", upload.array("photos", 4), async (req, res, next) => {
  const storedImages = [];
  try {
    const order = await ownOrder(req);
    if (order.status !== "COMPLETED") throw new AppError("You can review an order once it's completed", 400);
    const existing = await prisma.review.findUnique({ where: { order_id: order.id } });
    if (existing) throw new AppError("You've already reviewed this order", 409);

    const rating = parseInt(req.body.rating);
    if (!(rating >= 1 && rating <= 5)) throw new AppError("Rating must be between 1 and 5", 400);
    const comment = req.body.comment ? String(req.body.comment).replace(/[<>]/g, "").trim().slice(0, 1000) : null;
    await validateImageFiles(req.files || []);
    for (const file of req.files || []) storedImages.push(await storeImage(file, "reviews"));

    const review = await prisma.$transaction(async (tx) => {
      const r = await tx.review.create({
        data: {
          order_id: order.id,
          user_id: req.user.id,
          vendor_id: order.vendor_id,
          rating,
          comment: comment || null,
          photos: { create: storedImages.map((image) => ({ url: image.url, image_file_id: image.fileId, image_storage_provider: image.provider })) },
        },
        include: { photos: true },
      });
      await recomputeRating(order.vendor_id, tx);
      return r;
    });

    res.status(201).json(review);
  } catch (err) {
    for (const f of req.files || []) fs.unlink(f.path, () => {});
    for (const image of storedImages) if (image.fileId) await deleteImageKitFile(image.fileId).catch(() => {});
    next(err);
  }
});

// ── Favorites ─────────────────────────────────────────────
router.get("/favorites", async (req, res, next) => {
  try {
    const favs = await prisma.favorite.findMany({
      where: { user_id: req.user.id, vendor: VISIBLE_VENDOR },
      orderBy: { created_at: "desc" },
      include: {
        vendor: {
          select: {
            id: true, shop_name: true, cuisine: true, location: true, is_open: true, cover_url: true,
            image_url: true, rating_avg: true, rating_count: true, prep_minutes: true, opens_at: true, closes_at: true, fixed_hours: true, pickup_slots: true, pickup_arranged: true, delivery_arranged: true, lead_days: true,
          },
        },
      },
    });
    res.json({ vendors: favs.map((f) => ({ ...f.vendor, is_favorite: true })) });
  } catch (err) {
    next(err);
  }
});

// A shop id from the URL: non-numeric → 400; zero, negative or beyond the database's integer
// range → 404 (such a shop can't exist; passing it to the database would fail as a 500).
const SHOP_NOT_FOUND = () => new AppError("Shop not found", 404);
function shopIdParam(raw) {
  const id = toInt(raw);
  if (!(id > 0 && id <= 2_147_483_647)) throw SHOP_NOT_FOUND();
  return id;
}

router.put("/favorites/:vendorId", async (req, res, next) => {
  try {
    const vendor_id = shopIdParam(req.params.vendorId);
    // Only a shop the public can see can be saved (pending, rejected or suspended: 404, as in the catalogue).
    const shop = await prisma.vendor.findFirst({ where: { id: vendor_id, ...VISIBLE_VENDOR }, select: { id: true, user_id: true } });
    if (!shop) throw SHOP_NOT_FOUND();
    // Demo customers' activity stays out of genuine shops' figures (utils/demo.js).
    if ((await isDemoUser(req.user.id)) && !(await isDemoShopOwner(shop.user_id))) throw new AppError("Demo accounts can only save demo shops.", 403, "DEMO_LOCKED");
    await prisma.favorite.upsert({
      where: { user_id_vendor_id: { user_id: req.user.id, vendor_id } },
      create: { user_id: req.user.id, vendor_id },
      update: {},
    });
    res.json({ is_favorite: true });
  } catch (err) {
    // The shop disappeared between the check and the save (foreign key): same answer as missing.
    if (err?.code === "P2003") return next(SHOP_NOT_FOUND());
    next(err);
  }
});

router.delete("/favorites/:vendorId", async (req, res, next) => {
  try {
    // Removing is idempotent: a shop that isn't saved (or no longer exists) answers is_favorite: false.
    await prisma.favorite.deleteMany({ where: { user_id: req.user.id, vendor_id: shopIdParam(req.params.vendorId) } });
    res.json({ is_favorite: false });
  } catch (err) {
    next(err);
  }
});

export default router;
