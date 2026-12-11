/**
 * SAMPLE data at scale, for seeing how the Admin Portal behaves as the platform grows:
 *   200 customers · 200 vendors (with shops) · 50 administrators · 30 candidates (+ 2 sample vacancies)
 *
 *   node scripts/platform/sample-data.js create   create everything (refuses if sample data already exists)
 *   node scripts/platform/sample-data.js count    how many sample records exist
 *   node scripts/platform/sample-data.js remove   delete ALL sample data (every @isokohub-sample.test account,
 *                                                 including the 9 from sample-admins.js, and the SAMPLE vacancies)
 *
 * Safety:
 *  - Every account uses an @isokohub-sample.test address (can't receive mail) and a "SAMPLE" name prefix.
 *  - Nothing reaches the public: approved sample shops carry a business suspension ("SAMPLE data"), pending and
 *    rejected shops are never public anyway; sample vacancies are invite-only and never published.
 *  - No emails are sent. Audit: one "sample_data.created" / "sample_data.removed" entry per run.
 */
import bcrypt from "bcryptjs";
import prisma from "../../src/utils/prisma.js";
import * as audit from "../../src/platform/audit.js";

const DOMAIN = "@isokohub-sample.test";
const HIDDEN_REASON = "SAMPLE data: hidden from the public marketplace";
export const PASSWORDS = { CUSTOMER: "Customer!Sample2026", VENDOR: "Vendor!Sample2026", PLATFORM_ADMIN: "Admin!Sample2026", CANDIDATE: "Candidate!Sample2026" };
const COUNTS = { customers: 200, vendors: 200, admins: 50, candidates: 30 };

// ── Deterministic "random" so every run produces the same data ──
let seed = 20261211;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const pad = (n, w = 3) => String(n).padStart(w, "0");
const FIRST = ["Aline", "Eric", "Grace", "Patrick", "Diane", "Olivier", "Claudine", "Jean", "Sandrine", "Emmanuel", "Josiane", "Fabrice", "Ange", "Yves", "Divine", "Kevin", "Esther", "Innocent", "Chantal", "Thierry", "Solange", "Didier", "Alice", "Samuel", "Clarisse", "Moses", "Nadine", "Pacifique", "Gisele", "Herve"];
const LAST = ["Uwase", "Mugisha", "Ingabire", "Niyonzima", "Mukamana", "Habimana", "Uwimana", "Nkurunziza", "Iradukunda", "Hakizimana", "Mutoni", "Ndayisaba", "Umutoni", "Bizimana", "Uwera", "Nshimiyimana", "Mukeshimana", "Tuyishime", "Kayitesi", "Manzi"];
const PLACES = ["Kigali, Nyarugenge", "Kigali, Gasabo", "Kigali, Kicukiro", "Huye", "Musanze", "Rubavu", "Muhanga", "Rwamagana", "Nyagatare", "Rusizi"];
const SHOPS = [["Fresh Bites", "restaurant"], ["Urban Threads", "fashion boutique"], ["Smart Gadgets", "electronics phone shop"], ["Mama Kitchen", "african food"], ["Build Right", "hardware building materials"], ["Glow Salon", "beauty salon"], ["Quick Fix", "repair services"], ["Daily Grocer", "groceries supermarket"], ["Wood Craft", "furniture carpentry"], ["Step Up", "shoes and bags"], ["Iron Works", "welding metal gates"], ["Bean & Brew", "coffee cafe"]];
const name = () => `SAMPLE ${pick(FIRST)} ${pick(LAST)}`;
const phone = () => `07${pick(["8", "9", "2", "3"])}${pad(Math.floor(rnd() * 10_000_000), 7)}`;
const daysAgo = (max) => new Date(Date.now() - Math.floor(rnd() * max * 86400_000) - 3600_000);
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

const isSample = { email: { endsWith: DOMAIN } };

/** Creates users in batches and returns them (id + email) in input order. */
async function createUsers(rows) {
  for (const part of chunk(rows, 100)) await prisma.user.createMany({ data: part });
  const made = await prisma.user.findMany({ where: { email: { in: rows.map((r) => r.email) } }, select: { id: true, email: true } });
  const byEmail = new Map(made.map((u) => [u.email, u.id]));
  return rows.map((r) => ({ ...r, id: byEmail.get(r.email) }));
}

async function create() {
  const existing = await prisma.user.count({ where: { ...isSample, email: { endsWith: DOMAIN, startsWith: "customer" } } });
  if (existing) throw new Error(`Sample data already exists (${existing} sample customers). Run "remove" first.`);
  const owner = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" }, select: { id: true, email: true } });
  if (!owner) throw new Error("No platform owner exists.");
  const resp = (await prisma.responsibility.findMany({ select: { key: true } })).map((r) => r.key);
  const hash = {};
  for (const [role, pw] of Object.entries(PASSWORDS)) hash[role] = await bcrypt.hash(pw, 12);
  const now = new Date();

  // ── 200 customers: 85% active, 10% email not confirmed, 5% suspended ──
  const customers = Array.from({ length: COUNTS.customers }, (_, i) => {
    const r = rnd();
    const joined = daysAgo(365);
    return {
      name: name(), email: `customer${pad(i + 1)}${DOMAIN}`, phone: phone(), password_hash: hash.CUSTOMER, role: "CUSTOMER", created_at: joined,
      email_verified_at: r < 0.9 ? joined : null,
      ...(r >= 0.95 && { suspended_at: now, suspended_reason: "SAMPLE data: suspended for testing" }),
    };
  });
  await createUsers(customers);
  console.log(`  + ${customers.length} customers`);

  // ── 200 vendors with shops: 60% approved (hidden), 25% pending, 10% rejected, 5% owner account suspended ──
  const vendorUsers = await createUsers(Array.from({ length: COUNTS.vendors }, (_, i) => {
    const joined = daysAgo(365);
    return { name: name(), email: `vendor${pad(i + 1)}${DOMAIN}`, phone: phone(), password_hash: hash.VENDOR, role: "VENDOR", created_at: joined, email_verified_at: joined };
  }));
  const vendors = vendorUsers.map((u, i) => {
    const r = rnd();
    const [shop, type] = pick(SHOPS);
    const base = { user_id: u.id, shop_name: `SAMPLE ${shop} ${pad(i + 1)}`, description: `Sample ${type} for testing.`, cuisine: type, location: pick(PLACES), phone: u.phone, created_at: u.created_at, submitted_at: u.created_at };
    if (r < 0.65) return { ...base, approval_status: "APPROVED", approval_basis: "REVIEWED", reviewed_at: u.created_at, reviewed_by_id: owner.id, suspended_at: now, suspended_reason: HIDDEN_REASON };
    if (r < 0.9) return { ...base, approval_status: "PENDING" };
    return { ...base, approval_status: "REJECTED", reviewed_at: u.created_at, reviewed_by_id: owner.id, rejection_reason: "SAMPLE data: documents incomplete" };
  });
  for (const part of chunk(vendors, 100)) await prisma.vendor.createMany({ data: part });
  const suspendOwners = vendorUsers.filter(() => rnd() < 0.05).map((u) => u.id);
  if (suspendOwners.length) await prisma.user.updateMany({ where: { id: { in: suspendOwners } }, data: { suspended_at: now, suspended_reason: "SAMPLE data: suspended for testing" } });
  console.log(`  + ${vendors.length} vendors with shops (${vendors.filter((v) => v.approval_status === "APPROVED").length} approved, all hidden from the public)`);

  // ── 50 administrators: 30 active, 10 onboarding, 5 suspended, 5 revoked; 1-3 responsibilities each ──
  const STATUSES = [...Array(30).fill("ACTIVE"), ...Array(10).fill("PENDING_ONBOARDING"), ...Array(5).fill("SUSPENDED"), ...Array(5).fill("REVOKED")];
  const adminUsers = await createUsers(STATUSES.map((st, i) => {
    const joined = daysAgo(300);
    return { name: name(), email: `admin${pad(i + 1)}${DOMAIN}`, password_hash: hash.PLATFORM_ADMIN, role: "PLATFORM_ADMIN", created_at: joined, email_verified_at: joined };
  }));
  await prisma.platformAdmin.createMany({
    data: adminUsers.map((u, i) => {
      const st = STATUSES[i];
      return {
        user_id: u.id, status: st, appointed_by_id: owner.id, appointment_source: "LEGACY_CLI", appointment_reason: `SAMPLE data (${st.toLowerCase()})`, created_at: u.created_at,
        invitation_accepted_at: u.created_at,
        ...(st !== "PENDING_ONBOARDING" && { activated_at: u.created_at, activated_by_id: owner.id }),
      };
    }),
  });
  const assignments = adminUsers.flatMap((u) => {
    const n = 1 + Math.floor(rnd() * 3);
    return [...new Set(Array.from({ length: n }, () => pick(resp)))].map((key) => ({ admin_id: u.id, responsibility_key: key, assigned_by_id: owner.id }));
  });
  await prisma.adminResponsibility.createMany({ data: assignments });
  console.log(`  + ${adminUsers.length} administrators (30 active, 10 onboarding, 5 suspended, 5 revoked)`);

  // ── 2 sample vacancies (invite-only, never published) + 30 candidates, most with an application ──
  const vacancies = [];
  for (const [title, type, keys] of [["SAMPLE Customer Support Officer", "EMPLOYEE", ["customer_support"]], ["SAMPLE Business Verification Assistant", "CONTRACTOR", ["business_verification"]]]) {
    vacancies.push(await prisma.vacancy.create({
      data: { title, summary: "Sample vacancy for testing. Not public.", description: "Sample vacancy for testing the recruitment pages at scale.", employment_type: type, location: "Kigali", responsibility_keys: keys, status: "CLOSED", visibility: "INVITE_ONLY", created_by_id: owner.id, closed_at: now },
      select: { id: true },
    }));
  }
  const candUsers = await createUsers(Array.from({ length: COUNTS.candidates }, (_, i) => {
    const joined = daysAgo(120);
    return { name: name(), email: `candidate${pad(i + 1)}${DOMAIN}`, phone: phone(), password_hash: hash.CANDIDATE, role: "CANDIDATE", created_at: joined, email_verified_at: rnd() < 0.9 ? joined : null };
  }));
  await prisma.candidateProfile.createMany({ data: candUsers.map((u) => ({ user_id: u.id, headline: pick(["Customer service specialist", "Operations assistant", "Data clerk", "Business analyst", "Accountant"]), phone: u.phone, location: pick(PLACES), summary: "SAMPLE candidate profile.", created_at: u.created_at })) });
  const profiles = await prisma.candidateProfile.findMany({ where: { user_id: { in: candUsers.map((u) => u.id) } }, select: { id: true, created_at: true } });
  const APP_STATUSES = ["SUBMITTED", "SUBMITTED", "SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT", "APPROVED", "REJECTED", "WITHDRAWN"];
  const apps = profiles.filter(() => rnd() < 0.85).map((p) => ({ vacancy_id: pick(vacancies).id, candidate_id: p.id, status: pick(APP_STATUSES), cover_letter: "SAMPLE application.", submitted_at: new Date(p.created_at.getTime() + 86400_000) }));
  await prisma.application.createMany({ data: apps, skipDuplicates: true });
  console.log(`  + ${candUsers.length} candidates (${apps.length} with an application) and ${vacancies.length} invite-only sample vacancies`);

  await audit.record({ actor: { id: owner.id, role: "PLATFORM_OWNER", label: owner.email }, action: "sample_data.created", details: { sample: true, customers: customers.length, vendors: vendors.length, admins: adminUsers.length, candidates: candUsers.length, applications: apps.length } });
}

async function count() {
  const by = await prisma.user.groupBy({ by: ["role"], where: isSample, _count: true });
  for (const r of by) console.log(`  ${r.role.padEnd(16)} ${r._count}`);
  console.log(`  SAMPLE vacancies  ${await prisma.vacancy.count({ where: { title: { startsWith: "SAMPLE " } } })}`);
  if (!by.length) console.log("  No sample accounts.");
}

async function remove() {
  const ids = (await prisma.user.findMany({ where: isSample, select: { id: true } })).map((u) => u.id);
  const vac = (await prisma.vacancy.findMany({ where: { title: { startsWith: "SAMPLE " } }, select: { id: true } })).map((v) => v.id);
  for (const part of chunk(ids, 100)) {
    await prisma.staffRecord.deleteMany({ where: { user_id: { in: part } } });
    await prisma.user.deleteMany({ where: { id: { in: part } } }); // cascades: shops, profiles, applications, admin rows
  }
  if (vac.length) {
    await prisma.application.deleteMany({ where: { vacancy_id: { in: vac } } });
    await prisma.vacancy.deleteMany({ where: { id: { in: vac } } });
  }
  const owner = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" }, select: { id: true, email: true } });
  await audit.record({ actor: owner ? { id: owner.id, role: "PLATFORM_OWNER", label: owner.email } : null, action: "sample_data.removed", details: { sample: true, accounts: ids.length, vacancies: vac.length } });
  console.log(`  Removed ${ids.length} sample accounts and ${vac.length} sample vacancies.`);
}

// ── Sample products by business type: [name, price RWF, category, kind] ──
const CATALOG = {
  restaurant: [["Chicken brochette", 3500, "Grill", null], ["Beef pilau", 4000, "Mains", null], ["Fresh passion juice", 1500, "Drinks", null], ["Vegetable samosa (3)", 1000, "Snacks", null], ["Isombe with rice", 3000, "Mains", null], ["Chips and salad", 2500, "Sides", null]],
  "fashion boutique": [["Kitenge shirt", 18000, "Men", "PRODUCT"], ["Ankara dress", 25000, "Women", "PRODUCT"], ["Cotton T-shirt", 7000, "Basics", "PRODUCT"], ["Denim jeans", 15000, "Basics", "PRODUCT"], ["Tailoring (per outfit)", 10000, "Services", "SERVICE"]],
  "electronics phone shop": [["Phone charger (fast)", 8000, "Accessories", "PRODUCT"], ["Bluetooth earbuds", 22000, "Audio", "PRODUCT"], ["Screen protector fitting", 3000, "Services", "SERVICE"], ["Power bank 10,000 mAh", 18000, "Accessories", "PRODUCT"], ["Phone repair diagnosis", 5000, "Services", "SERVICE"]],
  "african food": [["Matoke with beef", 3500, "Mains", null], ["Ugali and beans", 2500, "Mains", null], ["Sambaza fry", 3000, "Mains", null], ["Ginger tea", 800, "Drinks", null], ["Mandazi (4)", 1000, "Snacks", null]],
  "hardware building materials": [["Cement bag 50 kg", 13500, "Building", "PRODUCT"], ["Paint 4 L", 22000, "Paint", "PRODUCT"], ["Hammer", 6000, "Tools", "PRODUCT"], ["PVC pipe 3 m", 4500, "Plumbing", "PRODUCT"], ["Nails 1 kg", 2500, "Building", "PRODUCT"]],
  "beauty salon": [["Hair braiding", 15000, "Hair", "SERVICE"], ["Men's haircut", 2000, "Hair", "SERVICE"], ["Manicure", 5000, "Nails", "SERVICE"], ["Body lotion 400 ml", 6000, "Products", "PRODUCT"], ["Facial treatment", 12000, "Skin", "SERVICE"]],
  "repair services": [["Laptop repair (diagnosis)", 5000, "Computers", "SERVICE"], ["Shoe repair", 2000, "Shoes", "SERVICE"], ["Watch battery change", 3000, "Watches", "SERVICE"], ["TV repair visit", 8000, "Home", "SERVICE"]],
  "groceries supermarket": [["Rice 5 kg", 7500, "Staples", "PRODUCT"], ["Cooking oil 3 L", 9000, "Staples", "PRODUCT"], ["Milk 1 L", 1000, "Dairy", "PRODUCT"], ["Sugar 2 kg", 3200, "Staples", "PRODUCT"], ["Bread loaf", 1200, "Bakery", "PRODUCT"], ["Eggs (tray of 30)", 5000, "Dairy", "PRODUCT"]],
  "furniture carpentry": [["Wooden chair", 35000, "Seating", "PRODUCT"], ["Study desk", 85000, "Tables", "PRODUCT"], ["Bed frame (double)", 180000, "Bedroom", "PRODUCT"], ["Furniture repair", 10000, "Services", "SERVICE"]],
  "shoes and bags": [["Leather sandals", 12000, "Shoes", "PRODUCT"], ["School backpack", 15000, "Bags", "PRODUCT"], ["Sneakers", 28000, "Shoes", "PRODUCT"], ["Handbag", 20000, "Bags", "PRODUCT"]],
  "welding metal gates": [["Metal gate (per m²)", 60000, "Gates", "PRODUCT"], ["Window grill (per m²)", 35000, "Windows", "PRODUCT"], ["Welding repair", 10000, "Services", "SERVICE"]],
  "coffee cafe": [["Cappuccino", 2500, "Coffee", null], ["Rwandan black coffee", 1500, "Coffee", null], ["Chocolate cake slice", 3000, "Bakery", null], ["Croissant", 1500, "Bakery", null], ["Iced latte", 3000, "Coffee", null]],
};

/** Hidden approved sample shops (business suspension = HIDDEN_REASON) whose owner account is not suspended. */
const hiddenSampleShops = () =>
  prisma.vendor.findMany({ where: { shop_name: { startsWith: "SAMPLE " }, approval_status: "APPROVED", suspended_reason: HIDDEN_REASON, user: { email: { endsWith: DOMAIN }, suspended_at: null } }, select: { id: true, cuisine: true, _count: { select: { menu_items: true } } } });

/**
 * Makes the approved sample shops public, each with 3-6 sample products. Shops stay CLOSED (is_open = false):
 * customers can browse them, but the server refuses orders to a closed shop, so no real order reaches a sample shop.
 */
async function publish() {
  const shops = await hiddenSampleShops();
  if (!shops.length) return console.log("  No hidden sample shops to publish.");
  const items = shops.filter((s) => !s._count.menu_items).flatMap((s) => {
    const list = CATALOG[s.cuisine] || CATALOG.restaurant;
    const n = Math.min(list.length, 3 + Math.floor(rnd() * 4));
    return list.slice(0, n).map(([nm, price, category, kind]) => ({ vendor_id: s.id, name: nm, description: "SAMPLE product for testing.", price, category, kind, is_available: true }));
  });
  for (const part of chunk(items, 200)) await prisma.menuItem.createMany({ data: part });
  await prisma.vendor.updateMany({ where: { id: { in: shops.map((s) => s.id) } }, data: { suspended_at: null, suspended_reason: null, is_open: false } });
  const owner = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" }, select: { id: true, email: true } });
  await audit.record({ actor: owner && { id: owner.id, role: "PLATFORM_OWNER", label: owner.email }, action: "sample_data.published", details: { sample: true, shops: shops.length, products: items.length } });
  console.log(`  Published ${shops.length} sample shops with ${items.length} new products (shops shown as Closed: no orders).`);
}

/** Hides every public sample shop again (products are kept). */
async function hide() {
  const { count } = await prisma.vendor.updateMany({ where: { shop_name: { startsWith: "SAMPLE " }, approval_status: "APPROVED", suspended_at: null, user: { email: { endsWith: DOMAIN } } }, data: { suspended_at: new Date(), suspended_reason: HIDDEN_REASON, is_open: false } });
  console.log(`  Hid ${count} sample shops from the public marketplace.`);
}

const run = { create, count, remove, publish, hide }[process.argv[2]];
if (!run) {
  console.error("Use: node scripts/platform/sample-data.js create | count | publish | hide | remove");
  process.exit(1);
}
try {
  await run();
} catch (e) {
  console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
