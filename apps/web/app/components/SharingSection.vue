<script setup lang="ts">
import IconExpand from '~icons/lucide/chevron-down';
import type { Retention } from '~/composables/useSharing';

/*
 * Whether this user shares their location and with whom, with the global stop (SPEC.md §11,
 * "Changing permissions"). Shown once there are friends: one line with the stop button, so
 * that the friends keep the screen; the names and the settings unfold from it. Everything
 * here is decided on this device; the server's copy only follows it.
 */
const props = defineProps<{
  /** Not connected for a while: friends get no position now, whatever the switch says. */
  paused: boolean;
}>();
const sharing = useSharing();
const friendships = useFriendships();

const verified = computed(() => friendships.entries.value.some((e) => e.status === 'verified'));
const names = computed(() => sharing.audience.value.map((e) => isolate(e.name)).join(', '));
const open = ref(false);
const headline = computed(() => {
  if (!sharing.active.value) return 'Sharing stopped';
  const count = sharing.audience.value.length;
  if (count && props.paused) return 'Sharing paused';
  if (count > 1) return `Sharing with ${count} friends`;
  if (count === 1) return `Sharing with ${names.value}`;
  return 'Sharing on';
});
/** The second line: who does not see this user, or how long the last position is kept. */
const note = computed(() => {
  if (!sharing.active.value) return 'No friend sees you';
  if (sharing.audience.value.length) {
    if (props.paused) return 'No connection to the server';
    return `Last position: ${{ off: 'not kept', '1h': '1 hour', event: 'until event ends' }[sharing.retention.value]}`;
  }
  return verified.value ? 'But with no friend' : 'No verified friend yet';
});
const changedNames = computed(() => friendships.changedByServer.value);

function dismissChanged() {
  friendships.changedByServer.value = [];
  sharing.changedByServer.value = false;
}

function toggle() {
  void sharing.setActive(!sharing.active.value);
}

const retentions: { value: Retention; label: string }[] = [
  { value: 'off', label: 'Not kept' },
  { value: '1h', label: '1 hour' },
  { value: 'event', label: 'Until the event ends' },
];
</script>

<template>
  <section
    v-if="sharing.known.value && friendships.entries.value.length"
    class="sharing"
    :class="{ stopped: !sharing.active.value, paused: paused && sharing.audience.value.length }"
    aria-label="Location sharing"
  >
    <div class="status">
      <button
        class="summary"
        :aria-expanded="open"
        title="Who sees you, and for how long"
        @click="open = !open"
      >
        <span class="text">
          <strong>{{ headline }}</strong>
          <span class="note">{{ note }}</span>
        </span>
        <IconExpand class="chevron" aria-hidden="true" />
      </button>
      <button
        class="ui-button"
        :class="sharing.active.value ? 'danger' : 'primary'"
        :disabled="sharing.busy.value"
        @click="toggle"
      >
        {{ sharing.active.value ? 'Stop sharing' : 'Share again' }}
      </button>
    </div>
    <p v-if="sharing.unsynced.value && !sharing.busy.value" class="warn">
      Saved on this device. The server could not be reached; it is updated when it can be.
    </p>
    <div v-if="changedNames.length || sharing.changedByServer.value" class="warn changed">
      <p>
        The server reported different sharing settings than the ones on this device<template
          v-if="changedNames.length"
        >
          (for {{ changedNames.map(isolate).join(', ') }})</template
        >. The settings on this device were sent again: the server cannot make you share more.
      </p>
      <button class="ui-link" @click="dismissChanged">OK</button>
    </div>
    <template v-if="open">
      <p v-if="sharing.active.value && sharing.audience.value.length">
        {{ paused ? 'Can see you once connected' : 'Can see you' }}: {{ names }}.
      </p>
      <label class="retention">
        <span class="nowrap">Last known position</span>
        <select v-model="sharing.retention.value">
          <option v-for="r in retentions" :key="r.value" :value="r.value">{{ r.label }}</option>
        </select>
      </label>
      <p class="muted">
        Your position goes only to friends you verified, encrypted on this device for each of them,
        and only while this app is open. These settings are kept on this device; the server gets a
        copy so that stopping and the settings per friend take effect there too.
      </p>
    </template>
  </section>
</template>

<style scoped>
.sharing {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.3rem 0.3rem 0.3rem 0.5rem;
  border-radius: calc(8px * var(--rounding));
  background: color-mix(in srgb, var(--color-ok) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--color-ok) 25%, transparent);
  font-size: var(--text-md);
}
.sharing.paused {
  background: color-mix(in srgb, var(--color-warn) 8%, transparent);
  border-color: color-mix(in srgb, var(--color-warn) 30%, transparent);
}
.sharing.stopped {
  background: color-mix(in srgb, var(--color-danger) 8%, transparent);
  border-color: color-mix(in srgb, var(--color-danger) 30%, transparent);
}
.status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
}
p {
  margin: 0;
}
.status button {
  flex-shrink: 0;
}
.status .summary {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.text {
  min-width: 0;
  display: grid;
}
.text > * {
  overflow-wrap: anywhere;
}
.note {
  font-size: var(--text-xs);
  opacity: 0.75;
}
.chevron {
  flex: none;
  width: 1.1rem;
  height: 1.1rem;
  opacity: 0.7;
}
[aria-expanded='true'] > .chevron {
  transform: rotate(180deg);
}
.retention {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  font-size: var(--text-sm);
}
select {
  font: inherit;
  color: inherit;
  background: var(--tint-1);
  border: 1px solid var(--tint-4);
  border-radius: calc(6px * var(--rounding));
  padding: 0.15rem 0.3rem;
}
.nowrap {
  white-space: nowrap;
}
.retention select {
  min-width: 0;
}
.muted {
  opacity: 0.65;
  font-size: var(--text-xs);
}
.warn {
  color: var(--color-warn);
}
.changed {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
}
.changed button {
  flex-shrink: 0;
  color: inherit;
}
</style>
