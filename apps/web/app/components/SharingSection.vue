<script setup lang="ts">
import type { Retention } from '~/composables/useSharing';

/*
 * Whether this user shares their location and with whom, with the global stop (SPEC.md §11,
 * "Changing permissions"). Shown once there are friends. Everything here is decided on this
 * device; the server's copy only follows it.
 */
const sharing = useSharing();
const friendships = useFriendships();

const verified = computed(() => friendships.entries.value.some((e) => e.status === 'verified'));
const names = computed(() => sharing.audience.value.map((e) => isolate(e.name)).join(', '));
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
    :class="{ stopped: !sharing.active.value }"
    aria-label="Location sharing"
  >
    <div class="status">
      <p v-if="!sharing.active.value"><strong>Sharing stopped.</strong> No friend sees you.</p>
      <p v-else-if="sharing.audience.value.length">
        <strong>Sharing on.</strong> Can see you: {{ names }}.
      </p>
      <p v-else-if="verified"><strong>Sharing on</strong>, but with no friend.</p>
      <p v-else><strong>Sharing on</strong>, but no verified friend can see you yet.</p>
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
  </section>
</template>

<style scoped>
.sharing {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.5rem;
  border-radius: calc(8px * var(--rounding));
  background: color-mix(in srgb, var(--color-ok) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--color-ok) 25%, transparent);
  font-size: var(--text-md);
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
