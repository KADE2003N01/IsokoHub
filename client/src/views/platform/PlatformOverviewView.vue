<script setup>
// Stage A overview: only facts the server actually returns about this session and account.
// Platform statistics arrive in Stage B; until then nothing is invented.
import { computed } from "vue";
import { useRoute } from "vue-router";
import { usePlatformStore } from "../../stores/platform.js";
import { visibleSections } from "../../lib/platformNav.js";
import { PERMISSION_LABELS } from "../../lib/platformPermissions.js";
import RecoveryCodesPanel from "../../components/platform/RecoveryCodesPanel.vue";

const platform = usePlatformStore();
const route = useRoute();
const me = computed(() => platform.me);
const fmt = (d) => (d ? new Date(d).toLocaleString() : "—");
const usedRecovery = computed(() => (route.query.recovery != null ? Number(route.query.recovery) : null));
const pending = computed(() => visibleSections(me.value).filter((s) => !s.available));
</script>

<template>
  <div v-if="me">
    <p class="eyebrow">{{ me.isOwner ? "Owner Control Room" : "Admin workspace" }}</p>
    <h1 class="display mt-1 text-3xl font-semibold">Welcome, {{ me.user.name.split(" ")[0] }}</h1>
    <p class="mt-2 max-w-2xl text-ink-2">
      {{ me.isOwner ? "You have full authority over the IsokoHub platform." : "You can use the sections your permissions allow." }}
      Platform figures and management tools are being added stage by stage; nothing here is sample data.
    </p>

    <div v-if="usedRecovery !== null" class="mt-6 rounded-lg border border-[#F4A340]/60 bg-[#F4A340]/10 px-4 py-3 text-sm" role="status">
      You signed in with a recovery code. <strong class="font-semibold">{{ usedRecovery }} {{ usedRecovery === 1 ? "code is" : "codes are" }} left.</strong>
      This sign-in was recorded in the audit log. If your phone is lost, create new recovery codes below once you have your authenticator again.
    </div>
    <div v-else-if="me.recoveryCodesLeft <= 3" class="mt-6 rounded-lg border border-[#F4A340]/60 bg-[#F4A340]/10 px-4 py-3 text-sm" role="status">
      Only {{ me.recoveryCodesLeft }} recovery {{ me.recoveryCodesLeft === 1 ? "code is" : "codes are" }} left. Create new ones below.
    </div>

    <div class="mt-8 grid gap-4 md:grid-cols-3">
      <section class="rounded-xl border border-line bg-card p-5">
        <p class="text-xs font-semibold uppercase tracking-wider text-muted">Your role</p>
        <p class="mt-2 text-lg font-semibold" :class="me.isOwner ? 'text-[#c27716]' : 'text-[#159B83]'">{{ me.isOwner ? "Platform Owner" : "Platform Admin" }}</p>
        <p class="mt-1 text-sm text-ink-2">{{ me.user.email }}</p>
      </section>
      <section class="rounded-xl border border-line bg-card p-5">
        <p class="text-xs font-semibold uppercase tracking-wider text-muted">Two-factor</p>
        <p class="mt-2 text-lg font-semibold text-[#159B83]">On</p>
        <p class="mt-1 text-sm text-ink-2">Since {{ fmt(me.twoFactorEnabledAt) }}</p>
      </section>
      <section class="rounded-xl border border-line bg-card p-5">
        <p class="text-xs font-semibold uppercase tracking-wider text-muted">This session</p>
        <p class="mt-2 text-lg font-semibold">Verified {{ fmt(me.verifiedAt) }}</p>
        <p class="mt-1 text-sm text-ink-2">{{ me.recoveryCodesLeft }} recovery codes left</p>
      </section>
    </div>

    <RecoveryCodesPanel class="mt-6" :left="me.recoveryCodesLeft" :account="me.user.email" />

    <section v-if="!me.isOwner" class="mt-6 rounded-xl border border-line bg-card p-5">
      <h2 class="font-semibold">Your permissions</h2>
      <ul v-if="me.permissions.length" class="mt-3 grid gap-2 sm:grid-cols-2">
        <li v-for="p in me.permissions" :key="p" class="flex gap-2 text-sm"><span class="text-[#159B83]" aria-hidden="true">✓</span>{{ PERMISSION_LABELS[p] || p }}</li>
      </ul>
      <p v-else class="mt-2 text-sm text-ink-2">No permissions have been assigned to you yet. Ask the platform owner.</p>
    </section>

    <section class="mt-6 rounded-xl border border-dashed border-line-3 bg-card p-5">
      <h2 class="font-semibold">Coming in the next stages</h2>
      <p class="mt-1 text-sm text-ink-2">These sections are in your menu but don't show data yet:</p>
      <ul class="mt-3 flex flex-wrap gap-2">
        <li v-for="s in pending" :key="s.key" class="rounded-full border border-line px-3 py-1 text-sm text-ink-2">{{ s.label }}</li>
      </ul>
    </section>
  </div>
</template>
