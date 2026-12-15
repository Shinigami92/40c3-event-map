/*
 * The welcome screen: shown once on the first visit, and again from the ⓘ button. Whether it
 * was seen is a setting, not personal data, so it stays on this device (`localStorage`).
 */
const KEY = 'event-map/welcome-seen';
const VERSION = '1';

const open = ref(false);

export function useWelcome() {
  return {
    open,
    /** Opens the welcome screen if this device has not seen it yet. */
    showOnFirstVisit() {
      try {
        if (window.localStorage.getItem(KEY) !== VERSION) open.value = true;
      } catch {
        // Storage blocked (private mode): showing it every time is better than never.
        open.value = true;
      }
    },
    show() {
      open.value = true;
    },
    hide() {
      open.value = false;
      try {
        window.localStorage.setItem(KEY, VERSION);
      } catch {
        // Nothing to remember it in.
      }
    },
  };
}
