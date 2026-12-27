<script setup lang="ts">
import { isRunning, webUrl, type ScheduleEvent } from '@event-map/schedule';
import IconPin from '~icons/lucide/map-pin';

const props = defineProps<{
  event: ScheduleEvent;
  now: number;
  roomName: string;
  /** Name of the map location, or null if the room is not on the map. */
  locationName: string | null;
  format: {
    range(event: ScheduleEvent): string;
    day(at: string): string;
    durationMinutes(event: ScheduleEvent): number;
  };
}>();
defineEmits<{
  back: [];
  showOnMap: [event: ScheduleEvent];
  route: [event: ScheduleEvent];
  here: [event: ScheduleEvent];
}>();

const running = computed(() => isRunning(props.event, props.now));
// Checked again here: the schedule comes from outside, and a `javascript:` link would run.
const link = computed(() => props.event.url && webUrl(props.event.url));
</script>

<template>
  <article class="event">
    <button class="back" @click="$emit('back')">‹ Back</button>
    <h2>{{ event.title }}</h2>
    <p v-if="event.subtitle" class="subtitle">{{ event.subtitle }}</p>
    <p class="when">
      <span v-if="running" class="now">now</span>
      {{ format.day(event.start) }}, {{ format.range(event) }} ({{ format.durationMinutes(event) }}
      min)
    </p>
    <dl>
      <dt>Room</dt>
      <dd>
        {{ roomName }}
        <span v-if="!locationName" class="muted">not on the map</span>
      </dd>
      <template v-if="event.persons.length">
        <dt>Speakers</dt>
        <dd>{{ event.persons.join(', ') }}</dd>
      </template>
      <template v-if="event.track">
        <dt>Track</dt>
        <dd>{{ event.track }}</dd>
      </template>
      <template v-if="event.language">
        <dt>Language</dt>
        <dd>{{ event.language }}</dd>
      </template>
    </dl>
    <div v-if="locationName" class="actions">
      <button class="route" @click="$emit('route', event)">➜ Route here</button>
      <button title="Set my position to this room" @click="$emit('here', event)">
        <IconPin aria-hidden="true" />I'm here
      </button>
      <button @click="$emit('showOnMap', event)">Show on map</button>
    </div>
    <p v-if="event.abstract" class="abstract">{{ event.abstract }}</p>
    <a v-if="link" :href="link" target="_blank" rel="noopener noreferrer">
      Official event page ↗
    </a>
  </article>
</template>

<style scoped>
.event h2 {
  margin: 0.3rem 1.5rem 0.2rem 0;
  font-size: var(--text-xl);
}
.subtitle {
  margin: 0 0 0.3rem;
  opacity: 0.8;
}
.when {
  margin: 0 0 0.5rem;
  font-size: var(--text-base);
}
.now {
  font-size: var(--text-xs);
  font-weight: 600;
  text-transform: uppercase;
  border-radius: calc(4px * var(--rounding));
  padding: 0 0.3rem;
  background: var(--color-now);
  color: var(--color-white);
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.15rem 0.75rem;
  margin: 0 0 0.5rem;
  font-size: var(--text-base);
}
dt {
  opacity: 0.6;
}
dd {
  margin: 0;
}
.abstract {
  white-space: pre-line;
  font-size: var(--text-base);
  line-height: 1.4;
  margin: 0 0 0.5rem;
}
a {
  color: var(--color-link);
}
@media (pointer: coarse) {
  a {
    display: inline-block;
    padding-block: 0.75rem;
  }
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin: 0 0 0.6rem;
}
.actions button {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  border: 1px solid var(--tint-4);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--text-base);
  border-radius: calc(6px * var(--rounding));
  padding: 0.35rem 0.8rem;
  cursor: pointer;
}
.actions .route {
  background: var(--color-primary);
  color: var(--color-ink);
  border-color: transparent;
  font-weight: 600;
}
.back {
  border: 0;
  background: transparent;
  font: inherit;
  padding: 0;
  cursor: pointer;
}
.back {
  color: inherit;
  opacity: 0.7;
  font-size: var(--text-md);
}
.muted {
  opacity: 0.6;
  margin-left: 0.4rem;
}
</style>
