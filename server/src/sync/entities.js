// Entity synchronization policy (validation report §G.2, §G.3, §G.5; decisions D-7, D-12, D-13).
//
// Every synchronized entity has an explicit field list per direction. Extraction uses positive
// Prisma `select` projections (never a whole model); import rejects any record carrying a field
// outside its list (PAYLOAD_FIELD_NOT_ALLOWED) and anything on the deny list, before anything is
// written. Nothing else in the database is ever packaged.
//
//   Production -> Offline (mirror):  User*, Category, Vendor, MenuItem, Collection(+items),
//                                     Order(+items, +schedule history), Review(+photos), Promo, Favorite
//   Offline -> Production (submit):  Vendor, MenuItem, Category, Collection (local-only only)
//   Never:  credentials and auth state, platform accounts, candidates, recruitment, support,
//           audit, settings, overlays, outbox/sync tables, private documents.
//   * only CUSTOMER and VENDOR accounts referenced by mirrored records (§G.2).
import { isoOrNull } from "./canonical.js";

export class PolicyError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** §G.2: never synchronized, whatever any list says. Checked recursively on import. */
export const DENIED_KEYS = new Set([
  "password_hash", "google_id", "token_version", "totp_secret_enc", "totp_enabled_at", "action_2fa_required",
  "email_verified_at", "pending_email", "avatar_file_id", "avatar_storage_provider",
  "auth_tokens", "recovery_codes", "webauthn_credentials", "platform_auth", "platform_admin", "token_hash", "code_hash",
  "secret", "private_key", "private_key_enc", "payment_phone", "delivery_address",
]);

// ── Production -> Offline record shapes (D-13: optional personal fields excluded) ──
export const MIRROR_FIELDS = {
  User: ["user_ref", "name", "role", "email", "created_at", "suspended_at", "updated_at"],
  Category: ["sync_ref", "name", "slug", "description", "is_active", "sort_order", "created_at", "updated_at"],
  Vendor: ["production_id", "sync_ref", "owner_user_ref", "shop_name", "description", "cuisine", "location", "phone", "is_open", "image_url", "cover_url", "opens_at", "closes_at", "prep_minutes", "slot_capacity", "fixed_hours", "pickup_slots", "pickup_arranged", "delivery_arranged", "lead_days", "rating_avg", "rating_count", "created_at", "approval_status", "approval_basis", "submitted_at", "reviewed_at", "identity_verified_at", "ownership_verified_at", "suspended_at", "suspended_reason", "updated_at"],
  MenuItem: ["production_id", "sync_ref", "vendor_sync_ref", "name", "description", "price", "category", "image_url", "is_available", "is_archived", "kind", "removed_at", "removed_reason", "created_at", "updated_at"],
  Collection: ["sync_ref", "title", "slug", "description", "cover_url", "status", "show_on_home", "home_position", "published_at", "archived_at", "created_at", "updated_at", "items"],
  CollectionItem: ["menu_item_sync_ref", "position", "added_at"],
  Order: ["production_id", "code", "customer_user_ref", "vendor_sync_ref", "status", "pickup_time", "subtotal", "discount", "total_amount", "promo_code", "payment_method", "payment_status", "note", "cancel_reason", "cancelled_by", "accepted_at", "ready_at", "completed_at", "fulfilment", "schedule_status", "requested_for", "proposal_for", "proposal_by", "appointment_for", "production_from", "production_to", "ready_by", "schedule_note", "schedule_version", "created_at", "updated_at", "items", "schedule_events"],
  OrderItem: ["menu_item_sync_ref", "quantity", "unit_price", "subtotal"],
  // Scheduling history, copied as-is (read-only offline). Actor = role + label, never credentials.
  OrderScheduleEvent: ["kind", "status_after", "for_at", "production_from", "production_to", "ready_by", "reason", "actor_role", "actor_label", "environment", "notice_status", "created_at"],
  Review: ["production_id", "order_production_id", "user_ref", "vendor_sync_ref", "rating", "comment", "vendor_reply", "replied_at", "hidden_at", "hidden_reason", "created_at", "updated_at", "photos"],
  ReviewPhoto: ["url"],
  Promo: ["production_id", "vendor_sync_ref", "code", "percent_off", "min_order", "max_uses", "used_count", "expires_at", "is_active", "created_at", "updated_at"],
  Favorite: ["user_ref", "vendor_sync_ref", "created_at"],
};

// ── Offline -> Production submission payloads (local-only Category A records only) ──
export const SUBMIT_FIELDS = {
  Vendor: ["sync_ref", "owner_user_ref", "shop_name", "description", "cuisine", "location", "phone", "opens_at", "closes_at", "prep_minutes", "slot_capacity", "image_url", "cover_url", "updated_at"],
  MenuItem: ["sync_ref", "vendor_sync_ref", "name", "description", "price", "category", "kind", "image_url", "is_available", "is_archived", "removed_at", "removed_reason", "updated_at"],
  Category: ["sync_ref", "name", "slug", "description", "is_active", "sort_order", "updated_at"],
  Collection: ["sync_ref", "title", "slug", "description", "cover_url", "show_on_home", "home_position", "updated_at", "items"],
};

export const MIRROR_ORDER = ["User", "Category", "Vendor", "MenuItem", "Collection", "Order", "Review", "Promo", "Favorite"];
export const SUBMIT_ORDER = ["Category", "Vendor", "MenuItem", "Collection"];
export const CATEGORY_A = new Set(["Vendor", "MenuItem", "Category", "Collection"]);

const CHILD_OF = { Collection: { items: "CollectionItem" }, Order: { items: "OrderItem", schedule_events: "OrderScheduleEvent" }, Review: { photos: "ReviewPhoto" } };

/** Throws PAYLOAD_FIELD_NOT_ALLOWED unless `record` holds exactly the allowed fields. */
export function checkRecord(entity, record, fields) {
  if (!record || typeof record !== "object" || Array.isArray(record)) throw new PolicyError("PAYLOAD_INVALID", `${entity}: a record is not an object.`);
  const allowed = new Set(fields[entity]);
  for (const key of Object.keys(record)) {
    if (DENIED_KEYS.has(key)) throw new PolicyError("PAYLOAD_FIELD_NOT_ALLOWED", `${entity}: field "${key}" is never synchronized.`);
    if (!allowed.has(key)) throw new PolicyError("PAYLOAD_FIELD_NOT_ALLOWED", `${entity}: field "${key}" is not in the synchronization allowlist.`);
  }
  for (const key of allowed) if (!(key in record)) throw new PolicyError("PAYLOAD_INVALID", `${entity}: field "${key}" is missing.`);
  const children = CHILD_OF[entity];
  if (children) {
    for (const [field, childEntity] of Object.entries(children)) {
      if (!(field in record)) continue;
      if (!Array.isArray(record[field])) throw new PolicyError("PAYLOAD_INVALID", `${entity}.${field} must be a list.`);
      for (const child of record[field]) checkRecord(childEntity, child, { [childEntity]: MIRROR_FIELDS[childEntity] });
    }
  }
}

/** Validates a whole mirror payload before any write (fail closed). */
export function checkMirrorPayload(payload) {
  if (!payload || typeof payload !== "object") throw new PolicyError("PAYLOAD_INVALID", "The payload is not an object.");
  const allowedTop = new Set(["snapshot_at", "cursors", "entities", "deletions", "since"]);
  for (const k of Object.keys(payload)) if (!allowedTop.has(k)) throw new PolicyError("PAYLOAD_FIELD_NOT_ALLOWED", `Unexpected top-level field "${k}".`);
  for (const [entity, rows] of Object.entries(payload.entities || {})) {
    if (!MIRROR_FIELDS[entity] || ["CollectionItem", "OrderItem", "OrderScheduleEvent", "ReviewPhoto"].includes(entity)) throw new PolicyError("PAYLOAD_FIELD_NOT_ALLOWED", `Entity "${entity}" is never synchronized.`);
    if (!Array.isArray(rows)) throw new PolicyError("PAYLOAD_INVALID", `${entity} must be a list.`);
    for (const r of rows) checkRecord(entity, r, MIRROR_FIELDS);
    if (entity === "User") for (const r of rows) if (!["CUSTOMER", "VENDOR"].includes(r.role)) throw new PolicyError("PAYLOAD_FIELD_NOT_ALLOWED", "Only customer and vendor accounts may be synchronized.");
  }
  for (const d of payload.deletions || []) {
    if (!MIRROR_FIELDS[d?.entity_type]) throw new PolicyError("PAYLOAD_INVALID", "A deletion names an entity that is not synchronized.");
  }
}

// ── Production-side projections (positive selects) ──
export const SELECT = {
  User: { id: true, user_ref: true, name: true, role: true, email: true, created_at: true, suspended_at: true, updated_at: true },
  Category: { id: true, sync_ref: true, name: true, slug: true, description: true, is_active: true, sort_order: true, created_at: true, updated_at: true },
  Vendor: { id: true, sync_ref: true, user: { select: { user_ref: true } }, user_id: true, shop_name: true, description: true, cuisine: true, location: true, phone: true, is_open: true, image_url: true, cover_url: true, opens_at: true, closes_at: true, prep_minutes: true, slot_capacity: true, fixed_hours: true, pickup_slots: true, pickup_arranged: true, delivery_arranged: true, lead_days: true, rating_avg: true, rating_count: true, created_at: true, approval_status: true, approval_basis: true, submitted_at: true, reviewed_at: true, identity_verified_at: true, ownership_verified_at: true, suspended_at: true, suspended_reason: true, updated_at: true },
  MenuItem: { id: true, sync_ref: true, vendor: { select: { sync_ref: true } }, name: true, description: true, price: true, category: true, image_url: true, is_available: true, is_archived: true, kind: true, removed_at: true, removed_reason: true, created_at: true, updated_at: true },
  Collection: { id: true, sync_ref: true, title: true, slug: true, description: true, cover_url: true, status: true, show_on_home: true, home_position: true, published_at: true, archived_at: true, created_at: true, updated_at: true, items: { select: { position: true, added_at: true, menu_item: { select: { sync_ref: true, vendor_id: true } } }, orderBy: { position: "asc" } } },
  Order: { id: true, code: true, customer_id: true, customer: { select: { user_ref: true } }, vendor: { select: { sync_ref: true } }, status: true, pickup_time: true, subtotal: true, discount: true, total_amount: true, promo_code: true, payment_method: true, payment_status: true, note: true, cancel_reason: true, cancelled_by: true, accepted_at: true, ready_at: true, completed_at: true, fulfilment: true, schedule_status: true, requested_for: true, proposal_for: true, proposal_by: true, appointment_for: true, production_from: true, production_to: true, ready_by: true, schedule_note: true, schedule_version: true, created_at: true, updated_at: true, items: { select: { quantity: true, unit_price: true, subtotal: true, menu_item: { select: { sync_ref: true } } }, orderBy: { id: "asc" } }, schedule_events: { select: { kind: true, status_after: true, for_at: true, production_from: true, production_to: true, ready_by: true, reason: true, actor_role: true, actor_label: true, environment: true, notice_status: true, created_at: true }, orderBy: { id: "asc" } } },
  Review: { id: true, order: { select: { id: true } }, user_id: true, user: { select: { user_ref: true } }, vendor: { select: { sync_ref: true } }, rating: true, comment: true, vendor_reply: true, replied_at: true, hidden_at: true, hidden_reason: true, created_at: true, updated_at: true, photos: { select: { url: true }, orderBy: { id: "asc" } } },
  Promo: { id: true, vendor: { select: { sync_ref: true } }, code: true, percent_off: true, min_order: true, max_uses: true, used_count: true, expires_at: true, is_active: true, created_at: true, updated_at: true },
  Favorite: { user_id: true, user: { select: { user_ref: true, role: true } }, vendor: { select: { sync_ref: true } }, created_at: true },
};

const t = isoOrNull;
/** Production row -> mirror record (exactly MIRROR_FIELDS). */
export const TO_MIRROR = {
  User: (r) => ({ user_ref: r.user_ref, name: r.name, role: r.role, email: r.email, created_at: t(r.created_at), suspended_at: t(r.suspended_at), updated_at: t(r.updated_at) }),
  Category: (r) => ({ sync_ref: r.sync_ref, name: r.name, slug: r.slug, description: r.description, is_active: r.is_active, sort_order: r.sort_order, created_at: t(r.created_at), updated_at: t(r.updated_at) }),
  Vendor: (r) => ({ production_id: r.id, sync_ref: r.sync_ref, owner_user_ref: r.user.user_ref, shop_name: r.shop_name, description: r.description, cuisine: r.cuisine, location: r.location, phone: r.phone, is_open: r.is_open, image_url: r.image_url, cover_url: r.cover_url, opens_at: r.opens_at, closes_at: r.closes_at, prep_minutes: r.prep_minutes, slot_capacity: r.slot_capacity, fixed_hours: r.fixed_hours, pickup_slots: r.pickup_slots, pickup_arranged: r.pickup_arranged, delivery_arranged: r.delivery_arranged, lead_days: r.lead_days, rating_avg: r.rating_avg, rating_count: r.rating_count, created_at: t(r.created_at), approval_status: r.approval_status, approval_basis: r.approval_basis, submitted_at: t(r.submitted_at), reviewed_at: t(r.reviewed_at), identity_verified_at: t(r.identity_verified_at), ownership_verified_at: t(r.ownership_verified_at), suspended_at: t(r.suspended_at), suspended_reason: r.suspended_reason, updated_at: t(r.updated_at) }),
  MenuItem: (r) => ({ production_id: r.id, sync_ref: r.sync_ref, vendor_sync_ref: r.vendor.sync_ref, name: r.name, description: r.description, price: r.price, category: r.category, image_url: r.image_url, is_available: r.is_available, is_archived: r.is_archived, kind: r.kind, removed_at: t(r.removed_at), removed_reason: r.removed_reason, created_at: t(r.created_at), updated_at: t(r.updated_at) }),
  Collection: (r, inScopeItem = () => true) => ({ sync_ref: r.sync_ref, title: r.title, slug: r.slug, description: r.description, cover_url: r.cover_url, status: r.status, show_on_home: r.show_on_home, home_position: r.home_position, published_at: t(r.published_at), archived_at: t(r.archived_at), created_at: t(r.created_at), updated_at: t(r.updated_at), items: r.items.filter((i) => inScopeItem(i.menu_item)).map((i) => ({ menu_item_sync_ref: i.menu_item.sync_ref, position: i.position, added_at: t(i.added_at) })) }),
  Order: (r) => ({ production_id: r.id, code: r.code, customer_user_ref: r.customer.user_ref, vendor_sync_ref: r.vendor.sync_ref, status: r.status, pickup_time: t(r.pickup_time), subtotal: r.subtotal, discount: r.discount, total_amount: r.total_amount, promo_code: r.promo_code, payment_method: r.payment_method, payment_status: r.payment_status, note: r.note, cancel_reason: r.cancel_reason, cancelled_by: r.cancelled_by, accepted_at: t(r.accepted_at), ready_at: t(r.ready_at), completed_at: t(r.completed_at), fulfilment: r.fulfilment, schedule_status: r.schedule_status, requested_for: t(r.requested_for), proposal_for: t(r.proposal_for), proposal_by: r.proposal_by, appointment_for: t(r.appointment_for), production_from: t(r.production_from), production_to: t(r.production_to), ready_by: t(r.ready_by), schedule_note: r.schedule_note, schedule_version: r.schedule_version, created_at: t(r.created_at), updated_at: t(r.updated_at), items: r.items.map((i) => ({ menu_item_sync_ref: i.menu_item.sync_ref, quantity: i.quantity, unit_price: i.unit_price, subtotal: i.subtotal })), schedule_events: r.schedule_events.map((e) => ({ kind: e.kind, status_after: e.status_after, for_at: t(e.for_at), production_from: t(e.production_from), production_to: t(e.production_to), ready_by: t(e.ready_by), reason: e.reason, actor_role: e.actor_role, actor_label: e.actor_label, environment: e.environment, notice_status: e.notice_status, created_at: t(e.created_at) })) }),
  Review: (r) => ({ production_id: r.id, order_production_id: r.order.id, user_ref: r.user.user_ref, vendor_sync_ref: r.vendor.sync_ref, rating: r.rating, comment: r.comment, vendor_reply: r.vendor_reply, replied_at: t(r.replied_at), hidden_at: t(r.hidden_at), hidden_reason: r.hidden_reason, created_at: t(r.created_at), updated_at: t(r.updated_at), photos: r.photos.map((p) => ({ url: p.url })) }),
  Promo: (r) => ({ production_id: r.id, vendor_sync_ref: r.vendor.sync_ref, code: r.code, percent_off: r.percent_off, min_order: r.min_order, max_uses: r.max_uses, used_count: r.used_count, expires_at: t(r.expires_at), is_active: r.is_active, created_at: t(r.created_at), updated_at: t(r.updated_at) }),
  Favorite: (r) => ({ user_ref: r.user.user_ref, vendor_sync_ref: r.vendor.sync_ref, created_at: t(r.created_at) }),
};

// ── Offline-side submission projections ──
export const SUBMIT_SELECT = {
  Vendor: { id: true, sync_ref: true, is_local_only: true, user: { select: { user_ref: true } }, shop_name: true, description: true, cuisine: true, location: true, phone: true, opens_at: true, closes_at: true, prep_minutes: true, slot_capacity: true, image_url: true, cover_url: true, updated_at: true },
  MenuItem: { id: true, sync_ref: true, is_local_only: true, vendor: { select: { sync_ref: true } }, name: true, description: true, price: true, category: true, kind: true, image_url: true, is_available: true, is_archived: true, removed_at: true, removed_reason: true, updated_at: true },
  Category: { id: true, sync_ref: true, is_local_only: true, name: true, slug: true, description: true, is_active: true, sort_order: true, updated_at: true },
  Collection: { id: true, sync_ref: true, is_local_only: true, title: true, slug: true, description: true, cover_url: true, show_on_home: true, home_position: true, updated_at: true, items: { select: { position: true, menu_item: { select: { sync_ref: true } } }, orderBy: { position: "asc" } } },
};
export const TO_SUBMIT = {
  Vendor: (r) => ({ sync_ref: r.sync_ref, owner_user_ref: r.user.user_ref, shop_name: r.shop_name, description: r.description, cuisine: r.cuisine, location: r.location, phone: r.phone, opens_at: r.opens_at, closes_at: r.closes_at, prep_minutes: r.prep_minutes, slot_capacity: r.slot_capacity, image_url: r.image_url, cover_url: r.cover_url, updated_at: t(r.updated_at) }),
  MenuItem: (r) => ({ sync_ref: r.sync_ref, vendor_sync_ref: r.vendor.sync_ref, name: r.name, description: r.description, price: r.price, category: r.category, kind: r.kind, image_url: r.image_url, is_available: r.is_available, is_archived: r.is_archived, removed_at: t(r.removed_at), removed_reason: r.removed_reason, updated_at: t(r.updated_at) }),
  Category: (r) => ({ sync_ref: r.sync_ref, name: r.name, slug: r.slug, description: r.description, is_active: r.is_active, sort_order: r.sort_order, updated_at: t(r.updated_at) }),
  Collection: (r) => ({ sync_ref: r.sync_ref, title: r.title, slug: r.slug, description: r.description, cover_url: r.cover_url, show_on_home: r.show_on_home, home_position: r.home_position, updated_at: t(r.updated_at), items: r.items.map((i) => ({ menu_item_sync_ref: i.menu_item.sync_ref, position: i.position })) }),
};

/** Submission entries: exactly these fields; payload validated against SUBMIT_FIELDS. */
export function checkSubmitEntry(entry) {
  const allowed = new Set(["outbox_entry_id", "entity_type", "sync_ref", "operation", "captured_at", "entity_updated_at", "base_production_updated_at", "origin", "payload"]);
  for (const k of Object.keys(entry || {})) if (!allowed.has(k)) throw new PolicyError("PAYLOAD_FIELD_NOT_ALLOWED", `Submission entry field "${k}" is not allowed.`);
  if (!CATEGORY_A.has(entry.entity_type)) throw new PolicyError("PAYLOAD_FIELD_NOT_ALLOWED", `Entity "${entry.entity_type}" cannot be submitted.`);
  if (!["INSERT", "UPDATE", "DELETE"].includes(entry.operation)) throw new PolicyError("PAYLOAD_INVALID", "Unknown operation.");
  if (!Number.isSafeInteger(entry.outbox_entry_id)) throw new PolicyError("PAYLOAD_INVALID", "outbox_entry_id is required.");
  if (entry.operation === "DELETE") { if (entry.payload !== null) throw new PolicyError("PAYLOAD_INVALID", "A DELETE carries no payload."); return; }
  const fields = SUBMIT_FIELDS[entry.entity_type];
  const p = entry.payload;
  if (!p || typeof p !== "object") throw new PolicyError("PAYLOAD_INVALID", "Missing payload.");
  for (const k of Object.keys(p)) {
    if (DENIED_KEYS.has(k) || !fields.includes(k)) throw new PolicyError("PAYLOAD_FIELD_NOT_ALLOWED", `${entry.entity_type}: field "${k}" is not allowed in a submission.`);
  }
  for (const k of fields) if (!(k in p)) throw new PolicyError("PAYLOAD_INVALID", `${entry.entity_type}: field "${k}" is missing.`);
  if (p.sync_ref !== entry.sync_ref) throw new PolicyError("PAYLOAD_INVALID", "sync_ref mismatch.");
}
