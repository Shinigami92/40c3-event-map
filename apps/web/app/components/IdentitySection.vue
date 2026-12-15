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
const emit = defineEmits<{ addFriend: [] }>();
const confirming = ref(false);
const acknowledged = ref(false);
const deleting = ref(false);
const showFingerprint = ref(false);

async function create() {
  if (!acknowledged.value) return;
  await identity.create(true);
  confirming.value = false;
  acknowledged.value = false;
}

async function forget() {
  // End the friendships first: afterwards nobody could ever remove them.
  await friendships.removeAll();
  await identity.forget();
  deleting.value = false;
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
      <template v-if="install.iosBrowser.value && !createInBrowser">
        <p><strong>Add Event Map to your Home Screen first.</strong></p>
        <p>
          On iPhone and iPad, the Home Screen app and Safari keep separate data. An identity created
          here stays in Safari, and Safari may delete it after a few weeks without use.
        </p>
        <p class="muted">
          Tap the Share button (the square with an arrow), choose
          <em>Add to Home Screen</em>, then open Event Map from the Home Screen and create your
          identity there.
        </p>
        <button class="link" @click="createInBrowser = true">Create it in Safari anyway</button>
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
        <span v-else class="warn">● The server did not accept this identity.</span>
        <button v-if="identity.state.value !== 'signed-in'" @click="identity.retry()">Retry</button>
      </p>
      <p v-if="install.iosBrowser.value" class="warn small">
        This identity lives in Safari, which may delete it after a few weeks without use. Open Event
        Map regularly; the Home Screen app would have its own, separate identity.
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
      <template v-if="!deleting">
        <button class="link danger" @click="deleting = true">
          Delete identity from this device…
        </button>
      </template>
      <div v-else class="confirm">
        <p>
          This deletes your identity for good and ends all your friendships. You cannot get it back.
        </p>
        <div class="actions">
          <button class="danger" @click="forget">Delete for good</button>
          <button @click="deleting = false">Cancel</button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.identity {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid rgb(255 255 255 / 0.1);
  font-size: 0.85rem;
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
  font-size: 0.78rem;
}
.warn {
  color: #ffcf70;
}
.ok {
  color: #7ee0a1;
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
  border-radius: 8px;
  background: rgb(255 255 255 / 0.05);
}
label {
  display: flex;
  gap: 0.45rem;
  align-items: flex-start;
  cursor: pointer;
}
.actions {
  display: flex;
  gap: 0.5rem;
}
button {
  border: 1px solid rgb(255 255 255 / 0.2);
  background: transparent;
  color: inherit;
  font: inherit;
  border-radius: 6px;
  padding: 0.3rem 0.7rem;
  cursor: pointer;
}
button.primary {
  background: #6fa8dc;
  border-color: #6fa8dc;
  color: #10131a;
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
  color: #ff8a8a;
}
button.danger:not(.link) {
  border-color: #ff8a8a;
}
.fingerprint {
  font-family: ui-monospace, monospace;
  font-size: 0.8rem;
  letter-spacing: 0.03em;
  word-spacing: 0.2em;
}
</style>
