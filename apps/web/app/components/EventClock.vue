<script setup lang="ts">
/** The time the map shows: earlier, later, a slider over one conference day, or the real time. */
const props = defineProps<{
  now: number;
  live: boolean;
  /** The slider's range, normally the conference day being looked at. */
  min: number;
  max: number;
}>();
const emit = defineEmits<{ simulate: [at: number]; live: [] }>();

const STEP = 5 * 60_000;
const clamp = (at: number) => Math.min(props.max, Math.max(props.min, at));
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
        :value="clamp(now)"
        aria-label="Time the map shows"
        @input="emit('simulate', Number(($event.target as HTMLInputElement).value))"
      />
      <button title="15 minutes later" @click="emit('simulate', clamp(now + 15 * 60_000))">
        +15′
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
  accent-color: var(--color-primary);
}
.days {
  flex-wrap: wrap;
}
button {
  border: 1px solid var(--tint-3);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--text-md);
  border-radius: calc(6px * var(--rounding));
  padding: 0.2rem 0.55rem;
  cursor: pointer;
}
button.active {
  background: var(--color-primary);
  color: var(--color-ink);
  border-color: transparent;
}
</style>
