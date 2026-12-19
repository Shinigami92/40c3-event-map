import {
  cryptoSupported,
  decodeRevocation,
  fingerprint,
  formatFingerprint,
  publicIdentity,
  type RevocationCertificate,
} from '@event-map/crypto';
import {
  AuthClient,
  IdentityManager,
  IndexedDbIdentityStore,
  revocationCode as makeRevocationCode,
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

const RECOVER_INTERVAL_MS = 30_000;

function setup() {
  const state = ref<IdentityState>('loading');
  const identityId = ref<string | null>(null);
  /** Human-readable fingerprint of the own keys, for comparing in person. */
  const fingerprintText = ref<string | null>(null);
  /** The own public identity and fingerprint (for invitations and safety numbers). */
  const me = shallowRef<Me | null>(null);
  /** Why the last attempt to create the identity failed, for the user to see and report. */
  const createError = ref<string | null>(null);
  /** An identity was just created: the user is offered its revocation code to save. */
  const offerRevocationCode = ref(false);
  const auth = new AuthClient({ baseUrl: API_BASE, origin: window.location.origin });
  const manager = new IdentityManager(new IndexedDbIdentityStore(), auth);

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
    createError.value = null;
    try {
      const result = await manager.create(acknowledged);
      // Ask the browser not to evict the keys (granted more readily for installed apps).
      void navigator.storage?.persist?.();
      await describe();
      state.value = result.state;
      offerRevocationCode.value = true;
    } catch (error) {
      // Never fail silently: the form would just come back, which looks like a loop. The
      // message comes from the browser (Web Crypto, IndexedDB) and holds no key material.
      console.error('Creating the identity failed', error);
      createError.value =
        error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      await connect();
    }
  }

  /** When `recover` last signed in again. */
  let recovered = 0;

  /**
   * For a request the server answered with "signed out": signs in again, but at most once in
   * RECOVER_INTERVAL_MS. A session that does not hold (blocked cookies, a server that loses
   * sessions) must not turn every refresh into another sign-in.
   */
  async function recover(): Promise<IdentityState> {
    const now = Date.now();
    if (now - recovered < RECOVER_INTERVAL_MS) return state.value;
    recovered = now;
    await connect();
    return state.value;
  }

  /**
   * The revocation code of this device's identity, for the user to keep elsewhere
   * (docs/CRYPTOGRAPHY.md, "Revoking an identity"). Made here with the signing key; it can
   * be made again at any time.
   */
  async function revocationCode(): Promise<string | null> {
    const keys = await manager.load();
    return keys ? makeRevocationCode(keys) : null;
  }

  /**
   * Revokes the identity a code names, for good. The code may belong to a lost device, so
   * this needs no identity here. If it was this device's, the app finds out at once.
   */
  async function revoke(certificate: RevocationCertificate) {
    const result = await auth.revoke(certificate);
    if (result === 'ok' && certificate.identity.identityId === identityId.value) await connect();
    return result;
  }

  /** Deletes the identity on the server, then on this device. */
  async function deleteEverywhere() {
    const result = await manager.delete();
    if (result === 'deleted') {
      await describe();
      state.value = 'none';
      offerRevocationCode.value = false;
    }
    return result;
  }

  /** Deletes the identity on this device only. */
  async function forget() {
    await manager.forget();
    await describe();
    state.value = 'none';
    offerRevocationCode.value = false;
  }

  void connect();
  return {
    state: computed(() => state.value),
    identityId: computed(() => identityId.value),
    fingerprint: computed(() => fingerprintText.value),
    me: computed(() => me.value),
    /** The keys on this device, for signing and decrypting here. They are never sent. */
    keys: () => manager.load(),
    createError: computed(() => createError.value),
    offerRevocationCode,
    revocationCode,
    /** The valid revocation code in a text the user pasted, or null. */
    readRevocationCode: decodeRevocation,
    revoke,
    retry: connect,
    recover,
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
