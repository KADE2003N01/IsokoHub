<script setup>
import { computed, watch } from "vue";
import { useRoute } from "vue-router";
import ShopLayout from "./layouts/ShopLayout.vue";
import SiteFooter from "./components/shop/SiteFooter.vue";
import ToastStack from "./components/ui/ToastStack.vue";
import ConfirmHost from "./components/ui/ConfirmHost.vue";
import ImageCropHost from "./components/ui/ImageCropHost.vue";
import PreviewBar from "./components/site/PreviewBar.vue";
import { useAuthStore } from "./stores/auth.js";
import { start, stop } from "./composables/useRealtime.js";

const auth = useAuthStore();
watch(
  () => (auth.isAuthenticated ? auth.token : null),
  (token) => (token ? start(token) : stop()),
  { immediate: true },
);

const route = useRoute();
const layout = computed(() => (route.matched.length ? route.meta.layout || "shop" : null));
</script>

<template>
  <ShopLayout v-if="layout === 'shop'">
    <RouterView />
  </ShopLayout>
  <template v-else-if="layout">
    <RouterView />
    <!-- Sign-in and sign-up pages keep the public footer until the person is inside their account. -->
    <SiteFooter v-if="route.meta.footer" class="mt-0!" />
  </template>
  <PreviewBar v-if="layout === 'shop'" />
  <ToastStack />
  <ConfirmHost />
  <ImageCropHost />
</template>
