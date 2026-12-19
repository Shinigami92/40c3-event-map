<script setup lang="ts">
/*
 * The revocation code of this device's identity (docs/CRYPTOGRAPHY.md, "Revoking an
 * identity"), for the user to keep away from the phone. It is a signature, made here: it
 * holds no private key, and it can be made again at any time.
 */
const identity = useIdentity();
const code = ref<string | null>(null);
const copied = ref(false);
const failed = ref(false);

onMounted(async () => {
  try {
    code.value = await identity.revocationCode();
  } catch {
    failed.value = true;
  }
});

const FILE_NAME = 'event-map-revocation-code.txt';

/** The text of the file: what the code is for, then the code as its last line. */
function fileText(value: string) {
  return [
    'Event Map: revocation code',
    '',
    'If the phone with your Event Map identity is lost or stolen, open',
    window.location.origin,
    'on any device, choose Friends, then "Revoke a lost identity", and paste this',
    'code. The identity is then deleted for good and can never be used again, and',
    "your friends' apps stop sharing with it.",
    '',
    'Whoever has this code can revoke the identity, and nothing else: it holds no',
    'key and shows no position. Keep it away from the phone, for example in a',
    'password manager.',
    '',
    value,
    '',
  ].join('\n');
}

async function save() {
  if (!code.value) return;
  const file = new File([fileText(code.value)], FILE_NAME, { type: 'text/plain' });
  // On a phone the share sheet offers "Save to Files" and password managers.
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      // Dismissed: done. Not allowed here: fall back to a download.
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = FILE_NAME;
  link.click();
  URL.revokeObjectURL(url);
}

async function copy() {
  if (!code.value) return;
  try {
    await navigator.clipboard.writeText(code.value);
    copied.value = true;
  } catch {
    // No clipboard access: the code is on screen and can be selected by hand.
    copied.value = false;
  }
}
</script>

<template>
  <div class="revocation-code">
    <p>
      If this phone is lost or stolen, this code deletes your identity for good from any device, so
      that nobody can use it and your friends stop sharing with it. It holds no key. Keep it
      <strong>away from this phone</strong>, for example in a password manager.
    </p>
    <p v-if="failed" class="warn" role="alert">The code could not be made on this device.</p>
    <template v-else-if="code">
      <textarea
        readonly
        rows="4"
        aria-label="Revocation code"
        :value="code"
        @focus="copied = false"
      />
      <div class="actions">
        <button class="ui-button primary" @click="save">Save as file</button>
        <button class="ui-button" @click="copy">{{ copied ? 'Copied' : 'Copy' }}</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.revocation-code {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
p {
  margin: 0;
}
textarea {
  box-sizing: border-box;
  width: 100%;
  resize: none;
  font-family: ui-monospace, monospace;
  font-size: var(--text-xs);
  color: inherit;
  background: var(--tint-1);
  border: 1px solid var(--tint-4);
  border-radius: calc(6px * var(--rounding));
  padding: 0.4rem 0.5rem;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  gap: 0.4rem;
}
.warn {
  color: var(--color-warn);
}
</style>
