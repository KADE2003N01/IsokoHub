<script setup>
import { ref } from "vue";
import { assetUrl } from "../../lib/urls.js";
import { useShopStore } from "../../stores/shop.js";
import { useAuthStore } from "../../stores/auth.js";
import { useToast } from "../../composables/useToast.js";
import { errMsg } from "../../composables/useApi.js";
import ShopForm from "../../components/vendor/ShopForm.vue";
import FoodImage from "../../components/ui/FoodImage.vue";
import { exampleShopPhoto } from "../../lib/marketplace.js";
import EmailVerifyCard from "../../components/auth/EmailVerifyCard.vue";
import { cropImage } from "../../lib/imageCrop.js";
import ShowcaseManager from "../../components/vendor/ShowcaseManager.vue";
import { UserRound } from "lucide-vue-next";

const shop = useShopStore();
const auth = useAuthStore();
const toast = useToast();

const savingShop = ref(false);
async function saveShop(payload) {
  savingShop.value = true;
  try {
    await shop.update(payload);
    toast.success("Shop details saved");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    savingShop.value = false;
  }
}

// Images
const uploading = ref(null);
async function upload(field, e) {
  const picked = e.target.files?.[0];
  e.target.value = "";
  if (!picked) return;
  // Adjust first, so nothing important is cut off where the image is shown.
  const f = await cropImage(picked, field === "cover"
    // The shapes they are shown in: the cover is the 16:10 picture on shop cards (and is shown
    // whole at the top of the shop); the logo is square. What is framed here is what's saved.
    ? { aspect: 16 / 10, title: "Adjust your cover photo", hint: "Drag to position the photo and zoom in or out. This exact frame is what customers see on your shop card.", saveLabel: "Save cover", allowOriginal: false }
    : { aspect: 1, outWidth: 800, title: "Adjust your logo", saveLabel: "Save logo", allowOriginal: false });
  if (!f) return;
  if (f.size > 4 * 1024 * 1024) return toast.error("Images must be under 4 MB");
  const fd = new FormData();
  fd.append(field, f);
  uploading.value = field;
  try {
    await shop.uploadImages(fd);
    toast.success(field === "cover" ? "Cover photo updated" : "Logo updated");
  } catch (err) {
    toast.error(errMsg(err));
  } finally {
    uploading.value = null;
  }
}
</script>

<template>
  <div class="grid gap-8 lg:grid-cols-[220px_1fr]">
    <nav class="hidden text-sm lg:block">
      <div class="sticky top-8 space-y-1">
        <a href="#photos" class="block rounded-md px-3 py-1.5 text-ink-2 hover:bg-paper-2">Photos</a>
        <a v-if="shop.can('menu.manage')" href="#slideshow" class="block rounded-md px-3 py-1.5 text-ink-2 hover:bg-paper-2">Slideshow</a>
        <a href="#details" class="block rounded-md px-3 py-1.5 text-ink-2 hover:bg-paper-2">Shop details</a>
        <RouterLink to="/vendor/account" class="block rounded-md px-3 py-1.5 text-ink-2 hover:bg-paper-2">My account →</RouterLink>
      </div>
    </nav>

    <div class="space-y-8">
      <EmailVerifyCard />
      <section id="photos" class="card overflow-hidden">
        <div class="relative h-60 overflow-hidden bg-paper-2 sm:h-80 lg:h-96">
          <template v-if="shop.profile?.cover_url">
            <img :src="assetUrl(shop.profile.cover_url)" alt="" aria-hidden="true" class="absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-xl" />
            <img :src="assetUrl(shop.profile.cover_url)" alt="Shop cover" class="relative h-full w-full object-contain" />
          </template>
          <div v-else class="flex h-full items-center justify-center text-sm text-muted">No cover photo yet</div>
          <label class="btn btn-outline btn-sm absolute bottom-3 right-3 cursor-pointer">
            {{ uploading === "cover" ? "Uploading…" : shop.profile?.cover_url ? "Change cover" : "Upload cover" }}
            <input type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" :disabled="!!uploading" @change="upload('cover', $event)" />
          </label>
        </div>
        <div class="flex items-center gap-4 p-4 sm:p-5">
          <FoodImage :src="shop.profile?.image_url" :example="exampleShopPhoto(shop.profile)" compact-tag :alt="shop.profile?.shop_name || 'Shop'" class="h-16 w-16 shrink-0 text-base" rounded="rounded-lg" />
          <div class="min-w-0 flex-1">
            <p class="font-semibold">Logo</p>
            <p class="text-sm text-muted">Shown in front of the slideshow at the top of your shop and next to your name. The cover is the first picture of that slideshow.</p>
          </div>
          <label class="btn btn-outline btn-sm cursor-pointer">
            {{ uploading === "logo" ? "Uploading…" : "Upload" }}
            <input type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" :disabled="!!uploading" @change="upload('logo', $event)" />
          </label>
        </div>
      </section>

      <ShowcaseManager v-if="shop.can('menu.manage')" />

      <section id="details" class="card p-5 sm:p-6">
        <h2 class="display text-xl font-semibold">Shop details</h2>
        <p v-if="shop.profile?.business_code" class="mt-2 text-sm text-ink-2">IsokoHub business ID: <span class="font-mono font-semibold text-ink">{{ shop.profile.business_code }}</span> <span class="text-xs text-muted">· permanent, quote it when you contact support</span></p>
        <p class="mb-5 text-sm text-muted">What customers see on your shop page.</p>
        <ShopForm :initial="shop.profile" :busy="savingShop" submit-label="Save details" @submit="saveShop" />
      </section>

      <section id="account" class="card flex flex-wrap items-center justify-between gap-3 p-5 sm:p-6">
        <div>
          <h2 class="display text-xl font-semibold">Your own account</h2>
          <p class="text-sm text-muted">Your name, photo, phone, sign-in email and password are in My account.</p>
        </div>
        <RouterLink to="/vendor/account" class="btn btn-outline"><UserRound class="h-4 w-4" aria-hidden="true" /> My account</RouterLink>
      </section>
    </div>
  </div>
</template>
