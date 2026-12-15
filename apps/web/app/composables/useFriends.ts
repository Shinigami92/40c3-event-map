import { FriendStore, type FeedConnectionState, type FriendView } from '@event-map/positioning';

/** How often the friend list and markers refresh (statuses also change with time). */
const REFRESH_MS = 250;

/**
 * Friends and their positions. Events come from a source (the simulator now, the encrypted
 * WebSocket feed later) via `store.apply`; the view refreshes a few times a second.
 */
export function useFriends() {
  const store = new FriendStore();
  const friends = shallowRef<FriendView[]>([]);
  /** The clock friend statuses are judged by (the simulator's while it runs). */
  let clock: () => number = Date.now;
  const now = ref(clock());
  /** Connection of the feed, or null while there is no feed (no server yet). */
  const connection = ref<FeedConnectionState | null>(null);

  const refresh = () => {
    now.value = clock();
    friends.value = store.view(now.value);
  };
  const timer = setInterval(refresh, REFRESH_MS);
  onBeforeUnmount(() => clearInterval(timer));

  return {
    store,
    friends,
    now: readonly(now),
    connection: readonly(connection),
    setConnection(state: FeedConnectionState | null) {
      connection.value = state;
    },
    setClock(next: (() => number) | null) {
      clock = next ?? Date.now;
      refresh();
    },
  };
}
