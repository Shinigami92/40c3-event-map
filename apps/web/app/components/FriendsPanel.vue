<script setup lang="ts">
import IconNext from '~icons/lucide/chevron-right';
import { refDebounced } from '@vueuse/core';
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
/** Also while the app signs in again (back in the foreground), so that nothing jumps. */
const canAdd = computed(
  () =>
    identity.identityId.value !== null &&
    !['creating', 'unsupported', 'none'].includes(identity.state.value),
);
const disconnected = computed(() => props.connection !== null && props.connection !== 'connected');
/**
 * Only when it lasts: back in the foreground the app always connects anew, and a line that
 * comes and goes above the list would move the friends just as one is tapped.
 */
const lastingly = refDebounced(disconnected, 2000);
/** No position goes out: also without a connection at all, as when signing in failed. */
const paused = refDebounced(
  computed(() => props.connection !== 'connected'),
  2000,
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
      <button
        v-if="canAdd"
        class="ui-button primary add"
        :disabled="identity.state.value !== 'signed-in'"
        @click="$emit('addFriend')"
      >
        Add a friend
      </button>
      <button class="close" aria-label="Close friends" @click="$emit('close')">×</button>
    </header>
    <IdentitySection :confirm-at-once="createIdentity" />
    <p v-if="disconnected && lastingly" class="warn" role="status">
      {{ connection === 'offline' ? 'This device is offline.' : 'Reconnecting to the server…' }}
      Positions are not updated meanwhile; they turn into last known positions.
    </p>
    <SharingSection :paused="paused && connection !== 'connected'" />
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
    <ProfileSection />
    <IdentityDetails />
    <button class="more" @click="privacy.show">
      What the server and friends can see <IconNext aria-hidden="true" />
    </button>
    <button class="more" @click="revoking = true">
      Lost a phone? Revoke its identity <IconNext aria-hidden="true" />
    </button>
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
 * The panel scrolls as a whole under its header: a list that scrolls by itself between the
 * other sections is down to two or three rows on a phone.
 */
.friends > * {
  flex-shrink: 0;
}
header {
  /* At the very top, over the panel's padding: nothing shows above it while scrolling. */
  position: sticky;
  top: -0.5rem;
  z-index: 1;
  display: flex;
  gap: 0.5rem;
  align-items: center;
  margin: -0.5rem -0.75rem 0;
  padding: 0.5rem 0.75rem 0.4rem;
  background: var(--color-surface);
}
header .muted {
  flex: 1;
  white-space: nowrap;
}
.add {
  font-size: var(--text-md);
  white-space: nowrap;
}
.close {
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
.more {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  border: 0;
  border-top: 1px solid var(--tint-2);
  padding: 0.4rem 0 0;
  background: none;
  color: inherit;
  font: inherit;
  font-size: var(--text-md);
  text-align: left;
  cursor: pointer;
}
.more svg {
  flex: none;
  opacity: 0.6;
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
