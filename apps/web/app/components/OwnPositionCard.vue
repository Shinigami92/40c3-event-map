<script setup lang="ts">
import {
  fixAgeMinutes,
  isPossiblyOutdated,
  MANUAL_ACCURACY,
  positionAgeMinutes,
  type Position,
} from '@event-map/positioning';

const props = defineProps<{
  position: Position;
  /** Real time, not the simulated event clock. */
  now: number;
  levelName: string;
  nearName: string | null;
  /** The last placement missed the known floor outline. */
  offFloor: boolean;
}>();
defineEmits<{ move: []; confirm: []; clear: []; accuracy: [meters: number]; follow: [] }>();

const STEPS = [2, 5, 10, 20, 50];
const age = computed(() => {
  const minutes = Math.floor(
    props.position.source === 'steps'
      ? fixAgeMinutes(props.position, props.now)
      : positionAgeMinutes(props.position, props.now),
  );
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min ago`;
});
const outdated = computed(() => isPossiblyOutdated(props.position, props.now));
const smaller = computed(() => [...STEPS].reverse().find((s) => s < props.position.accuracyMeters));
const larger = computed(() => STEPS.find((s) => s > props.position.accuracyMeters));
</script>

<template>
  <section class="own">
    <h2>Your position</h2>
    <p class="source">
      <template v-if="position.source === 'steps'">
        <span class="tag">moved by your steps</span>
        since you set it {{ age }}
      </template>
      <template v-else-if="position.source === 'location'">
        <span class="tag">from your phone's location</span>
        {{ age }}
      </template>
      <template v-else>
        <span class="tag">set manually</span>
        {{ age }}
      </template>
    </p>
    <dl>
      <dt>Level</dt>
      <dd>{{ levelName }}</dd>
      <template v-if="nearName">
        <dt>Near</dt>
        <dd>{{ nearName }}</dd>
      </template>
      <dt>Accuracy</dt>
      <dd class="accuracy">
        <button
          :disabled="smaller === undefined"
          aria-label="More precise"
          @click="$emit('accuracy', smaller ?? MANUAL_ACCURACY.min)"
        >
          −
        </button>
        ± {{ Math.round(position.accuracyMeters) }} m
        <button
          :disabled="larger === undefined"
          aria-label="Less precise"
          @click="$emit('accuracy', larger ?? MANUAL_ACCURACY.max)"
        >
          +
        </button>
      </dd>
    </dl>
    <p v-if="outdated" class="warning">
      Set a while ago. Are you still here? Others would see an old position.
    </p>
    <p v-if="offFloor" class="warning">
      This spot is outside the mapped floor area. Floors in this development map are approximate, so
      this may still be right.
    </p>
    <div class="actions">
      <button class="primary" @click="$emit('move')">Move</button>
      <button
        title="Uses the compass and counts your steps; the phone asks for access to motion sensors"
        @click="$emit('follow')"
      >
        Follow my steps
      </button>
      <button v-if="outdated" @click="$emit('confirm')">I'm still here</button>
      <button @click="$emit('clear')">Remove</button>
    </div>
    <p class="note">Stays on this device. Sharing with friends comes later.</p>
  </section>
</template>

<style scoped>
h2 {
  margin: 0 1.5rem 0.2rem 0;
  font-size: 1.1rem;
}
.source {
  margin: 0 0 0.5rem;
  font-size: 0.85rem;
  opacity: 0.85;
}
.tag {
  font-size: 0.7rem;
  font-weight: 600;
  text-transform: uppercase;
  border-radius: 4px;
  padding: 0.05rem 0.35rem;
  margin-right: 0.3rem;
  background: #2b8cff;
  color: #fff;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.25rem 0.75rem;
  margin: 0 0 0.5rem;
  font-size: 0.9rem;
  align-items: center;
}
dt {
  opacity: 0.6;
}
dd {
  margin: 0;
}
.accuracy button {
  width: 1.8rem;
  height: 1.8rem;
  border-radius: 6px;
  border: 1px solid rgb(255 255 255 / 0.2);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.accuracy button:disabled {
  opacity: 0.3;
  cursor: default;
}
.warning {
  margin: 0 0 0.5rem;
  font-size: 0.85rem;
  color: #f4c84a;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.actions button {
  border: 1px solid rgb(255 255 255 / 0.2);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.9rem;
  border-radius: 6px;
  padding: 0.35rem 0.8rem;
  cursor: pointer;
}
.actions .primary {
  background: #2b8cff;
  border-color: transparent;
  color: #fff;
}
.note {
  margin: 0.5rem 0 0;
  font-size: 0.75rem;
  opacity: 0.6;
}
</style>
