<script setup lang="ts">
/*
 * The identity itself, folded away below the friends: where it is kept, its key fingerprint,
 * and deleting it (SPEC.md §9). Nothing here is needed day to day, and deleting must not sit
 * next to the buttons that are.
 */
const identity = useIdentity();
const install = useInstall();
const friendships = useFriendships();
const sharing = useSharing();
const profile = useProfile();
const feed = useFeedStats();
/** Counters of the position feed, for finding out why a friend does not show up. */
const feedText = computed(() => {
  const stats = feed.value;
  if (!stats) return null;
  const list = (counts: Record<string, number | undefined>) =>
    Object.entries(counts)
      .map(([reason, count]) => `${reason} ${count}`)
      .join(', ');
  const refused = list(stats.refused);
  const rejected = list(stats.rejected);
  return (
    `sent ${stats.sent}, received ${stats.received}` +
    (refused ? `, not accepted: ${refused}` : '') +
    (rejected ? `, refused by the server: ${rejected}` : '')
  );
});

const exists = computed(
  () => !['loading', 'creating', 'unsupported', 'none'].includes(identity.state.value),
);
const deleting = ref(false);
const deleteBusy = ref(false);
/** The revocation code is on screen. */
const showCode = ref(false);
const revoked = computed(() => identity.state.value === 'revoked');
/** Why deleting on the server failed, if it did. */
const deleteFailed = ref<'unreachable' | 'rejected' | null>(null);

function cancelDelete() {
  deleting.value = false;
  deleteFailed.value = null;
}

/** On the server first (friendships, keys, sessions), then on this device. */
async function deleteEverywhere() {
  deleteBusy.value = true;
  try {
    const result = await identity.deleteEverywhere();
    if (result === 'deleted') {
      await friendships.forgetLocal();
      sharing.forget();
      profile.forget();
      cancelDelete();
    } else {
      deleteFailed.value = result;
    }
  } finally {
    deleteBusy.value = false;
  }
}

/** When the server cannot help: this device only. */
async function forgetHere() {
  await friendships.forgetLocal();
  sharing.forget();
  profile.forget();
  await identity.forget();
  cancelDelete();
}
</script>

<template>
  <details v-if="exists" class="identity-details">
    <summary>
      Your identity
      <span v-if="install.iosBrowser.value" class="warn">kept in {{ install.browser }}</span>
      <span v-else-if="identity.state.value === 'signed-in'" class="ok">ready</span>
    </summary>
    <div class="body">
      <p class="muted">
        Anonymous: a key that only exists on this device, without a name, email or password. There
        is no recovery.
      </p>
      <p v-if="install.iosBrowser.value" class="warn">
        This identity lives in {{ install.browser }}.
        <template v-if="install.platform.browser === 'safari'">
          Safari may delete it after a few weeks without use: open Event Map regularly.
        </template>
        The Home Screen app would have its own, separate identity.
      </p>
      <p class="muted small">Your key fingerprint</p>
      <p class="fingerprint">{{ identity.fingerprint.value }}</p>
      <template v-if="feedText">
        <p class="muted small">Positions since the app was opened</p>
        <p class="small">{{ feedText }}</p>
      </template>
      <template v-if="!revoked">
        <button class="link" :aria-expanded="showCode" @click="showCode = !showCode">
          {{
            showCode ? 'Hide the revocation code' : 'Revocation code, in case this phone is lost…'
          }}
        </button>
        <RevocationCode v-if="showCode" />
      </template>
      <div v-if="!deleting" class="danger-zone">
        <button class="link danger" @click="deleting = true">
          Delete identity from this device…
        </button>
      </div>
      <div v-else class="confirm">
        <template v-if="revoked">
          <p>
            This identity was revoked: the server has deleted it already. This deletes its keys and
            your friend list from this device.
          </p>
          <div class="actions">
            <button class="danger" @click="forgetHere">Delete from this device</button>
            <button @click="cancelDelete">Cancel</button>
          </div>
        </template>
        <template v-else>
          <p>
            This deletes your identity for good, on this device and on the server, and ends all your
            friendships. You cannot get it back.
          </p>
          <div v-if="!deleteFailed" class="actions">
            <button class="danger" :disabled="deleteBusy" @click="deleteEverywhere">
              {{ deleteBusy ? 'Deleting…' : 'Delete for good' }}
            </button>
            <button :disabled="deleteBusy" @click="cancelDelete">Cancel</button>
          </div>
          <template v-else>
            <p class="warn">
              {{
                deleteFailed === 'unreachable'
                  ? 'The server cannot be reached, so nothing was deleted. Try again when you are online.'
                  : 'The server did not accept this identity, so it could not delete it there.'
              }}
            </p>
            <p class="muted">
              Deleting only on this device leaves your public keys and friendships on the server
              until the event data is deleted; your friends keep you in their list.
            </p>
            <div class="actions">
              <button class="primary" :disabled="deleteBusy" @click="deleteEverywhere">
                Try again
              </button>
              <button class="danger" @click="forgetHere">Delete on this device only</button>
              <button @click="cancelDelete">Cancel</button>
            </div>
          </template>
        </template>
      </div>
    </div>
  </details>
</template>

<style scoped>
.identity-details {
  font-size: var(--text-md);
  border-top: 1px solid var(--tint-2);
  padding-top: 0.35rem;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
summary span {
  margin-left: 0.35rem;
  font-size: var(--text-sm);
  font-weight: 400;
}
.body {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding-top: 0.4rem;
}
p {
  margin: 0;
}
.muted {
  opacity: 0.7;
}
.small {
  font-size: var(--text-sm);
}
.warn {
  color: var(--color-warn);
}
.ok {
  color: var(--color-ok);
}
.fingerprint {
  font-family: ui-monospace, monospace;
  font-size: var(--text-sm);
  letter-spacing: 0.03em;
  word-spacing: 0.2em;
}
.confirm {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.5rem;
  border-radius: calc(8px * var(--rounding));
  background: var(--tint-1);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
button {
  border: 1px solid var(--tint-4);
  background: transparent;
  color: inherit;
  font: inherit;
  border-radius: calc(6px * var(--rounding));
  padding: 0.3rem 0.7rem;
  cursor: pointer;
}
button.primary {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: var(--color-ink);
  font-weight: 600;
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
button.link {
  border: 0;
  padding: 0;
  text-decoration: underline;
  align-self: flex-start;
  opacity: 0.85;
}
.danger {
  color: var(--color-danger);
}
button.danger:not(.link) {
  border-color: var(--color-danger);
}
.danger-zone {
  display: flex;
  margin-top: 0.5rem;
}
</style>
