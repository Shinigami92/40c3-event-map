<script setup lang="ts">
import {
  conferenceDayAt,
  searchEvents,
  zonedTime,
  type MappedSchedule,
  type ScheduleEvent,
} from '@event-map/schedule';

const props = defineProps<{
  schedule: MappedSchedule;
  now: number;
  /** Whether `now` follows the real time or was picked (simulated). */
  live: boolean;
  roomNames: ReadonlyMap<string, string>;
  format: {
    range(event: ScheduleEvent): string;
    day(at: string | number): string;
    time(at: string | number): string;
    dayTime(at: string | number): string;
  };
  /** Set when the schedule is this device's offline copy: when it was stored. */
  offlineSince: string | null;
}>();
const emit = defineEmits<{
  select: [event: ScheduleEvent];
  close: [];
  simulate: [at: number];
  live: [];
}>();

const updated = computed(() => {
  const at = new Date(props.schedule.generatedAt);
  return at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
});
const storedAt = computed(() =>
  props.offlineSince
    ? new Date(props.offlineSince).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : null,
);

const query = ref('');
const SEARCH_LIMIT = 150;
const ms = (iso: string) => Date.parse(iso);

/** The conference day at `at`; before the event the first, after it the last. */
function dayIndexAt(at: number): number {
  const days = props.schedule.days;
  const day = conferenceDayAt(days, at);
  if (day) return days.indexOf(day);
  const next = days.findIndex((d) => ms(d.start) > at);
  return next === -1 ? days.length - 1 : next;
}

/** The day whose talks are listed. Tabs change it; it starts at the day the map shows. */
const viewIndex = ref(dayIndexAt(props.now));
const viewDay = computed(() => props.schedule.days[viewIndex.value]);
const dayStart = computed(() => (viewDay.value ? ms(viewDay.value.start) : 0));
const dayEnd = computed(() => (viewDay.value ? ms(viewDay.value.end) - 60_000 : 0));
/** "Sat 27" from "Sat 27 Dec". */
const shortDay = (iso: string) => props.format.day(iso).split(' ').slice(0, 2).join(' ');

/**
 * Shows another day. A picked (simulated) time moves along to the same time of day there, so
 * the map matches the list; the real time stays real.
 */
function selectDay(index: number) {
  viewIndex.value = index;
  const day = props.schedule.days[index];
  if (props.live || !day) return;
  const at = zonedTime(day.date, props.format.time(props.now), props.schedule.timeZone);
  emit('simulate', Math.min(dayEnd.value, Math.max(dayStart.value, at)));
}

function goLive() {
  emit('live');
  // The real time may be on another day (or outside the event).
  nextTick(() => (viewIndex.value = dayIndexAt(props.now)));
}

const timeOpen = ref(false);

const results = computed(() => {
  if (query.value.trim()) {
    return searchEvents(props.schedule, query.value, props.roomNames).slice(0, SEARCH_LIMIT);
  }
  return props.schedule.events.filter(
    (e) => ms(e.start) >= dayStart.value && ms(e.start) < dayEnd.value + 60_000,
  );
});
const searchCount = computed(() =>
  query.value.trim() ? searchEvents(props.schedule, query.value, props.roomNames).length : 0,
);

/**
 * Scrolls the day's list to what is on at the time the map shows: the first talk that has not
 * ended and started less than an hour before, so day-long workshops do not keep it at the top.
 */
const list = ref<HTMLUListElement | null>(null);
function scrollToNow() {
  const ul = list.value;
  if (!ul || query.value.trim()) return;
  const index = results.value.findIndex(
    (e) => ms(e.end) > props.now && ms(e.start) > props.now - 60 * 60_000,
  );
  const item = index > 0 ? (ul.children[index] as HTMLElement | undefined) : undefined;
  ul.scrollTop = item ? item.offsetTop : 0;
}
onMounted(scrollToNow);
watch([viewIndex, query], () => nextTick(scrollToNow));
</script>

<template>
  <aside class="schedule">
    <div class="head">
      <input v-model="query" type="search" placeholder="Search talks, speakers, rooms…" />
      <button class="close" aria-label="Close schedule" @click="emit('close')">×</button>
    </div>
    <div v-if="!query.trim()" class="days" role="tablist" aria-label="Conference days">
      <button
        v-for="(day, index) in schedule.days"
        :key="day.index"
        role="tab"
        :aria-selected="index === viewIndex"
        :class="{ active: index === viewIndex }"
        :title="format.day(day.start)"
        @click="selectDay(index)"
      >
        <span class="day-number">Day {{ day.index }}</span>
        <span class="day-date">{{ shortDay(day.start) }}</span>
      </button>
    </div>
    <button
      v-if="!query.trim()"
      class="time-toggle"
      :class="{ simulated: !live }"
      :aria-expanded="timeOpen"
      @click="timeOpen = !timeOpen"
    >
      <span>
        Map shows
        <strong>{{ live ? `now, ${format.time(now)}` : format.dayTime(now) }}</strong>{{ ' ' }}
        <span class="muted">{{ live ? 'live' : 'picked time' }}</span>
      </span>
      <span class="muted">{{ timeOpen ? 'Done' : 'Change' }}</span>
    </button>
    <EventClock
      v-if="timeOpen && !query.trim()"
      :now="now"
      :live="live"
      :min="dayStart"
      :max="dayEnd"
      @simulate="emit('simulate', $event)"
      @live="goLive"
    />
    <p class="hint">
      <template v-if="query.trim()">
        {{ searchCount }} {{ searchCount === 1 ? 'match' : 'matches'
        }}<template v-if="searchCount > SEARCH_LIMIT"
          >, the first {{ SEARCH_LIMIT }} shown</template
        >
      </template>
      <template v-else>{{ results.length }} on this day</template>
      <span class="legend"><i class="dot now" /> now <i class="dot soon" /> soon</span>
    </p>
    <ul ref="list">
      <EventListItem
        v-for="event in results"
        :key="event.guid"
        :event="event"
        :now="now"
        :format="format"
        :show-day="!!query.trim()"
        :detail="roomNames.get(event.roomGuid)"
        :unmapped="!schedule.roomLocations[event.roomGuid]"
        @select="emit('select', $event)"
      />
    </ul>
    <p v-if="offlineSince" class="source offline">Offline copy from {{ storedAt }}.</p>
    <p class="source" :title="schedule.version">
      Schedule updated {{ updated }} · version {{ schedule.version }}
    </p>
  </aside>
</template>

<style scoped>
.schedule {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
}
/* As in the friends panel: the list shrinks to a few rows, then the whole panel scrolls. */
.schedule > * {
  flex-shrink: 0;
}
.schedule > ul {
  flex-shrink: 1;
  min-height: 9rem;
}
.head {
  display: flex;
  gap: 0.4rem;
}
input {
  flex: 1;
  font: inherit;
  padding: 0.4rem 0.6rem;
  border-radius: calc(6px * var(--rounding));
  border: 1px solid var(--tint-3);
  background: var(--color-well);
  color: inherit;
}
.close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: var(--text-2xl);
  cursor: pointer;
}
.source {
  margin: 0.4rem 0 0;
  font-size: var(--text-xs);
  opacity: 0.6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.source.offline {
  opacity: 1;
  color: var(--color-warn);
}
.hint .legend {
  float: right;
}
.days {
  display: flex;
  gap: 0.3rem;
  margin-top: 0.45rem;
}
.days button {
  flex: 1 1 0;
  min-width: 0;
  display: grid;
  justify-items: center;
  border: 1px solid var(--tint-3);
  border-radius: calc(8px * var(--rounding));
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 0.25rem 0.2rem;
  cursor: pointer;
}
.days button.active {
  background: var(--color-primary);
  border-color: transparent;
  color: var(--color-ink);
}
.day-number {
  font-size: var(--text-md);
  font-weight: 600;
}
.day-date {
  font-size: var(--text-xs);
  opacity: 0.75;
}
.time-toggle {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.4rem;
  border: 0;
  border-radius: calc(6px * var(--rounding));
  background: var(--tint-1);
  color: inherit;
  font: inherit;
  font-size: var(--text-sm);
  text-align: left;
  padding: 0.3rem 0.5rem;
  cursor: pointer;
}
.time-toggle.simulated strong {
  color: var(--color-sim-text);
}
.time-toggle + .clock {
  margin-top: 0.4rem;
}
.muted {
  opacity: 0.65;
}
.hint {
  margin: 0.4rem 0;
  font-size: var(--text-sm);
  opacity: 0.6;
}
ul {
  position: relative;
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  min-height: 0;
}
</style>
