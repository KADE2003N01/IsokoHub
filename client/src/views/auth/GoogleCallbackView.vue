<script setup>
// The API sends the browser here after Google: /auth/google#token=...&redirect=...
// or /auth/google#error=...  The fragment (#...) never reaches any server.
import { ref, onMounted } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "../../stores/auth.js";
import { afterLoginPath } from "../../lib/authRedirect.js";
import AuthShell from "./AuthShell.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";

const auth = useAuthStore();
const router = useRouter();
const error = ref("");

onMounted(async () => {
  const params = new URLSearchParams(window.location.hash.slice(1));
  // Remove the token from the address bar and history straight away.
  history.replaceState(null, "", window.location.pathname);

  if (!params.get("token")) {
    error.value = params.get("error") || "Google sign-in didn't complete. Please try again.";
    return;
  }
  try {
    const user = await auth.acceptGoogleToken(params.get("token"));
    // New vendors start by setting up their shop; the router guard handles that.
    router.replace(afterLoginPath(user, params.get("redirect")));
  } catch (e) {
    auth.logout();
    error.value = e.message;
  }
});
</script>

<template>
  <AuthShell>
    <h1 class="display text-[2.1rem] font-semibold">Signing you in</h1>
    <p v-if="!error" class="mt-6 text-sm text-muted" role="status">Finishing Google sign-in…</p>
    <div v-else class="mt-6 space-y-4">
      <AuthAlert>{{ error }}</AuthAlert>
      <RouterLink :to="{ name: 'login' }" class="btn btn-primary btn-lg w-full">Back to log in</RouterLink>
    </div>
  </AuthShell>
</template>
