<script setup lang="ts">
import {
  formatCode,
  isValidCode,
  normalizeCode,
  parseLink,
  type FlowFailure,
  type FlowState,
  type InvitationFlow,
  type ScannedLink,
} from '@event-map/identity';

/*
 * Adding a friend (SPEC.md §10). Best: each scans the other's screen, which verifies both
 * keys. A link or typed code works too, but stays unverified until the two compare the
 * safety number. Nothing about positions is exchanged here.
 */
const props = defineProps<{
  /** An invitation link this app was opened with. */
  opened?: ScannedLink | null;
}>();
const emit = defineEmits<{ close: []; added: [] }>();

const identity = useIdentity();
const friendships = useFriendships();

let flow: InvitationFlow | null = null;
const state = shallowRef<FlowState>({ step: 'idle' });
const scanning = ref(false);
const codeInput = ref('');
const name = ref('');
const busy = ref(false);
const now = ref(Date.now());
const copied = ref(false);

function ensureFlow(): InvitationFlow | null {
  flow ??= friendships.newFlow();
  return flow;
}

async function run(action: (flow: InvitationFlow) => Promise<FlowState>) {
  const current = ensureFlow();
  if (!current || busy.value) return;
  busy.value = true;
  try {
    state.value = { ...(await action(current)) } as FlowState;
    now.value = Date.now();
  } finally {
    busy.value = false;
  }
  if (state.value.step === 'done') {
    await friendships.refresh();
    emit('added');
  }
}

const invite = () => run((f) => f.invite());

function onScan(link: ScannedLink) {
  scanning.value = false;
  if (link.kind === 'invite') void run((f) => f.redeem(link, true));
  else void run((f) => f.scanResponse(link));
}

const typedLink = computed(() => parseLink(codeInput.value));
const typedCode = computed(() => normalizeCode(codeInput.value));
const canSubmitCode = computed(
  () => typedLink.value?.kind === 'invite' || isValidCode(typedCode.value),
);

function submitCode() {
  const link = typedLink.value;
  if (link?.kind === 'invite') void run((f) => f.redeem(link, false));
  else if (isValidCode(typedCode.value)) void run((f) => f.redeemCode(typedCode.value));
}

const confirm = () => run((f) => f.confirm(name.value));

async function cancel() {
  if (flow && 'invitationId' in state.value) {
    await flow.cancel();
  }
  emit('close');
}

function restart() {
  flow = null;
  state.value = { step: 'idle' };
}

async function share(link: string) {
  if (navigator.share) {
    await navigator
      .share({ title: 'Event Map', text: 'Add me as a friend', url: link })
      .catch(() => undefined);
    return;
  }
  await navigator.clipboard?.writeText(link);
  copied.value = true;
  setTimeout(() => (copied.value = false), 2000);
}

// The countdown, and the other side's progress (joined, confirmed, declined) every 2 s.
let ticks = 0;
const timer = setInterval(() => {
  now.value = Date.now();
  const step = state.value.step;
  if (++ticks % 2 || !flow || busy.value) return;
  if (step === 'inviting' || step === 'joined' || step === 'waiting') void run((f) => f.poll());
}, 1000);
onBeforeUnmount(() => clearInterval(timer));

// Opened through a link: redeem it only when the user taps Continue. Anyone can make a phone
// open a link (a chat message, another website); opening one must not act by itself.
const openedHandled = ref(false);
const askOpened = computed(
  () =>
    props.opened?.kind === 'invite' &&
    !openedHandled.value &&
    state.value.step === 'idle' &&
    identity.state.value === 'signed-in',
);
function continueOpened() {
  const link = props.opened;
  openedHandled.value = true;
  if (link?.kind === 'invite') void run((f) => f.redeem(link, false));
}
function ignoreOpened() {
  openedHandled.value = true;
  emit('close');
}

const secondsLeft = computed(() =>
  state.value.step === 'inviting'
    ? Math.max(0, Math.round((state.value.expiresAt - now.value) / 1000))
    : 0,
);

const failures: Record<FlowFailure, string> = {
  'key-changed':
    'This person is already in your friend list, but the server now reports other keys for them. Do not add them this way: someone may be pretending to be them. If they really set up a new phone, remove the old entry first, then meet and connect again.',
  'fingerprint-mismatch':
    'The keys the server returned do not match the code you scanned. Do not add this person this way: the server or the network may have been tampered with. Try again, and tell the organizers if it happens again.',
  revoked:
    'This person revoked that identity, for example after losing their phone. It can never be added again: whoever uses it now is not them. Ask them for an invitation from their new identity.',
  'wrong-response': 'That code belongs to another invitation.',
  expired: 'The invitation expired or was already used. Create a new one.',
  declined: 'The invitation was declined or withdrawn.',
  'own-invitation': 'That is your own invitation. Your friend scans it with their phone.',
  'already-friends': 'You are already friends.',
  'rate-limited': 'Too many attempts. Wait a minute and try again.',
  closed: 'Adding friends has ended for this event. Friends you already have stay.',
  unreachable: 'The server cannot be reached. Try again in a moment.',
  'signed-out': 'Your identity is not signed in. Try again in a moment.',
  invalid: 'Something did not fit. Try again.',
};
</script>

<template>
  <div class="backdrop" @click.self="cancel">
    <section class="dialog" role="dialog" aria-modal="true" aria-label="Add a friend">
      <header>
        <strong>Add a friend</strong>
        <button class="dismiss" aria-label="Close" @click="cancel">×</button>
      </header>

      <template v-if="identity.state.value !== 'signed-in'">
        <template v-if="identity.state.value === 'none' && opened?.kind === 'invite'">
          <p>
            <strong>This browser has no identity.</strong> If you already use Event Map as an
            installed app, open the app and enter this code there:
          </p>
          <p v-if="opened.code" class="code">{{ formatCode(opened.code) }}</p>
          <p class="muted">
            Otherwise create an identity in the Friends panel first; the invitation continues after
            that.
          </p>
        </template>
        <p v-else class="muted">
          Your identity is needed for this. Create it in the Friends panel.
        </p>
      </template>

      <QrScanner v-else-if="scanning" @scan="onScan" @close="scanning = false" />

      <template v-else-if="askOpened">
        <p><strong>You opened an invitation link.</strong></p>
        <p>
          Continue only if you know who sent it and want to connect. They learn who you are only
          when you add them.
        </p>
        <div class="choices">
          <button class="ui-button primary" :disabled="busy" @click="continueOpened">
            Continue
          </button>
          <button class="ui-button" @click="ignoreOpened">Ignore</button>
        </div>
      </template>

      <template v-else-if="state.step === 'idle'">
        <p>Best in person: you show a code, your friend scans it, then the other way round.</p>
        <div class="choices">
          <button class="ui-button primary" :disabled="busy" @click="invite">Show my code</button>
          <button class="ui-button" :disabled="busy" @click="scanning = true">Scan a code</button>
        </div>
        <form class="enter" @submit.prevent="submitCode">
          <label for="friend-code">Or enter your friend’s code or link</label>
          <div class="row">
            <input
              id="friend-code"
              v-model="codeInput"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck="false"
              placeholder="ABCD-EFGH"
            />
            <button class="ui-button" :disabled="!canSubmitCode || busy">Join</button>
          </div>
        </form>
      </template>

      <template v-else-if="state.step === 'inviting'">
        <QrCode :text="state.qrText" label="Your invitation code" />
        <p>Your friend opens Event Map → Friends → Add a friend → <em>Scan a code</em>.</p>
        <p class="muted">
          No camera? They enter <span class="code inline">{{ formatCode(state.code) }}</span>, or
          you send the link. Codes and links are not verified: you will scan each other’s safety
          code afterwards, in person.
        </p>
        <div class="choices">
          <button class="ui-button" @click="share(state.link)">
            {{ copied ? 'Copied' : 'Share link' }}
          </button>
          <button class="ui-button" :disabled="busy" @click="invite">New code</button>
        </div>
        <p class="muted small">
          Valid for {{ Math.floor(secondsLeft / 60) }}:{{
            String(secondsLeft % 60).padStart(2, '0')
          }}, once.
        </p>
      </template>

      <template v-else-if="state.step === 'joined' || state.step === 'waiting'">
        <!-- The inviter learns who the invitee is only once they accept: the response code
             comes after "Add friend". -->
        <template v-if="state.role === 'invitee' && state.step === 'waiting'">
          <QrCode v-if="state.responseText" :text="state.responseText" label="Your response code" />
          <p>Let your friend scan this, so their phone can check your key too.</p>
        </template>
        <p v-else-if="state.role === 'invitee'">
          <strong>Add them to accept.</strong> Your friend sees who you are only after that.
        </p>
        <template v-else-if="!state.verified">
          <p><strong>Someone accepted your invitation.</strong></p>
          <p>Scan the code on their screen to verify them.</p>
          <div class="choices">
            <button class="ui-button primary" @click="scanning = true">Scan their code</button>
          </div>
        </template>
        <p v-if="state.previousName" class="muted">
          This is <bdi>{{ state.previousName }}</bdi> from your friend list, with the same key as
          before.
        </p>
        <p :class="state.verified ? 'ok' : 'warn'">
          {{
            !state.verified
              ? 'Not verified yet: scan each other’s safety code afterwards.'
              : state.previousName
                ? '✓ You verified this key before.'
                : '✓ Their key matches the code you scanned.'
          }}
        </p>

        <form v-if="state.step === 'joined'" class="enter" @submit.prevent="confirm">
          <label for="friend-name">Their name (stays on this device)</label>
          <div class="row">
            <input
              id="friend-name"
              v-model="name"
              dir="auto"
              maxlength="40"
              :placeholder="state.previousName ?? 'Name'"
            />
            <button class="ui-button primary" :disabled="busy">Add friend</button>
          </div>
        </form>
        <p v-else class="muted">Waiting for your friend to confirm…</p>
        <button class="ui-link" @click="cancel">Decline</button>
      </template>

      <template v-else-if="state.step === 'done'">
        <p class="ok">
          ✓ <bdi>{{ state.friend.name }}</bdi> is now your friend.
        </p>
        <p v-if="!state.friend.verified" class="muted">
          Scan each other’s safety code in the friend list, in person. Until both of you did, no
          positions can be shared.
        </p>
        <p class="muted small">
          Verified friends see each other on the map while both share. Positions are encrypted on
          your devices; the server passes them on and cannot read them.
        </p>
        <button class="ui-button primary" @click="emit('close')">Done</button>
      </template>

      <template v-else-if="state.step === 'failed'">
        <p
          :class="
            state.reason === 'fingerprint-mismatch' || state.reason === 'key-changed'
              ? 'danger'
              : 'warn'
          "
        >
          {{ failures[state.reason] }}
        </p>
        <button class="ui-button" @click="restart">Start again</button>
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
  width: min(100%, 420px);
  max-height: calc(100% - 1.5rem);
  overflow: auto;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.6rem;
  padding: 0.9rem 1rem 1rem;
  border-radius: calc(12px * var(--rounding));
  background: var(--color-surface);
  border: 1px solid var(--tint-2);
  font-size: var(--text-base);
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
.dialog :deep(.qr) {
  align-self: center;
}
.choices {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.enter {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.row {
  display: flex;
  gap: 0.4rem;
}
input {
  flex: 1;
  min-width: 0;
  font: inherit;
  font-size: var(--text-lg);
  color: inherit;
  background: var(--tint-1);
  border: 1px solid var(--tint-4);
  border-radius: calc(6px * var(--rounding));
  padding: 0.4rem 0.55rem;
}
.code {
  font-family: ui-monospace, monospace;
  font-size: var(--text-3xl);
  letter-spacing: 0.08em;
  text-align: center;
}
.code.inline {
  font-size: 1em;
  font-weight: 600;
}
.muted {
  opacity: 0.75;
}
.small {
  font-size: var(--text-sm);
}
.ok {
  color: var(--color-ok);
}
.warn {
  color: var(--color-warn);
}
.danger {
  color: var(--color-danger);
  font-weight: 600;
}
.ui-link {
  align-self: flex-start;
}
</style>
