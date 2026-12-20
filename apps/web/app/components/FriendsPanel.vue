<script setup lang="ts">
import type { FeedConnectionState, FriendView } from '@event-map/positioning';

const props = defineProps<{
  friends: FriendView[];
  connection: FeedConnectionState | null;
  levelName: (levelId: string) => string;
  time: (at: number) => string;
  /** Opened to create the identity (from the welcome): go straight to its warning. */
  createIdentity?: boolean;
}>();
defineEmits<{ select: [id: string]; close: []; addFriend: [] }>();

const connected = useFriendships().entries;
const privacy = usePrivacyScreen();
const identity = useIdentity();
const hasIdentity = computed(
  () => !['loading', 'creating', 'unsupported', 'none'].includes(identity.state.value),
);
const simulated = __SIMULATOR__;
const revoking = ref(false);

const order = { live: 0, 'last-known': 1, hidden: 2 } as const;
// Real friends have their row with the connected friends; this lists the simulated ones.
const sorted = computed(() =>
  props.friends
    .filter((friend) => friend.profile.simulated)
    .sort(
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
    <IdentitySection :confirm-at-once="createIdentity" @add-friend="$emit('addFriend')" />
    <p v-if="connection && connection !== 'connected'" class="warn" role="status">
      {{ connection === 'offline' ? 'This device is offline.' : 'Reconnecting to the server…' }}
      Positions are not updated meanwhile; they turn into last known positions.
    </p>
    <!-- One list: the friends connected by invitation, then those with a position on the map. -->
    <div v-if="friends.length || connected.length" class="people">
      <ConnectedFriends
        :friends="friends"
        :level-name="levelName"
        :time="time"
        @select="(id) => $emit('select', id)"
      />
      <ul v-if="sorted.length">
        <li v-for="friend in sorted" :key="friend.profile.id">
          <button :class="friend.status" @click="$emit('select', friend.profile.id)">
            <i class="swatch" :style="{ background: hexColor(friend.profile.color) }" />
            <span class="text">
              <span class="name">
                <bdi>{{ friend.profile.name }}</bdi>
                <span
                  v-if="friend.profile.sharedName"
                  class="warn"
                  title="Another friend has this name too"
                  aria-label="Another friend has this name too"
                  >⚠</span
                >
                <span v-if="friend.profile.simulated" class="sim">simulated</span>
              </span>
              <span class="status">{{ friendStatusText(friend, { levelName, time }) }}</span>
            </span>
          </button>
        </li>
      </ul>
    </div>
    <p v-else-if="hasIdentity" class="muted empty">
      No friends yet. Meet one and choose “Add a friend”.<template v-if="simulated">
        In development, the simulator adds simulated friends.</template
      >
    </p>
    <SharingSection />
    <ProfileSection />
    <IdentityDetails />
    <button class="privacy" @click="privacy.show">What the server and friends can see</button>
    <button class="privacy" @click="revoking = true">Lost a phone? Revoke its identity</button>
    <Teleport to="body">
      <RevokeDialog v-if="revoking" @close="revoking = false" />
    </Teleport>
  </section>
</template>

<style scoped>
/* As high as its content, up to the column: a few friends do not need the whole side. */
.friends {
  flex: 0 1 auto;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  overflow-y: auto;
}
/*
 * Only the friend list shrinks and scrolls; on a short screen (a phone held sideways) the
 * whole panel scrolls once the list is down to a few rows. With a friend's details open (the
 * safety number, the sharing settings) the list keeps its height and the panel scrolls: a
 * safety number is not compared through a slit.
 */
.friends > * {
  flex-shrink: 0;
}
.friends > .people {
  flex-shrink: 1;
  min-height: 2.2rem;
  overflow-y: auto;
}
.friends > .people:has(li:nth-child(3)) {
  min-height: 7rem;
}
.friends > .people:has(.details) {
  flex-shrink: 0;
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
