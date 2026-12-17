<script setup lang="ts">
/*
 * "Show me around" from the welcome: dims the app and points at its real controls one by one,
 * each with a short bubble. A control is found by its `data-tour` attribute; steps whose control
 * is not on the screen (for example no schedule) are left out. The app cannot be used while the
 * tour runs; Escape or "Done" ends it.
 */
export interface TourStep {
  /** Value of the `data-tour` attribute of the control to point at. */
  target: string;
  title: string;
  text: string;
}

const props = defineProps<{ steps: TourStep[] }>();
const emit = defineEmits<{ close: [] }>();

const PAD = 6; // pixels of space around the control
const GAP = 10; // pixels between the spotlight and the bubble
const MARGIN = 8; // pixels the bubble keeps from the screen edge

function element(step: TourStep): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? el : null;
}

/** The steps whose control is on the screen when the tour starts. */
const shown = ref<TourStep[]>([]);
const index = ref(0);
const step = computed(() => shown.value[index.value]);
const spot = ref<{ top: number; left: number; width: number; height: number } | null>(null);
const bubble = ref<HTMLElement | null>(null);
const bubbleStyle = ref<Record<string, string>>({});

async function place() {
  const current = step.value;
  const el = current && element(current);
  if (!el) {
    spot.value = null;
    return;
  }
  const r = el.getBoundingClientRect();
  spot.value = {
    top: r.top - PAD,
    left: r.left - PAD,
    width: r.width + 2 * PAD,
    height: r.height + 2 * PAD,
  };
  await nextTick();
  const b = bubble.value?.getBoundingClientRect();
  if (!b) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const s = spot.value;
  const clampX = (x: number) => Math.min(Math.max(x, MARGIN), vw - b.width - MARGIN);
  const clampY = (y: number) => Math.min(Math.max(y, MARGIN), vh - b.height - MARGIN);
  const centerX = clampX(s.left + s.width / 2 - b.width / 2);
  const centerY = clampY(s.top + s.height / 2 - b.height / 2);
  let left: number;
  let top: number;
  if (s.top + s.height + GAP + b.height <= vh - MARGIN) {
    [left, top] = [centerX, s.top + s.height + GAP]; // below
  } else if (s.top - GAP - b.height >= MARGIN) {
    [left, top] = [centerX, s.top - GAP - b.height]; // above
  } else if (s.left - GAP - b.width >= MARGIN) {
    [left, top] = [s.left - GAP - b.width, centerY]; // left
  } else {
    [left, top] = [clampX(s.left + s.width + GAP), centerY]; // right, or over it on tiny screens
  }
  bubbleStyle.value = { left: `${left}px`, top: `${top}px` };
}

function go(next: number) {
  if (next >= shown.value.length) return emit('close');
  index.value = Math.max(0, next);
  void place().then(() => bubble.value?.focus());
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') emit('close');
  else if (event.key === 'ArrowRight') go(index.value + 1);
  else if (event.key === 'ArrowLeft') go(index.value - 1);
}
const onResize = () => void place();

onMounted(() => {
  shown.value = props.steps.filter((s) => element(s));
  if (!shown.value.length) return emit('close');
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  go(0);
});
onUnmounted(() => {
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', onResize);
});
</script>

<template>
  <div class="tour">
    <!-- Catches taps on the app while the tour runs. -->
    <div class="blocker" />
    <div
      v-if="spot"
      class="spot"
      :style="{
        top: `${spot.top}px`,
        left: `${spot.left}px`,
        width: `${spot.width}px`,
        height: `${spot.height}px`,
      }"
    />
    <div v-else class="dim" />
    <section
      v-if="step"
      ref="bubble"
      class="bubble"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tour-title"
      aria-describedby="tour-text"
      tabindex="-1"
      :style="bubbleStyle"
    >
      <header>
        <strong id="tour-title">{{ step.title }}</strong>
        <span class="count">{{ index + 1 }} / {{ shown.length }}</span>
      </header>
      <p id="tour-text">{{ step.text }}</p>
      <div class="actions">
        <button v-if="index < shown.length - 1" class="link" @click="emit('close')">
          End tour
        </button>
        <span class="grow" />
        <button v-if="index > 0" class="ui-button" @click="go(index - 1)">Back</button>
        <button class="ui-button primary" @click="go(index + 1)">
          {{ index < shown.length - 1 ? 'Next' : 'Done' }}
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.tour {
  position: fixed;
  inset: 0;
  z-index: 45;
}
.blocker {
  position: absolute;
  inset: 0;
}
.dim {
  position: absolute;
  inset: 0;
  background: var(--color-backdrop);
}
.spot {
  position: absolute;
  border-radius: calc(10px * var(--rounding));
  box-shadow:
    0 0 0 2px var(--color-link),
    0 0 0 100vmax var(--color-backdrop);
  pointer-events: none;
  transition:
    top 0.25s ease,
    left 0.25s ease,
    width 0.25s ease,
    height 0.25s ease;
}
.bubble {
  position: absolute;
  box-sizing: border-box;
  width: min(20rem, calc(100vw - 16px));
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.75rem 0.85rem;
  border-radius: calc(10px * var(--rounding));
  background: var(--color-surface);
  border: 1px solid var(--tint-3);
  font-size: var(--text-base);
  line-height: 1.4;
  outline: none;
  transition:
    top 0.25s ease,
    left 0.25s ease;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.5rem;
}
.count {
  font-size: var(--text-sm);
  opacity: 0.6;
}
p {
  margin: 0;
}
.actions {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.grow {
  flex: 1;
}
.link {
  border: 0;
  padding: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-decoration: underline;
  opacity: 0.8;
  cursor: pointer;
}
@media (prefers-reduced-motion: reduce) {
  .spot,
  .bubble {
    transition: none;
  }
}
</style>
