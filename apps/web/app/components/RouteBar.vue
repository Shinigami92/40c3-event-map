<script setup lang="ts">
import { routeSteps, type RouteResult, type RouteStep } from '@event-map/routing';

const props = defineProps<{
  targetName: string;
  result: RouteResult;
  levelName: (levelId: string) => string;
  /** The map has no walls and doors, so routes can cross them. */
  approximate: boolean;
  /** Shown instead of the route, for example when a friend's position is gone. */
  unavailable?: string | null;
}>();
defineEmits<{ close: []; step: [step: RouteStep] }>();

const steps = computed(() => (props.result.ok ? routeSteps(props.result.route) : []));
const minutes = computed(() =>
  props.result.ok ? Math.max(1, Math.round(props.result.route.durationSeconds / 60)) : 0,
);
const meters = (value: number) => `${Math.round(value / 5) * 5 || Math.round(value)} m`;

const ERRORS: Record<Exclude<RouteResult, { ok: true }>['reason'], string> = {
  'start-off-map': 'Your position is not on a walkable part of the map. Move it and try again.',
  'destination-off-map': 'This location is not on a walkable part of the map.',
  unreachable: 'No route found. The map data has no connection between these places.',
};

function describe(step: RouteStep, isLast: boolean): string {
  if (step.kind === 'stairs') {
    return `Take the stairs ${step.direction} to ${props.levelName(step.toLevelId)}`;
  }
  const where = props.levelName(step.levelId);
  return isLast
    ? `Walk ${meters(step.meters)} on ${where} to ${props.targetName}`
    : `Walk ${meters(step.meters)} on ${where}`;
}
</script>

<template>
  <section class="route" aria-label="Route">
    <div class="head">
      <span class="icon" aria-hidden="true">➜</span>
      <div class="summary">
        <strong>{{ targetName }}</strong>
        <span v-if="result.ok && !unavailable" class="numbers">
          {{ meters(result.route.lengthMeters) }} · about {{ minutes }} min
          <template v-if="result.route.transitions.length">
            · {{ result.route.transitions.length }}× stairs
          </template>
        </span>
      </div>
      <button class="close" aria-label="End route" @click="$emit('close')">×</button>
    </div>
    <p v-if="unavailable" class="error">{{ unavailable }}</p>
    <p v-else-if="!result.ok" class="error">{{ ERRORS[result.reason] }}</p>
    <template v-else>
      <details :open="steps.length > 1">
        <summary>Steps</summary>
        <ol>
          <li v-for="(step, i) in steps" :key="i">
            <button @click="$emit('step', step)">
              {{ describe(step, i === steps.length - 1) }}
            </button>
          </li>
        </ol>
      </details>
      <p v-if="approximate" class="note">
        Approximate: this map has no walls or doors, so the route may cross them. Follow the signs
        on site.
      </p>
    </template>
  </section>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
.icon {
  display: grid;
  place-items: center;
  width: 1.9rem;
  height: 1.9rem;
  border-radius: 50%;
  background: #22d3ee;
  color: #10131a;
  font-weight: 700;
  flex: none;
}
.summary {
  display: grid;
  flex: 1;
  min-width: 0;
}
.summary strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.numbers {
  font-size: 0.85rem;
  opacity: 0.8;
}
.close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 1.3rem;
  cursor: pointer;
}
details {
  margin-top: 0.35rem;
  font-size: 0.9rem;
}
summary {
  cursor: pointer;
  opacity: 0.8;
  font-size: 0.85rem;
}
ol {
  margin: 0.25rem 0 0;
  padding-left: 1.4rem;
}
li button {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: 0.15rem 0;
  cursor: pointer;
}
li button:hover {
  text-decoration: underline;
}
.error {
  margin: 0.35rem 0 0;
  font-size: 0.85rem;
  color: #ff8a80;
}
.note {
  margin: 0.35rem 0 0;
  font-size: 0.75rem;
  color: #f4c84a;
}
</style>
