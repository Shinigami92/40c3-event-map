/*
 * The welcome screen: shown once on the first visit, and again from the ⓘ button. Whether it
 * was seen is a setting, not personal data, so it stays on this device (`localStorage`).
 *
 * Installing is not its first page any more: the map comes first, and a hint under the header
 * (closable, `useInstallHint`) leads to the install page here.
 */
const KEY = 'event-map/welcome-seen';
const VERSION = '1';

const open = ref(false);
/** The page it opens on: the cards, or how to install the app. */
const startPage = ref<'welcome' | 'install'>('welcome');

export function useWelcome() {
  return {
    open,
    startPage: computed(() => startPage.value),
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
      startPage.value = 'welcome';
      open.value = true;
    },
    /** Opens it on the page that says how to install the app. */
    showInstall() {
      startPage.value = 'install';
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

/*
 * The hint to install the app, for phones and tablets that run it in a browser tab. Closing it
 * is remembered on the device.
 */
const HINT_KEY = 'event-map/install-hint-hidden';
const hintHidden = ref(false);
let hintRead = false;

export function useInstallHint() {
  const install = useInstall();
  if (!hintRead) {
    hintRead = true;
    try {
      hintHidden.value = window.localStorage.getItem(HINT_KEY) === '1';
    } catch {
      // Storage blocked: the hint shows until closed, each visit.
    }
  }
  return {
    /** A phone or tablet browser that can install the app, or lead to one that can. */
    shown: computed(
      () =>
        !hintHidden.value &&
        (install.guide.value.kind === 'steps' || install.guide.value.kind === 'switch'),
    ),
    hide() {
      hintHidden.value = true;
      try {
        window.localStorage.setItem(HINT_KEY, '1');
      } catch {
        // Nothing to remember it in.
      }
    },
  };
}
