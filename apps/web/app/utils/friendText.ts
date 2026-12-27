import type { FriendView } from '@event-map/positioning';

/** "now", "40 s", "3 min", "2 h 5 min". */
export function ageText(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 10) return 'now';
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min ago`;
}

/** Under the marker of a friend whose position is not current: since when. */
export function lastSeenText(friend: FriendView): string {
  const ms = friend.ageMs ?? 0;
  const age = ageText(ms);
  // Still connected: the friend is there, only their position is old.
  return `${friend.connected ? 'last update' : 'last seen'} ${age === 'now' ? 'just now' : age}`;
}

export const hexColor = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

/** One line about where a friend is, never implying an old position is current. */
export function friendStatusText(
  friend: FriendView,
  options: { levelName: (levelId: string) => string; time: (at: number) => string },
): string {
  const position = friend.position;
  if (friend.profile.hiddenByMe) return 'Hidden by you';
  if (friend.profile.unverified) return 'Not verified: scan each other’s safety code';
  if (friend.status === 'hidden' || !position) {
    if (!friend.sharing) return 'Not sharing their location';
    return friend.connected ? 'Connected, no position yet' : 'Offline';
  }
  const where = options.levelName(position.levelId);
  // An approximate position stands for a room or area: no ± that suggests a spot.
  const precision = position.approximate
    ? 'approximate'
    : `±${Math.round(position.accuracyMeters)} m`;
  if (friend.status === 'live') return `${where} · ${precision}`;
  const when = `${options.time(position.timestamp)}, ${ageText(friend.ageMs ?? 0)}`;
  return friend.connected ? `${where} · no update since ${when}` : `${where} · last seen ${when}`;
}
