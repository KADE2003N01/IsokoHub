<script setup>
// Status badge for Admin Portal records. Tone from the value unless given.
import { computed } from "vue";
const props = defineProps({ value: String, tone: String });
const TONES = {
  good: "bg-[#159B83]/12 text-[#0f7a67] ring-1 ring-[#159B83]/30",
  warn: "bg-[#F4A340]/15 text-[#8a5a12] ring-1 ring-[#F4A340]/40",
  bad: "bg-danger-soft text-danger ring-1 ring-danger/20",
  info: "bg-[#193B50]/10 text-[#193B50] ring-1 ring-[#193B50]/20 dark:text-sky-200",
  muted: "bg-paper-2 text-ink-2 ring-1 ring-line",
};
const AUTO = {
  ACTIVE: "good", APPROVED: "good", RESOLVED: "good", PUBLISHED: "good", ACCEPTED: "good", APPOINTED: "good", COMPLETED: "good", PAID: "good", true: "good",
  PENDING: "warn", PENDING_ONBOARDING: "warn", SUBMITTED: "warn", SHORTLISTED: "info", INFO_REQUESTED: "warn", INTERVIEW: "info", ASSESSMENT: "info", OFFERED: "info", ONBOARDING: "info", OPEN: "warn", IN_PROGRESS: "info", DRAFT: "muted", INVITED: "warn", UNVERIFIED: "warn", SCHEDULED: "info",
  SUSPENDED: "bad", REVOKED: "bad", REJECTED: "bad", ESCALATED: "bad", CANCELLED: "bad", DECLINED: "bad", WITHDRAWN: "muted", CLOSED: "muted", REMOVED: "muted", REFUNDED: "muted", false: "muted",
};
const cls = computed(() => TONES[props.tone || AUTO[props.value] || "muted"]);
const label = computed(() => String(props.value ?? "").replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase()));
</script>

<template>
  <span class="inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold" :class="cls"><slot>{{ label }}</slot></span>
</template>
