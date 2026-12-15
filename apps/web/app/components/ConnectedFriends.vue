<script setup lang="ts">
import type { FriendEntry, FriendStatus } from '@event-map/identity';

/*
 * Friends connected through invitations, with their verification status, fingerprint and
 * safety number (SPEC.md §10, "Key verification" and "Friendship management").
 */
const friendships = useFriendships();
const open = ref<string | null>(null);
const details = shallowRef<{ fingerprint: string; safetyNumber: string[] } | null>(null);
const removing = ref(false);
const busy = ref(false);

const labels: Record<FriendStatus, string> = {
  verified: 'Verified',
  'awaiting-their-check': 'Waiting for them to compare',
  unverified: 'Not verified: compare the safety number',
  'key-changed': 'Key changed!',
  pending: 'Waiting for them to confirm',
  ended: 'Friendship ended',
  unknown: 'Not confirmed on this device',
};

async function toggle(entry: FriendEntry) {
  removing.value = false;
  if (open.value === entry.identityId) {
    open.value = null;
    return;
  }
  open.value = entry.identityId;
  details.value = null;
  details.value = await friendships.details(entry);
}

async function act(action: () => Promise<void>) {
  busy.value = true;
  try {
    await action();
  } finally {
    busy.value = false;
    removing.value = false;
  }
}

onMounted(() => void friendships.refresh());
</script>

<template>
  <section v-if="friendships.entries.value.length" class="connected" aria-label="Connected friends">
    <ul>
      <li v-for="entry in friendships.entries.value" :key="entry.identityId">
        <button class="row" :aria-expanded="open === entry.identityId" @click="toggle(entry)">
          <span class="name">{{ entry.name }}</span>
          <span class="status" :class="entry.status">{{ labels[entry.status] }}</span>
        </button>
        <div v-if="open === entry.identityId" class="details">
          <p v-if="entry.status === 'key-changed'" class="danger">
            The server reports a different key for {{ entry.name }} than the one you checked. Do not
            trust it: meet them and connect again.
          </p>
          <p v-else-if="entry.status === 'ended'" class="muted">
            The server knows no friendship with {{ entry.name }} any more: they removed it, or the
            development server restarted. Invite them again.
          </p>
          <template v-else-if="details">
            <template
              v-if="entry.status === 'unverified' || entry.status === 'awaiting-their-check'"
            >
              <p>
                Compare this safety number with {{ entry.name }}, in person. It must be the same on
                both phones.
              </p>
              <ol class="safety" aria-label="Safety number">
                <li v-for="(group, i) in details.safetyNumber" :key="i">{{ group }}</li>
              </ol>
              <button
                v-if="entry.status === 'unverified'"
                class="ui-button primary"
                :disabled="busy"
                @click="act(() => friendships.markVerified(entry))"
              >
                The numbers match
              </button>
            </template>
            <p class="muted small">Their key fingerprint</p>
            <p class="fingerprint">{{ details.fingerprint }}</p>
          </template>
          <p class="muted small">
            No positions are shared yet: that needs the reviewed encryption.
          </p>
          <button v-if="!removing" class="ui-link danger" @click="removing = true">
            {{ entry.server ? 'Remove friend…' : 'Remove from this device' }}
          </button>
          <div v-else class="confirm">
            <p v-if="entry.server">
              Remove {{ entry.name }}? You would have to meet again to reconnect.
            </p>
            <button
              class="ui-button danger"
              :disabled="busy"
              @click="act(() => friendships.remove(entry))"
            >
              Remove
            </button>
            <button class="ui-button" @click="removing = false">Cancel</button>
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.connected {
  font-size: 0.85rem;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.row {
  width: 100%;
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  align-items: baseline;
  padding: 0.35rem 0.4rem;
  border: 0;
  border-radius: 6px;
  background: rgb(255 255 255 / 0.04);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.name {
  font-weight: 600;
}
.status {
  font-size: 0.78rem;
  opacity: 0.85;
}
.status.verified {
  color: #7ee0a1;
}
.status.unverified,
.status.awaiting-their-check,
.status.pending,
.status.unknown {
  color: #ffcf70;
}
.status.key-changed,
.status.ended {
  color: #ff8a8a;
}
.details {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.45rem 0.4rem 0.6rem;
  align-items: flex-start;
}
p {
  margin: 0;
}
.safety {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(4, auto);
  gap: 0.2rem 0.7rem;
  font-family: ui-monospace, monospace;
  font-size: 1rem;
}
.fingerprint {
  font-family: ui-monospace, monospace;
  font-size: 0.75rem;
  word-spacing: 0.2em;
}
.muted {
  opacity: 0.7;
}
.small {
  font-size: 0.75rem;
}
.danger {
  color: #ff8a8a;
}
.confirm {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  align-items: center;
}
</style>
