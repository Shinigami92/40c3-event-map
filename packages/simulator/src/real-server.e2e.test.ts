import { FriendStore, type FriendEvent } from '@event-map/positioning';
import { buildNavGrid } from '@event-map/routing';
import { describe, expect, it } from 'vitest';
import { RealServerBridge } from './real-server.ts';
import { Simulation, TICK_MS } from './simulation.ts';
import { testModel } from './test-model.ts';
import { createWorld } from './world.ts';

/*
 * SPEC.md §8.3: simulated attendees through the real server. Runs only against a server
 * started with `--features dev-auth`: `pnpm test:server` builds and starts one.
 */
const SERVER = process.env['EVENT_MAP_SERVER_URL'];
const ORIGIN = 'http://localhost:3040';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!SERVER)('simulation through the real server', () => {
  it('delivers presence, positions, held positions and stops', { timeout: 30_000 }, async () => {
    const world = createWorld(testModel, buildNavGrid(testModel));
    const startTime = Date.UTC(2025, 11, 28, 13, 0);
    const sim = new Simulation({
      world,
      seed: 1,
      startTime,
      transport: 'external',
      attendees: [
        {
          id: 'otter',
          name: 'Otter',
          color: 0xff9f43,
          start: { levelId: 'L0', point: [10, 10] },
          speed: 1.2,
          behavior: { kind: 'wander', pauseSeconds: [0, 1] },
        },
        {
          id: 'pixel',
          name: 'Pixel',
          color: 0x2ecc71,
          start: { levelId: 'L1', point: [100, 40] },
          speed: 1.2,
          behavior: { kind: 'stationary' },
        },
      ],
    });
    const store = new FriendStore();
    store.setFriends(sim.profiles());
    const events: FriendEvent[] = [];
    const bridge = new RealServerBridge({
      sim,
      baseUrl: SERVER!,
      createSocket: (url) => new WebSocket(url, { headers: { origin: ORIGIN } } as never),
      onEvent: (event) => {
        events.push(event);
        store.apply(event, sim.now);
      },
    });

    // Real time: the server checks message ages against its clock.
    let last = performance.now();
    const run = async (ms: number) => {
      const until = performance.now() + ms;
      while (performance.now() < until) {
        await wait(TICK_MS);
        const now = performance.now();
        sim.advance(now - last);
        last = now;
      }
    };
    const statuses = () =>
      Object.fromEntries(store.view(sim.now).map((f) => [f.profile.id, f.status]));

    try {
      await run(4_000);
      expect(bridge.snapshot().viewer.state).toBe('connected');
      expect(bridge.snapshot().attendeesConnected).toBe(2);
      expect(statuses()).toEqual({ otter: 'live', pixel: 'live' });
      expect(events).toContainEqual({ kind: 'presence', friendId: 'pixel', connected: true });
      const otter = store.view(sim.now).find((f) => f.profile.id === 'otter')!;
      const truth = sim.snapshot().find((a) => a.id === 'otter')!.truth;
      expect(otter.position!.levelId).toBe(truth.levelId);
      // Delivered within a second of simulated time.
      expect(sim.now - otter.position!.timestamp).toBeLessThan(2_000);

      // This device goes offline and comes back: it gets the held positions.
      sim.setViewerOnline(false);
      expect(bridge.snapshot().viewer.state).toBe('offline');
      await run(1_000);
      sim.setViewerOnline(true);
      await run(2_500);
      expect(events.some((e) => e.kind === 'position' && e.held)).toBe(true);

      // Pixel stops sharing: the position disappears at once.
      sim.setSharing('pixel', false);
      await run(500);
      expect(statuses()['pixel']).toBe('hidden');
      // Pixel no longer appears online either.
      expect(events.slice(-2)).toEqual([
        { kind: 'stopped', friendId: 'pixel' },
        { kind: 'presence', friendId: 'pixel', connected: false },
      ]);
      expect(bridge.snapshot().stats.rejected).toEqual({});
    } finally {
      bridge.dispose();
    }
  });
});
