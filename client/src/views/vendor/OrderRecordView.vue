<script setup>
// Vendor view of one order's saved record (order documents, Stage 1). Read-only.
import { useRoute } from "vue-router";
import OrderRecord from "../../components/orders/OrderRecord.vue";
const route = useRoute();
</script>

<template>
  <div class="mx-auto max-w-3xl space-y-4">
    <RouterLink to="/vendor/orders" class="text-sm text-muted hover:text-ink">← Orders</RouterLink>
    <OrderRecord :order-id="route.params.id" audience="vendor" />
  </div>
</template>
