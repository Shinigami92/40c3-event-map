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
      {{ friend.profile.name }}
      <span v-if="friend.profile.simulated" class="sim">simulated</span>
    </h2>
    <p class="status">{{ friendStatusText(friend, { levelName, time }) }}</p>
    <p v-if="nearName && friend.status !== 'hidden'" class="near">Near {{ nearName }}</p>
    <p v-if="friend.status === 'last-known'" class="note">
      This is where {{ friend.profile.name }} was, not where they are now.
    </p>
    <p v-if="friend.status !== 'hidden' && friend.position?.outdated" class="note">
      {{ friend.profile.name }} set this position a while ago and may have moved since.
    </p>
    <p v-if="friend.status !== 'hidden' && !friend.profile.simulated" class="claim">
      As reported by {{ friend.profile.name }}’s device. The app cannot check it.
    </p>
    <div v-if="friend.status !== 'hidden'" class="actions">
      <button class="route" @click="$emit('route')">➜ Route to {{ friend.profile.name }}</button>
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
