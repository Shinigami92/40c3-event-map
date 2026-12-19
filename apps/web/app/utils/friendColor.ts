/** Distinct from the own position (blue), routes (cyan) and schedule colours. */
const FRIEND_COLORS = [
  0xff9f43, 0x2ecc71, 0xff6bcb, 0xc0e94a, 0xffb38a, 0x55efc4, 0xff7675, 0xf5f5f5,
];

/**
 * A friend's marker colour, chosen on this device from their ID: the same on every start,
 * and nothing a friend can set.
 */
export function friendColor(identityId: string): number {
  let hash = 0;
  for (const char of identityId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return FRIEND_COLORS[hash % FRIEND_COLORS.length]!;
}
