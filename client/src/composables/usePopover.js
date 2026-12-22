// Pop-up menus and panels (bell, account menu, "Unlocked" panel…) behave the same everywhere:
//   - only one is open at a time: opening one closes any other;
//   - a press anywhere outside it closes it (that same press still reaches what was pressed,
//     so pressing another menu's button closes this one and opens that one in one go);
//   - Esc closes it and puts the focus back on its button;
//   - going to another page closes it.
//
//   const root = ref(null);                 // the element holding the button AND the panel
//   const { open, toggle, close } = usePopover(root);
//   <div ref="root"><button :aria-expanded="open" @click="toggle">…</button><div v-if="open">…</div></div>
import { ref, computed, watch, onMounted, onBeforeUnmount, getCurrentInstance } from "vue";
import { useRoute } from "vue-router";

const current = ref(null); // the one open pop-up, shared by the whole app
let seq = 0;

export function usePopover(rootRef, { onOpen } = {}) {
  const id = ++seq;
  const open = computed({
    get: () => current.value === id,
    set: (v) => {
      if (v) {
        if (current.value !== id) {
          current.value = id;
          onOpen?.();
        }
      } else if (current.value === id) current.value = null;
    },
  });
  const toggle = () => (open.value = !open.value);
  const close = () => (open.value = false);

  function onPointerDown(e) {
    if (open.value && rootRef.value && !rootRef.value.contains(e.target)) close();
  }
  function onKeyDown(e) {
    if (e.key !== "Escape" || !open.value) return;
    close();
    rootRef.value?.querySelector("[aria-expanded], summary")?.focus();
  }
  onMounted(() => {
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
  });
  onBeforeUnmount(() => {
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown);
    close();
  });
  if (getCurrentInstance()) {
    const route = useRoute();
    if (route) watch(() => route.fullPath, close);
  }
  return { open, toggle, close };
}
