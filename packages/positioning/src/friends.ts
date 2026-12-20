import type { Position } from './position.ts';

/*
 * What the app knows about friends' positions, independent of where updates come from:
 * the end-to-end encrypted WebSocket feed (later) or the development simulator (now).
 * Both deliver the same events, so the UI cannot tell them apart except by the
 * `simulated` flag, which it must show (SPEC.md §8.8).
 */

/** SPEC.md §13: a position older than this is no longer shown as current. */
export const FRIEND_STALE_AFTER_MS = 15_000;
/** SPEC.md §13: live messages older than this on arrival are rejected. */
export const MAX_MESSAGE_AGE_MS = 15_000;

export interface FriendProfile {
  id: string;
  /** Display name from the friend's encrypted profile, or a local label. */
  name: string;
  /** Marker colour (0xRRGGBB), assigned on this device. */
  color: number;
  simulated: boolean;
  /** This device chose not to see the friend (SPEC.md §11): nothing arrives, by request. */
  hiddenByMe?: boolean;
  /**
   * The safety number has not been compared on both sides yet (SPEC.md §10): nothing
   * arrives, neither presence nor positions, until it is.
   */
  unverified?: boolean;
  /**
   * Another friend carries this name too (`FriendEntry.sharedName`): a display name is the
   * friend's own claim, so the name is shown with a warning wherever it appears.
   */
  sharedName?: boolean;
}

/** The feed's connection to the server, as this device sees it. */
export type FeedConnectionState = 'connected' | 'connecting' | 'offline';

/** Events as a decrypted, validated feed delivers them. */
export type FriendEvent =
  | {
      kind: 'position';
      friendId: string;
      position: Position;
      /** End of the sender's last-known retention (SPEC.md §11), or null when it is off. */
      retainUntil: number | null;
      /**
       * Delivered from the server's held last known positions (after connecting), not live.
       * Exempt from the freshness check, but only within `retainUntil` (SPEC.md §12).
       */
      held?: boolean;
    }
  /** The server's presence information: connected or gone (after the presence TTL). */
  | { kind: 'presence'; friendId: string; connected: boolean }
  /** The friend stopped sharing or revoked it: forget the position immediately. */
  | { kind: 'stopped'; friendId: string };

export interface FriendState {
  profile: FriendProfile;
  connected: boolean;
  /** Whether the friend currently shares with us (false after `stopped`). */
  sharing: boolean;
  position: Position | null;
  retainUntil: number | null;
}

/**
 * - `live`: connected and the position is recent.
 * - `last-known`: not current, but still within the sender's retention.
 * - `hidden`: nothing to show.
 */
export type FriendStatus = 'live' | 'last-known' | 'hidden';

export function friendStatus(state: FriendState, now: number): FriendStatus {
  const position = state.position;
  if (!position || !state.sharing) return 'hidden';
  if (state.connected && now - position.timestamp <= FRIEND_STALE_AFTER_MS) return 'live';
  if (state.retainUntil !== null && now <= state.retainUntil) return 'last-known';
  return 'hidden';
}

export interface FriendView extends FriendState {
  status: FriendStatus;
  /** Age of the position in ms, or null if there is none. */
  ageMs: number | null;
}

/** Messages the store refused, for diagnostics. */
export interface FriendStoreStats {
  applied: number;
  /** Older than or as old as what we have: duplicates and late arrivals. */
  outdated: number;
  /** Live messages older than the maximum message age on arrival. */
  stale: number;
  /** Held positions past the sender's retention. */
  expired: number;
}

/** Keeps the latest state per friend and derives what to show. */
export class FriendStore {
  #friends = new Map<string, FriendState>();
  #listeners = new Set<() => void>();
  readonly stats: FriendStoreStats = { applied: 0, outdated: 0, stale: 0, expired: 0 };

  /** Sets the friend list. Friends that are no longer listed are forgotten entirely. */
  setFriends(profiles: readonly FriendProfile[]): void {
    const next = new Map<string, FriendState>();
    for (const profile of profiles) {
      const existing = this.#friends.get(profile.id);
      next.set(
        profile.id,
        existing
          ? { ...existing, profile }
          : { profile, connected: false, sharing: true, position: null, retainUntil: null },
      );
    }
    this.#friends = next;
    this.#emit();
  }

  /** Applies an event that arrived at `now` (ms since epoch). */
  apply(event: FriendEvent, now: number): void {
    const state = this.#friends.get(event.friendId);
    if (!state) return; // Not (or no longer) a friend: ignore.
    switch (event.kind) {
      case 'position': {
        const timestamp = event.position.timestamp;
        // Never go back in time: a duplicate or late update must not replace a newer one.
        if (state.position && timestamp <= state.position.timestamp) {
          this.stats.outdated++;
          return;
        }
        if (event.held) {
          if (event.retainUntil === null || now > event.retainUntil) {
            this.stats.expired++;
            return;
          }
        } else if (now - timestamp > MAX_MESSAGE_AGE_MS) {
          this.stats.stale++;
          return;
        }
        state.position = event.position;
        state.retainUntil = event.retainUntil;
        state.sharing = true;
        break;
      }
      case 'presence':
        state.connected = event.connected;
        break;
      case 'stopped':
        state.sharing = false;
        state.position = null;
        state.retainUntil = null;
        break;
    }
    this.stats.applied++;
    this.#emit();
  }

  view(now: number): FriendView[] {
    return [...this.#friends.values()].map((state) => ({
      ...state,
      status: friendStatus(state, now),
      ageMs: state.position ? Math.max(0, now - state.position.timestamp) : null,
    }));
  }

  resetStats(): void {
    Object.assign(this.stats, { applied: 0, outdated: 0, stale: 0, expired: 0 });
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit() {
    for (const listener of this.#listeners) listener();
  }
}
