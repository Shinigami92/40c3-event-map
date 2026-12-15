import { cryptoSupported, fingerprint, formatFingerprint, publicIdentity } from '@event-map/crypto';
import {
  AuthClient,
  IdentityManager,
  IndexedDbIdentityStore,
  type Me,
  type SessionState,
} from '@event-map/identity';

/*
 * The anonymous identity on this device (SPEC.md §9, docs/CRYPTOGRAPHY.md). The keys live in
 * IndexedDB and never leave the device; the server only learns the identity ID and the public
 * keys. One shared instance for the whole app.
 */

export type IdentityState = 'loading' | 'unsupported' | 'creating' | SessionState;

/** Where the API is served (same origin; the dev server proxies it to the Rust backend). */
export const API_BASE = '/api';

function setup() {
  const state = ref<IdentityState>('loading');
  const identityId = ref<string | null>(null);
  /** Human-readable fingerprint of the own keys, for comparing in person. */
  const fingerprintText = ref<string | null>(null);
  /** The own public identity and fingerprint (for invitations and safety numbers). */
  const me = shallowRef<Me | null>(null);
  const manager = new IdentityManager(
    new IndexedDbIdentityStore(),
    new AuthClient({ baseUrl: API_BASE, origin: window.location.origin }),
  );

  async function describe() {
    const identity = await manager.load();
    identityId.value = identity?.identityId ?? null;
    if (identity) {
      const pub = await publicIdentity(identity);
      me.value = { identity: pub, fingerprint: await fingerprint(pub) };
      fingerprintText.value = formatFingerprint(me.value.fingerprint);
    } else {
      me.value = null;
      fingerprintText.value = null;
    }
  }

  async function connect() {
    if (!(await cryptoSupported())) {
      state.value = 'unsupported';
      return;
    }
    await describe();
    state.value = 'loading';
    state.value = await manager.connect();
  }

  /** Creates the identity; `acknowledged` is the user's no-recovery confirmation. */
  async function create(acknowledged: true) {
    state.value = 'creating';
    try {
      const result = await manager.create(acknowledged);
      // Ask the browser not to evict the keys (granted more readily for installed apps).
      void navigator.storage?.persist?.();
      await describe();
      state.value = result.state;
    } catch {
      await connect();
    }
  }

  /** Deletes the identity on the server, then on this device. */
  async function deleteEverywhere() {
    const result = await manager.delete();
    if (result === 'deleted') {
      await describe();
      state.value = 'none';
    }
    return result;
  }

  /** Deletes the identity on this device only. */
  async function forget() {
    await manager.forget();
    await describe();
    state.value = 'none';
  }

  void connect();
  return {
    state: computed(() => state.value),
    identityId: computed(() => identityId.value),
    fingerprint: computed(() => fingerprintText.value),
    me: computed(() => me.value),
    retry: connect,
    create,
    deleteEverywhere,
    forget,
  };
}

let shared: ReturnType<typeof setup> | null = null;

export function useIdentity() {
  shared ??= setup();
  return shared;
}
