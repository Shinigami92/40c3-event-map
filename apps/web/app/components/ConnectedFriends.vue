<script setup lang="ts">
import { useIntervalFn } from '@vueuse/core';
import type { SafetyCodeCheck } from '@event-map/crypto';
import { avatarSymbol, type FriendEntry, type FriendStatus } from '@event-map/identity';
import type { FriendView } from '@event-map/positioning';
import type { FriendPermissions } from '@event-map/protocol';

/*
 * Friends connected through invitations, with their verification status, fingerprint and
 * safety number (SPEC.md §10, "Key verification" and "Friendship management"). A verified
 * friend's row says where they are, as far as they share it.
 */
const props = defineProps<{
  /** The friends with their positions, as the map shows them. */
  friends: FriendView[];
  levelName: (levelId: string) => string;
  time: (at: number) => string;
}>();
defineEmits<{ select: [id: string] }>();
const friendships = useFriendships();
const views = computed(() => new Map(props.friends.map((f) => [f.profile.id, f])));
/** The friend as the map shows them, once both sides verified. */
const viewOf = (entry: FriendEntry) =>
  entry.status === 'verified' ? (views.value.get(entry.identityId) ?? null) : null;
const open = ref<string | null>(null);
const details = shallowRef<{
  fingerprint: string;
  safetyNumber: string[];
  safetyCode: string;
} | null>(null);
const scanning = ref(false);
/** What the last scan of a safety code gave, while it is not a match. */
const scanProblem = ref<Exclude<SafetyCodeCheck, 'match'> | null>(null);
const removing = ref(false);
const busy = ref(false);

const labels: Record<FriendStatus, string> = {
  verified: 'Verified',
  'awaiting-their-check': 'Waiting for them to compare',
  unverified: 'Not verified: scan each other’s safety code',
  'key-changed': 'Key changed!',
  pending: 'Waiting for them to confirm',
  ended: 'Friendship ended',
  unknown: 'Not confirmed on this device',
  revoked: 'Revoked',
};

const scanProblems: Record<Exclude<SafetyCodeCheck, 'match'>, (name: string) => string> = {
  own: (name) => `That is your own code. Scan the one on ${name}’s phone.`,
  mismatch: (name) =>
    `The codes do not match. Make sure that this is ${name}’s phone and that ${name} opened ` +
    'your entry in their friend list. If so, your phones do not hold each other’s keys. Then ' +
    'do not trust this connection: remove each other and connect again in person, with the ' +
    'QR code.',
  invalid: () => 'That is not a safety code.',
};

async function onSafetyCode(entry: FriendEntry, text: string) {
  scanning.value = false;
  busy.value = true;
  try {
    const result = await friendships.scanSafetyCode(entry, text);
    scanProblem.value = result === 'match' ? null : result;
  } finally {
    busy.value = false;
  }
}

async function toggle(entry: FriendEntry) {
  removing.value = false;
  scanning.value = false;
  scanProblem.value = null;
  if (open.value === entry.identityId) {
    open.value = null;
    return;
  }
  open.value = entry.identityId;
  details.value = null;
  details.value = await friendships.details(entry);
  // The safety number must be on the screen to be compared: on a phone the row may be low.
  await nextTick();
  list.value?.querySelector('.details')?.parentElement?.scrollIntoView({
    block: 'nearest',
    behavior: 'smooth',
  });
}
const list = useTemplateRef<HTMLElement>('list');

async function act(action: () => Promise<void>) {
  busy.value = true;
  try {
    await action();
  } finally {
    busy.value = false;
    removing.value = false;
  }
}

/**
 * Saves one change on this device, then on the server, where revoking takes effect at once.
 * The settings shown are this device's, never the server's copy.
 */
async function update(entry: FriendEntry, change: Partial<FriendPermissions>) {
  const current = entry.permissions;
  if (!current) return;
  busy.value = true;
  try {
    await friendships.setPermissions(entry, { ...current, ...change });
  } finally {
    busy.value = false;
  }
}

const checked = (event: Event) => (event.target as HTMLInputElement).checked;
const precision = (event: Event) =>
  (event.target as HTMLSelectElement).value as FriendPermissions['locationPrecision'];

onMounted(() => void friendships.refresh());

/*
 * The server does not announce it when a friend confirms the invitation or the safety number.
 * Two people comparing numbers stand next to each other and watch both screens, so ask again
 * while an answer is awaited and this list is on screen.
 */
const AWAITED_CHECK_MS = 3000;
const awaiting = computed(() =>
  friendships.entries.value.some(
    (entry) => entry.status === 'awaiting-their-check' || entry.status === 'pending',
  ),
);
const { pause, resume } = useIntervalFn(
  () => {
    if (document.visibilityState === 'visible') void friendships.refresh();
  },
  AWAITED_CHECK_MS,
  { immediate: false },
);
watch(awaiting, (waiting) => (waiting ? resume() : pause()), { immediate: true });
</script>

<template>
  <section v-if="friendships.entries.value.length" class="connected" aria-label="Connected friends">
    <ul ref="list">
      <li v-for="entry in friendships.entries.value" :key="entry.identityId">
        <button class="row" :aria-expanded="open === entry.identityId" @click="toggle(entry)">
          <span class="name">
            <i
              v-if="viewOf(entry)"
              class="swatch"
              :style="{ background: hexColor(viewOf(entry)!.profile.color) }"
            /><span v-if="avatarSymbol(entry.avatar)" class="avatar" aria-hidden="true">{{
              avatarSymbol(entry.avatar)
            }}</span
            ><bdi>{{ entry.name }}</bdi>
            <span v-if="entry.sharedName" class="warn" title="Another friend has this name too"
              >⚠</span
            >
          </span>
          <span v-if="viewOf(entry)" class="status where" :class="viewOf(entry)!.status">
            {{ friendStatusText(viewOf(entry)!, { levelName, time }) }}
          </span>
          <span v-else class="status" :class="entry.status">{{ labels[entry.status] }}</span>
        </button>
        <div v-if="open === entry.identityId" class="details">
          <p v-if="entry.displayName && entry.displayName !== entry.name" class="muted">
            Calls themselves “<bdi>{{ entry.displayName }}</bdi
            >”.
          </p>
          <p v-if="entry.sharedName" class="warn">
            Another friend in your list has this name too. A name is only what a friend says about
            themselves: when in doubt, compare the key fingerprint below with them.
          </p>
          <p v-if="entry.status === 'revoked'" class="danger">
            <bdi>{{ entry.name }}</bdi> revoked this identity, for example because their phone was
            lost or stolen. Nothing is shared with it any more, and it can never be added again. To
            reconnect, meet them and add their new identity.
          </p>
          <p v-else-if="entry.status === 'key-changed'" class="danger">
            The server reports a different key for <bdi>{{ entry.name }}</bdi> than the one you
            checked. Do not trust it: meet them and connect again.
          </p>
          <p v-else-if="entry.status === 'ended'" class="muted">
            The server knows no friendship with <bdi>{{ entry.name }}</bdi> any more: they removed
            it, or the development server restarted. Invite them again.
          </p>
          <template v-else-if="details">
            <template v-if="entry.status === 'verified'">
              <p class="ok">✓ Verified: you both compared your keys.</p>
              <button
                v-if="viewOf(entry)?.position && viewOf(entry)?.status !== 'hidden'"
                class="ui-button"
                @click="$emit('select', entry.identityId)"
              >
                Show on map
              </button>
            </template>
            <template
              v-if="entry.status === 'unverified' || entry.status === 'awaiting-their-check'"
            >
              <p v-if="entry.status === 'awaiting-their-check'" class="ok">
                ✓ You checked <bdi>{{ entry.name }}</bdi>’s keys. Now they check yours: they scan
                this code on your phone.
              </p>
              <p v-else>
                Check each other’s keys, in person: <bdi>{{ entry.name }}</bdi> scans this code on
                your phone, and you scan the code on theirs.
              </p>
              <QrScanner
                v-if="scanning"
                kind="safety"
                @text="(text) => onSafetyCode(entry, text)"
                @close="scanning = false"
              />
              <template v-else>
                <QrCode
                  :text="details.safetyCode"
                  :label="`Your safety code for ${isolate(entry.name)}`"
                />
                <p v-if="scanProblem" class="danger" role="alert">
                  {{ scanProblems[scanProblem](isolate(entry.name)) }}
                </p>
                <button
                  v-if="entry.status === 'unverified'"
                  class="ui-button primary"
                  :disabled="busy"
                  @click="
                    scanProblem = null;
                    scanning = true;
                  "
                >
                  {{ scanProblem ? 'Scan again' : `Scan ${entry.name}’s code` }}
                </button>
              </template>
              <details class="numbers">
                <summary>No camera? Compare the numbers</summary>
                <p>
                  Read this safety number with <bdi>{{ entry.name }}</bdi>, in person: all 12
                  groups. It must be the same on both devices.
                </p>
                <ol class="safety" aria-label="Safety number">
                  <li v-for="(group, i) in details.safetyNumber" :key="i">{{ group }}</li>
                </ol>
                <button
                  v-if="entry.status === 'unverified'"
                  class="ui-button"
                  :disabled="busy"
                  @click="act(() => friendships.markVerified(entry))"
                >
                  All 12 groups match
                </button>
              </details>
            </template>
            <p class="muted small">Their key fingerprint</p>
            <p class="fingerprint">{{ details.fingerprint }}</p>
          </template>
          <fieldset
            v-if="
              entry.server &&
              entry.permissions &&
              entry.status !== 'key-changed' &&
              entry.status !== 'revoked'
            "
            class="permissions"
            :disabled="busy"
          >
            <legend>
              Sharing with <bdi>{{ entry.name }}</bdi>
            </legend>
            <label>
              <input
                type="checkbox"
                :checked="entry.permissions.shareMyLocation"
                @change="update(entry, { shareMyLocation: checked($event) })"
              />
              Share my location with <bdi>{{ entry.name }}</bdi>
            </label>
            <label class="indent">
              Precision
              <select
                :value="entry.permissions.locationPrecision"
                :disabled="!entry.permissions.shareMyLocation"
                @change="update(entry, { locationPrecision: precision($event) })"
              >
                <option value="precise">Precise</option>
                <option value="approximate" title="Only the room or area">Approximate</option>
              </select>
            </label>
            <label class="indent">
              <input
                type="checkbox"
                :checked="entry.permissions.shareOnlyWhileActive"
                :disabled="!entry.permissions.shareMyLocation"
                @change="update(entry, { shareOnlyWhileActive: checked($event) })"
              />
              Only while I share (no last known position)
            </label>
            <label>
              <input
                type="checkbox"
                :checked="entry.permissions.allowViewingTheirLocation"
                @change="update(entry, { allowViewingTheirLocation: checked($event) })"
              />
              Show me where <bdi>{{ entry.name }}</bdi> is
            </label>
            <p v-if="entry.pin?.permissionsSynced === false" class="warn small">
              Saved on this device. The server could not be reached; it is updated when it can be.
            </p>
          </fieldset>
          <p
            v-if="!['verified', 'key-changed', 'revoked'].includes(entry.status)"
            class="muted small"
          >
            No positions are exchanged until both of you checked the other’s keys.
          </p>
          <button v-if="!removing" class="ui-link danger" @click="removing = true">
            {{ entry.server ? 'Remove friend…' : 'Remove from this device' }}
          </button>
          <div v-else class="confirm">
            <p v-if="entry.server">
              Remove <bdi>{{ entry.name }}</bdi>? You would have to meet again to reconnect.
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
  font-size: var(--text-md);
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
  padding: 0.35rem 0.25rem;
  border: 0;
  border-radius: calc(6px * var(--rounding));
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
@media (hover: hover) {
  .row:hover {
    background: var(--tint-1);
  }
}
.row[aria-expanded='true'] {
  background: var(--tint-1);
}
.name {
  font-weight: 600;
  font-size: var(--text-lg);
}
.status {
  font-size: var(--text-sm);
  opacity: 0.85;
}
.status.verified,
.status.where.live,
.ok {
  color: var(--color-ok);
}
.status.where {
  text-align: right;
}
.avatar {
  margin-right: 0.3rem;
}
.swatch {
  display: inline-block;
  width: 0.7rem;
  height: 0.7rem;
  margin-right: 0.4rem;
  border-radius: 50%;
}
.status.unverified,
.status.awaiting-their-check,
.status.pending,
.status.unknown {
  color: var(--color-warn);
}
.status.key-changed,
.status.revoked,
.status.ended {
  color: var(--color-danger);
}
.details {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.45rem 0.25rem 0.6rem;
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
  font-size: var(--text-lg);
}
.numbers {
  align-self: stretch;
}
.numbers summary {
  cursor: pointer;
  padding: 0.3rem 0;
}
.numbers[open] {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  align-items: flex-start;
}
.fingerprint {
  font-family: ui-monospace, monospace;
  font-size: var(--text-xs);
  word-spacing: 0.2em;
}
.muted {
  opacity: 0.7;
}
.small {
  font-size: var(--text-xs);
}
.danger {
  color: var(--color-danger);
}
.warn {
  color: var(--color-warn);
}
.permissions {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 0;
  margin: 0;
  padding: 0.4rem 0.5rem 0.5rem;
  border: 1px solid var(--tint-2);
  border-radius: calc(6px * var(--rounding));
  align-self: stretch;
}
.permissions legend {
  font-size: var(--text-xs);
  opacity: 0.75;
  padding: 0 0.25rem;
}
.permissions label {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  cursor: pointer;
}
.permissions .indent {
  padding-left: 1.4rem;
}
.permissions select {
  min-width: 0;
  flex: 1;
  font: inherit;
  color: inherit;
  background: var(--tint-1);
  border: 1px solid var(--tint-4);
  border-radius: calc(6px * var(--rounding));
  padding: 0.1rem 0.25rem;
}
.confirm {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  align-items: center;
}
</style>
