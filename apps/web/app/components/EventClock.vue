<script setup lang="ts">
import { zonedTime, type ScheduleDay } from '@event-map/schedule';

const props = defineProps<{
  now: number;
  live: boolean;
  days: ScheduleDay[];
  timeZone: string;
  format: { dayTime(at: number): string; day(at: number | string): string };
}>();
const emit = defineEmits<{ simulate: [at: number]; live: [] }>();

const STEP = 5 * 60_000;
const min = computed(() => Date.parse(props.days[0]?.start ?? '') || 0);
const max = computed(() => Date.parse(props.days.at(-1)?.end ?? '') || 0);
const clamp = (at: number) => Math.min(max.value, Math.max(min.value, at));

/** Jumps to 14:00 local time on a conference day. */
const dayAfternoon = (day: ScheduleDay) => zonedTime(day.date, '14:00', props.timeZone);
</script>

<template>
  <div class="clock">
    <div class="row">
      <button title="15 minutes earlier" @click="emit('simulate', clamp(now - 15 * 60_000))">
        −15′
      </button>
      <input
        type="range"
        :min="min"
        :max="max"
        :step="STEP"
        :value="now"
        aria-label="Simulated time"
        @input="emit('simulate', Number(($event.target as HTMLInputElement).value))"
      />
      <button title="15 minutes later" @click="emit('simulate', clamp(now + 15 * 60_000))">
        +15′
      </button>
    </div>
    <div class="row days">
      <button
        v-for="day in days"
        :key="day.index"
        :class="{ active: !live && now >= Date.parse(day.start) && now < Date.parse(day.end) }"
        @click="emit('simulate', dayAfternoon(day))"
      >
        Day {{ day.index }}
      </button>
      <button :class="{ active: live }" title="Use the real time" @click="emit('live')">
        Live
      </button>
    </div>
  </div>
</template>

<style scoped>
.clock {
  display: grid;
  gap: 0.4rem;
}
.row {
  display: flex;
  gap: 0.4rem;
  align-items: center;
}
input[type='range'] {
  flex: 1;
  accent-color: #6fa8dc;
}
.days {
  flex-wrap: wrap;
}
button {
  border: 1px solid rgb(255 255 255 / 0.15);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.85rem;
  border-radius: 6px;
  padding: 0.2rem 0.55rem;
  cursor: pointer;
}
button.active {
  background: #6fa8dc;
  color: #10131a;
  border-color: transparent;
}
</style>
