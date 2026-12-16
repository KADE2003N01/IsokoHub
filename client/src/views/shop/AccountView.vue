<script setup>
import { useAuthStore } from "../../stores/auth.js";
import { stamp } from "../../lib/format.js";
import UserRef from "../../components/ui/UserRef.vue";
import AccountSettings from "../../components/account/AccountSettings.vue";

const auth = useAuthStore();
</script>

<template>
  <div class="mx-auto max-w-5xl px-4 py-10 sm:px-6">
    <h1 class="display text-[2.2rem] font-semibold">Account</h1>
    <p class="mt-1 text-sm text-muted"><span class="font-medium text-[#159B83]">{{ auth.user.email }}</span> · member since {{ stamp(auth.user.created_at) }}</p>
    <p v-if="auth.user.user_ref" class="mt-1"><UserRef :value="auth.user.user_ref" copy /> <span class="text-xs text-muted">· quote it when you contact support</span></p>

    <AccountSettings />
  </div>
</template>
