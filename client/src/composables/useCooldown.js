// A countdown for "Resend" buttons, matching the server's one-email-per-minute rule.
import { ref, computed, onBeforeUnmount } from "vue";

export function useCooldown(seconds = 60) {
  const left = ref(0);
  let timer = null;

  function start(from = seconds) {
    left.value = from;
    clearInterval(timer);
    timer = setInterval(() => {
      left.value -= 1;
      if (left.value <= 0) clearInterval(timer);
    }, 1000);
  }

  onBeforeUnmount(() => clearInterval(timer));
  return { left, active: computed(() => left.value > 0), start };
}
