<script setup lang="ts">
/*
 * Creating and showing the anonymous identity (SPEC.md §9). No email, phone, password or
 * name, and no recovery: the user must confirm that before anything is created.
 */
const identity = useIdentity();
const install = useInstall();
/** On iOS in Safari: the user chose to create the identity here anyway. */
const createInBrowser = ref(false);
const friendships = useFriendships();
const sharing = useSharing();
const emit = defineEmits<{ addFriend: [] }>();
const privacy = usePrivacyScreen();
const confirming = ref(false);
const acknowledged = ref(false);
const deleting = ref(false);
const deleteBusy = ref(false);
/** Why deleting on the server failed, if it did. */
const deleteFailed = ref<'unreachable' | 'rejected' | null>(null);
const showFingerprint = ref(false);

async function create() {
  if (!acknowledged.value) return;
  await identity.create(true);
  confirming.value = false;
  acknowledged.value = false;
}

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
  await identity.forget();
  cancelDelete();
}
</script>

<template>
  <section class="identity" aria-label="Your identity">
    <template v-if="identity.state.value === 'loading' || identity.state.value === 'creating'">
      <p class="muted">
        {{
          identity.state.value === 'creating'
            ? 'Creating your identity…'
            : 'Checking your identity…'
        }}
      </p>
    </template>

    <template v-else-if="identity.state.value === 'unsupported'">
      <p class="warn">
        This browser cannot create an identity (it lacks the needed cryptography). Update it, or use
        a current Safari, Chrome or Firefox.
      </p>
    </template>

    <template v-else-if="identity.state.value === 'none'">
      <p v-if="identity.createError.value" class="warn" role="alert">
        Creating the identity failed (<code>{{ identity.createError.value }}</code
        >). Try again; if it keeps failing, please report this message.
      </p>
      <template v-if="install.iosBrowser.value && !createInBrowser">
        <p><strong>Install Event Map first.</strong></p>
        <p>
          On iPhone and iPad, the Home Screen app and {{ install.browser }} keep separate data. An
          identity created here stays in {{ install.browser
          }}<template v-if="install.platform.browser === 'safari'"
            >, which may delete it after a few weeks without use</template
          >. Install the app, open it from your Home Screen and create your identity there.
        </p>
        <InstallGuide />
        <button class="link" @click="createInBrowser = true">
          Create it in {{ install.browser }} anyway
        </button>
      </template>
      <template v-else-if="!confirming">
        <p>
          To add friends you need an identity. It is anonymous: no email, phone number, password or
          name. Your friends only see what you choose to share with them.
        </p>
        <p v-if="install.canPrompt.value" class="muted small">
          Tip: install the app first, so your identity is kept with it.
          <button class="link" @click="install.prompt()">Install</button>
        </p>
        <button class="primary" @click="confirming = true">Create identity</button>
      </template>
      <div v-else class="confirm">
        <p><strong>There is no recovery.</strong></p>
        <ul>
          <li>
            Your identity is a key that only exists on this device. Nobody can restore it: not us,
            not the server.
          </li>
          <li>
            If this device's browser data is deleted, or the phone is lost, the identity is gone.
            You would create a new one and connect with your friends again.
          </li>
          <li>
            On iPhone, add this app to your home screen first: Safari may delete data of websites
            you have not used for a while.
          </li>
        </ul>
        <button class="link" @click="privacy.show">What the server learns about you</button>
        <label>
          <input v-model="acknowledged" type="checkbox" />
          I understand that losing this device's data means a new identity and connecting with my
          friends again.
        </label>
        <div class="actions">
          <button class="primary" :disabled="!acknowledged" @click="create">Create identity</button>
          <button @click="confirming = false">Cancel</button>
        </div>
      </div>
    </template>

    <template v-else>
      <p class="status">
        <span v-if="identity.state.value === 'signed-in'" class="ok">● Identity ready</span>
        <span v-else-if="identity.state.value === 'offline'" class="warn">
          ● Server not reachable. Your identity is safe on this device.
        </span>
        <span v-else-if="identity.state.value === 'no-session'" class="warn">
          ● This browser did not keep the sign-in, so friends cannot be loaded. Cookies for this
          site may be blocked. Your identity is safe on this device.
        </span>
        <span v-else class="warn">● The server did not accept this identity.</span>
        <button v-if="identity.state.value !== 'signed-in'" @click="identity.retry()">Retry</button>
      </p>
      <p v-if="install.iosBrowser.value" class="warn small">
        This identity lives in {{ install.browser }}.
        <template v-if="install.platform.browser === 'safari'">
          Safari may delete it after a few weeks without use: open Event Map regularly.
        </template>
        The Home Screen app would have its own, separate identity.
      </p>
      <button
        class="primary"
        :disabled="identity.state.value !== 'signed-in'"
        @click="emit('addFriend')"
      >
        Add a friend
      </button>
      <button class="link" @click="showFingerprint = !showFingerprint">
        {{ showFingerprint ? 'Hide' : 'Show' }} your key fingerprint
      </button>
      <p v-if="showFingerprint" class="fingerprint">{{ identity.fingerprint.value }}</p>
      <!-- Apart from the everyday buttons, so it is not hit by accident. -->
      <div v-if="!deleting" class="danger-zone">
        <button class="link danger" @click="deleting = true">
          Delete identity from this device…
        </button>
      </div>
      <div v-else class="confirm">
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
            Deleting only on this device leaves your public keys and friendships on the server until
            the event data is deleted; your friends keep you in their list.
          </p>
          <div class="actions">
            <button class="primary" :disabled="deleteBusy" @click="deleteEverywhere">
              Try again
            </button>
            <button class="danger" @click="forgetHere">Delete on this device only</button>
            <button @click="cancelDelete">Cancel</button>
          </div>
        </template>
      </div>
    </template>
  </section>
</template>

<style scoped>
.warn code {
  overflow-wrap: anywhere;
}
.identity {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--tint-2);
  font-size: var(--text-md);
}
p {
  margin: 0;
}
ul {
  margin: 0;
  padding-left: 1.1rem;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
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
.status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.confirm {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.5rem;
  border-radius: calc(8px * var(--rounding));
  background: var(--tint-1);
}
label {
  display: flex;
  gap: 0.45rem;
  align-items: flex-start;
  cursor: pointer;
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
  align-self: flex-start;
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
  margin-top: 0.9rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--tint-2);
}
.fingerprint {
  font-family: ui-monospace, monospace;
  font-size: var(--text-sm);
  letter-spacing: 0.03em;
  word-spacing: 0.2em;
}
</style>
