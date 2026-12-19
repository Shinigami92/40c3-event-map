<script setup lang="ts">
/*
 * The in-app version of docs/PRIVACY.md (SPEC.md §15, "Privacy transparency"): short, in
 * plain words, and honest about what is built and what is planned. Keep the two in step.
 */
const privacy = usePrivacyScreen();
const sharing = useSharing();
const dialog = ref<HTMLElement | null>(null);

const retentionText = computed(
  () =>
    ({ off: 'not kept', '1h': '1 hour', event: 'until the event ends' })[sharing.retention.value],
);

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') privacy.hide();
}
onMounted(() => {
  window.addEventListener('keydown', onKey);
  dialog.value?.focus();
});
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="backdrop" @click.self="privacy.hide">
    <section
      ref="dialog"
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-title"
      tabindex="-1"
    >
      <header>
        <strong id="privacy-title">Your privacy</strong>
        <button class="dismiss" aria-label="Close" @click="privacy.hide">×</button>
      </header>

      <p class="status">
        <strong>In this version:</strong> your position leaves this device only for friends you
        verified, and only encrypted for them. The design of the encryption was reviewed by someone
        other than its author; this code has not been reviewed yet.
      </p>

      <ul class="short">
        <li>No account: no email, phone number or password. A name only if you set one.</li>
        <li>
          The server knows a random ID per person, their public keys, who is friends with whom and
          the sharing settings. It cannot read your name for friends, and never gets the names you
          give friends.
        </li>
        <li>Map, routes and schedule work on your device. No analytics, no trackers.</li>
        <li>There is no recovery, and you can delete your identity at any time.</li>
        <li>
          Encryption cannot protect against the app's own code, or against someone holding your
          unlocked phone. See below.
        </li>
      </ul>

      <details>
        <summary>What stays on this device</summary>
        <ul>
          <li>Your keys and ID. The private key never leaves the device.</li>
          <li>
            The keys your friends encrypt positions to. A new one every 12 hours; old ones are
            deleted after 7 days.
          </li>
          <li>
            Per friend, the number and time of the last position accepted from them, so that an old
            one cannot be shown again. Not the position.
          </li>
          <li>
            Your friends: their keys, the names you gave them, the name and symbol they set for
            themselves, and your sharing settings for them.
          </li>
          <li>The name and symbol you set for friends, if any.</li>
          <li>Your current position, only until the tab closes (at most 2 hours). No history.</li>
          <li>Step counting and compass readings: in memory only, never stored or sent.</li>
          <li>Settings such as step-free routes.</li>
        </ul>
        <p>All of this is stored unencrypted in the browser.</p>
        <p>
          On iPhone, Safari may delete a website's data after weeks without use, and with it the
          identity. Adding the app to the Home Screen avoids that.
        </p>
      </details>

      <details>
        <summary>What the server stores, and for how long</summary>
        <ul>
          <li>
            Per person: the random ID, the public keys, whether sharing is on and the day it last
            signed in. Kept until you delete your identity, after 60 days without use, or until all
            data is deleted after the event.
          </li>
          <li>
            Per friendship: who is friends with whom (by ID), whether each side checked the other's
            key, and each side's sharing settings. Deleted when either of you removes the
            friendship.
          </li>
          <li>
            Per person: the public half of the keys friends encrypt positions to, signed by your
            key, until they run out after 13 hours. They show roughly when you had the app open.
          </li>
          <li>
            In memory only, never on disk: sign-in sessions (up to 24 hours), invitations (5
            minutes), whether you are connected, and per friend your last position, encrypted, for
            as long as you chose.
          </li>
          <li>
            In memory only, if you set a name or symbol for friends: one encrypted copy per verified
            friend, which only that friend can open. All copies are the same size, whatever the
            name. Gone when the friendship ends or the server restarts; your device then sends it
            again.
          </li>
          <li>
            Per revoked identity, for good: a hash of its ID and its signature over the revocation.
            It names nobody: it only confirms a revocation to someone who knows the identity
            already.
          </li>
          <li>
            Never: names it could read, contact data, IP addresses, positions it could read, or a
            location history.
          </li>
        </ul>
        <p>
          Your sharing settings are decided on this device. The server only gets a copy to enforce
          them: if its copy differs, the app sends yours again and warns you, so the server can
          never make you share more than you chose.
        </p>
      </details>

      <details>
        <summary>What is sent</summary>
        <ul>
          <li>
            To sign in: your ID, your public keys and a signature. The private key stays here.
          </li>
          <li>For friends: invitations, confirmations and sharing settings, over HTTPS.</li>
          <li>Map and schedule come from this app's own server. Nothing is sent to c3nav.</li>
          <li>
            Invitation codes and links: a one-time token and a check value for your keys that
            differs every time, so two of your invitations cannot be linked.
          </li>
          <li>
            Positions, encrypted on this device for each friend, with keys that change every 12
            hours. All the same size, sent at a steady rate while you share. The server passes them
            on but cannot read them.
          </li>
        </ul>
      </details>

      <details>
        <summary>What friends can see</summary>
        <p>A friend sees your position only when all of this is true:</p>
        <ol>
          <li>you both checked each other's keys (by scanning each other's QR codes),</li>
          <li>you share with them, and they want to see you,</li>
          <li>you are sharing right now.</li>
        </ol>
        <p>
          They see where you are, how exact, and how old it is; with <em>approximate</em> only the
          room or area, reduced on your phone before it leaves. Never a history. Stopping or
          removing a friend takes effect at once.
        </p>
        <p>
          A friend's position is what their phone reports; someone could send a false one about
          themselves.
        </p>
      </details>

      <details>
        <summary>When your location is shared</summary>
        <p>
          Only while the app is open in the foreground. When you switch apps or lock the phone,
          sharing stops; nothing runs in the background. Friends then see you as gone after about 15
          seconds. "Stop sharing" in the Friends panel stops it for everyone at once.
        </p>
      </details>

      <details>
        <summary>Last known position</summary>
        <p>
          So friends see where you were last after you close the app. Only friends who could see you
          live; kept for as long as you choose (your choice: {{ retentionText }}), at most until the
          event ends. The server keeps only the last one, encrypted, in memory, and cannot read it.
        </p>
      </details>

      <details>
        <summary>What encryption does not hide</summary>
        <ul>
          <li>
            The server sees which ID talks to which, when and how often, and your IP address while
            you are connected. It does not log IP addresses. Against floods, it counts sign-ins per
            address for up to a minute, under a scrambled value, not the address itself.
          </li>
          <li>
            The hosting provider and networks on the way, including the event Wi-Fi, can see IP
            addresses and timing.
          </li>
          <li>
            Friends can remember, screenshot or record positions they received. Share only with
            people you trust; <em>approximate</em> helps when in doubt.
          </li>
        </ul>
      </details>

      <details>
        <summary>What encryption cannot protect</summary>
        <p>
          <strong>The app's code.</strong> This is a website: whoever controls the code your browser
          loads (the operator, the host, or someone who broke into them) could ship a version that
          reads your keys. Strict browser security settings already let the app run only its own
          scripts, which blocks injected ones. The keys that positions are encrypted to change every
          12 hours, so a key read once does not open what comes later. <em>Planned:</em> separate
          hosting and published checksums of each release.
        </p>
        <p>
          <strong>A stolen or seized phone.</strong> Whoever has it unlocked gets your keys, your
          friend list with the names you gave, and your position, and can see what friends share
          with you until they remove you. With the revocation code you saved when you created your
          identity, you delete it for good from any device (Friends → “Lost a phone? Revoke its
          identity”): it can never be used again, and your friends' apps stop sharing with it. The
          app has no lock of its own yet: your phone's screen lock is what protects it.
        </p>
      </details>

      <details>
        <summary>No recovery, and deleting</summary>
        <p>
          Nobody can restore a lost identity: there is no email, password, administrator or backup.
          If the browser data is deleted or the phone is lost, create a new identity and connect
          with your friends again.
        </p>
        <p>
          "Delete identity" in the Friends panel deletes it on the server (ending all friendships)
          and then on this device. After the event, all identities and friendships are deleted.
        </p>
      </details>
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
  position: sticky;
  top: -0.9rem;
  margin: -0.9rem -1rem 0;
  padding: 0.6rem 1rem 0.4rem;
  background: var(--color-surface);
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
ul,
ol {
  margin: 0;
  padding-left: 1.2rem;
}
li + li {
  margin-top: 0.2rem;
}
.status {
  padding: 0.5rem 0.6rem;
  border-radius: calc(8px * var(--rounding));
  background: color-mix(in srgb, var(--color-warn) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--color-warn) 30%, transparent);
}
details {
  border-top: 1px solid var(--tint-2);
  padding-top: 0.5rem;
}
details > :not(summary) {
  margin-top: 0.4rem;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
summary em {
  font-weight: 400;
  opacity: 0.7;
}
</style>
