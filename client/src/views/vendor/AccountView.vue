<script setup>
// Vendor dashboard → My account: the signed-in person's own account (business owner or team
// member). Shop details (name, logo, hours, shop phone) stay in Shop settings.
import { computed } from "vue";
import { useAuthStore } from "../../stores/auth.js";
import { useShopStore } from "../../stores/shop.js";
import { stamp } from "../../lib/format.js";
import UserRef from "../../components/ui/UserRef.vue";
import PersonAvatar from "../../components/PersonAvatar.vue";
import AccountSettings from "../../components/account/AccountSettings.vue";
import { Store, Settings, Users, LifeBuoy, ExternalLink } from "lucide-vue-next";

const auth = useAuthStore();
const shop = useShopStore();
const roleLabel = computed(() => (shop.isStaff ? "Team member" : "Owner"));
</script>

<template>
  <div class="max-w-4xl">
    <div class="card flex flex-wrap items-center gap-x-4 gap-y-3 p-5 sm:p-6">
      <PersonAvatar :name="auth.user.name" :src="auth.user.avatar_url || ''" size="lg" />
      <div class="min-w-[12rem] flex-1">
        <p class="truncate text-lg font-semibold">{{ auth.user.name }}</p>
        <p class="truncate text-sm text-ink-2">{{ auth.user.email }}</p>
        <p class="mt-1 text-xs text-muted">
          {{ roleLabel }} of {{ shop.profile?.shop_name || "this business" }} · member since {{ stamp(auth.user.created_at) }}
        </p>
      </div>
      <p v-if="auth.user.user_ref" class="w-full text-sm sm:w-auto"><UserRef :value="auth.user.user_ref" copy /> <span class="block text-xs text-muted">Quote it when you contact support</span></p>
    </div>

    <AccountSettings
      phone-hint="IsokoHub uses it to reach you about your account and your business. Customers never see it: they see the shop phone from Shop settings."
      address-hint="Not shown to customers. Only you and IsokoHub staff who look after your account can see it."
    >
      <template #after-profile>
        <section class="card mt-6 space-y-4 p-6" aria-labelledby="biz-h">
          <div>
            <h2 id="biz-h" class="display text-lg font-semibold">Your business</h2>
            <p class="text-sm text-ink-2">
              You're the <strong>{{ roleLabel.toLowerCase() }}</strong> of <strong>{{ shop.profile?.shop_name || "this business" }}</strong>.
              <template v-if="shop.isStaff">The owner decides which parts of the business you can manage.</template>
              <template v-else>What customers see about your shop is set in Shop settings, not here.</template>
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <RouterLink v-if="shop.can('profile.manage')" to="/vendor/settings" class="btn btn-outline btn-sm"><Settings class="h-4 w-4" aria-hidden="true" /> Shop settings</RouterLink>
            <RouterLink v-if="!shop.isStaff" to="/vendor/team" class="btn btn-outline btn-sm"><Users class="h-4 w-4" aria-hidden="true" /> Team</RouterLink>
            <a v-if="shop.profile && !shop.isStaff" :href="`/shops/${shop.profile.id}?preview=1`" target="_blank" rel="noopener" class="btn btn-outline btn-sm"><ExternalLink class="h-4 w-4" aria-hidden="true" /> View my shop</a>
            <RouterLink v-if="shop.isStaff" :to="{ name: 'my-businesses' }" class="btn btn-outline btn-sm"><Store class="h-4 w-4" aria-hidden="true" /> My businesses</RouterLink>
            <RouterLink to="/vendor/support" class="btn btn-ghost btn-sm"><LifeBuoy class="h-4 w-4" aria-hidden="true" /> Support</RouterLink>
          </div>
        </section>
      </template>
    </AccountSettings>
  </div>
</template>
