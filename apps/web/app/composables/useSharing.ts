/*
 * The global sharing switch and the retention of the last known position (SPEC.md §11).
 * The switch lives on the server, which enforces it for every friend at once. Retention is
 * the sender's choice, written into each encrypted envelope; it is kept on this device.
 */

export type Retention = 'off' | '1h' | 'event';

const RETENTION_KEY = 'event-map:retention';

function setup() {
  const identity = useIdentity();
  const friendships = useFriendships();
  const active = ref(true);
  const known = ref(false);
  const busy = ref(false);
  const stored = localStorage.getItem(RETENTION_KEY);
  const retention = ref<Retention>(stored === 'off' || stored === 'event' ? stored : '1h');
  watch(retention, (value) => localStorage.setItem(RETENTION_KEY, value));

  async function load() {
    if (identity.state.value !== 'signed-in') return;
    const result = await friendships.client.sharing();
    if (result.ok) {
      active.value = result.value.active;
      known.value = true;
    }
  }
  watch(identity.state, () => void load(), { immediate: true });

  async function setActive(value: boolean) {
    busy.value = true;
    try {
      const result = await friendships.client.setSharing(value);
      if (result.ok) active.value = result.value.active;
      return result.ok;
    } finally {
      busy.value = false;
    }
  }

  /** Friends who could see this user's position (verified, sharing allowed). */
  const audience = computed(() =>
    friendships.entries.value.filter(
      (e) => e.status === 'verified' && e.server?.permissions.shareMyLocation,
    ),
  );

  return { active, known, busy, retention, audience, load, setActive };
}

let shared: ReturnType<typeof setup> | null = null;

export function useSharing() {
  shared ??= setup();
  return shared;
}
