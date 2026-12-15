/*
 * Registers the service worker of production builds (SPEC.md §17) and offers a reload when
 * a new version has been installed. Development builds have none.
 */

function setup() {
  const updateReady = ref(false);
  let registration: ServiceWorkerRegistration | null = null;
  let reloading = false;

  async function register() {
    if (!('serviceWorker' in navigator)) return;
    if (import.meta.dev) {
      // A worker left by `pnpm preview:web` on the same port would keep serving that build.
      const stale = await navigator.serviceWorker.getRegistrations();
      if (stale.length) {
        await Promise.all(stale.map((r) => r.unregister()));
        for (const key of await caches.keys()) await caches.delete(key);
        location.reload();
      }
      return;
    }
    try {
      registration = await navigator.serviceWorker.register('/sw.js', {
        scope: '/',
        updateViaCache: 'none',
      });
    } catch {
      return; // For example on an untrusted certificate: the app works without it.
    }
    const watch = (worker: ServiceWorker | null) => {
      worker?.addEventListener('statechange', () => {
        // Installed while another version controls the page: a newer version is waiting.
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          updateReady.value = true;
        }
      });
    };
    if (registration.waiting && navigator.serviceWorker.controller) updateReady.value = true;
    watch(registration.installing);
    registration.addEventListener('updatefound', () => watch(registration!.installing));
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading) window.location.reload();
    });
  }

  /** Looks for a new deployment (on resume; browsers also check on navigation). */
  function checkForUpdate() {
    void registration?.update().catch(() => undefined);
  }

  /** Switches to the waiting version and reloads. */
  function applyUpdate() {
    const waiting = registration?.waiting;
    if (!waiting) return window.location.reload();
    reloading = true;
    waiting.postMessage({ type: 'skip-waiting' });
  }

  void register();
  return { updateReady: computed(() => updateReady.value), checkForUpdate, applyUpdate };
}

let shared: ReturnType<typeof setup> | null = null;

export function useServiceWorker() {
  shared ??= setup();
  return shared;
}
