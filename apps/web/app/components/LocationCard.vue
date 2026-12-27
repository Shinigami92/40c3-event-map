<script setup lang="ts">
import type { LocationAgenda, ScheduleEvent } from '@event-map/schedule';
import IconPin from '~icons/lucide/map-pin';

defineProps<{
  name: string;
  subtitle: string;
  groups: string[];
  /** Schedule rooms placed at this location. */
  rooms: string[];
  agenda: LocationAgenda | null;
  now: number;
  format: { range(event: ScheduleEvent): string; day(at: string): string };
  roomName(event: ScheduleEvent): string;
  /** The location has a place on the map: a route can lead there and the user can be there. */
  onMap: boolean;
}>();
defineEmits<{ selectEvent: [event: ScheduleEvent]; route: []; here: [] }>();
</script>

<template>
  <section class="location">
    <h2>{{ name }}</h2>
    <p class="subtitle">{{ subtitle }}</p>
    <div v-if="onMap" class="actions">
      <button class="route" @click="$emit('route')">➜ Route here</button>
      <button title="Set my position to this place" @click="$emit('here')">
        <IconPin aria-hidden="true" />I'm here
      </button>
    </div>
    <p v-if="groups.length" class="meta">{{ groups.join(', ') }}</p>
    <p v-if="rooms.length" class="meta">Schedule: {{ rooms.join(', ') }}</p>

    <template v-if="agenda">
      <template v-if="agenda.current.length">
        <h3>Now</h3>
        <ul>
          <EventListItem
            v-for="event in agenda.current"
            :key="event.guid"
            :event="event"
            :now="now"
            :format="format"
            :detail="rooms.length > 1 ? roomName(event) : undefined"
            @select="$emit('selectEvent', $event)"
          />
        </ul>
      </template>
      <template v-if="agenda.next.length">
        <h3>Next</h3>
        <ul>
          <EventListItem
            v-for="event in agenda.next"
            :key="event.guid"
            :event="event"
            :now="now"
            :format="format"
            :show-day="format.day(event.start) !== format.day(new Date(now).toISOString())"
            :detail="rooms.length > 1 ? roomName(event) : undefined"
            @select="$emit('selectEvent', $event)"
          />
        </ul>
      </template>
      <details v-if="agenda.day.length && agenda.dayInfo">
        <summary>Day {{ agenda.dayInfo.index }}: {{ agenda.day.length }} events</summary>
        <ul>
          <EventListItem
            v-for="event in agenda.day"
            :key="event.guid"
            :event="event"
            :now="now"
            :format="format"
            :detail="rooms.length > 1 ? roomName(event) : undefined"
            @select="$emit('selectEvent', $event)"
          />
        </ul>
      </details>
      <p v-if="!agenda.current.length && !agenda.next.length" class="meta">No more events here.</p>
    </template>
  </section>
</template>

<style scoped>
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin: 0.4rem 0 0.2rem;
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
h2 {
  margin: 0 1.5rem 0.1rem 0;
  font-size: var(--text-xl);
}
h3 {
  margin: 0.6rem 0 0.2rem;
  font-size: var(--text-sm);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  opacity: 0.6;
}
.subtitle,
.meta {
  margin: 0;
  font-size: var(--text-md);
  opacity: 0.7;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
details {
  margin-top: 0.6rem;
}
summary {
  cursor: pointer;
  font-size: var(--text-md);
  opacity: 0.8;
}
</style>
