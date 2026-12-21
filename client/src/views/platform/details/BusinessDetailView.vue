<script setup>
// Full-page business record (Owner Control Room / admin workspace): identity, approval and
// verification, owner and staff, listings (with owner-only removal), orders, reviews, support
// cases and audit history. Shows only what GET /platform/businesses/:id returns; sections the
// account isn't allowed to see come back as null and say so. Every action is re-checked by the
// server, needs a reason (audit log) and a fresh two-factor check.
import { ref, computed, watch } from "vue";
import { useRoute } from "vue-router";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { rwf, when, stamp } from "../../../lib/format.js";
import { assetUrl } from "../../../lib/urls.js";
import { sectorByKey } from "../../../lib/marketplace.js";
import Badge from "../../../components/platform/Badge.vue";
import AccountIdentity from "../../../components/platform/AccountIdentity.vue";
import Facts from "../../../components/platform/Facts.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import BulkBar from "../../../components/platform/BulkBar.vue";
import BulkButton from "../../../components/platform/BulkButton.vue";
import SelectBox from "../../../components/platform/SelectBox.vue";
import { runBulk, reportBulk, useSelection } from "../../../lib/bulkActions.js";

const route = useRoute();
const platform = usePlatformStore();
const toast = useToast();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));

const b = ref(null);
const loading = ref(true);
const error = ref("");
const tab = ref("overview");
const audit = ref(null);
const auditError = ref("");

async function load() {
  loading.value = true;
  error.value = "";
  try {
    b.value = (await platformApi.get(`/businesses/${route.params.id}`)).data.business;
    document.title = `${b.value.shopName} · ${b.value.businessCode} · IsokoHub`;
  } catch (e) {
    error.value = platformError(e);
  } finally {
    loading.value = false;
  }
}
watch(() => route.params.id, () => ((audit.value = null), load()), { immediate: true });
watch(tab, async (v) => {
  if (v !== "history" || audit.value || !b.value) return;
  auditError.value = "";
  try {
    audit.value = (await platformApi.get(`/businesses/${b.value.id}/audit`)).data;
  } catch (e) {
    auditError.value = platformError(e);
  }
});

const sector = computed(() => b.value && sectorByKey(b.value.sector));
const tabs = computed(() => [
  { key: "overview", label: "Overview" },
  { key: "listings", label: "Products & services", count: b.value?.listings?.counts.live },
  { key: "orders", label: "Orders", count: b.value?.counts.orders },
  { key: "people", label: "Owner & staff", count: (b.value?.staff.length || 0) + 1 },
  { key: "reviews", label: "Reviews & complaints" },
  { key: "history", label: "History" },
]);

async function act(kind) {
  const v = b.value;
  const specs = {
    approve: {
      title: `Approve ${v.shopName}`, confirmLabel: "Approve", path: "review", extra: { decision: "approve" },
      body: "The business becomes visible in the marketplace and can receive orders.\nOnly tick the checks you actually performed.",
      fields: [{ key: "identityVerified", label: "I verified the owner's identity", type: "checkbox" }, { key: "ownershipVerified", label: "I verified the business ownership", type: "checkbox" }],
    },
    reject: { title: `Reject ${v.shopName}`, confirmLabel: "Reject", danger: true, path: "review", extra: { decision: "reject" }, body: "The vendor sees your reason and can fix the details and resubmit." },
    verify: { title: `Record verification for ${v.shopName}`, confirmLabel: "Record", path: "verify", body: "Record only checks you actually performed.", fields: [{ key: "identity", label: "Identity verified", type: "checkbox" }, { key: "ownership", label: "Ownership verified", type: "checkbox" }] },
    suspend: { title: `Suspend ${v.shopName}`, confirmLabel: "Suspend business", danger: true, path: "suspend", body: "The business disappears from the marketplace and can't receive new orders. Its listings, orders, reviews and history are kept. The vendor can still sign in." },
    reinstate: { title: `Reinstate ${v.shopName}`, confirmLabel: "Reinstate", path: "reinstate", body: "The business becomes visible again (if approved)." },
    accountSuspend: { title: `Suspend ${v.owner.name}'s account`, confirmLabel: "Suspend account", danger: true, path: "account/suspend", body: "The vendor can't sign in; the business is hidden while the owner is suspended." },
    accountReinstate: { title: `Reinstate ${v.owner.name}'s account`, confirmLabel: "Reinstate account", path: "account/reinstate", body: "The vendor can sign in again." },
    sessions: { reason: "optional", title: `End ${v.owner.name}'s sessions`, confirmLabel: "End sessions", path: "sessions/end", body: "Every signed-in device of the business owner is signed out." },
    reset: { title: `Send ${v.owner.name} a password reset`, confirmLabel: "Send reset email", path: "password-reset", body: "A reset code goes to the vendor's own email address. You never see it." },
  };
  const s = specs[kind];
  const res = await runAction({ ...s, request: (vals) => platformApi.post(`/businesses/${v.id}/${s.path}`, { ...vals, ...s.extra }) });
  if (!res) return;
  toast.success(res.message || "Done.");
  audit.value = null;
  await load();
}

// Ticked listings of this business (owner only): remove or restore many at once; each one is
// still sent, checked and audited on its own.
const listingSel = useSelection(() => b.value?.listings?.items || []);
const toRemove = computed(() => listingSel.items.filter((i) => !i.removed_at));
const toRestore = computed(() => listingSel.items.filter((i) => i.removed_at));
async function bulkListings(remove) {
  const items = remove ? toRemove.value : toRestore.value;
  const res = await runBulk({
    items,
    title: remove ? `Remove ${items.length} listings from the marketplace` : `Restore ${items.length} listings`,
    body: remove
      ? "They are hidden from customers and can't be ordered; the business can't switch them back on. Nothing is deleted: past orders keep them and you can restore them later."
      : "They become visible again (where the business keeps them available).",
    danger: remove,
    confirmLabel: remove ? "Remove all" : "Restore all",
    run: (i, vals) => platformApi.post(`/marketplace/listings/${i.id}/${remove ? "remove" : "restore"}`, vals),
  });
  if (!res) return;
  reportBulk(toast, res, remove ? "Removed" : "Restored", (i) => i.name, ["listing", "listings"]);
  listingSel.clear();
  await load();
}

async function moderate(item, remove) {
  const res = await runAction({
    title: remove ? `Remove “${item.name}” from the marketplace` : `Restore “${item.name}”`,
    body: remove
      ? "The listing is hidden from customers and can't be ordered; the business can't switch it back on. Nothing is deleted: past orders keep it and you can restore it later."
      : "The listing becomes visible again (if the business keeps it available).",
    danger: remove,
    confirmLabel: remove ? "Remove listing" : "Restore listing",
    request: (vals) => platformApi.post(`/marketplace/listings/${item.id}/${remove ? "remove" : "restore"}`, vals),
  });
  if (!res) return;
  toast.success(remove ? "Listing removed." : "Listing restored.");
  await load();
}

const kindLabel = (k) => ({ PRODUCT: "Product", SERVICE: "Service" })[k] || "Not stated";
</script>

<template>
  <div>
    <RouterLink :to="`${base}/businesses`" class="inline-flex items-center gap-1 text-sm font-medium text-ink-2 no-underline hover:text-ink">← Businesses &amp; vendors</RouterLink>

    <LoadState :loading="loading" :error="error" :empty="!b" empty-text="Business not found." @retry="load">
      <template v-if="b">
        <!-- Header -->
        <header class="mt-4 overflow-hidden rounded-2xl border border-line bg-card">
          <div class="relative h-32 bg-[#193B50] sm:h-40">
            <img v-if="b.images.cover" :src="assetUrl(b.images.cover)" alt="" class="h-full w-full object-cover opacity-80" />
          </div>
          <div class="flex flex-wrap items-end gap-4 px-5 pb-5 sm:px-6">
            <div class="-mt-10 h-20 w-20 shrink-0 overflow-hidden rounded-xl border-4 border-card bg-paper-2">
              <img v-if="b.images.logo" :src="assetUrl(b.images.logo)" alt="" class="h-full w-full object-cover" />
              <span v-else class="flex h-full w-full items-center justify-center text-2xl font-semibold text-muted">{{ b.shopName.slice(0, 1) }}</span>
            </div>
            <div class="min-w-0 flex-1 pt-3">
              <p class="font-mono text-xs font-semibold text-[#159B83]">{{ b.businessCode }}</p>
              <h1 class="display text-2xl font-semibold sm:text-3xl">{{ b.shopName }}</h1>
              <p class="text-sm text-ink-2">{{ sector?.label || "Other" }}<template v-if="b.cuisine"> · {{ b.cuisine }}</template> · joined {{ stamp(b.createdAt) }}</p>
              <div class="mt-2 flex flex-wrap gap-1.5">
                <Badge :value="b.approvalStatus" />
                <Badge :value="String(b.visible)">{{ b.visible ? "Visible in marketplace" : "Not visible" }}</Badge>
                <Badge v-if="b.businessSuspended" value="SUSPENDED">Business suspended</Badge>
                <Badge v-if="b.owner.accountSuspended" value="SUSPENDED">Owner account suspended</Badge>
                <Badge v-if="b.demo" tone="warn">IsokoHub demo shop</Badge>
                <Badge :tone="b.demo || b.approvalBasis === 'LEGACY' ? 'warn' : 'muted'">{{ b.verification }}</Badge>
              </div>
              <p v-if="b.demo" class="mt-3 max-w-2xl rounded-lg border border-warn bg-warn-soft px-3 py-2 text-sm text-warn" role="note">
                Demonstration data, not a real business. It is left out of genuine marketplace figures, can't be reviewed or verified, and its sign-in details never change.
              </p>
            </div>
          </div>
          <!-- Actions the account's permissions allow (the server checks again) -->
          <div class="flex flex-wrap gap-2 border-t border-line px-5 py-3 sm:px-6">
            <template v-if="platform.can('businesses.review') && b.approvalStatus === 'PENDING'">
              <button class="btn btn-sm bg-[#159B83] text-white hover:bg-[#12866f]" @click="act('approve')">Approve</button>
              <button class="btn btn-sm btn-danger" @click="act('reject')">Reject</button>
            </template>
            <button v-if="!b.demo && platform.can('businesses.review') && b.approvalStatus === 'APPROVED' && (!b.identityVerifiedAt || !b.ownershipVerifiedAt)" class="btn btn-sm btn-outline" @click="act('verify')">Record verification</button>
            <template v-if="platform.can('businesses.suspend')">
              <button v-if="!b.businessSuspended" class="btn btn-sm btn-danger" @click="act('suspend')">Suspend business</button>
              <button v-else class="btn btn-sm btn-outline" @click="act('reinstate')">Reinstate business</button>
              <button v-if="!b.owner.accountSuspended" class="btn btn-sm btn-outline" @click="act('accountSuspend')">Suspend owner account</button>
              <button v-else class="btn btn-sm btn-outline" @click="act('accountReinstate')">Reinstate owner account</button>
            </template>
            <template v-if="platform.can('businesses.sessions')">
              <button class="btn btn-sm btn-outline" @click="act('sessions')">End sessions</button>
              <button v-if="!b.demo" class="btn btn-sm btn-outline" @click="act('reset')">Send password reset</button>
            </template>
            <a v-if="b.visible" :href="`/shops/${b.id}`" target="_blank" rel="noopener" class="btn btn-sm btn-ghost ml-auto">View public page ↗</a>
          </div>
        </header>

        <div class="mt-6"><Tabs v-model="tab" :tabs="tabs" /></div>

        <!-- Overview -->
        <section v-if="tab === 'overview'" class="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <div class="rounded-xl border border-line bg-card p-5">
            <Facts
              :rows="[
                ['Business ID', b.businessCode], ['Category', sector?.label || 'Other'], ['Business type (as entered)', b.cuisine],
                ['Registered', when(b.createdAt)], ['Application submitted', b.submittedAt && when(b.submittedAt)],
                ['Location', b.location], ['Business phone', b.phone], ['Hours', b.hours.fixed === false ? 'No fixed hours (by arrangement)' : `${b.hours.opens} – ${b.hours.closes}`], ['Usual preparation time', `${b.hours.prepMinutes} min`],
                ['Customers receive orders by', b.fulfilment ? [b.fulfilment.pickupSlots && 'Pickup slots', b.fulfilment.pickupArranged && 'Pickup by arrangement', b.fulfilment.deliveryArranged && 'Delivery by arrangement'].filter(Boolean).join(', ') : null],
                ['Usual production time (by arrangement)', b.fulfilment && (b.fulfilment.pickupArranged || b.fulfilment.deliveryArranged) ? (b.fulfilment.leadDays != null ? `${b.fulfilment.leadDays} day${b.fulfilment.leadDays === 1 ? '' : 's'}` : 'Not set') : null],
                ['Reviewed', b.reviewedAt && `${when(b.reviewedAt)}${b.reviewedBy ? ` by ${b.reviewedBy.name}` : ''}`], ['Rejection reason', b.rejectionReason],
                ['Identity verified', b.demo ? 'No (demo shop)' : b.identityVerifiedAt ? when(b.identityVerifiedAt) : 'No'], ['Ownership verified', b.demo ? 'No (demo shop)' : b.ownershipVerifiedAt ? when(b.ownershipVerifiedAt) : 'No'],
                ['Suspension reason', b.suspendedReason], ['Rating', b.rating.count ? `${b.rating.average.toFixed(1)} from ${b.rating.count} reviews` : 'No ratings'],
              ]"
            />
            <div v-if="b.description" class="mt-5 border-t border-line pt-4">
              <p class="text-xs font-semibold uppercase tracking-wide text-muted">Description</p>
              <p class="mt-1 whitespace-pre-line text-sm text-ink-2">{{ b.description }}</p>
            </div>
          </div>
          <div class="space-y-4">
            <div class="rounded-xl border border-line bg-card p-5">
              <p class="text-xs font-semibold uppercase tracking-wide text-muted">Activity</p>
              <dl class="mt-3 grid grid-cols-2 gap-3 text-sm">
                <div><dt class="text-muted">Live listings</dt><dd class="num text-lg font-semibold">{{ b.listings.counts.live }}</dd></div>
                <div><dt class="text-muted">Orders (all time)</dt><dd class="num text-lg font-semibold">{{ b.counts.orders }}</dd></div>
                <div><dt class="text-muted">Visible reviews</dt><dd class="num text-lg font-semibold">{{ b.reviews.visible }}</dd></div>
                <div><dt class="text-muted">Hidden reviews</dt><dd class="num text-lg font-semibold">{{ b.reviews.hidden }}</dd></div>
              </dl>
            </div>
            <div class="rounded-xl border border-line bg-card p-5 text-sm">
              <p class="text-xs font-semibold uppercase tracking-wide text-muted">Owner (authorised representative)</p>
              <AccountIdentity class="mt-2" :name="b.owner.name" :account-id="b.owner.userRef" :email="b.owner.email" :status="b.owner.accountSuspended ? 'SUSPENDED' : 'ACTIVE'" :joined="b.owner.joinedAt">
                <Badge :tone="b.owner.emailVerified ? 'good' : 'warn'">{{ b.owner.emailVerified ? "Email confirmed" : "Email not confirmed" }}</Badge>
              </AccountIdentity>
            </div>
          </div>
        </section>

        <!-- Products & services -->
        <section v-else-if="tab === 'listings'">
          <div class="mb-4 flex flex-wrap gap-2 text-sm">
            <span class="rounded-full bg-paper-2 px-3 py-1">{{ b.listings.counts.live }} live</span>
            <span class="rounded-full bg-paper-2 px-3 py-1">{{ b.listings.counts.available }} available</span>
            <span class="rounded-full bg-paper-2 px-3 py-1">{{ b.listings.counts.products }} products</span>
            <span class="rounded-full bg-paper-2 px-3 py-1">{{ b.listings.counts.services }} services</span>
            <span class="rounded-full bg-paper-2 px-3 py-1">{{ b.listings.counts.archivedByBusiness }} deleted by the business</span>
            <span class="rounded-full bg-paper-2 px-3 py-1">{{ b.listings.counts.removedByIsokoHub }} removed by IsokoHub</span>
          </div>
          <p v-if="!b.listings.items.length" class="rounded-lg border border-dashed border-line-3 px-4 py-10 text-center text-sm text-muted">This business hasn't listed anything.</p>
          <BulkBar v-if="b.listings.items.length" :count="listingSel.count" @clear="listingSel.clear()">
            <BulkButton kind="removeItem" label="Remove from marketplace" :count="toRemove.length" @click="bulkListings(true)" />
            <BulkButton kind="restoreItem" label="Restore" :count="toRestore.length" @click="bulkListings(false)" />
          </BulkBar>
          <div v-if="b.listings.items.length" class="overflow-x-auto rounded-xl border border-line bg-card">
            <table class="w-full min-w-[1000px] text-left text-sm">
              <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
                <tr><th v-if="platform.isOwner" class="dt-sel px-1 py-1"><SelectBox :checked="listingSel.allOnPage" :indeterminate="listingSel.someOnPage" label="Select every listing" @toggle="listingSel.togglePage()" /></th><th class="whitespace-nowrap px-4 py-2.5">Listing</th><th class="whitespace-nowrap px-4 py-2.5">Category</th><th class="whitespace-nowrap px-4 py-2.5">Type</th><th class="whitespace-nowrap px-4 py-2.5">Price</th><th class="whitespace-nowrap px-4 py-2.5">State</th><th class="whitespace-nowrap px-4 py-2.5">Removal reason</th><th class="whitespace-nowrap px-4 py-2.5">Listed</th><th class="whitespace-nowrap px-4 py-2.5">Actions</th></tr>
              </thead>
              <tbody>
                <tr v-for="i in b.listings.items" :key="i.id" class="border-b border-line last:border-0" :class="listingSel.has(i) && 'bg-[#159B83]/5'">
                  <td v-if="platform.isOwner" class="dt-sel px-1 py-1"><SelectBox :checked="listingSel.has(i)" :label="`Select ${i.name}`" @toggle="listingSel.toggle(i)" /></td>
                  <td class="px-4 py-3"><p class="font-medium">{{ i.name }}</p></td>
                  <td class="px-4 py-3 text-ink-2">{{ i.category || "—" }}</td>
                  <td class="px-4 py-3 text-ink-2">{{ kindLabel(i.kind) }}</td>
                  <td class="num px-4 py-3">{{ rwf(i.price) }}</td>
                  <td class="px-4 py-3">
                    <Badge v-if="i.removed_at" value="REMOVED">Removed by IsokoHub</Badge>
                    <Badge v-else :value="i.is_available ? 'ACTIVE' : 'PENDING'">{{ i.is_available ? "Available" : "Unavailable" }}</Badge>
                  </td>
                  <td class="px-4 py-3 text-ink-2"><p class="min-w-[10rem] max-w-[16rem]">{{ i.removed_reason || "—" }}</p></td>
                  <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ stamp(i.created_at) }}</td>
                  <td class="px-4 py-3">
                    <RowActions :label="i.name" :actions="[
                      { kind: 'removeItem', label: 'Remove from marketplace', primary: true, show: platform.isOwner && !i.removed_at, run: () => moderate(i, true) },
                      { kind: 'restoreItem', label: 'Restore listing', primary: true, show: platform.isOwner && !!i.removed_at, run: () => moderate(i, false) },
                    ]" />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="b.listings.items.length >= 50" class="mt-2 text-xs text-muted">Showing the 50 newest listings. Search all listings in Marketplace.</p>
        </section>

        <!-- Orders -->
        <section v-else-if="tab === 'orders'">
          <div class="mb-4 flex flex-wrap gap-2 text-sm">
            <span v-for="(n, s) in b.ordersByStatus" :key="s" class="rounded-full bg-paper-2 px-3 py-1"><Badge :value="s" /> {{ n }}</span>
            <span v-if="!Object.keys(b.ordersByStatus).length" class="text-muted">No orders yet.</span>
          </div>
          <div v-if="b.recentOrders.length" class="overflow-x-auto rounded-xl border border-line bg-card">
            <table class="w-full min-w-[640px] text-left text-sm">
              <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted"><tr><th class="px-4 py-2.5">Order</th><th class="px-4 py-2.5">Customer</th><th class="px-4 py-2.5">Status</th><th class="px-4 py-2.5">Payment</th><th class="px-4 py-2.5">Total</th><th class="px-4 py-2.5">Placed</th></tr></thead>
              <tbody>
                <tr v-for="o in b.recentOrders" :key="o.id" class="border-b border-line last:border-0">
                  <td class="px-4 py-3 font-mono text-xs">{{ o.code }}</td>
                  <td class="px-4 py-3">
                    <RouterLink v-if="o.customer && platform.can('customers.view')" :to="`${base}/customers/${o.customer.id}`" class="link">{{ o.customer.name }}</RouterLink>
                    <span v-else>{{ o.customer?.name || "—" }}</span>
                  </td>
                  <td class="px-4 py-3"><Badge :value="o.status" /></td>
                  <td class="px-4 py-3"><Badge :value="o.payment_status" /></td>
                  <td class="num px-4 py-3">{{ rwf(o.total_amount) }}</td>
                  <td class="px-4 py-3 text-ink-2">{{ when(o.created_at) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="mt-3 text-xs text-muted">The 10 most recent orders. <RouterLink v-if="platform.can('orders.view')" :to="`${base}/orders`" class="link">Open Orders</RouterLink></p>
        </section>

        <!-- People -->
        <section v-else-if="tab === 'people'" class="space-y-5">
          <div class="rounded-xl border border-line bg-card p-5">
            <h2 class="text-sm font-semibold">Authorised representatives</h2>
            <ul class="mt-2 divide-y divide-line text-sm">
              <li v-for="r in b.representatives" :key="r.userId" class="py-2">{{ r.name }} · {{ r.email }} <Badge tone="info">{{ r.role }}</Badge></li>
            </ul>
            <p class="mt-2 text-xs text-muted">The account that created the business owns it. IsokoHub doesn't yet record other legal representatives.</p>
          </div>
          <div class="rounded-xl border border-line bg-card p-5">
            <h2 class="text-sm font-semibold">Staff ({{ b.staff.length }})</h2>
            <p class="text-xs text-muted">Business-only permissions given by the owner. Staff never get Admin Portal access.</p>
            <ul class="mt-2 divide-y divide-line text-sm">
              <li v-for="m in b.staff" :key="m.id" class="py-2"><span class="font-medium">{{ m.name || m.email }}</span> <Badge :value="m.status" /> <span class="text-xs text-muted">{{ m.title }} · {{ m.permissions.join(", ") }}</span></li>
              <li v-if="!b.staff.length" class="py-2 text-muted">No staff.</li>
            </ul>
          </div>
        </section>

        <!-- Reviews & complaints -->
        <section v-else-if="tab === 'reviews'" class="grid gap-6 lg:grid-cols-2">
          <div class="rounded-xl border border-line bg-card p-5">
            <h2 class="text-sm font-semibold">Latest reviews</h2>
            <p v-if="b.recentReviews === null" class="mt-2 text-sm text-muted">Your responsibilities don't include reviews.</p>
            <p v-else-if="!b.recentReviews.length" class="mt-2 text-sm text-muted">No reviews yet.</p>
            <ul v-else class="mt-2 divide-y divide-line text-sm">
              <li v-for="r in b.recentReviews" :key="r.id" class="py-3">
                <p><span class="font-semibold">{{ "★".repeat(r.rating) }}</span> <span class="text-muted">· {{ r.user?.name }} · {{ when(r.created_at) }}</span> <Badge v-if="r.hidden_at" value="REMOVED">Hidden</Badge></p>
                <p v-if="r.comment" class="mt-1 text-ink-2">{{ r.comment }}</p>
                <p v-if="r.hidden_reason" class="mt-1 text-xs text-muted">Hidden: “{{ r.hidden_reason }}”</p>
              </li>
            </ul>
            <RouterLink v-if="b.recentReviews !== null" :to="`${base}/marketplace`" class="link mt-3 inline-block text-xs">Moderate reviews in Marketplace</RouterLink>
          </div>
          <div class="rounded-xl border border-line bg-card p-5">
            <h2 class="text-sm font-semibold">Support cases &amp; complaints</h2>
            <p v-if="b.supportCases === null" class="mt-2 text-sm text-muted">Your responsibilities don't include support cases.</p>
            <p v-else-if="!b.supportCases.length" class="mt-2 text-sm text-muted">No support cases mention this business.</p>
            <ul v-else class="mt-2 divide-y divide-line text-sm">
              <li v-for="c in b.supportCases" :key="c.id" class="flex items-start justify-between gap-3 py-2.5">
                <span class="min-w-0"><span class="font-mono text-xs">{{ c.reference }}</span> · <span class="font-medium">{{ c.subject }}</span><span class="block text-xs text-muted">{{ c.category.replace(/_/g, " ") }} · opened by {{ c.opener_role.toLowerCase() }} · {{ when(c.created_at) }}</span></span>
                <Badge :value="c.status" />
              </li>
            </ul>
          </div>
        </section>

        <!-- History -->
        <section v-else>
          <p v-if="auditError" class="text-sm text-danger">{{ auditError }}</p>
          <p v-else-if="!audit" class="text-sm text-muted">Loading…</p>
          <ul v-else class="space-y-2 text-sm">
            <li v-for="a in audit.items" :key="a.id" class="rounded-lg border border-line bg-card px-3 py-2">
              <p class="font-medium">{{ a.action }}</p>
              <p class="text-xs text-muted">{{ when(a.at) }} · {{ a.actorLabel || a.actorRole }}<template v-if="a.reason"> · “{{ a.reason }}”</template></p>
            </li>
            <li v-if="!audit.items.length" class="text-muted">No recorded history.</li>
          </ul>
        </section>
      </template>
    </LoadState>
  </div>
</template>
