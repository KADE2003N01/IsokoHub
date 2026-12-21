// DESIGN PREVIEW ONLY. Sample data for the Vendor Workspace visual exploration.
// Every business, person, order and figure here is invented for the preview. Nothing is read
// from or written to IsokoHub: no API calls, no database, no demo shops or demo accounts.

export const rwf = (n) => `${Math.round(n).toLocaleString("en-US")} RWF`;

const ITEM_TONES = ["#193B50", "#159B83", "#F4A340", "#56697E", "#0E7A67", "#8A6A1F"];
const tone = (i) => ITEM_TONES[i % ITEM_TONES.length];

// A deterministic history list: the same rows on every load.
function history(prefix, names, items, n = 132) {
  const statuses = ["COMPLETED", "COMPLETED", "COMPLETED", "COMPLETED", "CANCELLED", "COMPLETED", "COMPLETED"];
  const pays = ["cash_done", "momo_sim", "cash_done", "momo_sim", "cash_done"];
  const days = ["Today", "Yesterday", "Mon 15 Dec", "Sun 14 Dec", "Sat 13 Dec", "Fri 12 Dec", "Thu 11 Dec", "Wed 10 Dec"];
  return Array.from({ length: n }, (_, i) => {
    const it = items[i % items.length];
    const qty = 1 + (i % 3);
    const total = it.price * qty;
    const status = statuses[i % statuses.length];
    return {
      id: 9000 + i,
      code: `${i % 9 === 0 ? "CB" : "ISK"}-${(i * 7919 + 4099).toString(36).toUpperCase().slice(-5).padStart(5, "Q")}`,
      customer: names[i % names.length],
      items: `${qty}× ${it.name}`,
      when: `${days[Math.floor(i / 17) % days.length]} · ${String(8 + (i % 11)).padStart(2, "0")}:${String((i * 13) % 60).padStart(2, "0")}`,
      payment: status === "CANCELLED" ? (i % 2 ? "refunded_sim" : "cash") : pays[i % pays.length],
      status,
      total,
    };
  });
}

const CUSTOMERS = ["Aline M.", "Jean-Paul K.", "Divine U.", "Eric N.", "Grace I.", "Patrick H.", "Solange M.", "Olivier T.", "Claudine A.", "Yves R."];

const hardwareItems = [
  { id: 1, name: "Cement 50 kg (CEM II)", category: "Building materials", type: "Product", price: 13500, status: "published", available: true, stock: 46, low: 10, sold30: 212, slideshow: true },
  { id: 2, name: "Interior wall paint 4 L, white", category: "Paint", type: "Product", price: 18500, status: "published", available: true, stock: 6, low: 8, sold30: 38, slideshow: true },
  { id: 3, name: "Iron sheet 0.28 mm, 3 m", category: "Roofing", type: "Product", price: 9800, status: "published", available: true, stock: 120, low: 30, sold30: 96, slideshow: false },
  { id: 4, name: "Claw hammer, 16 oz", category: "Tools", type: "Product", price: 7000, status: "published", available: false, stock: 0, low: 3, sold30: 14, slideshow: false },
  { id: 5, name: "PVC pipe 1/2 inch, 6 m", category: "Plumbing", type: "Product", price: 4200, status: "draft", available: true, stock: null, low: null, sold30: 0, slideshow: false },
  { id: 6, name: "Tile adhesive 20 kg", category: "Building materials", type: "Product", price: 11000, status: "published", available: true, stock: null, low: null, sold30: 27, slideshow: false },
  { id: 7, name: "Delivery and offloading (Kigali)", category: "Services", type: "Service", price: 5000, status: "published", available: true, stock: null, low: null, sold30: 51, slideshow: false },
  { id: 8, name: "Extension cable 5 m", category: "Electrical", type: "Product", price: 6500, status: "removed", available: false, stock: 12, low: 3, sold30: 0, slideshow: false },
];

const beautyItems = [
  { id: 1, name: "Braiding, medium length", category: "Hair", type: "Service", price: 15000, status: "published", available: true, stock: null, low: null, sold30: 41, slideshow: true },
  { id: 2, name: "Gel manicure", category: "Nails", type: "Service", price: 8000, status: "published", available: true, stock: null, low: null, sold30: 63, slideshow: true },
  { id: 3, name: "Men's haircut and beard trim", category: "Barber", type: "Service", price: 5000, status: "published", available: true, stock: null, low: null, sold30: 88, slideshow: false },
  { id: 4, name: "Shea butter hair cream 250 ml", category: "Products", type: "Product", price: 6500, status: "published", available: true, stock: 4, low: 5, sold30: 19, slideshow: false },
  { id: 5, name: "Bridal make-up (trial included)", category: "Make-up", type: "Service", price: 45000, status: "draft", available: true, stock: null, low: null, sold30: 0, slideshow: false },
  { id: 6, name: "Facial treatment, 45 min", category: "Skin care", type: "Service", price: 20000, status: "published", available: false, stock: null, low: null, sold30: 12, slideshow: false },
];

const bakeryItems = [
  { id: 1, name: "Whole-wheat bread loaf", category: "Bread", type: "Product", price: 1500, status: "published", available: true, stock: 40, low: 10, sold30: 540, slideshow: true },
  { id: 2, name: "Banana cake, family size", category: "Cakes", type: "Product", price: 9000, status: "published", available: true, stock: 3, low: 4, sold30: 33, slideshow: true },
  { id: 3, name: "Sambusa (box of 10)", category: "Snacks", type: "Product", price: 5000, status: "published", available: true, stock: null, low: null, sold30: 120, slideshow: false },
  { id: 4, name: "Birthday cake, custom (order 2 days ahead)", category: "Cakes", type: "Product", price: 35000, status: "published", available: true, stock: null, low: null, sold30: 9, slideshow: false },
  { id: 5, name: "Mandazi (dozen)", category: "Snacks", type: "Product", price: 2400, status: "draft", available: true, stock: null, low: null, sold30: 0, slideshow: false },
];

function orders(items, prep) {
  const p = (i) => items[i % items.length];
  return [
    { id: 101, code: "ISK-7K2QX", status: "NEW", customer: "Aline M.", phone: "078• ••• •42", method: "Pickup", when: "Today 12:40 · in 25 min", payment: "cash", lines: [{ name: p(0).name, qty: 2, price: p(0).price }], note: "Please call at the gate.", promo: null, discount: 0, timeline: ["Placed 11:58"] },
    { id: 102, code: "ISK-M4T8P", status: "NEW", customer: "Eric N.", phone: "079• ••• •17", method: "Delivery", when: "Today 14:00", payment: "momo_sim", lines: [{ name: p(1).name, qty: 1, price: p(1).price }, { name: p(2).name, qty: 2, price: p(2).price }], note: "", promo: "SAVE10", discount: Math.round((p(1).price + 2 * p(2).price) * 0.1), timeline: ["Placed 12:03", "Marked paid (simulated) 12:03"] },
    { id: 103, code: "CB-H2W9D", status: "ACCEPTED", customer: "Divine U.", phone: "078• ••• •09", method: "Pickup", when: "Today 13:15", payment: "momo_pending", lines: [{ name: p(2).name, qty: 1, price: p(2).price }], note: "", promo: null, discount: 0, timeline: ["Placed 11:20", "Accepted 11:24 by Eric (staff)"] },
    { id: 104, code: "ISK-Q8R3L", status: "PREPARING", customer: "Jean-Paul K.", phone: "072• ••• •55", method: "Pickup", when: "Today 12:30", payment: "cash", lines: [{ name: p(0).name, qty: 1, price: p(0).price }, { name: p(3).name, qty: 1, price: p(3).price }], note: "Will send a driver.", promo: null, discount: 0, timeline: ["Placed 10:51", "Accepted 10:55 by you", `${prep} 11:30`] },
    { id: 105, code: "ISK-B7N2F", status: "PREPARING", customer: "Grace I.", phone: "078• ••• •71", method: "Delivery", when: "Today 15:30", payment: "momo_sim", lines: [{ name: p(1).name, qty: 3, price: p(1).price }], note: "", promo: null, discount: 0, timeline: ["Placed 09:40", "Marked paid (simulated) 09:41", "Accepted 09:45 by you"] },
    { id: 106, code: "ISK-T5V6C", status: "READY", customer: "Patrick H.", phone: "073• ••• •28", method: "Pickup", when: "Ready since 11:50", payment: "cash", lines: [{ name: p(2).name, qty: 4, price: p(2).price }], note: "", promo: null, discount: 0, timeline: ["Placed 10:05", "Accepted 10:07", "Ready 11:50"] },
    { id: 107, code: "ISK-Z3K8M", status: "ARRANGE", customer: "Solange M.", phone: "078• ••• •63", method: "Pickup", when: "Asked for Sat 20 Dec, 10:00", payment: "cash", lines: [{ name: p(3).name, qty: 1, price: p(3).price }], note: "Is Saturday morning possible?", promo: null, discount: 0, timeline: ["Placed 08:12", "Time requested by customer"] },
  ];
}

function reviews(items) {
  return [
    { id: 1, name: "Aline M.", stars: 5, when: "2 days ago", code: "ISK-H7D2K", item: items[0].name, text: "Fast service and everything was exactly as described. Will order again.", reply: "Thank you, Aline! See you next time.", hidden: false, photos: 2 },
    { id: 2, name: "Olivier T.", stars: 4, when: "4 days ago", code: "ISK-P2M8S", item: items[1].name, text: "Good quality. Pickup took a little longer than the time shown.", reply: "", hidden: false, photos: 0 },
    { id: 3, name: "Claudine A.", stars: 2, when: "1 week ago", code: "CB-R4T1B", item: items[2].name, text: "The order was ready but nobody answered the phone when I arrived.", reply: "", hidden: false, photos: 0 },
    { id: 4, name: "Yves R.", stars: 5, when: "2 weeks ago", code: "ISK-W8Q3N", item: items[0].name, text: "Best in the area, friendly staff.", reply: "Murakoze, Yves!", hidden: false, photos: 1 },
    { id: 5, name: "Sample customer", stars: 1, when: "3 weeks ago", code: "ISK-J6Y2V", item: items[1].name, text: "This review was hidden by IsokoHub after a report.", reply: "", hidden: true, photos: 0 },
  ];
}

const promos = [
  { id: 1, code: "SAVE10", kind: "percent", value: 10, min: 5000, used: 12, max: 50, perCustomer: 1, from: "1 Dec", until: "31 Dec", shown: true, status: "live", results: { value: 214000, discount: 21400 } },
  { id: 2, code: "WELCOME", kind: "fixed", value: 1000, min: 0, used: 0, max: null, perCustomer: 1, from: "1 Jan", until: "", shown: false, status: "scheduled", results: null },
  { id: 3, code: "BLACKFRI", kind: "percent", value: 15, min: 10000, used: 40, max: 40, perCustomer: 1, from: "28 Nov", until: "30 Nov", shown: false, status: "used_up", results: { value: 610000, discount: 91500 } },
  { id: 4, code: "OCT500", kind: "fixed", value: 500, min: 3000, used: 18, max: 100, perCustomer: null, from: "1 Oct", until: "31 Oct", shown: false, status: "expired", results: { value: 99000, discount: 9000 } },
  { id: 5, code: "STAFF5", kind: "percent", value: 5, min: 0, used: 3, max: null, perCustomer: null, from: "1 Nov", until: "", shown: false, status: "off", results: { value: 42000, discount: 2100 } },
];

const team = [
  { id: 1, name: "Eric N.", email: "eric.n@sample.isokohub.test", title: "Cashier", status: "active", perms: ["orders.view", "orders.manage"] },
  { id: 2, name: "Divine U.", email: "divine.u@sample.isokohub.test", title: "Catalogue manager", status: "active", perms: ["menu.manage", "promos.manage", "reviews.reply"] },
  { id: 3, name: "grace.i@sample.isokohub.test", email: "grace.i@sample.isokohub.test", title: "Shop manager", status: "invited", expires: "28 Dec", perms: ["orders.view", "orders.manage", "menu.manage", "stats.view"] },
  { id: 4, name: "Patrick H.", email: "patrick.h@sample.isokohub.test", title: "Weekend helper", status: "suspended", perms: ["orders.view"] },
  { id: 5, name: "Samuel K.", email: "samuel.k@sample.isokohub.test", title: "Former cashier", status: "removed", perms: [] },
];

const cases = [
  {
    id: 3104, subject: "Customer says the order was paid but it shows unpaid", category: "Order problem", order: "CB-H2W9D", status: "Waiting for you", updated: "Today 10:12",
    thread: [
      { who: "You", at: "Yesterday 16:40", text: "A customer says they paid by mobile money for CB-H2W9D but the order shows 'not paid yet'. What should I do?" },
      { who: "IsokoHub Support", at: "Today 10:12", text: "Thanks for reporting this. In this version mobile-money payments are simulated, so no money moved. Please ask the customer to pay cash at pickup, then complete the order as usual. Can you confirm once done?" },
    ],
  },
  { id: 3097, subject: "How do I change my shop's location pin?", category: "Account and shop", order: null, status: "Open", updated: "Mon 15 Dec", thread: [{ who: "You", at: "Mon 15 Dec 09:02", text: "We moved to a new building on KN 3 Rd. How do I update the location?" }] },
  { id: 3051, subject: "Report a review that mentions a staff member by name", category: "Report a review", order: "ISK-P2M8S", status: "Resolved", updated: "2 Dec", thread: [{ who: "You", at: "1 Dec 18:20", text: "This review names one of our staff." }, { who: "IsokoHub Support", at: "2 Dec 08:45", text: "We reviewed it and hid the review. It no longer counts in your rating." }] },
  { id: 3012, subject: "Approval of my shop", category: "Account and shop", order: null, status: "Resolved", updated: "20 Nov", thread: [{ who: "You", at: "19 Nov", text: "When will my shop be approved?" }, { who: "IsokoHub Support", at: "20 Nov", text: "Your shop was approved today." }] },
  { id: 2990, subject: "Printer for receipts", category: "Other", order: null, status: "Closed", updated: "11 Nov", thread: [{ who: "You", at: "10 Nov", text: "Can receipts be printed?" }, { who: "IsokoHub Support", at: "11 Nov", text: "Receipt printing is planned." }] },
  { id: 2944, subject: "Wrong category on an item", category: "Listings", order: null, status: "Closed", updated: "2 Nov", thread: [{ who: "You", at: "1 Nov", text: "An item shows under the wrong category." }] },
  { id: 2901, subject: "Question about payouts", category: "Payments", order: null, status: "Closed", updated: "25 Oct", thread: [{ who: "You", at: "24 Oct", text: "When do we receive mobile-money payouts?" }, { who: "IsokoHub Support", at: "25 Oct", text: "Mobile-money payments are simulated in this version; no payouts happen yet." }] },
];

const notifications = [
  { id: 1, text: "New order ISK-M4T8P", sub: "Delivery · Today 14:00", to: "orders", unread: true, at: "2 min ago" },
  { id: 2, text: "New order ISK-7K2QX", sub: "Pickup · Today 12:40", to: "orders", unread: true, at: "8 min ago" },
  { id: 3, text: "Solange M. asked for a different time", sub: "ISK-Z3K8M · Sat 20 Dec, 10:00", to: "orders", unread: true, at: "1 h ago" },
  { id: 4, text: "IsokoHub Support replied to case #3104", sub: "Customer says the order was paid…", to: "support", unread: false, at: "2 h ago" },
  { id: 5, text: "Low stock: 2 items", sub: "Below the level you set", to: "items", unread: false, at: "Yesterday" },
];

function build(key, base) {
  return {
    key,
    ...base,
    history: history(key.slice(0, 2).toUpperCase(), CUSTOMERS, base.items),
    orders: orders(base.items, base.labels.prep),
    reviews: reviews(base.items),
    promos: structuredClone(promos),
    team: structuredClone(team),
    cases: structuredClone(cases),
    notifications: structuredClone(notifications),
    items: base.items.map((it, i) => ({ ...it, tone: tone(i) })),
  };
}

export const BUSINESSES = {
  hardware: build("hardware", {
    name: "Ubumwe Hardware & Building Supplies",
    short: "Ubumwe Hardware",
    kind: "Building materials and tools",
    location: "Gikondo, Kicukiro · Kigali",
    businessId: "BIZ-24-00817",
    approval: "approved",
    hours: "Mon–Sat 07:30–18:30",
    methods: ["Pickup", "Delivery"],
    labels: { prep: "Preparing", prepTitle: "Preparing", unit: "order" },
    items: hardwareItems,
    kpi: { orderValue: 486500, orderTrend: "+12% on last Tuesday", completed: 312000, cash: 221000, momoSim: 91000, rating: 4.6, reviews: 38, cancelled: 4, cancelRate: "3%", customers: 61, repeat: "38%" },
    trend: [180, 240, 210, 320, 290, 410, 380, 260, 300, 350, 420, 390, 450, 487],
    busy: [1, 3, 5, 4, 2, 2, 3, 4, 5, 3, 2, 1],
  }),
  beauty: build("beauty", {
    name: "Amahoro Beauty Studio",
    short: "Amahoro Beauty",
    kind: "Hair, nails and skin care",
    location: "Kimihurura, Gasabo · Kigali",
    businessId: "BIZ-25-01342",
    approval: "pending",
    hours: "Tue–Sun 09:00–19:00",
    methods: ["Appointment at the studio"],
    labels: { prep: "In progress", prepTitle: "In progress", unit: "booking" },
    items: beautyItems,
    kpi: { orderValue: 128000, orderTrend: "+4% on last Tuesday", completed: 93000, cash: 61000, momoSim: 32000, rating: 4.8, reviews: 52, cancelled: 2, cancelRate: "2%", customers: 34, repeat: "56%" },
    trend: [60, 80, 75, 90, 110, 140, 70, 65, 95, 100, 120, 130, 85, 128],
    busy: [0, 1, 2, 3, 4, 5, 5, 4, 3, 4, 2, 1],
  }),
  bakery: build("bakery", {
    name: "Nyamirambo Fresh Bakery",
    short: "Nyamirambo Bakery",
    kind: "Bread, cakes and snacks",
    location: "Nyamirambo, Nyarugenge · Kigali",
    businessId: "BIZ-23-00402",
    approval: "approved",
    hours: "Every day 06:00–20:00",
    methods: ["Pickup", "Delivery"],
    labels: { prep: "Baking", prepTitle: "Baking", unit: "order" },
    items: bakeryItems,
    kpi: { orderValue: 74500, orderTrend: "−6% on last Tuesday", completed: 51000, cash: 44000, momoSim: 7000, rating: 4.4, reviews: 121, cancelled: 1, cancelRate: "1%", customers: 48, repeat: "71%" },
    trend: [70, 82, 64, 90, 88, 120, 140, 76, 81, 79, 95, 102, 66, 75],
    busy: [5, 4, 2, 1, 1, 2, 3, 2, 2, 3, 4, 2],
  }),
};

export const PERMISSIONS = [
  { key: "orders.view", label: "See orders", opens: "The order board and history. No changes." },
  { key: "orders.manage", label: "Handle orders", opens: "Accept, prepare, complete and cancel orders; arrange times; mark items sold out." },
  { key: "menu.manage", label: "Manage items", opens: "Add and edit items, photos, prices, stock and the slideshow." },
  { key: "promos.manage", label: "Manage promotions", opens: "Discount codes and the shop announcement." },
  { key: "reviews.reply", label: "Reply to reviews", opens: "Write and edit public replies to reviews." },
  { key: "stats.view", label: "See figures", opens: "Today, reports and exports." },
  { key: "profile.manage", label: "Edit the shop", opens: "Shop details, photos, hours and open/paused." },
];

export const PRESETS = {
  Cashier: ["orders.view", "orders.manage"],
  "Catalogue manager": ["menu.manage", "promos.manage", "reviews.reply"],
  "Shop manager": ["orders.view", "orders.manage", "menu.manage", "promos.manage", "reviews.reply", "stats.view", "profile.manage"],
  Custom: [],
};
