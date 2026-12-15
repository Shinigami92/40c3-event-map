import type { LocationIndex } from '@event-map/venue-model';
import { z } from 'zod';
import type { RoomLocation, ScheduleRoom } from './schedule.ts';

/**
 * Manual room → location entries (`events/<id>/schedule-mapping.json`), keyed by schedule
 * room GUID. Every entry must be reviewed by a human; never generate them by fuzzy matching.
 */
export const roomMappingFileSchema = z.object({
  rooms: z.record(
    z.string(),
    z.object({
      /** Room name, for readability only. */
      room: z.string(),
      /** Venue location ID, slug or alias. */
      location: z.string(),
      note: z.string().optional(),
    }),
  ),
});
export type RoomMappingFile = z.infer<typeof roomMappingFileSchema>;

export interface RoomMappingResult {
  roomLocations: Record<string, RoomLocation>;
  unmapped: ScheduleRoom[];
  /** Manual entries pointing to unknown locations. These must fail the build. */
  errors: string[];
  warnings: string[];
}

/**
 * Places schedule rooms on the venue, in this order (SPEC.md §6):
 * manual entry → room GUID (c3nav Hub redirect) → assembly GUID → unmapped.
 */
export function resolveRoomLocations(
  rooms: readonly ScheduleRoom[],
  locations: LocationIndex,
  manual: RoomMappingFile = { rooms: {} },
): RoomMappingResult {
  const roomLocations: Record<string, RoomLocation> = {};
  const unmapped: ScheduleRoom[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  const roomGuids = new Set(rooms.map((room) => room.guid));
  for (const [guid, entry] of Object.entries(manual.rooms)) {
    if (!roomGuids.has(guid)) {
      warnings.push(`manual entry for "${entry.room}" (${guid}): room is not in the schedule`);
    }
    if (!locations.resolve(entry.location)) {
      errors.push(
        `manual entry for "${entry.room}" (${guid}): unknown location "${entry.location}"`,
      );
    }
  }

  for (const room of rooms) {
    const manualEntry = manual.rooms[room.guid];
    const manualLocation = manualEntry && locations.resolve(manualEntry.location);
    const byRoom = locations.resolve(room.guid);
    const byAssembly = room.assemblyGuid ? locations.resolve(room.assemblyGuid) : undefined;

    if (manualLocation) roomLocations[room.guid] = { locationId: manualLocation, via: 'manual' };
    else if (byRoom) roomLocations[room.guid] = { locationId: byRoom, via: 'room' };
    else if (byAssembly) roomLocations[room.guid] = { locationId: byAssembly, via: 'assembly' };
    else unmapped.push(room);
  }

  for (const [guid, { locationId }] of Object.entries(roomLocations)) {
    if (!locations.anchor(locationId)) {
      const room = rooms.find((r) => r.guid === guid)!;
      warnings.push(`"${room.name}" maps to ${locationId}, which has no position on the map`);
    }
  }

  return { roomLocations, unmapped, errors, warnings };
}
