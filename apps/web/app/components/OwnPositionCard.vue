<script setup lang="ts">
import {
  fixAgeMinutes,
  isPossiblyOutdated,
  MANUAL_ACCURACY,
  positionAgeMinutes,
  type Position,
} from '@event-map/positioning';
import IconWalk from '~icons/lucide/footprints';
import IconLocate from '~icons/lucide/locate';
import IconLocateOn from '~icons/lucide/locate-fixed';
import IconTap from '~icons/lucide/map-pin';
import IconForget from '~icons/lucide/map-pin-x';

const props = defineProps<{
  position: Position;
  /** Real time, not the simulated event clock. */
  now: number;
  levelName: string;
  nearName: string | null;
  /** The last placement missed the known floor outline. */
  offFloor: boolean;
  /** The device's location can be used (a browser with geolocation, a georeferenced map). */
  locationAvailable: boolean;
  /** The position keeps being updated from the device's location. */
  locationUpdates: boolean;
  /** Why the last location reading did not move the position, or that updates stopped. */
  locationNote: string | null;
}>();
defineEmits<{
  move: [];
  confirm: [];
  clear: [];
  accuracy: [meters: number];
  follow: [];
  locationUpdates: [on: boolean];
}>();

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
      <span class="tag">{{
        position.source === 'steps'
          ? 'moved by your steps'
          : position.source === 'location'
            ? "from your phone's location"
            : 'set manually'
      }}</span>
      <span v-if="locationUpdates" class="tag live">live</span>
      {{ position.source === 'steps' ? `set ${age}` : age }} · only on this device
    </p>
    <div class="facts">
      <p class="where">
        <strong>{{ levelName }}</strong><template v-if="nearName"> · near {{ nearName }}</template>
      </p>
      <span class="accuracy" role="group" aria-label="Accuracy">
        <button
          :disabled="smaller === undefined"
          aria-label="More precise"
          @click="$emit('accuracy', smaller ?? MANUAL_ACCURACY.min)"
        >
          −
        </button>
        <span class="value">±&nbsp;{{ Math.round(position.accuracyMeters) }}&nbsp;m</span>
        <button
          :disabled="larger === undefined"
          aria-label="Less precise"
          @click="$emit('accuracy', larger ?? MANUAL_ACCURACY.max)"
        >
          +
        </button>
      </span>
    </div>
    <p v-if="locationNote" class="note-line">{{ locationNote }}</p>
    <p v-if="outdated" class="warning">
      Set a while ago: others would see an old position.
      <button class="inline" @click="$emit('confirm')">I'm still here</button>
    </p>
    <p v-if="offFloor" class="warning">
      Outside the mapped floor area. Floors in this map are approximate, so it may still be right.
    </p>
    <div class="actions">
      <button class="primary" @click="$emit('move')">
        <IconTap aria-hidden="true" /><span>Tap new spot</span>
      </button>
      <button
        title="The view follows you: it turns with the compass and your steps move your position. The phone asks for access to motion sensors."
        @click="$emit('follow')"
      >
        <IconWalk aria-hidden="true" /><span>Walk mode</span>
      </button>
      <button class="danger" @click="$emit('clear')">
        <IconForget aria-hidden="true" /><span>Forget position</span>
      </button>
      <!-- A switch: the label stays, the switch and the icon show whether it is on. -->
      <button
        v-if="locationAvailable"
        class="toggle"
        :class="{ on: locationUpdates }"
        role="switch"
        :aria-checked="locationUpdates"
        title="Moves your position with your phone's location while the app is open. Indoors it is often too imprecise; uses more battery."
        @click="$emit('locationUpdates', !locationUpdates)"
      >
        <component :is="locationUpdates ? IconLocateOn : IconLocate" aria-hidden="true" />
        <span>Use phone location</span>
        <i class="switch" aria-hidden="true" />
      </button>
    </div>
  </section>
</template>

<style scoped>
h2 {
  margin: 0 1.5rem 0.15rem 0;
  font-size: 1.05rem;
}
p {
  margin: 0;
}
.source {
  font-size: 0.8rem;
  opacity: 0.85;
}
.tag {
  font-size: 0.68rem;
  font-weight: 600;
  text-transform: uppercase;
  border-radius: calc(4px * var(--rounding));
  padding: 0.05rem 0.35rem;
  margin-right: 0.25rem;
  background: #2b8cff;
  color: #fff;
}
.tag.live {
  background: transparent;
  border: 1px solid #2b8cff;
  color: #8ec5ff;
}
.facts {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin: 0.5rem 0;
  font-size: 0.9rem;
}
.where {
  min-width: 0;
}
.accuracy {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  flex-shrink: 0;
}
.accuracy .value {
  min-width: 3.2rem;
  text-align: center;
}
.accuracy button {
  width: 1.8rem;
  height: 1.8rem;
  border-radius: calc(6px * var(--rounding));
  border: 1px solid rgb(255 255 255 / 0.2);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
/* Touch screens make buttons 2.75rem high; keep these square. */
@media (pointer: coarse) {
  .accuracy button {
    width: 2.75rem;
  }
}
.accuracy button:disabled {
  opacity: 0.3;
  cursor: default;
}
.warning,
.note-line {
  margin-bottom: 0.5rem;
  font-size: 0.85rem;
}
.warning {
  color: #f4c84a;
}
.note-line {
  opacity: 0.8;
}
.inline {
  border: 0;
  padding: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}
/* Two equal columns; an odd last button takes the whole row. */
.actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.4rem;
}
.actions button:last-child:nth-child(odd) {
  grid-column: 1 / -1;
}
.actions button {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  border: 1px solid rgb(255 255 255 / 0.2);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.9rem;
  line-height: 1.2;
  text-align: left;
  border-radius: calc(6px * var(--rounding));
  padding: 0.35rem 0.5rem;
  cursor: pointer;
}
.actions button > svg {
  flex: none;
  width: 1.05rem;
  height: 1.05rem;
}
.actions button > span {
  flex: 1;
}
.actions button.on {
  border-color: #2b8cff;
  color: #8ec5ff;
  background: rgb(43 140 255 / 0.12);
}
/* A small on/off switch at the end of the button. */
.switch {
  flex: none;
  position: relative;
  width: 1.9rem;
  height: 1.1rem;
  border-radius: calc(1rem * var(--rounding));
  background: rgb(255 255 255 / 0.18);
  transition: background-color 0.15s;
}
.switch::after {
  content: '';
  position: absolute;
  top: 0.15rem;
  left: 0.15rem;
  width: 0.8rem;
  height: 0.8rem;
  border-radius: calc(1rem * var(--rounding));
  background: #c9ced8;
  transition:
    transform 0.15s,
    background-color 0.15s;
}
.on .switch {
  background: #2b8cff;
}
.on .switch::after {
  transform: translateX(0.8rem);
  background: #fff;
}
@media (prefers-reduced-motion: reduce) {
  .switch,
  .switch::after {
    transition: none;
  }
}
/* As "Delete identity…" in the Friends panel. */
.actions button.danger {
  border-color: rgb(255 138 138 / 0.6);
  color: #ff8a8a;
}
.actions .primary {
  background: #2b8cff;
  border-color: transparent;
  color: #fff;
}
</style>
