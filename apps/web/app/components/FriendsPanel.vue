<script setup lang="ts">
import type { FeedConnectionState, FriendView } from '@event-map/positioning';

const props = defineProps<{
  friends: FriendView[];
  connection: FeedConnectionState | null;
  levelName: (levelId: string) => string;
  time: (at: number) => string;
}>();
defineEmits<{ select: [id: string]; close: []; addFriend: [] }>();

const connected = useFriendships().entries;
const privacy = usePrivacyScreen();

const order = { live: 0, 'last-known': 1, hidden: 2 } as const;
const sorted = computed(() =>
  [...props.friends].sort(
    (a, b) => order[a.status] - order[b.status] || a.profile.name.localeCompare(b.profile.name),
  ),
);
</script>

<template>
  <section class="friends" aria-label="Friends">
    <header>
      <strong>Friends</strong>
      <span class="muted">{{ friends.filter((f) => f.status === 'live').length }} live</span>
      <button class="close" aria-label="Close friends" @click="$emit('close')">×</button>
    </header>
    <IdentitySection @add-friend="$emit('addFriend')" />
    <SharingSection />
    <ConnectedFriends />
    <button class="privacy" @click="privacy.show">What the server and friends can see</button>
    <p v-if="connection && connection !== 'connected'" class="warn" role="status">
      {{ connection === 'offline' ? 'This device is offline.' : 'Reconnecting to the server…' }}
      Positions are not updated meanwhile; they turn into last known positions.
    </p>
    <p v-if="!friends.length && !connected.length" class="muted empty">
      No friends yet. In development, the simulator adds simulated friends.
    </p>
    <ul>
      <li v-for="friend in sorted" :key="friend.profile.id">
        <button :class="friend.status" @click="$emit('select', friend.profile.id)">
          <i class="swatch" :style="{ background: hexColor(friend.profile.color) }" />
          <span class="text">
            <span class="name">
              {{ friend.profile.name }}
              <span v-if="friend.profile.simulated" class="sim">simulated</span>
            </span>
            <span class="status">{{ friendStatusText(friend, { levelName, time }) }}</span>
          </span>
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.friends {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  overflow-y: auto;
}
/*
 * Only the friend list shrinks and scrolls; on a short screen (a phone held sideways) the
 * whole panel scrolls once the list is down to a few rows.
 */
.friends > * {
  flex-shrink: 0;
}
.friends > ul {
  flex-shrink: 1;
  min-height: 7rem;
}
header {
  display: flex;
  gap: 0.5rem;
  align-items: baseline;
}
.close {
  margin-left: auto;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: var(--text-xl);
  cursor: pointer;
}
.muted {
  opacity: 0.7;
  font-size: var(--text-md);
}
.empty {
  margin: 0;
}
.privacy {
  align-self: flex-start;
  border: 0;
  padding: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-size: var(--text-sm);
  text-decoration: underline;
  opacity: 0.75;
  cursor: pointer;
}
.warn {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--color-warn);
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
}
li button {
  width: 100%;
  display: flex;
  gap: 0.6rem;
  align-items: center;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: 0.35rem 0.25rem;
  border-radius: calc(6px * var(--rounding));
  cursor: pointer;
}
@media (hover: hover) {
  li button:hover {
    background: var(--tint-1);
  }
}
.swatch {
  width: 0.8rem;
  height: 0.8rem;
  border-radius: 50%;
  flex: none;
}
.last-known .swatch {
  opacity: 0.45;
}
.hidden .swatch {
  background: transparent !important;
  border: 1px solid var(--tint-5);
}
.text {
  display: grid;
}
.name {
  font-weight: 600;
}
.status {
  font-size: var(--text-sm);
  opacity: 0.75;
}
.hidden .status,
.last-known .status {
  opacity: 0.55;
}
.sim {
  font-size: var(--text-2xs);
  font-weight: 500;
  padding: 0.05rem 0.35rem;
  border-radius: calc(999px * var(--rounding));
  background: color-mix(in srgb, var(--color-sim) 25%, transparent);
  color: var(--color-sim-text);
  vertical-align: 1px;
}
</style>
