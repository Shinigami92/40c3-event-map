import {
  checkSafetyCode,
  fingerprint,
  formatFingerprint,
  safetyCode,
  safetyNumber,
  type SafetyCodeCheck,
} from '@event-map/crypto';
import type { FriendInfo, FriendPermissions } from '@event-map/protocol';
import {
  FriendsClient,
  IndexedDbPinStore,
  InvitationFlow,
  RevocationWatch,
  decodeBundle,
  forgottenRevokedPin,
  pinnedIdentity,
  reconcile,
  revokedPin,
  serialQueue,
  syncPermissions,
  type FriendDisplay,
  type FriendEntry,
  type PinnedFriend,
} from '@event-map/identity';

/*
 * Friends connected through invitations (SPEC.md §10): the server's list checked against
 * the keys pinned on this device. Positions are exchanged with those verified on both
 * sides, end to end encrypted (`useLocationFeed`).
 *
 * The sharing settings per friend are kept with the pinned keys and decided here; the
 * server's copy is only made to match (docs/CRYPTOGRAPHY.md, "Sharing settings live on the
 * sender's device").
 */

function setup() {
  const identity = useIdentity();
  const client = new FriendsClient({ baseUrl: API_BASE });
  const pins = new IndexedDbPinStore();
  const entries = ref<FriendEntry[]>([]);
  const loaded = ref(false);
  /** Names of friends whose settings the server had changed; restored from this device. */
  const changedByServer = ref<string[]>([]);

  // One at a time, so that a sync never writes back settings older than a change just made.
  // The invitation flow writes pins too, and goes through the same queue.
  const serial = serialQueue();

  /** The server's friend list from the last successful load. */
  let last: FriendInfo[] | null = null;

  /*
   * A friend the server no longer lists may have revoked their identity (docs/CRYPTOGRAPHY.md,
   * "Revoking an identity"). The server is asked, and believed only with the friend's own
   * signature, checked against the pinned keys. The mark is permanent.
   */
  const revocations = new RevocationWatch({
    ask: (identityIds) => client.revocations(identityIds),
    mark: markRevoked,
  });

  /** `pin`: as it was when the revocation was checked against its keys. */
  function markRevoked(pin: PinnedFriend) {
    return serial(async () => {
      const current = (await pins.all()).find((p) => p.identityId === pin.identityId);
      if (
        !current ||
        current.signingKey !== pin.signingKey ||
        current.encryptionKey !== pin.encryptionKey
      ) {
        return;
      }
      await pins.save(revokedPin(current));
      if (last) entries.value = reconcile(last, await pins.all(), Date.now());
    });
  }

  async function load() {
    const state = identity.state.value;
    if (state !== 'signed-in') {
      // Signing in, or no network yet (a phone just unlocked): the friendships have not ended.
      // As ended, friends would lose their last known positions, and the server cannot bring
      // back one that this run of the app already accepted (`ReplayGuard`).
      const known = state === 'loading' || state === 'offline' ? last : null;
      entries.value = reconcile(known ?? [], await pins.all(), Date.now());
      return;
    }
    let result = await client.friends();
    if (!result.ok && result.error === 'signed-out') {
      if ((await identity.recover()) === 'signed-in') result = await client.friends();
    }
    // Offline: show the pinned friends as they are rather than as ended, with this device's
    // settings as they are now.
    if (!result.ok) {
      if (last) entries.value = reconcile(last, await pins.all(), Date.now());
      return;
    }
    last = result.value;
    const fresh = reconcile(result.value, await pins.all(), Date.now());
    const sync = await syncPermissions(fresh, pins, client);
    const names = new Map(fresh.map((e) => [e.identityId, e.name]));
    const changed = sync.changedByServer.map((id) => names.get(id) ?? id);
    if (changed.length)
      changedByServer.value = [...new Set([...changedByServer.value, ...changed])];
    entries.value = reconcile(result.value, await pins.all(), Date.now());
    loaded.value = true;
    // Not awaited: it writes pins through this queue, after this load.
    void revocations.check(entries.value);
  }

  const refresh = () => serial(load);
  window.addEventListener('online', () => void refresh());

  watch(identity.state, (state) => {
    if (state === 'signed-in' || state === 'none') void refresh();
  });

  function newFlow(): InvitationFlow | null {
    const me = identity.me.value;
    if (!me) return null;
    return new InvitationFlow({ client, pins, me, origin: window.location.origin, serial });
  }

  /** The friend's public identity: the pinned one, or the server's for unknown friends. */
  function identityOf(entry: FriendEntry) {
    if (entry.pin) return pinnedIdentity(entry.pin);
    return entry.server ? decodeBundle(entry.server.identity) : null;
  }

  async function details(entry: FriendEntry) {
    const me = identity.me.value;
    const friend = identityOf(entry);
    if (!me || !friend) return null;
    const theirs = await fingerprint(friend);
    return {
      fingerprint: formatFingerprint(theirs),
      safetyNumber: await safetyNumber(me.fingerprint, theirs),
      /** What this device shows the friend to scan: plain text for a QR code, no link. */
      safetyCode: await safetyCode(me.fingerprint, theirs),
    };
  }

  /**
   * The user scanned the safety code on the friend's phone. A match says that both devices
   * hold each other's keys, and verifies the friend as comparing the whole number does.
   * Only a scan gets here: nothing the app opens or receives is taken for one.
   */
  function scanSafetyCode(entry: FriendEntry, text: string): Promise<SafetyCodeCheck> {
    return serial(async () => {
      const me = identity.me.value;
      if (!me || entry.status !== 'unverified') return 'invalid';
      // The pin as it is stored now: the keys that are compared are the keys that get verified.
      const pin = (await pins.all()).find((p) => p.identityId === entry.identityId);
      if (!pin || pin.revoked) return 'invalid';
      const pinned = await fingerprint(pinnedIdentity(pin));
      const result = await checkSafetyCode(text, me.fingerprint, pinned);
      if (result !== 'match') return result;
      await pins.save({ ...pin, verified: true });
      await client.verify(entry.identityId);
      await load();
      return result;
    });
  }

  /** The users compared the safety number in person. */
  function markVerified(entry: FriendEntry) {
    return serial(async () => {
      if (entry.status === 'key-changed') return;
      const pin = (await pins.all()).find((p) => p.identityId === entry.identityId);
      if (!pin) return;
      await pins.save({ ...pin, verified: true });
      await client.verify(entry.identityId);
      await load();
    });
  }

  /**
   * Saves one friend's permissions on this device, then on the server, where revoking takes
   * effect at once. False: saved here only; the server is updated on the next refresh.
   */
  function setPermissions(entry: FriendEntry, permissions: FriendPermissions) {
    return serial(async () => {
      const pin = (await pins.all()).find((p) => p.identityId === entry.identityId);
      if (!pin) return false;
      await pins.save({ ...pin, permissions, permissionsSynced: false });
      // In effect at once, before the server is asked: until then the location feed would
      // go on sealing with the old settings, more precisely than now wanted, and the server
      // cannot enforce precision (review of 2026-12-20, C7).
      if (last) entries.value = reconcile(last, await pins.all(), Date.now());
      const result = await client.setPermissions(entry.identityId, permissions);
      if (result.ok) await pins.save({ ...pin, permissions, permissionsSynced: true });
      await load();
      return result.ok;
    });
  }

  /**
   * Keeps a friend's profile, which this device opened and validated, with their pin. Only
   * for a friend this user verified, and only a newer one than the one kept.
   */
  function saveProfile(identityId: string, profile: FriendDisplay) {
    return serial(async () => {
      const pin = (await pins.all()).find((p) => p.identityId === identityId);
      // Never on a revoked pin: the profile may have been opened just before the mark came
      // (review of 2026-12-20, C9).
      if (!pin?.verified || pin.revoked || profile.version <= (pin.profile?.version ?? 0)) {
        return false;
      }
      await pins.save({ ...pin, profile });
      // Shown at once, without asking the server again.
      if (last) entries.value = reconcile(last, await pins.all(), Date.now());
      return true;
    });
  }

  function remove(entry: FriendEntry) {
    return serial(async () => {
      // The pin as it is stored now, not as the list showed it: a revocation notice may have
      // marked it since (review of 2026-12-20, C9). A revoked friend leaves the list, but the
      // mark stays: an invitation from that identity is refused for good.
      const pin = (await pins.all()).find((p) => p.identityId === entry.identityId);
      if (pin?.revoked) await pins.save(forgottenRevokedPin(pin));
      else await pins.remove(entry.identityId);
      // Nothing more is sealed for the friend from here on, whatever the server answers
      // (review of 2026-12-20, C7).
      if (last) entries.value = reconcile(last, await pins.all(), Date.now());
      if (entry.server) await client.remove(entry.identityId);
      await load();
    });
  }

  /** Forgets the pinned friends on this device (after the identity was deleted). */
  function forgetLocal() {
    return serial(async () => {
      await pins.clear();
      entries.value = [];
      last = null;
      changedByServer.value = [];
    });
  }

  void refresh();
  return {
    client,
    entries,
    loaded,
    changedByServer,
    refresh,
    newFlow,
    details,
    markVerified,
    scanSafetyCode,
    setPermissions,
    saveProfile,
    remove,
    forgetLocal,
  };
}

let shared: ReturnType<typeof setup> | null = null;

export function useFriendships() {
  shared ??= setup();
  return shared;
}
