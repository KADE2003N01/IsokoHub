<script setup>
defineProps({ tabs: Array, modelValue: String });
const emit = defineEmits(["update:modelValue"]);
</script>

<template>
  <div class="no-scrollbar mb-5 flex gap-1 overflow-x-auto border-b border-line" role="tablist">
    <button
      v-for="t in tabs"
      :key="t.key"
      role="tab"
      :aria-selected="modelValue === t.key"
      class="-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium"
      :class="modelValue === t.key ? 'border-[#159B83] text-ink' : 'border-transparent text-ink-2 hover:text-ink'"
      @click="emit('update:modelValue', t.key)"
    >
      {{ t.label }}<span v-if="t.count != null" class="ml-1.5 rounded-full bg-paper-2 px-1.5 text-xs">{{ t.count }}</span>
    </button>
  </div>
</template>
