<script setup>
// The Name cell of every Admin Portal people table: photo (or initials) with the presence dot,
// the name, and "Online" / "Last seen …" / "Never seen" under it.
// `status` comes from usePresence().status(id): { online, lastSeenAt } or null (not shown).
import { computed } from "vue";
import PersonAvatar from "../PersonAvatar.vue";
import { lastSeen } from "../../lib/format.js";

const props = defineProps({
  name: { type: String, default: "" },
  avatarUrl: { type: String, default: "" },
  status: { type: Object, default: null },
  /** Re-renders the "Last seen" text as time passes. */
  now: { type: Number, default: 0 },
});

const line = computed(() => {
  if (!props.status) return "";
  if (props.status.online) return "Online";
  return lastSeen(props.status.lastSeenAt, new Date(props.now || Date.now()));
});
const label = computed(() => (line.value ? `${props.name}, ${line.value.toLowerCase()}` : props.name));
</script>

<template>
  <div class="flex min-w-[11rem] items-center gap-2.5" :aria-label="label">
    <PersonAvatar :name="name" :src="avatarUrl || ''" :online="status ? !!status.online : null" />
    <div class="min-w-0">
      <p class="font-medium">{{ name }}</p>
      <p v-if="line" class="whitespace-nowrap text-xs" :class="status.online ? 'font-medium text-[#15803d]' : 'text-muted'">{{ line }}</p>
    </div>
  </div>
</template>
