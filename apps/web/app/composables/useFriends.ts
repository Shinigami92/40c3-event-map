import {
  FriendStore,
  type FeedConnectionState,
  type FriendProfile,
  type FriendView,
} from '@event-map/positioning';

/** How often the friend list and markers refresh (statuses also change with time). */
const REFRESH_MS = 250;

/**
 * Friends and their positions. Events come from two sources via `store.apply`: the
 * end-to-end encrypted feed (`useLocationFeed`) and, in development builds, the simulator.
 * The view refreshes a few times a second.
 */
export function useFriends() {
  const store = new FriendStore();
  const friends = shallowRef<FriendView[]>([]);
  /** The clock friend statuses are judged by (the simulator's while it runs). */
  let clock: () => number = Date.now;
  const now = ref(clock());
  /** Connection of the feed, or null while there is none (not signed in, no friends). */
  const feedConnection = ref<FeedConnectionState | null>(null);
  /** The simulated connection while a simulation is loaded. */
  const simulatedConnection = ref<FeedConnectionState | null>(null);
  const connection = computed(() => simulatedConnection.value ?? feedConnection.value);
  let real: readonly FriendProfile[] = [];
  let simulated: readonly FriendProfile[] = [];

  const refresh = () => {
    now.value = clock();
    const view = store.view(now.value);
    // Real friends are judged by the real time, also while a simulation runs on its own.
    const actual = clock === Date.now ? view : store.view(Date.now());
    friends.value = view.map((friend, i) => (friend.profile.simulated ? friend : actual[i]!));
  };
  const list = () => {
    store.setFriends([...real, ...simulated]);
    refresh();
  };
  const timer = setInterval(refresh, REFRESH_MS);
  onBeforeUnmount(() => clearInterval(timer));

  return {
    store,
    friends,
    now: readonly(now),
    connection,
    /** The friends of the encrypted feed. */
    setFriends(profiles: readonly FriendProfile[]) {
      real = profiles;
      list();
    },
    setConnection(state: FeedConnectionState | null) {
      feedConnection.value = state;
    },
    /** What the simulator sees of the store: its own friends, next to the real ones. */
    simulator: {
      apply: store.apply.bind(store),
      stats: store.stats,
      resetStats: () => store.resetStats(),
      setFriends(profiles: readonly FriendProfile[]) {
        simulated = profiles;
        list();
      },
      setConnection(state: FeedConnectionState | null) {
        simulatedConnection.value = state;
      },
    },
    setClock(next: (() => number) | null) {
      clock = next ?? Date.now;
      refresh();
    },
  };
}
