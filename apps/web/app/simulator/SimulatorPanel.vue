<script setup lang="ts">
import {
  NETWORK_PRESETS,
  PENDING_SCENARIOS,
  presetOf,
  type AttendeeSnapshot,
  type NetworkConditions,
  type NetworkPreset,
} from '@event-map/simulator';
import { computed, ref } from 'vue';
import { SPEEDS, type SimulatorController } from './controller';

const props = defineProps<{
  sim: SimulatorController;
  levelShort: (levelId: string) => string;
}>();
const emit = defineEmits<{ close: []; move: [id: string]; show: [id: string] }>();

const chosenScenario = ref(props.sim.scenarioId.value);
const chosenSeed = ref(props.sim.seed.value);
const selectedId = ref<string | null>(null);

const scenario = computed(() => props.sim.scenarios.find((s) => s.id === chosenScenario.value));
const loaded = computed(() => props.sim.simulation.value !== null);
const selected = computed(() => props.sim.attendees.value.find((a) => a.id === selectedId.value));

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const PRESET_LABELS: Record<NetworkPreset, string> = {
  good: 'Good',
  'congress-wifi': 'Busy congress Wi-Fi',
  'mobile-weak': 'Weak mobile',
};
const presetValue = (conditions: NetworkConditions) => presetOf(conditions) ?? 'custom';
const presetFrom = (event: Event) =>
  NETWORK_PRESETS[(event.target as HTMLSelectElement).value as NetworkPreset];

const net = computed(() => props.sim.network.value);
const real = computed(() => props.sim.realServer.value);
const rejectedText = computed(() => {
  const rejected = Object.entries(real.value?.stats.rejected ?? {});
  return rejected.length ? rejected.map(([code, n]) => `${n} ${code}`).join(', ') : 'none';
});
const connectionText = computed(() => {
  const viewer = net.value?.viewer;
  if (!viewer) return '';
  if (viewer.state === 'connected') return 'connected';
  if (viewer.state === 'offline') return 'offline';
  const next = viewer.nextAttemptInMs;
  return `reconnecting (attempt ${viewer.attempt + 1}${next !== null ? `, next in ${Math.max(0, next / 1000).toFixed(0)} s` : ''})`;
});

function state(a: AttendeeSnapshot): string {
  if (a.friendship === 'none') return 'not a friend yet';
  if (a.friendship === 'unverified') return 'not verified';
  if (!a.sharing) return 'not sharing';
  if (!a.permissions.sharesWithMe) return 'not sharing with me';
  if (!a.permissions.viewing) return 'hidden by me';
  if (!a.online) return 'offline';
  if (!a.connected) return 'reconnecting';
  if (a.sensorLost) return 'no readings';
  return 'sharing';
}

function act(fn: (simulation: NonNullable<SimulatorController['simulation']['value']>) => void) {
  const simulation = props.sim.simulation.value;
  if (!simulation) return;
  fn(simulation);
  props.sim.refresh();
}
</script>

<template>
  <section class="sim" aria-label="Simulator">
    <header>
      <strong>Simulator</strong>
      <span class="tag">development only</span>
      <button class="close" aria-label="Close simulator panel" @click="emit('close')">×</button>
    </header>

    <div class="row">
      <select v-model="chosenScenario" aria-label="Scenario">
        <option v-for="s in sim.scenarios" :key="s.id" :value="s.id">
          {{ s.specNumber ? `${s.specNumber}. ` : '' }}{{ s.title }}
        </option>
      </select>
      <label class="seed">seed <input v-model.number="chosenSeed" type="number" min="0" /></label>
      <button class="primary" @click="sim.load(chosenScenario, chosenSeed)">Load</button>
    </div>
    <div class="row">
      <label
        >server
        <select v-model="sim.serverMode.value" aria-label="Server">
          <option value="model">simulated (model)</option>
          <option value="real">real, local (dev-auth)</option>
        </select></label
      >
      <span v-if="sim.serverMode.value === 'real'" class="muted small"
        >needs <code>cargo run -p event-map-server --features dev-auth</code>; positions are sent
        <strong>unencrypted</strong> (synthetic only)</span
      >
    </div>
    <p v-if="scenario" class="muted">{{ scenario.description }}</p>
    <p v-if="sim.problem.value" class="problem" role="alert">{{ sim.problem.value }}</p>

    <div v-if="loaded" class="row">
      <button
        v-if="!real"
        :aria-pressed="sim.running.value"
        @click="sim.running.value = !sim.running.value"
      >
        {{ sim.running.value ? '⏸ Pause' : '▶ Run' }}
      </button>
      <button title="Restart this scenario with the same seed" @click="sim.reset()">⟲ Reset</button>
      <span v-if="real" class="muted small" title="The server checks message ages against its clock"
        >real time</span
      >
      <span v-else class="speeds" role="group" aria-label="Speed">
        <button
          v-for="s in SPEEDS"
          :key="s"
          :class="{ active: sim.speed.value === s }"
          @click="sim.speed.value = s"
        >
          {{ s }}×
        </button>
      </span>
      <span class="time">{{ clock(sim.elapsedSeconds.value) }}</span>
      <button title="Remove all simulated friends" @click="sim.unload()">Stop</button>
    </div>

    <section v-if="loaded && real && net" class="net">
      <div class="row between">
        <strong class="small">Real server</strong>
        <span class="conn" :class="real.viewer.state">This device: {{ real.viewer.state }}</span>
      </div>
      <div class="row">
        <label
          ><input
            type="checkbox"
            :checked="net.viewer.online"
            @change="act((s) => s.setViewerOnline(!net!.viewer.online))"
          />
          this device online</label
        >
        <span class="muted small"
          >attendees connected {{ real.attendeesConnected }}/{{ real.attendees }}</span
        >
      </div>
      <p class="muted stats">
        {{ real.baseUrl }} · sent {{ real.stats.sent }} · delivered {{ real.stats.delivered }} ({{
          real.stats.held
        }}
        held) · ignored {{ real.stats.ignored }}<br />
        server rejected {{ rejectedText }}
        <template v-if="sim.appStats.value">
          · app ignored {{ sim.appStats.value.outdated }} old, {{ sim.appStats.value.stale }} stale,
          {{ sim.appStats.value.expired }} expired
        </template>
        <template v-if="real.lastProblem"><br />last problem: {{ real.lastProblem }}</template>
      </p>
    </section>
    <section v-else-if="loaded && net" class="net">
      <div class="row between">
        <strong class="small">Network</strong>
        <span class="conn" :class="net.viewer.state">This device: {{ connectionText }}</span>
      </div>
      <div class="row">
        <label
          ><input
            type="checkbox"
            :checked="net.serverAvailable"
            @change="act((s) => s.setServerAvailable(!net!.serverAvailable))"
          />
          server up</label
        >
        <label
          ><input
            type="checkbox"
            :checked="net.viewer.online"
            @change="act((s) => s.setViewerOnline(!net!.viewer.online))"
          />
          this device online</label
        >
        <select
          aria-label="Network of this device"
          :value="presetValue(net.viewer.conditions)"
          @change="act((s) => s.setViewerNetwork(presetFrom($event)))"
        >
          <option v-for="(label, key) in PRESET_LABELS" :key="key" :value="key">{{ label }}</option>
          <option v-if="presetValue(net.viewer.conditions) === 'custom'" value="custom" disabled>
            custom
          </option>
        </select>
      </div>
      <p class="muted stats">
        sent {{ net.stats.sent }} · delivered {{ net.stats.delivered }} · lost
        {{ net.stats.lost }} · duplicated {{ net.stats.duplicated }} · max delay
        {{ (net.stats.maxDelayMs / 1000).toFixed(1) }} s<br />
        server rejected {{ net.stats.rejectedStale }} stale, {{ net.stats.rejectedOutdated }} old
        <template v-if="sim.appStats.value">
          · app ignored {{ sim.appStats.value.outdated }} old, {{ sim.appStats.value.stale }} stale,
          {{ sim.appStats.value.expired }} expired
        </template>
      </p>
    </section>

    <template v-if="loaded">
      <div class="row between">
        <strong class="small">Attendees ({{ sim.attendees.value.length }})</strong>
        <button @click="sim.addWanderer()">+ Add</button>
      </div>
      <ul class="attendees">
        <li v-for="a in sim.attendees.value" :key="a.id" :class="{ selected: a.id === selectedId }">
          <button class="who" @click="selectedId = selectedId === a.id ? null : a.id">
            <i
              class="swatch"
              :style="{ background: `#${a.color.toString(16).padStart(6, '0')}` }"
            />
            <span class="name">{{ a.name }}</span>
            <span class="muted">
              L{{ levelShort(a.truth.levelId) }} · {{ a.walking ? 'walking' : a.behavior }} ·
              {{ state(a) }}
              <template v-if="a.errorMeters !== null">
                · err {{ a.errorMeters.toFixed(1) }} m</template
              >
            </span>
          </button>
        </li>
      </ul>

      <div v-if="selected" class="detail">
        <dl>
          <dt>True position</dt>
          <dd>
            Level {{ levelShort(selected.truth.levelId) }} ·
            {{ selected.truth.point.map((v) => v.toFixed(1)).join(', ') }}
          </dd>
          <dt>Reported</dt>
          <dd>
            <template v-if="selected.reported">
              ±{{ selected.reported.accuracyMeters }} m, error
              {{ selected.errorMeters?.toFixed(1) ?? '–' }} m, drift
              {{ selected.driftMeters.toFixed(1) }} m
            </template>
            <template v-else>none yet</template>
          </dd>
        </dl>
        <div v-if="selected.friendship !== 'verified'" class="row">
          <button
            v-if="selected.friendship === 'none'"
            title="The attendee accepts your invitation link: friends, but not verified"
            @click="act((s) => s.setFriendship(selected!.id, 'unverified'))"
          >
            Accepts link
          </button>
          <button
            v-else
            title="You compare the safety number in person"
            @click="act((s) => s.setFriendship(selected!.id, 'verified'))"
          >
            Compare safety number
          </button>
        </div>
        <div class="row">
          <label
            ><input
              type="checkbox"
              :checked="selected.online"
              @change="act((s) => s.setOnline(selected!.id, !selected!.online))"
            />
            online</label
          >
          <select
            v-if="!real"
            aria-label="Network of this attendee"
            :value="presetValue(selected.network)"
            @change="act((s) => s.setNetwork(selected!.id, presetFrom($event)))"
          >
            <option v-for="(label, key) in PRESET_LABELS" :key="key" :value="key">
              {{ label }}
            </option>
            <option v-if="presetValue(selected.network) === 'custom'" value="custom" disabled>
              custom
            </option>
          </select>
          <label
            ><input
              type="checkbox"
              :checked="selected.sharing"
              @change="act((s) => s.setSharing(selected!.id, !selected!.sharing))"
            />
            sharing</label
          >
          <label
            >last known
            <select
              :value="selected.retentionMs === null ? 'off' : 'on'"
              @change="
                act((s) =>
                  s.setRetention(
                    selected!.id,
                    ($event.target as HTMLSelectElement).value === 'off' ? null : 3_600_000,
                  ),
                )
              "
            >
              <option value="on">1 h</option>
              <option value="off">off</option>
            </select></label
          >
        </div>
        <div class="row">
          <label v-if="!real" title="The attendee shares with this device"
            ><input
              type="checkbox"
              :checked="selected.permissions.sharesWithMe"
              @change="
                act((s) =>
                  s.setPermissions(selected!.id, {
                    sharesWithMe: !selected!.permissions.sharesWithMe,
                  }),
                )
              "
            />
            shares with me</label
          >
          <label v-if="!real" title="This device shows the attendee"
            ><input
              type="checkbox"
              :checked="selected.permissions.viewing"
              @change="
                act((s) =>
                  s.setPermissions(selected!.id, { viewing: !selected!.permissions.viewing }),
                )
              "
            />
            I view</label
          >
          <label
            ><input
              type="checkbox"
              :checked="selected.permissions.precision === 'approximate'"
              @change="
                act((s) =>
                  s.setPermissions(selected!.id, {
                    precision:
                      selected!.permissions.precision === 'approximate' ? 'precise' : 'approximate',
                  }),
                )
              "
            />
            approximate</label
          >
          <label title="No last known position for this device"
            ><input
              type="checkbox"
              :checked="selected.permissions.onlyWhileActive"
              @change="
                act((s) =>
                  s.setPermissions(selected!.id, {
                    onlyWhileActive: !selected!.permissions.onlyWhileActive,
                  }),
                )
              "
            />
            only while active</label
          >
        </div>
        <label class="slider"
          >speed {{ selected.speed.toFixed(1) }} m/s
          <input
            type="range"
            min="0.3"
            max="2.5"
            step="0.1"
            :value="selected.speed"
            @change="
              act((s) =>
                s.setSpeed(selected!.id, Number(($event.target as HTMLInputElement).value)),
              )
            "
        /></label>
        <label class="slider"
          >noise {{ selected.positioning.noiseMeters.toFixed(1) }} m
          <input
            type="range"
            min="0"
            max="10"
            step="0.5"
            :value="selected.positioning.noiseMeters"
            @input="
              act((s) =>
                s.setPositioning(selected!.id, {
                  noiseMeters: Number(($event.target as HTMLInputElement).value),
                }),
              )
            "
        /></label>
        <label class="slider"
          >drift {{ selected.positioning.driftMetersPerMinute }} m/min
          <input
            type="range"
            min="0"
            max="10"
            step="1"
            :value="selected.positioning.driftMetersPerMinute"
            @input="
              act((s) =>
                s.setPositioning(selected!.id, {
                  driftMetersPerMinute: Number(($event.target as HTMLInputElement).value),
                }),
              )
            "
        /></label>
        <div class="row">
          <button @click="act((s) => s.loseSensor(selected!.id, 20))">No readings 20 s</button>
          <button @click="act((s) => s.resetDrift(selected!.id))">Correct drift</button>
        </div>
        <div class="row">
          <button @click="emit('show', selected.id)">Show</button>
          <button @click="emit('move', selected.id)">Move…</button>
          <button
            @click="
              act((s) => s.setBehavior(selected!.id, { kind: 'wander', pauseSeconds: [10, 60] }))
            "
          >
            Wander
          </button>
          <button class="danger" @click="act((s) => s.remove(selected!.id))">Remove</button>
        </div>
      </div>
    </template>

    <details class="muted">
      <summary>Not simulated yet</summary>
      <ul>
        <li v-for="p in PENDING_SCENARIOS" :key="p.specNumber">
          §8.5 no. {{ p.specNumber }}: {{ p.reason }}
        </li>
        <li>
          With the real server: encryption (positions travel unencrypted until the crypto design is
          reviewed), network conditions (the local connection is used as is) and server crashes
          (stop and restart the server process instead).
        </li>
      </ul>
    </details>
  </section>
</template>

<style scoped>
.sim {
  display: grid;
  align-content: start;
  gap: 0.45rem;
  font-size: var(--text-md);
  overflow-y: auto;
  border-color: color-mix(in srgb, var(--color-sim) 60%, transparent) !important;
}
header {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}
.tag {
  font-size: var(--text-xs);
  padding: 0.05rem 0.4rem;
  border-radius: calc(999px * var(--rounding));
  background: color-mix(in srgb, var(--color-sim) 25%, transparent);
  color: var(--color-sim-text);
}
.close {
  margin-left: auto;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: var(--text-xl);
  cursor: pointer;
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  align-items: center;
}
.between {
  justify-content: space-between;
}
button,
select,
input[type='number'] {
  border: 1px solid var(--tint-3);
  background: var(--tint-1);
  color: inherit;
  font: inherit;
  border-radius: calc(6px * var(--rounding));
  padding: 0.2rem 0.5rem;
  cursor: pointer;
}
select option {
  background: var(--color-surface);
}
.seed input {
  width: 4rem;
}
.primary {
  background: var(--color-sim);
  color: var(--color-ink);
  border-color: transparent;
  font-weight: 600;
}
.danger {
  color: var(--color-danger);
}
.speeds {
  display: inline-flex;
  gap: 0.15rem;
}
.speeds .active {
  background: color-mix(in srgb, var(--color-sim) 35%, transparent);
}
.time {
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}
.muted {
  opacity: 0.7;
  margin: 0;
}
.problem {
  margin: 0;
  color: var(--color-warn);
}
.small {
  font-size: var(--text-sm);
}
.attendees {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.1rem;
}
.who {
  width: 100%;
  display: flex;
  gap: 0.4rem;
  align-items: baseline;
  text-align: left;
  border: 0;
  background: transparent;
  padding: 0.15rem 0.2rem;
}
.selected .who {
  background: var(--tint-2);
}
.name {
  font-weight: 600;
}
.swatch {
  display: inline-block;
  width: 0.65rem;
  height: 0.65rem;
  border-radius: 50%;
  flex: none;
}
.net {
  display: grid;
  gap: 0.35rem;
  padding: 0.4rem;
  border-radius: calc(6px * var(--rounding));
  background: var(--tint-1);
}
.conn.connected {
  color: var(--color-ok);
}
.conn.connecting {
  color: var(--color-warn);
}
.conn.offline {
  color: var(--color-danger);
}
.stats {
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
.detail {
  display: grid;
  gap: 0.4rem;
  padding: 0.4rem;
  border-radius: calc(6px * var(--rounding));
  background: var(--tint-1);
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.1rem 0.6rem;
  margin: 0;
}
dt {
  opacity: 0.7;
}
dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.slider {
  display: grid;
  gap: 0.1rem;
}
details ul {
  margin: 0.25rem 0 0;
  padding-left: 1.1rem;
}
</style>
