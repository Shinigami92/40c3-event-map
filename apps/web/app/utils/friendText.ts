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

export const hexColor = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

/** One line about where a friend is, never implying an old position is current. */
export function friendStatusText(
  friend: FriendView,
  options: { levelName: (levelId: string) => string; time: (at: number) => string },
): string {
  const position = friend.position;
  if (friend.status === 'hidden' || !position) {
    if (!friend.sharing) return 'Not sharing their location';
    return friend.connected ? 'Connected, no position yet' : 'Offline';
  }
  const where = options.levelName(position.levelId);
  if (friend.status === 'live') return `${where} · ±${Math.round(position.accuracyMeters)} m`;
  const when = `${options.time(position.timestamp)}, ${ageText(friend.ageMs ?? 0)}`;
  return friend.connected ? `${where} · no update since ${when}` : `${where} · last seen ${when}`;
}
