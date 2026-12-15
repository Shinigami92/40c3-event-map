import type { Random } from './random.ts';

/*
 * Network conditions (SPEC.md §8.4).
 *
 * The app talks to the server over a WebSocket, which runs over TCP. TCP does not lose or
 * reorder messages within a connection: a lost packet is sent again, so loss shows up as
 * delay, and a delayed message holds up the ones behind it. Messages are really lost only
 * when a connection drops. Duplicates come from the application resending a message it
 * believes was lost (for example around a reconnect).
 */

export interface NetworkConditions {
  /** One-way base latency in ms. */
  latencyMs: number;
  /** Random extra latency, uniform in [0, jitterMs]. */
  jitterMs: number;
  /** Probability that a packet is lost and must be retransmitted. */
  lossProbability: number;
  /** Probability that a message is delivered a second time, a little later. */
  duplicateProbability: number;
}

export const NETWORK_PRESETS = {
  good: { latencyMs: 20, jitterMs: 15, lossProbability: 0, duplicateProbability: 0 },
  'congress-wifi': {
    latencyMs: 60,
    jitterMs: 250,
    lossProbability: 0.05,
    duplicateProbability: 0.01,
  },
  'mobile-weak': {
    latencyMs: 180,
    jitterMs: 600,
    lossProbability: 0.15,
    duplicateProbability: 0.03,
  },
} as const satisfies Record<string, NetworkConditions>;

export type NetworkPreset = keyof typeof NETWORK_PRESETS;

/** The preset these conditions match, or null if they were changed by hand. */
export function presetOf(conditions: NetworkConditions): NetworkPreset | null {
  for (const [name, preset] of Object.entries(NETWORK_PRESETS)) {
    if (
      preset.latencyMs === conditions.latencyMs &&
      preset.jitterMs === conditions.jitterMs &&
      preset.lossProbability === conditions.lossProbability &&
      preset.duplicateProbability === conditions.duplicateProbability
    ) {
      return name as NetworkPreset;
    }
  }
  return null;
}

/** First TCP retransmission timeout; it doubles for each further loss of the same packet. */
const RETRANSMIT_MS = 300;
const MAX_RETRANSMITS = 4;

/** One direction of one connection: in order, with loss turned into delay. */
export class Link {
  conditions: NetworkConditions;
  #random: Random;
  #lastArrival = -Infinity;

  constructor(random: Random, conditions: NetworkConditions) {
    this.#random = random;
    this.conditions = { ...conditions };
  }

  /** Arrival times (ms) for a message sent at `sentAt`; two if it gets duplicated. */
  schedule(sentAt: number): number[] {
    const c = this.conditions;
    let delay = c.latencyMs + this.#random.next() * c.jitterMs;
    for (let k = 0; k < MAX_RETRANSMITS && this.#random.chance(c.lossProbability); k++) {
      delay += RETRANSMIT_MS * 2 ** k;
    }
    // In order: nothing overtakes a message that is still on its way.
    const arrival = Math.max(this.#lastArrival, sentAt + delay);
    this.#lastArrival = arrival;
    return this.#random.chance(c.duplicateProbability)
      ? [arrival, arrival + this.#random.range(500, 3_000)]
      : [arrival];
  }

  /** A new connection starts empty. */
  reset(): void {
    this.#lastArrival = -Infinity;
  }
}

/** SPEC.md §13: reconnect with exponential backoff, with jitter, at most every 30 s. */
export function backoffMs(attempt: number, random: Random): number {
  const base = Math.min(30_000, 1_000 * 2 ** attempt);
  return base * random.range(0.5, 1);
}
