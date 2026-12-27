<script setup lang="ts">
/*
 * Creating the anonymous identity (SPEC.md §9): no email, phone, password or name, and no
 * recovery, which the user must confirm before anything is created. With an identity, this
 * only says why the server cannot be used, when it cannot. The identity itself (fingerprint,
 * deleting) is in `IdentityDetails.vue`, below the friends.
 */
const identity = useIdentity();
const install = useInstall();
/** On iOS in Safari: the user chose to create the identity here anyway. */
const createInBrowser = ref(false);
const props = defineProps<{
  /** The user already asked to create an identity (on the welcome): skip the introduction. */
  confirmAtOnce?: boolean;
}>();
const privacy = usePrivacyScreen();
/** The no-recovery warning, the last step before the identity is created. */
const confirming = ref(props.confirmAtOnce && !install.iosBrowser.value);
const acknowledged = ref(false);
/** Signed in, or signing in again with an identity that is there: nothing to say. */
const quiet = computed(
  () =>
    !identity.offerRevocationCode.value &&
    (identity.state.value === 'signed-in' ||
      (identity.state.value === 'loading' && identity.identityId.value !== null)),
);

function cancel() {
  confirming.value = false;
  createInBrowser.value = false;
}

async function create() {
  if (!acknowledged.value) return;
  await identity.create(true);
  confirming.value = false;
  acknowledged.value = false;
}
</script>

<template>
  <section v-if="!quiet" class="identity" aria-label="Your identity">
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
        <!-- They read why not and chose to: straight to the warning, without the introduction. -->
        <button class="link" @click="createInBrowser = confirming = true">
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
            If this device's browser data is deleted, or the device is lost, the identity is gone.
            You would create a new one and connect with your friends again.
          </li>
          <li v-if="install.iosBrowser.value">
            It is kept in {{ install.browser
            }}<template v-if="install.platform.browser === 'safari'"
              >, which may delete it after a few weeks without use</template
            >. The Home Screen app would have its own, separate identity.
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
          <button @click="cancel">Cancel</button>
        </div>
      </div>
    </template>

    <template v-else>
      <div v-if="identity.offerRevocationCode.value" class="confirm" role="status">
        <p><strong>Your identity is ready. Save its revocation code.</strong></p>
        <RevocationCode />
        <p class="muted small">You find it again under “Your identity”.</p>
        <div class="actions">
          <button @click="identity.offerRevocationCode.value = false">Done</button>
        </div>
      </div>
      <p v-if="identity.state.value === 'revoked'" class="status">
        <span class="warn">
          ● This identity was revoked with its revocation code. It can never be used again. Delete
          it from this device (Your identity, below), then create a new one.
        </span>
      </p>
      <p v-else-if="identity.state.value !== 'signed-in'" class="status">
        <span v-if="identity.state.value === 'offline'" class="warn">
          ● Server not reachable. Your identity is safe on this device.
        </span>
        <span v-else-if="identity.state.value === 'no-session'" class="warn">
          ● This browser did not keep the sign-in, so friends cannot be loaded. Cookies for this
          site may be blocked. Your identity is safe on this device.
        </span>
        <span v-else class="warn">● The server did not accept this identity.</span>
        <button @click="identity.retry()">Retry</button>
      </p>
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
</style>
