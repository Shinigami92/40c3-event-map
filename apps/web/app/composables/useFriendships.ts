import { fingerprint, formatFingerprint, safetyNumber } from '@event-map/crypto';
import type { FriendPermissions } from '@event-map/protocol';
import {
  FriendsClient,
  IndexedDbPinStore,
  InvitationFlow,
  decodeBundle,
  pinnedIdentity,
  reconcile,
  type FriendEntry,
} from '@event-map/identity';

/*
 * Friends connected through invitations (SPEC.md §10): the server's list checked against
 * the keys pinned on this device. No positions are exchanged with them yet: that needs the
 * end-to-end encryption, which waits for the review of docs/CRYPTOGRAPHY.md.
 */

function setup() {
  const identity = useIdentity();
  const client = new FriendsClient({ baseUrl: API_BASE });
  const pins = new IndexedDbPinStore();
  const entries = ref<FriendEntry[]>([]);
  const loaded = ref(false);

  async function refresh() {
    if (identity.state.value !== 'signed-in') {
      entries.value = reconcile([], await pins.all(), Date.now());
      return;
    }
    let result = await client.friends();
    if (!result.ok && result.error === 'signed-out') {
      await identity.retry();
      result = await client.friends();
    }
    // Offline: show the pinned friends as they are rather than as ended.
    if (!result.ok) return;
    entries.value = reconcile(result.value, await pins.all(), Date.now());
    loaded.value = true;
  }

  watch(identity.state, (state) => {
    if (state === 'signed-in' || state === 'none') void refresh();
  });

  function newFlow(): InvitationFlow | null {
    const me = identity.me.value;
    if (!me) return null;
    return new InvitationFlow({ client, pins, me, origin: window.location.origin });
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
    };
  }

  /** The users compared the safety number in person. */
  async function markVerified(entry: FriendEntry) {
    if (!entry.pin || entry.status === 'key-changed') return;
    await pins.save({ ...entry.pin, verified: true });
    await client.verify(entry.identityId);
    await refresh();
  }

  /** Saves one friend's permissions; revoking takes effect on the server at once. */
  async function setPermissions(entry: FriendEntry, permissions: FriendPermissions) {
    const result = await client.setPermissions(entry.identityId, permissions);
    await refresh();
    return result.ok;
  }

  async function remove(entry: FriendEntry) {
    if (entry.server) await client.remove(entry.identityId);
    await pins.remove(entry.identityId);
    await refresh();
  }

  /** Ends every friendship on the server (before the identity is deleted). */
  async function removeAll() {
    for (const entry of entries.value) {
      if (entry.server) await client.remove(entry.identityId);
    }
    await pins.clear();
    entries.value = [];
  }

  void refresh();
  return {
    client,
    entries,
    loaded,
    refresh,
    newFlow,
    details,
    markVerified,
    setPermissions,
    remove,
    removeAll,
  };
}

let shared: ReturnType<typeof setup> | null = null;

export function useFriendships() {
  shared ??= setup();
  return shared;
}
