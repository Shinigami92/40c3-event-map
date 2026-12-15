import type { FeedConnectionState, FriendStore, FriendStoreStats } from '@event-map/positioning';
import type { NavGrid } from '@event-map/routing';
import {
  createScenario,
  createWorld,
  scenarios,
  syntheticAttendee,
  type AttendeeSnapshot,
  type NetworkSnapshot,
  type SimWorld,
  type Simulation,
} from '@event-map/simulator';
import type { VenueModel } from '@event-map/venue-model';
import { shallowRef, ref, type Ref, type ShallowRef } from 'vue';

/*
 * Development only (SPEC.md §8.6): this module is loaded with a dynamic import behind
 * `__SIMULATOR__`, so production builds do not contain it.
 */

export const SPEEDS = [1, 5, 20] as const;
const FRAME_MS = 100;
const SNAPSHOT_MS = 250;

export interface SimulatorController {
  scenarios: typeof scenarios;
  scenarioId: Ref<string>;
  seed: Ref<number>;
  running: Ref<boolean>;
  speed: Ref<number>;
  elapsedSeconds: Ref<number>;
  attendees: ShallowRef<AttendeeSnapshot[]>;
  network: ShallowRef<NetworkSnapshot | null>;
  /** What the app's friend store refused (duplicates, late or stale messages). */
  appStats: ShallowRef<FriendStoreStats | null>;
  /** The loaded simulation, if any. */
  simulation: ShallowRef<Simulation | null>;
  load(scenarioId: string, seed: number): void;
  reset(): void;
  unload(): void;
  addWanderer(): void;
  /** Simulated time, for judging friend statuses. */
  now(): number;
  refresh(): void;
  dispose(): void;
}

export function createSimulatorController(options: {
  model: VenueModel;
  nav: NavGrid;
  store: FriendStore;
  /** Where simulated time starts (the app's event clock). */
  startTime: () => number;
  /** This device's simulated connection, or null when no simulation runs. */
  onConnection: (state: FeedConnectionState | null) => void;
}): SimulatorController {
  const world: SimWorld = createWorld(options.model, options.nav);
  const scenarioId = ref(scenarios[0]!.id);
  const seed = ref(1);
  const running = ref(false);
  const speed = ref(1);
  const elapsedSeconds = ref(0);
  const attendees = shallowRef<AttendeeSnapshot[]>([]);
  const network = shallowRef<NetworkSnapshot | null>(null);
  const appStats = shallowRef<FriendStoreStats | null>(null);
  const simulation = shallowRef<Simulation | null>(null);
  let unsubscribe: (() => void)[] = [];
  let nextIndex = 0;

  const refresh = () => {
    const sim = simulation.value;
    attendees.value = sim ? sim.snapshot() : [];
    network.value = sim ? sim.network() : null;
    appStats.value = sim ? { ...options.store.stats } : null;
    elapsedSeconds.value = sim ? sim.elapsedSeconds : 0;
  };

  function unload() {
    for (const stop of unsubscribe) stop();
    unsubscribe = [];
    simulation.value = null;
    running.value = false;
    options.store.setFriends([]);
    options.onConnection(null);
    refresh();
  }

  function load(id: string, nextSeed: number) {
    unload();
    scenarioId.value = id;
    seed.value = nextSeed;
    const sim = createScenario({
      world,
      scenarioId: id,
      seed: nextSeed,
      startTime: options.startTime(),
    });
    options.store.resetStats();
    options.store.setFriends(sim.profiles());
    options.onConnection(sim.connectionState);
    unsubscribe = [
      sim.onEvent((event) => options.store.apply(event, sim.now)),
      sim.onRosterChange(() => options.store.setFriends(sim.profiles())),
      sim.onConnectionChange((state) => options.onConnection(state)),
    ];
    nextIndex = sim.snapshot().length;
    simulation.value = sim;
    running.value = true;
    refresh();
  }

  let last = performance.now();
  let sinceSnapshot = 0;
  const timer = setInterval(() => {
    const current = performance.now();
    // Cap long gaps (background tab) so that the simulation does not jump.
    const realMs = Math.min(current - last, 500);
    last = current;
    const sim = simulation.value;
    if (!sim || !running.value) return;
    sim.advance(realMs * speed.value);
    sinceSnapshot += realMs;
    if (sinceSnapshot >= SNAPSHOT_MS) {
      sinceSnapshot = 0;
      refresh();
    }
  }, FRAME_MS);

  return {
    scenarios,
    scenarioId,
    seed,
    running,
    speed,
    elapsedSeconds,
    attendees,
    network,
    appStats,
    simulation,
    load,
    reset: () => load(scenarioId.value, seed.value),
    unload,
    addWanderer() {
      const sim = simulation.value;
      if (!sim || world.places.length === 0) return;
      const index = nextIndex++;
      // Deterministic too: the start place follows from the seed and the index.
      const start = world.places[(index * 7919 + sim.seed) % world.places.length]!;
      sim.add(syntheticAttendee(index, start, { kind: 'wander', pauseSeconds: [10, 60] }));
      refresh();
    },
    now: () => simulation.value?.now ?? Date.now(),
    refresh,
    dispose() {
      clearInterval(timer);
      unload();
    },
  };
}
