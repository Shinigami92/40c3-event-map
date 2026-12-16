import { browserName, detectPlatform, installGuide } from '../../install/platform';

/*
 * Installing to the Home Screen (SPEC.md §17). On iOS a Home Screen app and Safari have
 * separate storage: an identity created in Safari stays in Safari, and Safari may delete the
 * data of sites not used for a while. So iOS users should install before they create an
 * identity.
 */

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function setup() {
  const standalone = ref(false);
  const canPrompt = ref(false);
  let deferred: InstallPromptEvent | null = null;

  const media = window.matchMedia('(display-mode: standalone)');
  const update = () => {
    standalone.value =
      media.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  };
  update();
  media.addEventListener('change', update);

  // Chromium: the browser's own install dialog, offered from a button.
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    canPrompt.value = true;
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    canPrompt.value = false;
  });

  const platform = detectPlatform({
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  });
  const ios = platform.os === 'ios';
  /** The address to install and to open on the phone: the start page, never an invitation. */
  const url = `${window.location.origin}/`;
  const guide = computed(() =>
    installGuide(platform, { standalone: standalone.value, canPrompt: canPrompt.value, url }),
  );

  async function prompt() {
    if (!deferred) return;
    await deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    canPrompt.value = false;
  }

  return {
    standalone: computed(() => standalone.value),
    /** iPhone or iPad in a Safari tab: storage is separate from the Home Screen app. */
    iosBrowser: computed(() => ios && !standalone.value),
    canPrompt: computed(() => canPrompt.value),
    platform,
    browser: browserName[platform.browser],
    url,
    /** How to install in this browser, or where to go instead. */
    guide,
    prompt,
  };
}

let shared: ReturnType<typeof setup> | null = null;

export function useInstall() {
  shared ??= setup();
  return shared;
}
