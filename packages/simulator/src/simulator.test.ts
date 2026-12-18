import { FriendStore, type FriendEvent } from '@event-map/positioning';
import { buildNavGrid, findRoute } from '@event-map/routing';
import { describe, expect, it } from 'vitest';
import { Link, NETWORK_PRESETS } from './network.ts';
import { createRandom } from './random.ts';
import { createScenario, scenarios } from './scenarios.ts';
import { PRESENCE_TTL_MS, Simulation, type AttendeeSpec } from './simulation.ts';
import { RouteWalker } from './walker.ts';
import { testModel } from './test-model.ts';
import { createWorld } from './world.ts';

const model = testModel;
const world = createWorld(model, buildNavGrid(model));
const START = Date.UTC(2025, 11, 28, 13, 0);

const walker = (start: [number, number], behavior: AttendeeSpec['behavior']): AttendeeSpec => ({
  id: 'a',
  name: 'Otter',
  color: 0xff9f43,
  start: { levelId: 'L0', point: start },
  speed: 1.2,
  behavior,
});

describe('createRandom', () => {
  it('repeats for a seed and forks independent streams', () => {
    const a = createRandom(7);
    const b = createRandom(7);
    expect([a.next(), a.next()]).toEqual([b.next(), b.next()]);
    expect(createRandom(7).fork('x').next()).toBe(createRandom(7).fork('x').next());
    expect(createRandom(7).fork('x').next()).not.toBe(createRandom(7).fork('y').next());
  });
});

describe('Link', () => {
  it('keeps messages in order and turns loss into delay', () => {
    const link = new Link(createRandom(1), {
      latencyMs: 50,
      jitterMs: 400,
      lossProbability: 0.3,
      duplicateProbability: 0,
    });
    const arrivals = Array.from({ length: 200 }, (_, i) => link.schedule(i * 10)[0]!);
    expect(arrivals).toEqual([...arrivals].sort((a, b) => a - b));
    expect(Math.max(...arrivals.map((at, i) => at - i * 10))).toBeGreaterThan(450);
    const duplicating = new Link(createRandom(1), {
      ...NETWORK_PRESETS.good,
      duplicateProbability: 1,
    });
    expect(duplicating.schedule(0)).toHaveLength(2);
  });
});

describe('createWorld', () => {
  it('finds named places on walkable floor', () => {
    expect(world.places.map((p) => [p.name, p.levelId])).toEqual([
      ['Stage', 'L0'],
      ['Bar', 'L0'],
      ['Workshop', 'L1'],
      ['Lounge', 'L1'],
    ]);
  });
});

describe('RouteWalker', () => {
  it('walks legs and takes the stairs', () => {
    const result = findRoute(
      world.nav,
      { levelId: 'L0', point: [10, 10] },
      { levelId: 'L1', point: [100, 40] },
    );
    if (!result.ok) throw new Error(result.reason);
    const w = new RouteWalker(result.route, 1.2);
    expect(w.at(0)).toMatchObject({ levelId: 'L0', done: false });
    expect(w.at(w.durationSeconds - 1)).toMatchObject({ levelId: 'L1', done: false });
    expect(w.at(w.durationSeconds)).toMatchObject({ levelId: 'L1', point: [100, 40], done: true });
  });

  it('waits for the elevator and rides it, whatever the walking speed', () => {
    const result = findRoute(
      world.nav,
      { levelId: 'L0', point: [100, 40] },
      { levelId: 'L1', point: [100, 40] },
      { stepFree: true, elevators: true },
    );
    if (!result.ok) throw new Error(result.reason);
    const [lift] = result.route.transitions;
    if (lift?.kind !== 'elevator') throw new Error('no elevator');
    for (const speed of [0.6, 1.2]) {
      const w = new RouteWalker(result.route, speed);
      const walkTo = result.route.legs[0]!.lengthMeters / speed;
      // Waiting at the doors on the lower floor.
      expect(w.at(walkTo + 1)).toMatchObject({ levelId: 'L0', point: lift.point });
      expect(w.at(walkTo + lift.waitSeconds - 1)).toMatchObject({
        levelId: 'L0',
        point: lift.point,
      });
      // Riding: past halfway it is on the upper floor.
      expect(w.at(walkTo + lift.waitSeconds + lift.rideSeconds * 0.75).levelId).toBe('L1');
      expect(w.durationSeconds).toBeCloseTo(
        walkTo + lift.waitSeconds + lift.rideSeconds + result.route.legs[1]!.lengthMeters / speed,
      );
    }
  });
});

describe('Simulation', () => {
  const run = (chunks: number[]) => {
    const sim = createScenario({ world, scenarioId: 'roaming', seed: 42, startTime: START });
    const events: FriendEvent[] = [];
    sim.onEvent((event) => events.push(event));
    for (const ms of chunks) sim.advance(ms);
    return { sim, events };
  };

  it('is deterministic for a seed, however time is chunked', () => {
    const a = run([60_000]);
    const b = run(Array.from({ length: 600 }, (_, i) => (i % 2 ? 37 : 163)));
    expect(b.sim.elapsedSeconds).toBe(60);
    expect(b.sim.snapshot()).toEqual(a.sim.snapshot());
    expect(b.events).toEqual(a.events);
    expect(run([60_000]).sim.snapshot()).not.toEqual(
      createScenario({ world, scenarioId: 'roaming', seed: 43, startTime: START }).snapshot(),
    );
  });

  it('walks to waypoints and sends noisy, time-stamped positions', () => {
    const sim = new Simulation({
      world,
      seed: 1,
      startTime: START,
      attendees: [
        walker([10, 30], {
          kind: 'waypoints',
          targets: [{ levelId: 'L0', point: [40, 30] }],
          loop: false,
          pauseSeconds: [0, 0],
        }),
      ],
    });
    const positions: FriendEvent[] = [];
    sim.onEvent((event) => event.kind === 'position' && positions.push(event));
    sim.advance(40_000);
    const [snapshot] = sim.snapshot();
    expect(snapshot!.walking).toBe(false);
    expect(snapshot!.behavior).toBe('stationary');
    expect(Math.abs(snapshot!.truth.point[0] - 40)).toBeLessThan(0.5);
    expect(positions.length).toBeGreaterThan(30);
    const last = positions.at(-1)!;
    if (last.kind !== 'position') throw new Error();
    expect(last.position.source).toBe('simulated');
    expect(last.position.timestamp).toBeLessThanOrEqual(sim.now);
    expect(last.retainUntil).toBe(last.position.timestamp + 60 * 60_000);
  });

  it('models the server: presence TTL, stop sharing, retention off', () => {
    const sim = new Simulation({
      world,
      seed: 1,
      startTime: START,
      attendees: [{ ...walker([10, 30], { kind: 'stationary' }), retentionMs: null }],
    });
    const events: FriendEvent[] = [];
    sim.onEvent((event) => events.push(event));
    sim.advance(5_000);
    expect(events.filter((e) => e.kind === 'presence').at(-1)).toEqual({
      kind: 'presence',
      friendId: 'a',
      connected: true,
    });
    expect(events.find((e) => e.kind === 'position')).toMatchObject({ retainUntil: null });

    events.length = 0;
    sim.setOnline('a', false);
    sim.advance(PRESENCE_TTL_MS - 200);
    expect(events.filter((e) => e.kind === 'presence')).toEqual([]);
    sim.advance(300);
    // A position already on its way may still arrive; nothing measured after going offline.
    const offlineAt = sim.now - PRESENCE_TTL_MS - 100;
    expect(events.filter((e) => e.kind === 'presence')).toEqual([
      { kind: 'presence', friendId: 'a', connected: false },
    ]);
    expect(events.filter((e) => e.kind === 'position' && e.position.timestamp > offlineAt)).toEqual(
      [],
    );

    events.length = 0;
    sim.setOnline('a', true);
    sim.setSharing('a', false);
    sim.advance(5_000);
    // Stopping hides presence too.
    expect(events).toEqual([
      { kind: 'presence', friendId: 'a', connected: true },
      { kind: 'stopped', friendId: 'a' },
      { kind: 'presence', friendId: 'a', connected: false },
    ]);

    // Sharing again brings presence back before the positions.
    events.length = 0;
    sim.setSharing('a', true);
    sim.advance(5_000);
    expect(events[0]).toEqual({ kind: 'presence', friendId: 'a', connected: true });
    expect(events.some((e) => e.kind === 'position')).toBe(true);
  });

  it('keeps or hides the last known position after a connection loss', () => {
    const sim = createScenario({ world, scenarioId: 'connection-loss', seed: 3, startTime: START });
    const store = new FriendStore();
    store.setFriends(sim.profiles());
    sim.onEvent((event) => store.apply(event, sim.now));
    const statuses = () => store.view(sim.now).map((f) => [f.profile.name, f.status]);

    sim.advance(15_000);
    expect(statuses()).toEqual([
      ['Otter', 'live'],
      ['Pixel', 'live'],
    ]);
    sim.advance(35_000); // 0:50, disconnected since 0:20
    expect(statuses()).toEqual([
      ['Otter', 'last-known'],
      ['Pixel', 'hidden'],
    ]);
    sim.advance(40_000); // 1:30, reconnected at 1:20
    expect(statuses()).toEqual([
      ['Otter', 'live'],
      ['Pixel', 'live'],
    ]);
  });

  it('applies directional permissions at once', () => {
    const sim = createScenario({ world, scenarioId: 'permissions', seed: 4, startTime: START });
    const store = new FriendStore();
    store.setFriends(sim.profiles());
    const events: FriendEvent[] = [];
    sim.onEvent((event) => {
      events.push(event);
      store.apply(event, sim.now);
    });
    const status = (id: string) => store.view(sim.now).find((f) => f.profile.id === id)!.status;
    sim.advance(10_000);
    expect([status('sim-0'), status('sim-1'), status('sim-2')]).toEqual(['live', 'live', 'hidden']);
    expect(events.some((e) => e.friendId === 'sim-2')).toBe(false);

    // Approximate: reduced before sending, and never retained.
    const pixel = events.filter((e) => e.kind === 'position' && e.friendId === 'sim-1');
    expect(pixel.length).toBeGreaterThan(0);
    for (const e of pixel) {
      expect(e).toMatchObject({ retainUntil: null, position: { approximate: true } });
    }
    const truth = sim.snapshot().find((a) => a.id === 'sim-1')!.reported!;
    const shared = store.view(sim.now).find((f) => f.profile.id === 'sim-1')!.position!;
    expect(shared.point).not.toEqual(truth.point);
    expect(shared.levelId).toBe(truth.levelId);

    sim.advance(51_000); // 1:01: Otter stopped sharing with this device
    expect(status('sim-0')).toBe('hidden');
    expect(events.filter((e) => e.friendId === 'sim-0').at(-1)).toEqual({
      kind: 'stopped',
      friendId: 'sim-0',
    });
    sim.advance(50_000); // 1:51: Nibble shown again
    expect(status('sim-2')).toBe('live');
    expect(status('sim-0')).toBe('hidden');
  });

  it('resyncs presence and held positions when this device reconnects', () => {
    const sim = new Simulation({
      world,
      seed: 2,
      startTime: START,
      attendees: [walker([10, 30], { kind: 'stationary' })],
    });
    const store = new FriendStore();
    store.setFriends(sim.profiles());
    const events: FriendEvent[] = [];
    sim.onEvent((event) => {
      events.push(event);
      store.apply(event, sim.now);
    });
    const states: string[] = [];
    sim.onConnectionChange((state) => states.push(state));

    sim.advance(10_000);
    sim.setViewerOnline(false);
    sim.setOnline('a', false);
    sim.advance(30_000); // the server declared 'a' gone meanwhile; we did not hear it
    expect(store.view(sim.now)[0]!.status).toBe('last-known'); // from the local cache
    events.length = 0;
    sim.setViewerOnline(true);
    sim.advance(3_000);
    expect(
      events.map((e) => [e.kind, 'held' in e ? e.held : 'connected' in e ? e.connected : null]),
    ).toEqual([
      ['presence', false],
      ['position', true],
    ]);
    expect(states).toEqual(['connected', 'offline', 'connecting', 'connected']);
  });

  it('loses held positions when the server crashes, and clients reconnect with backoff', () => {
    const sim = new Simulation({
      world,
      seed: 2,
      startTime: START,
      attendees: [walker([10, 30], { kind: 'stationary' })],
    });
    const events: FriendEvent[] = [];
    sim.onEvent((event) => events.push(event));
    sim.advance(10_000);
    sim.setOnline('a', false); // the server holds 'a''s last position
    sim.setServerAvailable(false);
    expect(sim.connectionState).toBe('connecting');
    sim.advance(20_000);
    sim.setServerAvailable(true);
    events.length = 0;
    sim.advance(40_000);
    expect(sim.connectionState).toBe('connected');
    expect(events).toEqual([{ kind: 'presence', friendId: 'a', connected: false }]);
  });

  it('delivers in order per connection, rejects duplicates and stale messages', () => {
    const sim = createScenario({ world, scenarioId: 'roaming', seed: 5, startTime: START });
    sim.setViewerNetwork(NETWORK_PRESETS['mobile-weak']);
    for (const { id } of sim.snapshot()) sim.setNetwork(id, NETWORK_PRESETS['congress-wifi']);
    const store = new FriendStore();
    store.setFriends(sim.profiles());
    sim.onEvent((event) => store.apply(event, sim.now));
    sim.advance(120_000);
    const { stats } = sim.network();
    expect(stats.duplicated).toBeGreaterThan(0);
    expect(stats.rejectedOutdated + store.stats.outdated).toBeGreaterThanOrEqual(stats.duplicated);
    expect(stats.maxDelayMs).toBeGreaterThan(1_000);

    // A 20 s uplink is too slow: the server rejects everything as stale.
    const slow = createScenario({ world, scenarioId: 'roaming', seed: 5, startTime: START });
    for (const { id } of slow.snapshot()) slow.setNetwork(id, { latencyMs: 20_000 });
    slow.advance(60_000);
    expect(slow.network().stats.rejectedStale).toBeGreaterThan(0);
  });

  it('takes the elevator in the elevator scenario, never the stairs', () => {
    const sim = createScenario({ world, scenarioId: 'elevator', seed: 3, startTime: START });
    const levels = new Set<string>();
    let atLift = 0;
    let previous = sim.snapshot()[0]!.truth.levelId;
    for (let t = 0; t < 6000; t++) {
      sim.advance(100);
      const { levelId, point } = sim.snapshot()[0]!.truth;
      levels.add(levelId);
      const atDoors = Math.hypot(point[0] - 115, point[1] - 55) < 3;
      if (atDoors && t % 10 === 0) atLift++;
      // Floors change only at the elevator, never at the staircase at (60, 55).
      if (levelId !== previous) expect(atDoors).toBe(true);
      previous = levelId;
    }
    expect([...levels].sort()).toEqual(['L0', 'L1']);
    // At least one wait for the car (45 s) at the doors.
    expect(atLift).toBeGreaterThan(45);
  });

  it('shows a friend by link only after the safety number is compared', () => {
    const sim = createScenario({ world, scenarioId: 'invitation', seed: 4, startTime: START });
    const events: FriendEvent[] = [];
    sim.onEvent((event) => events.push(event));
    const pixel = () => sim.profiles().find((p) => p.id === 'sim-1');
    const aboutPixel = () => events.filter((e) => e.friendId === 'sim-1');

    sim.advance(10_000);
    expect(pixel()).toBeUndefined(); // not a friend yet
    sim.advance(20_000); // 0:30: accepted by link
    expect(pixel()).toMatchObject({ unverified: true });
    expect(aboutPixel()).toEqual([]);
    expect(sim.snapshot().find((a) => a.id === 'sim-1')!.friendship).toBe('unverified');
    sim.advance(20_000); // 0:50: verified at 0:45
    expect(pixel()).not.toHaveProperty('unverified');
    expect(aboutPixel()[0]).toEqual({ kind: 'presence', friendId: 'sim-1', connected: true });
    expect(aboutPixel().some((e) => e.kind === 'position')).toBe(true);
    // Otter, verified from the start, was seen all along.
    expect(events.find((e) => e.friendId === 'sim-0' && e.kind === 'position')).toBeDefined();
  });

  it('runs every scenario', () => {
    for (const scenario of scenarios) {
      const sim = createScenario({ world, scenarioId: scenario.id, seed: 9, startTime: START });
      sim.advance(120_000);
      expect(sim.snapshot().length, scenario.id).toBeGreaterThan(0);
    }
  });
});
