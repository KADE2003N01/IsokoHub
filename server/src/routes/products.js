// Public marketplace catalogue: every listing across all visible businesses, a listing's own
// page, and the Owner's published collections.
//
// A "listing" is a MenuItem row: restaurant menu items, products and services all live there,
// each owned by exactly one business (vendor_id). `kind` says PRODUCT or SERVICE when the business
// stated it; null means "not stated" (all restaurant items and anything listed before the field
// existed). Nothing here invents prices, stock, ratings or sales: popularity is the real number of
// units sold on non-cancelled orders.
import { Router } from "express";
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { VISIBLE_ITEM, VISIBLE_VENDOR, businessCode } from "../utils/marketplace.js";
import { SECTOR_KEYS, sectorOfType } from "../utils/sectors.js";

const router = Router();

const SOLD_DAYS = 30;
const MAX_TAKE = 48;

const VENDOR_CARD = { id: true, shop_name: true, cuisine: true, location: true, is_open: true, opens_at: true, closes_at: true, fixed_hours: true, pickup_slots: true, pickup_arranged: true, delivery_arranged: true, lead_days: true, rating_avg: true, rating_count: true, image_url: true };
const ITEM_PUBLIC = { id: true, vendor_id: true, name: true, description: true, price: true, category: true, image_url: true, is_available: true, kind: true, created_at: true };

const vendorCard = (v) => v && { ...v, business_code: businessCode(v.id), sector: sectorOfType(v.cuisine) };
const itemCard = (i, sold) => ({ ...i, vendor: vendorCard(i.vendor), ...(sold && { sold_30d: sold.get(i.id) || 0 }) });

/** Units sold per listing over the last `days` days (non-cancelled orders), optionally limited to ids. */
async function soldCounts(ids = null, days = SOLD_DAYS) {
  const since = new Date(Date.now() - days * 864e5);
  const rows = await prisma.orderItem.groupBy({
    by: ["menu_item_id"],
    where: { ...(ids && { menu_item_id: { in: ids } }), order: { status: { not: "CANCELLED" }, created_at: { gte: since } } },
    _sum: { quantity: true },
  });
  return new Map(rows.map((r) => [r.menu_item_id, r._sum.quantity || 0]));
}

const intOr = (v, d) => (/^\d+$/.test(String(v ?? "")) ? Number(v) : d);

/** Vendor ids in a sector, using the storefront's first-match rule (visible businesses only). */
async function vendorIdsInSector(sector) {
  const vendors = await prisma.vendor.findMany({ where: VISIBLE_VENDOR, select: { id: true, cuisine: true } });
  return vendors.filter((v) => sectorOfType(v.cuisine) === sector).map((v) => v.id);
}

// GET /products?q=&sector=&vendor=&category=&kind=&min=&max=&available=1&sort=&take=&skip=
//   sort: new (default) | price_asc | price_desc | name | popular
//   popular: listings with real sales in the last 30 days only, most sold first.
router.get("/products", async (req, res, next) => {
  try {
    const { q, sector, category, kind, sort = "new" } = req.query;
    const take = Math.min(Math.max(intOr(req.query.take, 24), 1), MAX_TAKE);
    const skip = intOr(req.query.skip, 0);
    const AND = [VISIBLE_ITEM];
    if (typeof q === "string" && q.trim()) {
      const s = q.trim().slice(0, 80);
      AND.push({
        OR: [
          { name: { contains: s, mode: "insensitive" } },
          { description: { contains: s, mode: "insensitive" } },
          { category: { contains: s, mode: "insensitive" } },
          { vendor: { shop_name: { contains: s, mode: "insensitive" } } },
        ],
      });
    }
    if (typeof sector === "string" && sector) {
      if (!SECTOR_KEYS.includes(sector)) throw new AppError("Unknown category", 400, "VALIDATION");
      AND.push({ vendor_id: { in: await vendorIdsInSector(sector) } });
    }
    if (req.query.vendor !== undefined) AND.push({ vendor_id: intOr(req.query.vendor, -1) });
    if (typeof category === "string" && category) AND.push({ category: { equals: category.slice(0, 60), mode: "insensitive" } });
    if (kind === "PRODUCT" || kind === "SERVICE") AND.push({ kind });
    if (req.query.min !== undefined) AND.push({ price: { gte: intOr(req.query.min, 0) } });
    if (req.query.max !== undefined) AND.push({ price: { lte: intOr(req.query.max, 0) } });
    if (req.query.available === "1") AND.push({ is_available: true });
    const where = { AND };
    const select = { ...ITEM_PUBLIC, vendor: { select: VENDOR_CARD } };

    if (sort === "popular") {
      // Real sales only: rank the listings that sold, then page through them.
      const candidates = await prisma.menuItem.findMany({ where, select: { id: true } });
      const sold = await soldCounts(candidates.map((c) => c.id));
      const ranked = [...sold.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || b[0] - a[0]);
      const page = ranked.slice(skip, skip + take).map(([id]) => id);
      const rows = await prisma.menuItem.findMany({ where: { id: { in: page } }, select });
      const byId = new Map(rows.map((r) => [r.id, r]));
      return res.json({ items: page.map((id) => byId.get(id)).filter(Boolean).map((i) => itemCard(i, sold)), total: ranked.length, sort, sold_days: SOLD_DAYS });
    }

    const orderBy =
      sort === "price_asc" ? [{ price: "asc" }, { id: "desc" }]
      : sort === "price_desc" ? [{ price: "desc" }, { id: "desc" }]
      : sort === "name" ? [{ name: "asc" }, { id: "asc" }]
      : [{ created_at: "desc" }, { id: "desc" }];
    const [rows, total] = await Promise.all([prisma.menuItem.findMany({ where, select, orderBy, take, skip }), prisma.menuItem.count({ where })]);
    res.json({ items: rows.map((i) => itemCard(i)), total, sort: ["price_asc", "price_desc", "name"].includes(sort) ? sort : "new" });
  } catch (err) {
    next(err);
  }
});

// GET /products/:id — one listing, its business, more from the same business, and the published
// collections it appears in.
router.get("/products/:id", async (req, res, next) => {
  try {
    const id = intOr(req.params.id, null);
    if (!id) throw new AppError("Listing not found", 404, "NOT_FOUND");
    const item = await prisma.menuItem.findFirst({ where: { id, ...VISIBLE_ITEM }, select: { ...ITEM_PUBLIC, vendor: { select: { ...VENDOR_CARD, description: true, phone: true, prep_minutes: true, cover_url: true } } } });
    if (!item) throw new AppError("Listing not found", 404, "NOT_FOUND");
    const [more, sold, inCollections] = await Promise.all([
      prisma.menuItem.findMany({ where: { ...VISIBLE_ITEM, vendor_id: item.vendor_id, id: { not: id } }, select: ITEM_PUBLIC, orderBy: [{ is_available: "desc" }, { created_at: "desc" }], take: 8 }),
      soldCounts([id]),
      prisma.collection.findMany({ where: { status: "PUBLISHED", items: { some: { menu_item_id: id } } }, select: { id: true, title: true, slug: true }, orderBy: { home_position: "asc" } }),
    ]);
    const phone = item.vendor.phone && item.vendor.phone !== "Not publicly listed" ? item.vendor.phone : null;
    res.json({
      item: { ...itemCard(item, sold), vendor: { ...vendorCard(item.vendor), phone } },
      more_from_business: more,
      collections: inCollections,
    });
  } catch (err) {
    next(err);
  }
});

// ── Collections (published only) ──
const COLLECTION_PUBLIC = { id: true, title: true, slug: true, description: true, cover_url: true, show_on_home: true, home_position: true, published_at: true };

/** Visible listings of the given collections, in each collection's own order. */
async function collectionItems(collectionIds, perCollection = null) {
  const links = await prisma.collectionItem.findMany({
    where: { collection_id: { in: collectionIds }, menu_item: VISIBLE_ITEM },
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: { collection_id: true, menu_item: { select: { ...ITEM_PUBLIC, vendor: { select: VENDOR_CARD } } } },
  });
  const out = new Map(collectionIds.map((id) => [id, []]));
  for (const l of links) out.get(l.collection_id).push(itemCard(l.menu_item));
  return new Map([...out].map(([id, list]) => [id, { total: list.length, items: perCollection ? list.slice(0, perCollection) : list }]));
}

// GET /collections?home=1&items=8 — published collections (homepage ones only with home=1).
router.get("/collections", async (req, res, next) => {
  try {
    const where = { status: "PUBLISHED", ...(req.query.home === "1" && { show_on_home: true }) };
    const per = Math.min(Math.max(intOr(req.query.items, 8), 0), 24);
    const rows = await prisma.collection.findMany({ where, select: COLLECTION_PUBLIC, orderBy: [{ home_position: "asc" }, { id: "asc" }], take: 30 });
    const items = await collectionItems(rows.map((r) => r.id), per);
    // A collection whose listings are all hidden right now is not shown at all.
    res.json({ collections: rows.map((c) => ({ ...c, item_count: items.get(c.id).total, items: items.get(c.id).items })).filter((c) => c.item_count > 0) });
  } catch (err) {
    next(err);
  }
});

router.get("/collections/:slug", async (req, res, next) => {
  try {
    const slug = String(req.params.slug || "").slice(0, 120);
    const c = await prisma.collection.findFirst({ where: { slug, status: "PUBLISHED" }, select: COLLECTION_PUBLIC });
    if (!c) throw new AppError("Collection not found", 404, "NOT_FOUND");
    const items = (await collectionItems([c.id])).get(c.id);
    res.json({ collection: { ...c, item_count: items.total, items: items.items } });
  } catch (err) {
    next(err);
  }
});

export default router;
