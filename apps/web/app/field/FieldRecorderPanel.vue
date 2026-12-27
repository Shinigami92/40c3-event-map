<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useFieldRecorder } from './recorder';

/*
 * The field recorder's controls (development only, see `recorder.ts`). Recording goes on
 * while this panel is closed; the chip in the header shows it.
 */
const props = defineProps<{
  eventId: string;
  venueOrigin: { lat: number; lon: number } | null;
}>();
const emit = defineEmits<{ close: []; place: [] }>();

const recorder = useFieldRecorder();
const live = recorder.live;
const sensors = recorder.sensors;
const noteText = ref('');
const message = ref<string | null>(null);
const busy = ref<string | null>(null);

const tick = ref(0);
const timer = setInterval(() => (tick.value += 1), 1000);
onBeforeUnmount(() => clearInterval(timer));

const duration = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const elapsed = computed(() => (tick.value, duration(recorder.elapsed())));
const fixAge = computed(() => {
  void tick.value;
  const at = live.value.lastFixAt;
  return at === null ? null : Math.round((Date.now() - at) / 1000);
});

function start() {
  message.value = null;
  recorder.start(props.eventId, props.venueOrigin);
}
function addNote() {
  recorder.note(noteText.value);
  noteText.value = '';
}
async function run(id: string, action: 'send' | 'share' | 'remove') {
  busy.value = `${action}:${id}`;
  message.value = null;
  try {
    if (action === 'send') message.value = `Saved on the Mac: ${await recorder.send(id)}`;
    else if (action === 'share') await recorder.share(id);
    else await recorder.remove(id);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      message.value = `Failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <section class="field" aria-label="Field recorder">
    <header>
      <strong>Field recorder</strong>
      <span class="dev">development only</span>
      <button class="close" aria-label="Close" @click="emit('close')">×</button>
    </header>

    <template v-if="!recorder.recording.value">
      <p class="muted">
        Records location fixes, the compass and the accelerometer until you stop, and every position
        you set as the true one. Keep the app open; the screen stays on.
      </p>
      <button class="ui-button primary" @click="start">Start recording</button>
    </template>

    <template v-else>
      <p class="rec"><span class="dot" /> Recording {{ elapsed }}</p>
      <dl>
        <dt>Location</dt>
        <dd>
          {{ sensors.location }} · {{ live.fixes }} fixes
          <template v-if="live.lastAccuracy !== null">
            · last ±{{ live.lastAccuracy }} m, {{ fixAge }} s ago</template
          >
        </dd>
        <dt>Compass</dt>
        <dd>
          {{ sensors.orientation }}
          <template v-if="live.heading !== null"> · {{ live.heading }}°</template>
          <template v-if="live.compassAccuracy !== null"> · ±{{ live.compassAccuracy }}°</template>
        </dd>
        <dt>Motion</dt>
        <dd>{{ sensors.motion }} · {{ live.steps }} steps</dd>
        <dt>Escalators</dt>
        <dd>
          {{ live.rides }} detected<template v-if="live.lastRide">
            · last {{ live.lastRide }}</template
          >
        </dd>
        <dt>Screen</dt>
        <dd>{{ sensors.wakeLock === 'active' ? 'kept on' : sensors.wakeLock }}</dd>
        <dt>True positions</dt>
        <dd>{{ live.ownPositions }} · notes {{ live.notes }}</dd>
      </dl>
      <button class="ui-button" @click="emit('place')">Set my true position</button>
      <form class="note" @submit.prevent="addNote">
        <input v-model="noteText" placeholder="Note, e.g. Hall B1, north door" />
        <button class="ui-button" :disabled="!noteText.trim()">Add</button>
      </form>
      <button class="ui-button danger" @click="recorder.stop()">Stop</button>
    </template>

    <p v-if="recorder.error.value" class="warn">{{ recorder.error.value }}</p>
    <p v-if="message" class="muted">{{ message }}</p>

    <template v-if="recorder.saved.value.length">
      <strong class="small">Recordings on this phone</strong>
      <ul>
        <li v-for="s in recorder.saved.value" :key="s.id">
          <span class="id">{{ s.id }}</span>
          <span class="actions">
            <button class="ui-button" :disabled="busy !== null" @click="run(s.id, 'send')">
              Send to Mac
            </button>
            <button class="ui-button" :disabled="busy !== null" @click="run(s.id, 'share')">
              Share
            </button>
            <button
              class="ui-button danger"
              :disabled="busy !== null || recorder.session.value?.id === s.id"
              @click="run(s.id, 'remove')"
            >
              Delete
            </button>
          </span>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.field {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  font-size: var(--text-md);
  overflow-y: auto;
}
.field > * {
  flex-shrink: 0;
}
header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.dev {
  font-size: var(--text-xs);
  padding: 0.05rem 0.35rem;
  border-radius: calc(4px * var(--rounding));
  background: color-mix(in srgb, var(--color-sim) 20%, transparent);
  color: var(--color-sim-text);
}
.close {
  margin-left: auto;
  border: 0;
  background: none;
  color: inherit;
  font-size: var(--text-xl);
  cursor: pointer;
}
p {
  margin: 0;
}
.muted {
  opacity: 0.75;
}
.warn {
  color: var(--color-warn);
}
.rec {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-weight: 600;
}
.dot {
  width: 0.6rem;
  height: 0.6rem;
  border-radius: 50%;
  background: var(--color-now);
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.2rem 0.6rem;
  margin: 0;
}
dt {
  opacity: 0.7;
}
dd {
  margin: 0;
}
.note {
  display: flex;
  gap: 0.4rem;
}
.note input {
  flex: 1;
  min-width: 0;
  font: inherit;
  padding: 0.3rem 0.45rem;
  border-radius: calc(6px * var(--rounding));
  border: 1px solid var(--tint-4);
  background: var(--color-well);
  color: inherit;
}
.field > .ui-button {
  align-self: flex-start;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.45rem;
}
li {
  display: grid;
  gap: 0.25rem;
}
.id {
  font-family: ui-monospace, monospace;
  font-size: var(--text-sm);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.small {
  font-size: var(--text-sm);
}
</style>
