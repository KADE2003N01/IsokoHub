import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import router from "./router";
import { useAuthStore } from "./stores/auth.js";
import { loadSiteImages } from "./lib/siteImages.js";
import { loadPageContent, initPreview } from "./lib/pageContent.js";
// Fonts are bundled (no Google Fonts request): works offline and keeps visitors private
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./assets/main.css";

const app = createApp(App);
app.use(createPinia());

const auth = useAuthStore();
auth.loadProviders(); // not awaited: only decides whether the Google button shows
loadSiteImages(); // not awaited: built-in photos show until any replacements arrive
initPreview(); // ?preview=draft: show the editor's unpublished changes in this tab only
loadPageContent(); // not awaited: pages render without blocks until they arrive (or if it fails)
await auth.fetchMe();

app.use(router);
await router.isReady();
if (router.currentRoute.value.query.preview === "draft") {
  const { preview, ...query } = router.currentRoute.value.query; // eslint-disable-line no-unused-vars
  router.replace({ query });
}
app.mount("#app");
