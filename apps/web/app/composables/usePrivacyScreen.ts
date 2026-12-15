/** Whether the privacy explanation (SPEC.md §15, "Privacy transparency") is open. */
const open = ref(false);

export function usePrivacyScreen() {
  return {
    open,
    show: () => {
      open.value = true;
    },
    hide: () => {
      open.value = false;
    },
  };
}
