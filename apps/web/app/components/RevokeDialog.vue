<script setup lang="ts">
import { fingerprint, formatFingerprint, type RevocationCertificate } from '@event-map/crypto';

/*
 * Revoking an identity with its revocation code (docs/CRYPTOGRAPHY.md, "Revoking an
 * identity"): for a phone that is lost or stolen. It works on any device and needs no
 * identity here, only the code the user saved.
 */
const emit = defineEmits<{ close: [] }>();
const identity = useIdentity();
const dialog = ref<HTMLElement | null>(null);
const text = ref('');
/** The certificate found in the text, once its signature was checked. */
const certificate = shallowRef<RevocationCertificate | null>(null);
const fingerprintText = ref('');
const checked = ref(false);
const busy = ref(false);
const result = ref<'ok' | 'unknown' | 'invalid' | 'unreachable' | null>(null);
const own = computed(() => certificate.value?.identity.identityId === identity.identityId.value);

let reading = 0;
watch(text, async (value) => {
  const turn = ++reading;
  result.value = null;
  const found = await identity.readRevocationCode(value);
  if (turn !== reading) return;
  certificate.value = found;
  checked.value = value.trim() !== '';
  fingerprintText.value = found ? formatFingerprint(await fingerprint(found.identity)) : '';
});

async function load(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  // A revocation file is a few hundred bytes: nothing larger is read.
  if (file && file.size < 100_000) text.value = await file.text();
}

async function revoke() {
  if (!certificate.value) return;
  busy.value = true;
  try {
    result.value = await identity.revoke(certificate.value);
  } finally {
    busy.value = false;
  }
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') emit('close');
}
onMounted(() => {
  window.addEventListener('keydown', onKey);
  dialog.value?.focus();
});
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="backdrop" @click.self="emit('close')">
    <section
      ref="dialog"
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="revoke-title"
      tabindex="-1"
    >
      <header>
        <strong id="revoke-title">Revoke a lost identity</strong>
        <button class="dismiss" aria-label="Close" @click="emit('close')">×</button>
      </header>
      <template v-if="result === 'ok'">
        <p class="ok">✓ The identity is revoked.</p>
        <p>
          It is deleted on the server and can never be used again. Your friends' apps stop sharing
          with it the next time they are online, and mark it as revoked.
        </p>
        <p v-if="own">
          It was the identity on this device. Delete it here (Friends → Your identity), then create
          a new one.
        </p>
        <p v-else>
          Create a new identity on your new device and meet your friends to connect again.
        </p>
        <button class="ui-button primary" @click="emit('close')">Done</button>
      </template>
      <template v-else>
        <p>
          If a phone with your identity is lost or stolen, paste the revocation code you saved when
          you created it. The identity is deleted for good, whoever has the phone can no longer use
          it, and your friends' apps stop sharing with it.
        </p>
        <label for="revoke-code">Revocation code</label>
        <textarea
          id="revoke-code"
          v-model="text"
          rows="5"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          placeholder="event-map-revoke-v1:…"
        />
        <label class="file">
          or open the saved file
          <input type="file" accept=".txt,text/plain" @change="load" />
        </label>
        <p v-if="checked && !certificate" class="warn" role="alert">
          This holds no valid revocation code. Paste the whole code, from
          <code>event-map-revoke-v1:</code> to its end.
        </p>
        <template v-if="certificate">
          <p class="muted small">Key fingerprint of the identity this code revokes</p>
          <p class="fingerprint">{{ fingerprintText }}</p>
          <p v-if="own" class="warn"><strong>This is the identity on this device.</strong></p>
          <p class="danger"><strong>This cannot be undone.</strong> There is no way back.</p>
          <p v-if="result === 'unknown'" class="warn" role="alert">
            The server knows no identity for this code. It may have been deleted long ago, or the
            code belongs to another server.
          </p>
          <p v-else-if="result === 'invalid'" class="warn" role="alert">
            The server did not accept this code.
          </p>
          <p v-else-if="result === 'unreachable'" class="warn" role="alert">
            The server cannot be reached, so nothing was revoked. Try again.
          </p>
          <div class="actions">
            <button class="ui-button danger" :disabled="busy" @click="revoke">
              {{ busy ? 'Revoking…' : 'Revoke for good' }}
            </button>
            <button class="ui-button" :disabled="busy" @click="emit('close')">Cancel</button>
          </div>
        </template>
      </template>
    </section>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: center;
  background: var(--color-backdrop);
  padding: env(safe-area-inset-top) 0.75rem env(safe-area-inset-bottom);
}
.dialog {
  box-sizing: border-box;
  width: min(100%, 460px);
  max-height: calc(100% - 1.5rem);
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding: 0.9rem 1rem 1rem;
  border-radius: calc(12px * var(--rounding));
  background: var(--color-surface);
  border: 1px solid var(--tint-2);
  font-size: var(--text-md);
  line-height: 1.4;
  outline: none;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.dismiss {
  border: 0;
  background: none;
  color: inherit;
  font-size: var(--text-2xl);
  cursor: pointer;
}
p {
  margin: 0;
}
textarea {
  box-sizing: border-box;
  width: 100%;
  resize: vertical;
  font-family: ui-monospace, monospace;
  font-size: var(--text-sm);
  color: inherit;
  background: var(--tint-1);
  border: 1px solid var(--tint-4);
  border-radius: calc(6px * var(--rounding));
  padding: 0.4rem 0.5rem;
  overflow-wrap: anywhere;
}
.file {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  font-size: var(--text-sm);
  opacity: 0.85;
}
.fingerprint {
  font-family: ui-monospace, monospace;
  font-size: var(--text-xs);
  word-spacing: 0.2em;
}
.actions {
  display: flex;
  gap: 0.4rem;
}
.muted {
  opacity: 0.7;
}
.small {
  font-size: var(--text-xs);
}
.ok {
  color: var(--color-ok);
}
.warn {
  color: var(--color-warn);
}
.danger {
  color: var(--color-danger);
}
</style>
