<script setup>
// Businesses I work for as staff, and accepting a team invitation (/business/invitation?token=…).
// The invitation is tied to the email it was sent to: sign in with that account to accept it.
import { ref, onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import api, { errMsg } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { useShopStore } from "../../stores/shop.js";
import { useToast } from "../../composables/useToast.js";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const shop = useShopStore();
const toast = useToast();
const list = ref(null);
const error = ref("");
// Keep the token out of the address bar and browser history once read.
const token = ref(route.query.token ? String(route.query.token) : "");
if (token.value) history.replaceState(history.state, "", route.path);
const accepting = ref(false);

async function load() {
  if (!auth.isAuthenticated) return;
  try {
    list.value = (await api.get("/business/mine")).data.businesses;
  } catch (e) {
    error.value = errMsg(e);
  }
}
onMounted(load);

async function accept() {
  accepting.value = true;
  try {
    const { data } = await api.post("/business/invitations/accept", { token: token.value });
    token.value = "";
    toast.success(data.message);
    await load();
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    accepting.value = false;
  }
}
function open(b) {
  shop.actAs(b.businessId);
  router.push({ name: "vendor-home" });
}
function leaveWorkspace() {
  shop.actAs("");
}
const STATUS = { INVITED: "Invited", ACTIVE: "Active", SUSPENDED: "Suspended by the owner", REMOVED: "Removed" };
</script>

<template>
  <div class="mx-auto max-w-3xl px-4 py-10 sm:px-6">
    <p class="eyebrow">Business staff</p>
    <h1 class="display mt-1 text-3xl font-semibold">My businesses</h1>
    <p class="mt-1 text-sm text-ink-2">Shops whose owners added you to their team. You can only do what each owner allowed.</p>
    <p v-if="route.query.notice === 'left'" class="mt-4 rounded-lg bg-paper-2 px-4 py-3 text-sm">You no longer have access to that business.</p>
    <p v-if="error" class="mt-4 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>

    <section v-if="token" class="card mt-6 p-5">
      <h2 class="text-lg font-semibold">Team invitation</h2>
      <template v-if="auth.isAuthenticated">
        <p class="mt-1 text-sm text-ink-2">Accept to join the business's team as <strong>{{ auth.user.email }}</strong>. The invitation only works for the email address it was sent to.</p>
        <button class="btn btn-primary mt-4" :disabled="accepting" @click="accept">{{ accepting ? "Joining…" : "Accept invitation" }}</button>
      </template>
      <template v-else>
        <p class="mt-1 text-sm text-ink-2">Log in (or create an account) with the email address the invitation was sent to, then open the link again.</p>
        <div class="mt-4 flex gap-2">
          <RouterLink class="btn btn-primary" :to="{ name: 'login', query: { redirect: `/business/invitation?token=${encodeURIComponent(token)}` } }">Log in</RouterLink>
          <RouterLink class="btn btn-outline" to="/register">Create an account</RouterLink>
        </div>
      </template>
    </section>

    <ul v-if="auth.isAuthenticated" class="mt-6 space-y-3">
      <li v-if="list && !list.length" class="rounded-xl border border-dashed border-line-3 p-5 text-sm text-muted">You're not on any business team yet.</li>
      <li v-for="b in list || []" :key="b.memberId" class="card flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <p class="font-semibold">{{ b.shopName }}</p>
          <p class="text-xs text-muted">{{ b.title || "Team member" }} · {{ STATUS[b.status] || b.status }}</p>
        </div>
        <div class="flex gap-2">
          <button v-if="b.status === 'ACTIVE'" class="btn btn-primary btn-sm" @click="open(b)">Open workspace</button>
          <button v-if="shop.businessId === String(b.businessId)" class="btn btn-ghost btn-sm" @click="leaveWorkspace">Stop acting</button>
        </div>
      </li>
    </ul>
  </div>
</template>
