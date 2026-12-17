<script setup lang="ts">
import { isRunning, startsSoon, type ScheduleEvent } from '@event-map/schedule';

const props = defineProps<{
  event: ScheduleEvent;
  now: number;
  format: { range(event: ScheduleEvent): string; day(at: string): string };
  /** Shown below the title, for example the room name. */
  detail?: string;
  showDay?: boolean;
  /** The event's room is not on the map. */
  unmapped?: boolean;
}>();
defineEmits<{ select: [event: ScheduleEvent] }>();

const status = computed(() =>
  isRunning(props.event, props.now)
    ? 'now'
    : startsSoon(props.event, props.now)
      ? 'soon'
      : Date.parse(props.event.end) <= props.now
        ? 'past'
        : null,
);
</script>

<template>
  <li>
    <button class="item" :class="status" @click="$emit('select', event)">
      <span class="time">
        <span v-if="showDay" class="day">{{ format.day(event.start) }}</span>
        {{ format.range(event) }}
      </span>
      <span class="title">
        <span v-if="status === 'now'" class="tag now">now</span>
        <span v-else-if="status === 'soon'" class="tag soon">soon</span>
        {{ event.title }}
      </span>
      <span v-if="detail || unmapped" class="detail">
        {{ detail }}<template v-if="unmapped"> · not on the map</template>
      </span>
    </button>
  </li>
</template>

<style scoped>
.item {
  display: grid;
  grid-template-columns: 6.5rem 1fr;
  gap: 0 0.5rem;
  width: 100%;
  text-align: left;
  border: 0;
  border-radius: calc(6px * var(--rounding));
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 0.35rem 0.4rem;
  cursor: pointer;
}
@media (hover: hover) {
  .item:hover {
    background: var(--tint-1);
  }
}
.item.past {
  opacity: 0.5;
}
.time {
  font-variant-numeric: tabular-nums;
  font-size: var(--text-md);
  opacity: 0.8;
}
.day {
  display: block;
  font-size: var(--text-xs);
  opacity: 0.8;
}
.title {
  font-weight: 500;
}
.detail {
  grid-column: 2;
  font-size: var(--text-sm);
  opacity: 0.65;
}
.tag {
  font-size: var(--text-xs);
  font-weight: 600;
  text-transform: uppercase;
  border-radius: calc(4px * var(--rounding));
  padding: 0 0.3rem;
  margin-right: 0.25rem;
  vertical-align: 1px;
}
/*
 * Phones: the time and the room share one line and the title has the whole width below, so
 * long titles wrap into two lines, not five.
 */
@media (max-width: 700px) {
  .item {
    grid-template-columns: auto minmax(0, 1fr);
    align-items: baseline;
  }
  .time {
    grid-row: 1;
    grid-column: 1;
  }
  .day {
    display: inline;
  }
  .detail {
    grid-row: 1;
    grid-column: 2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title {
    grid-row: 2;
    grid-column: 1 / -1;
  }
}
.tag.now {
  background: var(--color-now);
  color: var(--color-white);
}
.tag.soon {
  background: var(--color-soon);
  color: var(--color-ink);
}
</style>
