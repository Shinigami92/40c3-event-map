import type { Point2D, VenueElevator, VenueElevatorStop, VenueLevel } from '@event-map/venue-model';
import type { RawLocation } from './raw-schemas.ts';

/*
 * Elevators from the public location list.
 *
 * c3nav's routing graph (with its elevator edges) is not public, and elevator spaces have no
 * public geometry. The public location list does give each elevator space (icon
 * `elevator`, one space per floor, for example "Main Elevator 1 (A01.1) (Level 0)") a
 * representative point. Stops at the same place on different floors are taken to be one
 * elevator. This is an inference, so the result is marked unconfirmed.
 */

/** Stops of one elevator lie within this distance of each other (metres). */
const SAME_SHAFT_METERS = 1;

/** "Main Elevator 1 (A01.1) (Level 0)" → "Main Elevator 1 (A01.1)", "B1 elevator Level 0" → "B1 elevator". */
const withoutLevel = (title: string) =>
  title.replace(/\s*(\((Level|Ebene)\s[^)]*\)|\b(Level|Ebene)\s+-?\d+)\s*$/i, '').trim();

/** The words all names start with ("Main Elevator 1 (A01)", "Main Elevator 1 (A01.1)"). */
function commonName(names: string[]): string {
  const words = names.map((name) => name.split(/\s+/));
  const first = words[0] ?? [];
  let n = first.length;
  for (const other of words.slice(1)) {
    let i = 0;
    while (i < n && i < other.length && other[i] === first[i]) i++;
    n = i;
  }
  return (n > 0 ? first.slice(0, n).join(' ') : names[0]) ?? 'Elevator';
}

export function deriveElevators(
  locations: readonly RawLocation[],
  levels: readonly VenueLevel[],
  levelId: (c3navLevel: number) => string,
  locationId: (c3navId: number) => string,
): VenueElevator[] {
  const floors = new Map(
    levels.filter((l) => l.kind === 'floor').map((level) => [level.id, level.baseAltitude]),
  );
  const stops: (VenueElevatorStop & { name: string; c3navId: number })[] = [];
  for (const location of locations) {
    if (location.locationtype !== 'space' || location.effective_icon !== 'elevator') continue;
    if (!location.point) continue;
    const [level, x, y] = location.point;
    const id = levelId(level);
    if (!floors.has(id)) continue;
    stops.push({
      levelId: id,
      point: [x, y] as Point2D,
      locationId: locationId(location.id),
      name: withoutLevel(location.title ?? 'Elevator'),
      c3navId: location.id,
    });
  }

  // Group by position: single-linkage, which is fine for a few dozen stops.
  const groups: (typeof stops)[] = [];
  for (const stop of stops) {
    const near = groups.filter((group) =>
      group.some(
        (other) =>
          Math.hypot(other.point[0] - stop.point[0], other.point[1] - stop.point[1]) <=
          SAME_SHAFT_METERS,
      ),
    );
    const merged = [stop, ...near.flat()];
    for (const group of near) groups.splice(groups.indexOf(group), 1);
    groups.push(merged);
  }

  const elevators: VenueElevator[] = [];
  for (const group of groups) {
    // One stop per floor (the first listed wins), ordered from the lowest floor up.
    const byLevel = new Map<string, (typeof stops)[number]>();
    for (const stop of [...group].sort((a, b) => a.c3navId - b.c3navId)) {
      if (!byLevel.has(stop.levelId)) byLevel.set(stop.levelId, stop);
    }
    if (byLevel.size < 2) continue; // goes to floors that are not on the map
    const ordered = [...byLevel.values()].sort(
      (a, b) => floors.get(a.levelId)! - floors.get(b.levelId)!,
    );
    elevators.push({
      id: `c3nav:elevator:${Math.min(...ordered.map((s) => s.c3navId))}`,
      name: commonName(ordered.map((s) => s.name)),
      stops: ordered.map(({ levelId, point, locationId }) => ({ levelId, point, locationId })),
      confirmed: false,
    });
  }
  return elevators.sort((a, b) => a.name.localeCompare(b.name));
}
