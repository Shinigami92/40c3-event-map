import { findRoute } from '@event-map/routing';
import type { Random } from './random.ts';
import { createRandom } from './random.ts';
import {
  Simulation,
  type AttendeeSpec,
  type Behavior,
  type TimelineEntry,
  type Transport,
} from './simulation.ts';
import type { NetworkConditions } from './network.ts';
import { NETWORK_PRESETS } from './network.ts';
import type { SimWorld, Target } from './world.ts';

/** Synthetic names only (SPEC.md §8.3); none of them belongs to a real attendee. */
const NAMES = [
  'Otter',
  'Pixel',
  'Nibble',
  'Lambda',
  'Photon',
  'Quark',
  'Glitch',
  'Kestrel',
  'Mango',
  'Orbit',
  'Tofu',
  'Waffle',
  'Comet',
  'Ember',
  'Fjord',
  'Gecko',
  'Juniper',
  'Kiwi',
  'Lumen',
  'Moss',
];
/** Distinct from the own position (blue), routes (cyan) and schedule colours. */
export const FRIEND_COLORS = [
  0xff9f43, 0x2ecc71, 0xff6bcb, 0xc0e94a, 0xffb38a, 0x55efc4, 0xff7675, 0xf5f5f5,
];

export function syntheticAttendee(
  index: number,
  start: Target,
  behavior: Behavior,
  extra: Partial<AttendeeSpec> = {},
): AttendeeSpec {
  const round = Math.floor(index / NAMES.length);
  return {
    id: `sim-${index}`,
    name: NAMES[index % NAMES.length]! + (round ? ` ${round + 1}` : ''),
    color: FRIEND_COLORS[index % FRIEND_COLORS.length]!,
    start,
    speed: 1.2,
    behavior,
    ...extra,
  };
}

export interface ScenarioSetup {
  attendees: AttendeeSpec[];
  timeline: TimelineEntry[];
  /** Network of this device (the one running the app). */
  viewerNetwork?: NetworkConditions;
}

export interface Scenario {
  id: string;
  title: string;
  description: string;
  /** Which entry of SPEC.md §8.5 this covers, if any. */
  specNumber?: number;
  build(world: SimWorld, random: Random): ScenarioSetup;
}

const wander = (pause: [number, number] = [10, 90]): Behavior => ({
  kind: 'wander',
  pauseSeconds: pause,
});

/** The floor with the most walkable area. */
const largestFloor = (world: SimWorld) =>
  [...world.floors].sort((a, b) => b.walkable.length - a.walkable.length)[0]!.levelId;

/** Avoids stairs and steps; changes floors by elevator only (as the app's step-free route). */
const ELEVATOR_ONLY = { stepFree: true, elevators: true } as const;

/**
 * Two places on different floors that a step-free route connects by elevator. Tries places
 * on the floors an elevator stops at, then the stops themselves.
 */
function placesLinkedByElevator(world: SimWorld, random: Random): [Target, Target] | null {
  const elevators = world.model.elevators;
  if (!elevators.length) return null;
  const linked = (from: Target, to: Target) => {
    const result = findRoute(world.nav, from, to, ELEVATOR_ONLY);
    return result.ok && result.route.transitions.some((t) => t.kind === 'elevator');
  };
  for (let attempt = 0; attempt < 40; attempt++) {
    const elevator = random.pick(elevators);
    const [a, b] = [random.pick(elevator.stops), random.pick(elevator.stops)];
    if (a.levelId === b.levelId) continue;
    const from = attempt < 30 ? world.randomPlace(random, a.levelId) : world.near(random, a, 15);
    const to = attempt < 30 ? world.randomPlace(random, b.levelId) : world.near(random, b, 15);
    if (linked(from, to)) return [from, to];
  }
  return null;
}

/** A route between two places on different floors, if the data has one. */
function placesOnDifferentFloors(world: SimWorld, random: Random): [Target, Target] {
  for (let attempt = 0; attempt < 30; attempt++) {
    const from = world.randomPlace(random);
    const to = world.randomPlace(random);
    if (from.levelId === to.levelId) continue;
    const result = findRoute(world.nav, from, to);
    if (result.ok && result.route.transitions.length > 0) return [from, to];
  }
  const fallback = world.randomPlace(random);
  return [fallback, world.randomPlace(random, fallback.levelId)];
}

export const scenarios: Scenario[] = [
  {
    id: 'roaming',
    title: 'Free roaming',
    description:
      'Eight friends walk between places on all floors. Lambda has a noisy position; Glitch has the last known position turned off.',
    build(world, random) {
      return {
        attendees: Array.from({ length: 8 }, (_, i) =>
          syntheticAttendee(i, world.randomPlace(random), wander(), {
            speed: random.range(0.9, 1.4),
            ...(i === 6 && { retentionMs: null }),
            ...(i === 3 && { positioning: { noiseMeters: 3, accuracyMeters: 6 } }),
          }),
        ),
        timeline: [],
      };
    },
  },
  {
    id: 'corridor-meeting',
    title: 'Two friends meet',
    specNumber: 1,
    description: 'Two friends start 40–90 m apart on the same floor and walk towards each other.',
    build(world, random) {
      const levelId = largestFloor(world);
      for (let attempt = 0; attempt < 50; attempt++) {
        const a = world.randomPoint(random, levelId);
        const b = world.randomPoint(random, levelId);
        const distance = Math.hypot(a.point[0] - b.point[0], a.point[1] - b.point[1]);
        if (distance < 40 || distance > 90) continue;
        const result = findRoute(world.nav, a, b);
        if (!result.ok || result.route.legs.length !== 1) continue;
        const meet = pointAlong(result.route.legs[0]!.points, result.route.lengthMeters / 2);
        const target = { levelId, point: meet };
        return {
          attendees: [
            syntheticAttendee(0, a, {
              kind: 'waypoints',
              targets: [world.near(random, target, 1)],
              loop: false,
              pauseSeconds: [0, 0],
            }),
            syntheticAttendee(
              1,
              b,
              {
                kind: 'waypoints',
                targets: [world.near(random, target, 1)],
                loop: false,
                pauseSeconds: [0, 0],
              },
              { speed: 1.0 },
            ),
          ],
          timeline: [],
        };
      }
      throw new Error('no suitable pair of points found');
    },
  },
  {
    id: 'group-floors',
    title: 'Group of five changes floors',
    specNumber: 2,
    description: 'Five friends leave together and walk to a place on another floor.',
    build(world, random) {
      const [from, to] = placesOnDifferentFloors(world, random);
      return {
        attendees: Array.from({ length: 5 }, (_, i) =>
          syntheticAttendee(
            i,
            world.near(random, from, 2.5),
            {
              kind: 'waypoints',
              targets: [world.near(random, to, 3)],
              loop: false,
              pauseSeconds: [0, 0],
            },
            { speed: random.range(1.0, 1.25), startDelaySeconds: random.range(0, 4) },
          ),
        ),
        timeline: [],
      };
    },
  },
  {
    id: 'orbit',
    title: 'One stays, one walks around',
    specNumber: 3,
    description: 'One friend stands still while another walks circles of about 12 m around them.',
    build(world, random) {
      const centre = world.randomPlace(random, largestFloor(world));
      const ring: Target[] = [];
      for (let k = 0; k < 8; k++) {
        const angle = (k / 8) * 2 * Math.PI;
        const point = world.snap(
          {
            levelId: centre.levelId,
            point: [centre.point[0] + 12 * Math.cos(angle), centre.point[1] + 12 * Math.sin(angle)],
          },
          6,
        );
        if (point) ring.push(point);
      }
      return {
        attendees: [
          syntheticAttendee(0, centre, { kind: 'stationary' }),
          syntheticAttendee(1, ring[0] ?? centre, {
            kind: 'waypoints',
            targets: ring,
            loop: true,
            pauseSeconds: [0, 0],
          }),
        ],
        timeline: [],
      };
    },
  },
  {
    id: 'connection-loss',
    title: 'Connection lost and back',
    specNumber: 5,
    description:
      'Two friends lose their connection at 0:20 and reconnect at 1:20. Otter keeps a last known position (1 h retention); Pixel has retention off and disappears.',
    build(world, random) {
      const levelId = largestFloor(world);
      return {
        attendees: [
          syntheticAttendee(0, world.randomPlace(random, levelId), wander([5, 20])),
          syntheticAttendee(1, world.randomPlace(random, levelId), wander([5, 20]), {
            retentionMs: null,
          }),
        ],
        timeline: ['sim-0', 'sim-1'].flatMap((attendeeId) => [
          { atSeconds: 20, attendeeId, action: { kind: 'offline' } } as const,
          { atSeconds: 80, attendeeId, action: { kind: 'online' } } as const,
        ]),
      };
    },
  },
  {
    id: 'stairwell',
    title: 'Up and down the stairs',
    specNumber: 6,
    description: 'One friend walks between two places on different floors, over and over.',
    build(world, random) {
      const [from, to] = placesOnDifferentFloors(world, random);
      return {
        attendees: [
          syntheticAttendee(0, from, {
            kind: 'waypoints',
            targets: [to, from],
            loop: true,
            pauseSeconds: [5, 10],
          }),
        ],
        timeline: [],
      };
    },
  },
  {
    id: 'elevator',
    title: 'Takes the elevator',
    specNumber: 7,
    description:
      'Otter avoids stairs and steps (as a step-free route does) and goes between two floors by elevator, back and forth: walks to it, waits for the car, rides, walks on. Needs a venue model with elevators.',
    build(world, random) {
      const places = placesLinkedByElevator(world, random);
      if (!places)
        throw new Error('This venue model has no elevator between two reachable places.');
      const [from, to] = places;
      return {
        attendees: [
          syntheticAttendee(
            0,
            from,
            { kind: 'waypoints', targets: [to, from], loop: true, pauseSeconds: [10, 20] },
            { route: ELEVATOR_ONLY },
          ),
        ],
        timeline: [],
      };
    },
  },
  {
    id: 'invitation',
    title: 'New friend by link',
    specNumber: 12,
    description:
      'Otter is a friend already. Pixel accepts your invitation link at 0:15 and is listed as not verified: nothing about Pixel arrives, neither presence nor position. At 0:45 you two compare the safety number, and Pixel appears.',
    build(world, random) {
      const levelId = largestFloor(world);
      return {
        attendees: [
          syntheticAttendee(0, world.randomPlace(random, levelId), wander([5, 20])),
          syntheticAttendee(1, world.randomPlace(random, levelId), wander([5, 20]), {
            friendship: 'none',
          }),
        ],
        timeline: [
          { atSeconds: 15, attendeeId: 'sim-1', action: { kind: 'befriend', verified: false } },
          { atSeconds: 45, attendeeId: 'sim-1', action: { kind: 'verify' } },
        ],
      };
    },
  },
  {
    id: 'positioning-failure',
    title: 'Positioning fails and recovers',
    specNumber: 8,
    description:
      'Noise from 0:10 (the reported accuracy is too optimistic), drift from 0:30, no readings 1:00–1:20, sudden correction at 1:30.',
    build(world, random) {
      const id = 'sim-0';
      return {
        attendees: [
          syntheticAttendee(0, world.randomPlace(random, largestFloor(world)), wander([5, 15])),
        ],
        timeline: [
          {
            atSeconds: 10,
            attendeeId: id,
            action: { kind: 'positioning', settings: { noiseMeters: 6, accuracyMeters: 4 } },
          },
          {
            atSeconds: 30,
            attendeeId: id,
            action: { kind: 'positioning', settings: { noiseMeters: 1, driftMetersPerMinute: 8 } },
          },
          { atSeconds: 60, attendeeId: id, action: { kind: 'sensor-loss', seconds: 20 } },
          { atSeconds: 90, attendeeId: id, action: { kind: 'reset-drift' } },
          {
            atSeconds: 90,
            attendeeId: id,
            action: {
              kind: 'positioning',
              settings: { driftMetersPerMinute: 0, noiseMeters: 0.8, accuracyMeters: 3 },
            },
          },
        ],
      };
    },
  },
  {
    id: 'groups',
    title: 'Three groups',
    specNumber: 9,
    description: 'Three groups of three, each walking its own loop of places.',
    build(world, random) {
      const attendees: AttendeeSpec[] = [];
      for (let g = 0; g < 3; g++) {
        const loop = Array.from({ length: 4 }, () => world.randomPlace(random));
        for (let m = 0; m < 3; m++) {
          const index = g * 3 + m;
          attendees.push(
            syntheticAttendee(
              index,
              world.near(random, loop[0]!, 3),
              {
                kind: 'waypoints',
                targets: loop.map((target) => world.near(random, target, 3)),
                loop: true,
                pauseSeconds: [20, 60],
              },
              { speed: random.range(1.0, 1.3), color: FRIEND_COLORS[g * 2]! },
            ),
          );
        }
      }
      return { attendees, timeline: [] };
    },
  },
  {
    id: 'stop-sharing',
    title: 'One stops sharing',
    specNumber: 10,
    description:
      'Three friends roam. Otter stops sharing at 0:30 (disappears at once) and shares again at 1:30.',
    build(world, random) {
      return {
        attendees: Array.from({ length: 3 }, (_, i) =>
          syntheticAttendee(i, world.randomPlace(random, largestFloor(world)), wander([5, 30])),
        ),
        timeline: [
          { atSeconds: 30, attendeeId: 'sim-0', action: { kind: 'stop-sharing' } },
          { atSeconds: 90, attendeeId: 'sim-0', action: { kind: 'start-sharing' } },
        ],
      };
    },
  },
  {
    id: 'permissions',
    title: 'Different permissions',
    specNumber: 4,
    description:
      'Otter shares precisely. Pixel shares only approximately (room or area) and keeps no last known position. Nibble shares, but you hide Nibble. At 1:00 Otter stops sharing with you alone; at 1:45 you show Nibble again.',
    build(world, random) {
      const [otter, pixel, nibble] = Array.from({ length: 3 }, (_, i) =>
        syntheticAttendee(i, world.randomPlace(random, largestFloor(world)), wander([5, 30])),
      );
      pixel!.permissions = { precision: 'approximate', onlyWhileActive: true };
      nibble!.permissions = { viewing: false };
      return {
        attendees: [otter!, pixel!, nibble!],
        timeline: [
          {
            atSeconds: 60,
            attendeeId: 'sim-0',
            action: { kind: 'permissions', permissions: { sharesWithMe: false } },
          },
          {
            atSeconds: 105,
            attendeeId: 'sim-2',
            action: { kind: 'permissions', permissions: { viewing: true } },
          },
        ],
      };
    },
  },
  {
    id: 'network-trouble',
    title: 'Network trouble (§8.4)',
    description:
      'This device is on busy congress Wi-Fi, Lambda on a weak mobile connection. Otter goes offline at 0:30. This device is offline 0:25–0:55 and then receives the held last known positions. The server crashes at 1:30 and is back at 1:50: held positions are gone and everyone reconnects with backoff.',
    build(world, random) {
      const levelId = largestFloor(world);
      return {
        attendees: Array.from({ length: 4 }, (_, i) =>
          syntheticAttendee(i, world.randomPlace(random, levelId), wander([5, 30]), {
            ...(i === 3 && { network: NETWORK_PRESETS['mobile-weak'] }),
          }),
        ),
        viewerNetwork: NETWORK_PRESETS['congress-wifi'],
        timeline: [
          { atSeconds: 25, action: { kind: 'viewer-offline' } },
          { atSeconds: 30, attendeeId: 'sim-0', action: { kind: 'offline' } },
          { atSeconds: 55, action: { kind: 'viewer-online' } },
          { atSeconds: 90, action: { kind: 'server-down' } },
          { atSeconds: 110, action: { kind: 'server-up' } },
          { atSeconds: 140, attendeeId: 'sim-0', action: { kind: 'online' } },
        ],
      };
    },
  },
];

/** SPEC.md §8.5 entries that need parts that do not exist yet. */
export const PENDING_SCENARIOS = [
  { specNumber: 11, reason: 'one device per identity for 40C3 (no linked devices)' },
] as const;

function pointAlong(points: readonly [number, number][], distance: number): [number, number] {
  let remaining = distance;
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay] = points[i]!;
    const [bx, by] = points[i + 1]!;
    const length = Math.hypot(bx - ax, by - ay);
    if (remaining <= length) {
      const t = length ? remaining / length : 0;
      return [ax + (bx - ax) * t, ay + (by - ay) * t];
    }
    remaining -= length;
  }
  return points.at(-1) ?? [0, 0];
}

export function createScenario(options: {
  world: SimWorld;
  scenarioId: string;
  seed: number;
  startTime: number;
  transport?: Transport;
}): Simulation {
  const scenario = scenarios.find((s) => s.id === options.scenarioId);
  if (!scenario) throw new Error(`unknown scenario ${options.scenarioId}`);
  // The scenario's layout uses its own stream, so attendee behaviour stays independent of it.
  const setup = scenario.build(
    options.world,
    createRandom(options.seed).fork(`scenario:${scenario.id}`),
  );
  return new Simulation({
    world: options.world,
    seed: options.seed,
    startTime: options.startTime,
    attendees: setup.attendees,
    timeline: setup.timeline,
    ...(setup.viewerNetwork && { viewerNetwork: setup.viewerNetwork }),
    ...(options.transport && { transport: options.transport }),
  });
}
