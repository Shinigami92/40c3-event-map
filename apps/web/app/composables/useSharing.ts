import { reconcileSwitch, type DeviceSwitch } from '@event-map/identity';

/*
 * The global sharing switch and the retention of the last known position (SPEC.md §11).
 * Both are decided on this device (docs/CRYPTOGRAPHY.md, "Sharing settings live on the
 * sender's device"). The server keeps a copy of the switch to enforce it for every friend at
 * once; when its copy differs, this device's value is uploaded again. Retention is written
 * into each encrypted envelope.
 */

export type Retention = 'off' | '1h' | 'event';

const RETENTION_KEY = 'event-map:retention';
const SWITCH_KEY = 'event-map:sharing';

function readSwitch(): DeviceSwitch | null {
  try {
    const value = JSON.parse(localStorage.getItem(SWITCH_KEY) ?? 'null') as unknown;
    if (
      value &&
      typeof value === 'object' &&
      'active' in value &&
      typeof value.active === 'boolean' &&
      'synced' in value &&
      typeof value.synced === 'boolean'
    ) {
      return { active: value.active, synced: value.synced };
    }
  } catch {
    // Unreadable: as if never set.
  }
  return null;
}

function setup() {
  const identity = useIdentity();
  const friendships = useFriendships();
  const device = ref<DeviceSwitch | null>(readSwitch());
  /** Until this device's value is known, sharing counts as stopped. */
  const active = computed(() => device.value?.active ?? false);
  const known = computed(() => device.value !== null);
  /** Saved here; the server has not confirmed it yet. */
  const unsynced = computed(() => device.value?.synced === false);
  /** The server had changed the switch; this device's value was restored. */
  const changedByServer = ref(false);
  const busy = ref(false);
  const stored = localStorage.getItem(RETENTION_KEY);
  const retention = ref<Retention>(stored === 'off' || stored === 'event' ? stored : '1h');
  watch(retention, (value) => localStorage.setItem(RETENTION_KEY, value));

  function save(value: DeviceSwitch) {
    device.value = value;
    localStorage.setItem(SWITCH_KEY, JSON.stringify(value));
  }

  async function upload(value: boolean) {
    const result = await friendships.client.setSharing(value);
    // `=== value`: an answer that is not this boolean confirms nothing.
    const confirmed = result.ok && result.value.active === value;
    if (device.value?.active === value) save({ active: value, synced: confirmed });
    return confirmed;
  }

  async function load() {
    if (identity.state.value !== 'signed-in') return;
    const result = await friendships.client.sharing();
    if (!result.ok) return;
    const action = reconcileSwitch(device.value, result.value.active);
    if (!action) return;
    save(action.state);
    if (action.kind === 'upload') {
      if (action.changedByServer) changedByServer.value = true;
      await upload(action.state.active);
    }
  }
  watch(identity.state, () => void load(), { immediate: true });
  window.addEventListener('online', () => void load());

  /** Saved on this device at once. False: the server is told on the next load. */
  async function setActive(value: boolean) {
    busy.value = true;
    try {
      save({ active: value, synced: false });
      return await upload(value);
    } finally {
      busy.value = false;
    }
  }

  /** After the identity was deleted. */
  function forget() {
    localStorage.removeItem(SWITCH_KEY);
    device.value = null;
    changedByServer.value = false;
  }

  /** Friends who could see this user's position (verified, sharing allowed on this device). */
  const audience = computed(() =>
    friendships.entries.value.filter(
      (e) => e.status === 'verified' && e.permissions?.shareMyLocation,
    ),
  );

  return {
    active,
    known,
    unsynced,
    busy,
    changedByServer,
    retention,
    audience,
    load,
    setActive,
    forget,
  };
}

let shared: ReturnType<typeof setup> | null = null;

export function useSharing() {
  shared ??= setup();
  return shared;
}
