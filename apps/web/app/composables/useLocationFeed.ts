import {
  IndexedDbLocationKeyStore,
  IndexedDbReplayStore,
  LocationFeed,
  ProfileSync,
  type FeedFriend,
  type FeedStats,
  type FriendEntry,
} from '@event-map/identity';
import {
  createApproximator,
  createVenueWire,
  type Approximator,
  type FriendProfile,
  type Position,
  type VenueWire,
} from '@event-map/positioning';
import type { VenueModel } from '@event-map/venue-model';
import type { Ref } from 'vue';

/*
 * Positions between verified friends, end to end encrypted (SPEC.md §12, §13;
 * docs/CRYPTOGRAPHY.md). This connects the parts: the identity and its location keys, the
 * friends pinned on this device with their settings, the own position, and the WebSocket
 * session with the server. The server relays ciphertext; who gets what, and what is
 * accepted, is decided here on the device (`LocationFeed`).
 */

/** While sharing, a position is sent this often, whether or not the user moved. */
export const SEND_INTERVAL_MS = 2_000;
/** How often the replay state is written, and the location key checked for its age. */
const HOUSEKEEPING_MS = 2_000;
const KEY_CHECK_MS = 60_000;
/** At most this often the friend list is loaded again because a location key is missing. */
const KEYS_WANTED_MS = 30_000;
/** After a friend's sharing stopped, the friend list is loaded again, this much later. */
const STOPPED_REFRESH_MS = 1_000;
const HOUR_MS = 60 * 60 * 1000;
/** The longest retention the server accepts. */
const MAX_RETENTION_MS = 7 * 24 * HOUR_MS;

/** Counters of the feed, for troubleshooting. No positions, no identities. */
const stats = shallowRef<FeedStats | null>(null);
export const useFeedStats = () => readonly(stats);

/** Friends shown on the map and in the list: those this device pinned and still has. */
const LISTED = new Set<FriendEntry['status']>(['verified', 'awaiting-their-check', 'unverified']);

export function useLocationFeed(options: {
  friends: ReturnType<typeof useFriends>;
  model: Ref<VenueModel | null>;
  /** This device's position, as the user set it or the device estimates it. */
  position: Ref<Position | null>;
  /** When the event ends (ms since epoch), for "until the event ends". */
  eventEnd: () => number | null;
}) {
  const identity = useIdentity();
  const friendships = useFriendships();
  const sharing = useSharing();
  const profile = useProfile();
  const online = useOnline();

  let feed: LocationFeed | null = null;
  /** Display names and avatars, in both directions (docs/CRYPTOGRAPHY.md, "Profile"). */
  let profileSync: ProfileSync | null = null;
  let wire: VenueWire | null = null;
  let approximate: Approximator | null = null;
  /** The identity the feed was built for. */
  let builtFor: string | null = null;
  let attempts = 0;
  let sending = false;
  let keysWantedAt = 0;
  let stoppedTimer: ReturnType<typeof setTimeout> | null = null;

  /** Loads the friend list again shortly, once for several messages in a row. */
  function friendsChanged() {
    stoppedTimer ??= setTimeout(() => {
      stoppedTimer = null;
      void friendships.refresh();
    }, STOPPED_REFRESH_MS);
  }
  let keyCheckedAt = 0;

  const socketUrl = () => `${window.location.origin.replace(/^http/, 'ws')}${API_BASE}/ws`;

  /** What the feed needs to know of each friend pinned here. */
  function feedFriends(): FeedFriend[] {
    return friendships.entries.value.flatMap((entry) =>
      entry.pin && entry.permissions
        ? [
            {
              pin: entry.pin,
              permissions: entry.permissions,
              // Both sides compared the safety number, and the server reports the pinned keys.
              active: entry.status === 'verified',
              certificates: entry.server?.locationKeys ?? [],
            },
          ]
        : [],
    );
  }

  function profiles(): FriendProfile[] {
    return friendships.entries.value.flatMap((entry) =>
      entry.pin && LISTED.has(entry.status)
        ? [
            {
              id: entry.identityId,
              name: entry.name,
              color: friendColor(entry.identityId),
              simulated: false,
              hiddenByMe: entry.permissions?.allowViewingTheirLocation === false,
              unverified: entry.status !== 'verified',
              sharedName: entry.sharedName,
            },
          ]
        : [],
    );
  }

  /**
   * Connects only when there is someone to exchange positions with, and only while the app
   * is on screen: nothing is sent or received in the background.
   */
  function connectIfWanted() {
    if (!feed) return;
    const wanted =
      online.value &&
      document.visibilityState === 'visible' &&
      identity.state.value === 'signed-in' &&
      friendships.entries.value.some((entry) => entry.status === 'verified');
    if (wanted) {
      feed.start();
    } else if (feed.state !== 'offline') {
      void feed.stop();
    }
    if (!wanted) options.friends.setConnection(null);
  }

  async function build() {
    const model = options.model.value;
    const keys = await identity.keys();
    if (!model || !keys || feed) return;
    const venue = createVenueWire(model);
    wire = venue;
    approximate = createApproximator(model);
    builtFor = keys.identityId;
    const built = new LocationFeed({
      identity: keys,
      uploadLocationKey: (certificate) => friendships.client.uploadLocationKey(certificate),
      keyStore: new IndexedDbLocationKeyStore(),
      replayStore: new IndexedDbReplayStore(),
      frame: venue.frame,
      url: async () => {
        // After a failed attempt the sign-in session may be gone: loading the friends signs
        // in again if it is.
        if (attempts++ > 0) await friendships.refresh();
        if (identity.state.value !== 'signed-in') throw new Error('not signed in');
        return socketUrl();
      },
      createSocket: (url) => new WebSocket(url),
      onEvent: (event) => {
        const now = Date.now();
        if (event.kind !== 'position') {
          options.friends.store.apply(event, now);
          // A friend stopped sharing, or the friendship ended (removed, deleted or revoked):
          // the friend list says which.
          if (event.kind === 'stopped') friendsChanged();
          return;
        }
        const position = venue.fromWire(event.payload, event.payload.timestamp);
        if (!position) return;
        options.friends.store.apply(
          {
            kind: 'position',
            friendId: event.friendId,
            position,
            retainUntil: event.retainUntil,
            held: event.held,
          },
          now,
        );
      },
      onState: (state) => {
        if (feed !== built) return;
        options.friends.setConnection(state);
        if (state !== 'connected') return;
        attempts = 0;
        // The server may have lost the key, and friends may have new ones.
        void built.uploadKey(true);
        void friendships.refresh();
      },
      onKeysWanted: () => {
        if (Date.now() - keysWantedAt < KEYS_WANTED_MS) return;
        keysWantedAt = Date.now();
        void friendships.refresh();
      },
      onRejected: (code) => {
        // The server's copy of the sharing switch differs: make it match this device's.
        if (code === 'notSharing') void sharing.load();
      },
      onProfile: (friendId, encrypted) => void profileSync?.accept(friendId, encrypted),
    });
    feed = built;
    profileSync = new ProfileSync({
      seal: (friendId, own) => built.sealProfile(friendId, own),
      open: (friendId, encrypted) => built.openProfile(friendId, encrypted),
      upload: (profiles) => friendships.client.putProfiles(profiles),
      save: (friendId, theirs) => friendships.saveProfile(friendId, theirs),
      own: () => profile.own.value,
      replaceOwn: profile.replace,
    });
    await built.setFriends(feedFriends());
    if (feed !== built) return;
    void built.uploadKey();
    connectIfWanted();
  }

  /** `keep`: the identity is still on this device, so what was accepted is remembered. */
  async function close(keep: boolean) {
    const closing = feed;
    feed = null;
    profileSync = null;
    builtFor = null;
    stats.value = null;
    options.friends.setConnection(null);
    if (!closing) return;
    if (keep) await closing.stop();
    else await closing.discard();
  }

  watch(
    [identity.state, identity.identityId, options.model],
    async ([state, id]) => {
      // Deleted or replaced on this device: nothing of the old identity is written again.
      if (feed && (state === 'none' || id !== builtFor)) await close(false);
      if (state === 'signed-in' && !feed) await build();
      else connectIfWanted();
    },
    { immediate: true },
  );

  watch(
    friendships.entries,
    async () => {
      options.friends.setFriends(profiles());
      await feed?.setFriends(feedFriends());
      connectIfWanted();
      syncProfiles();
    },
    { immediate: true },
  );
  watch(online, connectIfWanted);
  watch(profile.own, syncProfiles);

  /** Opens what friends sent, and sends the own profile to those who do not have it. */
  function syncProfiles() {
    if (identity.state.value !== 'signed-in') return;
    void profileSync?.sync(friendships.entries.value);
  }

  function retainUntil(now: number): number | null {
    switch (sharing.retention.value) {
      case 'off':
        return null;
      case '1h':
        return now + HOUR_MS;
      case 'event': {
        const end = options.eventEnd();
        return end !== null && end > now ? Math.min(end, now + MAX_RETENTION_MS) : null;
      }
    }
  }

  async function send() {
    const position = options.position.value;
    if (!feed || !wire || !approximate || sending || !position) return;
    if (!sharing.active.value || feed.state !== 'connected') return;
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    // Reduced here, before encryption: a friend set to approximate never gets the rest.
    const precise = wire.toWire(position, now);
    const rough = wire.toWire(approximate(position), now);
    if (!precise || !rough) return;
    sending = true;
    try {
      await feed.send({ precise, approximate: rough, retainUntil: retainUntil(now) });
    } finally {
      sending = false;
    }
  }

  function housekeeping() {
    if (!feed) return;
    void feed.flush();
    stats.value = {
      ...feed.stats,
      refused: { ...feed.stats.refused },
      rejected: { ...feed.stats.rejected },
    };
    if (identity.state.value === 'signed-in' && Date.now() - keyCheckedAt >= KEY_CHECK_MS) {
      keyCheckedAt = Date.now();
      // A new key every 12 hours; a failed upload is tried again at the next check.
      void feed.uploadKey();
    }
  }

  const sendTimer = setInterval(() => void send(), SEND_INTERVAL_MS);
  const houseTimer = setInterval(housekeeping, HOUSEKEEPING_MS);
  const flush = () => void feed?.flush();
  // Hidden: the connection closes (which writes the replay state). Shown again: it opens.
  const onVisibility = () => connectIfWanted();
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', onVisibility);
  onBeforeUnmount(() => {
    clearInterval(sendTimer);
    clearInterval(houseTimer);
    window.removeEventListener('pagehide', flush);
    document.removeEventListener('visibilitychange', onVisibility);
    void close(true);
  });
}
