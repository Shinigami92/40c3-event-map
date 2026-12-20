<script setup lang="ts">
import type { FriendView } from '@event-map/positioning';

defineProps<{
  friend: FriendView;
  levelName: (levelId: string) => string;
  time: (at: number) => string;
  nearName: string | null;
}>();
defineEmits<{ route: []; show: [] }>();
</script>

<template>
  <div class="friend">
    <h2>
      <i class="swatch" :style="{ background: hexColor(friend.profile.color) }" />
      <bdi>{{ friend.profile.name }}</bdi>
      <span
        v-if="friend.profile.sharedName"
        class="warn"
        title="Another friend has this name too"
        aria-label="Another friend has this name too"
        >⚠</span
      >
      <span v-if="friend.profile.simulated" class="sim">simulated</span>
    </h2>
    <p v-if="friend.profile.sharedName" class="note">
      Another friend in your list has this name too. Check under Friends who this is before you
      trust the position.
    </p>
    <p class="status">{{ friendStatusText(friend, { levelName, time }) }}</p>
    <p v-if="nearName && friend.status !== 'hidden'" class="near">Near {{ nearName }}</p>
    <p v-if="friend.status === 'last-known'" class="note">
      This is where <bdi>{{ friend.profile.name }}</bdi> was, not where they are now.
    </p>
    <p v-if="friend.status !== 'hidden' && friend.position?.outdated" class="note">
      <bdi>{{ friend.profile.name }}</bdi> set this position a while ago and may have moved since.
    </p>
    <p v-if="friend.status !== 'hidden' && !friend.profile.simulated" class="claim">
      As reported by <bdi>{{ friend.profile.name }}</bdi>’s device. The app cannot check it.
    </p>
    <div v-if="friend.status !== 'hidden'" class="actions">
      <button class="route" @click="$emit('route')">
        ➜ Route to <bdi>{{ friend.profile.name }}</bdi>
      </button>
      <button @click="$emit('show')">Show on map</button>
    </div>
  </div>
</template>

<style scoped>
h2 {
  margin: 0 1.5rem 0.2rem 0;
  font-size: var(--text-xl);
  display: flex;
  gap: 0.5rem;
  align-items: center;
}
.swatch {
  width: 0.9rem;
  height: 0.9rem;
  border-radius: 50%;
  flex: none;
}
.sim {
  font-size: var(--text-xs);
  font-weight: 500;
  padding: 0.05rem 0.4rem;
  border-radius: calc(999px * var(--rounding));
  background: color-mix(in srgb, var(--color-sim) 25%, transparent);
  color: var(--color-sim-text);
}
p {
  margin: 0.15rem 0;
  font-size: var(--text-base);
}
.status {
  opacity: 0.85;
}
.claim {
  font-size: var(--text-sm);
  opacity: 0.65;
}
.near {
  opacity: 0.7;
}
.note {
  font-size: var(--text-sm);
  color: var(--color-warn);
}
.warn {
  color: var(--color-warn);
  font-size: var(--text-base);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.5rem;
}
.actions button {
  border: 1px solid var(--tint-4);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--text-base);
  border-radius: calc(6px * var(--rounding));
  padding: 0.35rem 0.8rem;
  cursor: pointer;
}
.actions .route {
  background: var(--color-primary);
  color: var(--color-ink);
  border-color: transparent;
  font-weight: 600;
}
</style>
