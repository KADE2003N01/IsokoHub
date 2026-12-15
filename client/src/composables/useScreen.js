// Screen size in the SAME terms as the Tailwind classes used everywhere (Tailwind's default
// breakpoints, which this project keeps): phone < sm (640px), tablet sm–lg, desktop ≥ lg
// (1024px). No new breakpoints. `touch` = the main pointer is a finger (pointer: coarse).
// One shared set of listeners for the whole app.
import { reactive } from "vue";

const SM = "(min-width: 640px)";
const LG = "(min-width: 1024px)";
const COARSE = "(pointer: coarse)";

let screen = null;
export function useScreen() {
  if (screen) return screen;
  const mq = (q) => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(q) : null);
  const sm = mq(SM), lg = mq(LG), coarse = mq(COARSE);
  screen = reactive({ phone: false, tablet: false, desktop: true, touch: false });
  const update = () => {
    screen.desktop = !!lg?.matches;
    screen.tablet = !!sm?.matches && !lg?.matches;
    screen.phone = !!sm && !sm.matches;
    screen.touch = !!coarse?.matches;
  };
  update();
  for (const m of [sm, lg, coarse]) m?.addEventListener?.("change", update);
  return screen;
}
