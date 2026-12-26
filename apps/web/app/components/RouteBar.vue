<script setup lang="ts">
import {
  routeSteps,
  type LandmarkIndex,
  type RouteResult,
  type RouteStep,
} from '@event-map/routing';
import type { RoutePreferences } from '../composables/useRoutePreferences';

const props = defineProps<{
  targetName: string;
  result: RouteResult;
  levelName: (levelId: string) => string;
  /** The map has no walls and doors, so routes can cross them. */
  approximate: boolean;
  /** Shown instead of the route, for example when a friend's position is gone. */
  unavailable?: string | null;
  /** Whether the map knows any elevators (otherwise the elevator option is hidden). */
  elevatorsKnown: boolean;
  /** Names the places that steps pass, if given. */
  landmarks?: LandmarkIndex | undefined;
  /** Phones: the steps start folded and show only the next one, so the map stays visible. */
  compact?: boolean;
}>();
defineEmits<{ close: []; step: [step: RouteStep] }>();
const preferences = defineModel<RoutePreferences>('preferences', { required: true });

const set = (key: keyof RoutePreferences, event: Event) => {
  preferences.value = { ...preferences.value, [key]: (event.target as HTMLInputElement).checked };
};

const steps = computed(() =>
  props.result.ok ? routeSteps(props.result.route, props.landmarks) : [],
);
const minutes = computed(() =>
  props.result.ok ? Math.max(1, Math.round(props.result.route.durationSeconds / 60)) : 0,
);
const meters = (value: number) => `${Math.round(value / 5) * 5 || Math.round(value)} m`;

const stepsOpen = ref(!props.compact && steps.value.length > 1);
const onToggle = (event: Event) => (stepsOpen.value = (event.target as HTMLDetailsElement).open);

const ERRORS: Record<Exclude<RouteResult, { ok: true }>['reason'], string> = {
  'start-off-map': 'Your position is not on a walkable part of the map. Move it and try again.',
  'destination-off-map': 'This location is not on a walkable part of the map.',
  unreachable: 'No route found. The map data has no connection between these places.',
};

const errorText = computed(() => {
  if (props.result.ok) return '';
  if (props.result.reason !== 'unreachable') return ERRORS[props.result.reason];
  const { stepFree, elevators } = preferences.value;
  // Some floors have no public stairs on the map, only elevators.
  if (props.elevatorsKnown && !elevators) {
    return `No ${stepFree ? 'step-free ' : ''}route found without elevators. Allowing elevators may help, but they can be locked.`;
  }
  if (!stepFree) return ERRORS.unreachable;
  return 'No step-free route found in the map data. Ask a helper on site.';
});

const counts = computed(() => {
  if (!props.result.ok) return '';
  const transitions = props.result.route.transitions;
  const stairs = transitions.filter((t) => t.kind === 'stairs').length;
  const elevators = transitions.length - stairs;
  return [
    stairs ? `${stairs}× stairs` : '',
    elevators ? `${elevators}× elevator` : '',
    props.result.route.stepFree ? 'step-free' : '',
  ]
    .filter(Boolean)
    .join(' · ');
});
const usesElevator = computed(
  () => props.result.ok && props.result.route.transitions.some((t) => t.kind === 'elevator'),
);

/** `brief`: without the places passed, for the one line a folded route shows. */
function describe(step: RouteStep, isLast: boolean, brief = false): string {
  if (step.kind === 'stairs') {
    const near = step.near ? ` near ${step.near}` : '';
    return `Take the stairs${near} ${step.direction} to ${props.levelName(step.toLevelId)}`;
  }
  if (step.kind === 'elevator') {
    return `Take ${step.name} ${step.direction} to ${props.levelName(step.toLevelId)}`;
  }
  const where = props.levelName(step.levelId);
  const via = brief ? [] : (step.via ?? []).filter((name) => name !== props.targetName);
  const past = via.length ? ` via ${via.join(' and ')}` : '';
  return isLast
    ? `Walk ${meters(step.meters)} on ${where}${past} to ${props.targetName}`
    : `Walk ${meters(step.meters)} on ${where}${past}`;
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
          <template v-if="counts"> · {{ counts }}</template>
        </span>
      </div>
      <button class="close" aria-label="End route" @click="$emit('close')">×</button>
    </div>
    <div v-if="!unavailable" class="options">
      <label
        ><input type="checkbox" :checked="preferences.stepFree" @change="set('stepFree', $event)" />
        Step-free</label
      >
      <label v-if="elevatorsKnown" title="Elevators come from public map data and may be locked"
        ><input
          type="checkbox"
          :checked="preferences.elevators"
          @change="set('elevators', $event)"
        />
        Use elevators</label
      >
    </div>
    <template v-if="unavailable">
      <p class="error">{{ unavailable }}</p>
      <button class="end" @click="$emit('close')">End route</button>
    </template>
    <p v-else-if="!result.ok" class="error">{{ errorText }}</p>
    <template v-else>
      <details :open="stepsOpen" @toggle="onToggle">
        <summary>
          <template v-if="stepsOpen || !steps[0]">Steps</template>
          <template v-else>
            <span class="next">{{ describe(steps[0], steps.length === 1, true) }}</span>
            <span v-if="steps.length > 1" class="more"> · {{ steps.length - 1 }} more</span>
          </template>
        </summary>
        <ol>
          <li v-for="(step, i) in steps" :key="i">
            <button @click="$emit('step', step)">
              {{ describe(step, i === steps.length - 1) }}
            </button>
          </li>
        </ol>
      </details>
      <p v-if="usesElevator && (!compact || stepsOpen)" class="note">
        Elevators are taken from public map data and are not confirmed: they may be locked or
        staff-operated. Ask a helper if one is closed.
      </p>
      <p v-if="result.route.stepFree && (!compact || stepsOpen)" class="note">
        Step-free as far as the map data knows: it marks stairs, but small steps and thresholds may
        be missing.
      </p>
      <p v-if="approximate && (!compact || stepsOpen)" class="note">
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
  background: var(--color-route);
  color: var(--color-ink);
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
  font-size: var(--text-md);
  opacity: 0.8;
}
.close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: var(--text-2xl);
  cursor: pointer;
}
.options {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem 0.9rem;
  margin-top: 0.35rem;
  font-size: var(--text-md);
}
.options label {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  cursor: pointer;
}
details {
  margin-top: 0.35rem;
  font-size: var(--text-base);
}
summary {
  cursor: pointer;
  color: color-mix(in srgb, var(--color-text) 80%, transparent);
  font-size: var(--text-md);
}
ol {
  margin: 0.25rem 0 0;
  padding-left: 1.4rem;
}
li button {
  /* A block, so the list number stands at the first line, not the last. */
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: 0.15rem 0;
  cursor: pointer;
}
@media (hover: hover) {
  li button:hover {
    text-decoration: underline;
  }
}
summary .next {
  color: var(--color-white);
}
summary .more {
  white-space: nowrap;
}
.error {
  margin: 0.35rem 0 0;
  font-size: var(--text-md);
  color: var(--color-danger);
}
.end {
  margin-top: 0.45rem;
  border: 1px solid var(--tint-4);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--text-md);
  border-radius: calc(6px * var(--rounding));
  padding: 0.3rem 0.7rem;
  cursor: pointer;
}
.note {
  margin: 0.35rem 0 0;
  font-size: var(--text-xs);
  color: var(--color-warn);
}
</style>
