<script setup>
import { computed } from "vue";
import Logo from "../../components/ui/Logo.vue";
import { siteImage } from "../../lib/siteImages.js";
// The smaller auth pages (verify, forgot, reset) use the log in photo (site image "auth.login",
// replaceable in the Admin Portal). The photo is illustrative only: it is not a listed shop or
// one of its products.
const props = defineProps({ image: { type: String, default: null } });
const shown = computed(() => props.image || siteImage("auth.login"));
</script>

<template>
  <div class="grid min-h-screen lg:grid-cols-[1fr_1.05fr]">
    <div class="flex flex-col px-6 py-6 sm:px-12">
      <RouterLink to="/" class="self-start"><Logo /></RouterLink>
      <div class="flex flex-1 items-center">
        <div class="mx-auto w-full max-w-sm py-10"><slot /></div>
      </div>
      <p class="text-xs text-muted">IsokoHub · Development preview</p>
    </div>
    <div class="relative hidden lg:block">
      <img :src="shown" alt="" class="absolute inset-0 h-full w-full object-cover" />
      <div class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-10 pt-32">
        <p class="display max-w-md text-2xl font-medium leading-snug text-white">Local shops and businesses, all in one marketplace.</p>
        <p class="mt-3 text-sm text-white/75">Browse what they sell, order online and collect from the shop.</p>
        <p class="mt-6 text-[0.7rem] text-white/60">Photo: Unsplash · illustrative, not a listed shop</p>
      </div>
    </div>
  </div>
</template>
