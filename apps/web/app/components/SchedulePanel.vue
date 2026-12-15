<script setup lang="ts">
import {
  isRunning,
  searchEvents,
  type MappedSchedule,
  type ScheduleEvent,
} from '@event-map/schedule';

const props = defineProps<{
  schedule: MappedSchedule;
  now: number;
  roomNames: ReadonlyMap<string, string>;
  format: { range(event: ScheduleEvent): string; day(at: string): string };
}>();
defineEmits<{ select: [event: ScheduleEvent]; close: [] }>();

const query = ref('');
const LIMIT = 150;
const UPCOMING_HOURS = 2;

const results = computed(() => {
  if (query.value.trim()) return searchEvents(props.schedule, query.value, props.roomNames);
  const until = props.now + UPCOMING_HOURS * 60 * 60_000;
  return props.schedule.events.filter(
    (e) =>
      isRunning(e, props.now) || (Date.parse(e.start) > props.now && Date.parse(e.start) <= until),
  );
});
</script>

<template>
  <aside class="schedule">
    <div class="head">
      <input v-model="query" type="search" placeholder="Search talks, speakers, rooms…" />
      <button class="close" aria-label="Close schedule" @click="$emit('close')">×</button>
    </div>
    <p class="hint">
      <template v-if="query.trim()">
        {{ results.length }} {{ results.length === 1 ? 'match' : 'matches' }}
      </template>
      <template v-else>Now and in the next {{ UPCOMING_HOURS }} hours</template>
    </p>
    <ul>
      <EventListItem
        v-for="event in results.slice(0, LIMIT)"
        :key="event.guid"
        :event="event"
        :now="now"
        :format="format"
        :show-day="!!query.trim()"
        :detail="roomNames.get(event.roomGuid)"
        :unmapped="!schedule.roomLocations[event.roomGuid]"
        @select="$emit('select', $event)"
      />
    </ul>
    <p v-if="results.length > LIMIT" class="hint">
      {{ results.length - LIMIT }} more; refine the search.
    </p>
  </aside>
</template>

<style scoped>
.schedule {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.head {
  display: flex;
  gap: 0.4rem;
}
input {
  flex: 1;
  font: inherit;
  padding: 0.4rem 0.6rem;
  border-radius: 6px;
  border: 1px solid rgb(255 255 255 / 0.15);
  background: rgb(0 0 0 / 0.25);
  color: inherit;
}
.close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 1.3rem;
  cursor: pointer;
}
.hint {
  margin: 0.4rem 0;
  font-size: 0.8rem;
  opacity: 0.6;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  min-height: 0;
}
</style>
