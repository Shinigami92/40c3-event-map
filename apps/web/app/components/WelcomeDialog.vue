<script setup lang="ts">
import IconMap from '~icons/lucide/map';
import IconPin from '~icons/lucide/map-pin';
import IconShield from '~icons/lucide/shield';
import IconSparkles from '~icons/lucide/sparkles';

/*
 * What the app is and how to use it (first visit, and the ⓘ button): a few short cards, one
 * idea each, only what is not obvious from the screen. The position and friends cards act
 * directly (use the phone's location, tap the own spot, create an identity); the last card
 * ends with "Show me around" (the tour, `GuidedTour.vue`) or "Done". Nothing is asked for
 * before a tap: the location permission comes with "Use my location".
 *
 * Someone who scans a code on a wall lands here in a browser tab and wants the map, so the
 * cards come first. How to install (SPEC.md §17) is a page of its own, reached from the first
 * card, from the hint under the header and before creating an identity on an iPhone.
 */
defineProps<{
  eventName: string;
  /** The phone's location can be used on this map (it has a geographic origin). */
  canLocate: boolean;
}>();
const emit = defineEmits<{
  close: [];
  setPosition: [];
  locate: [];
  createIdentity: [];
  tour: [];
}>();
const privacy = usePrivacyScreen();
const { tap, Tap } = useTapWord();
const install = useInstall();
const sourceUrl = useRuntimeConfig().public.sourceUrl;
const identity = useIdentity();
/** The installed app without an identity: the install page sent people here to create it. */
const identityNext = computed(() => install.standalone.value && identity.state.value === 'none');
const welcome = useWelcome();
const dialog = ref<HTMLElement | null>(null);
const installable = computed(() => install.guide.value.kind !== 'installed');
const computer = computed(() => install.guide.value.kind === 'computer');
/** Touch screens get finger gestures explained, everything else the mouse. */
const touch = import.meta.client && window.matchMedia('(pointer: coarse)').matches;

const page = ref<'install' | 'welcome'>(
  welcome.startPage.value === 'install' && installable.value ? 'install' : 'welcome',
);
const CARDS = ['welcome', 'map', 'me', 'friends'] as const;
const card = ref(0);
const last = computed(() => card.value === CARDS.length - 1);
/** Which way the cards slide: forward moves the next one in from the right. */
const direction = ref<'forward' | 'back'>('forward');

function focusDialog() {
  dialog.value?.scrollTo({ top: 0 });
  dialog.value?.focus();
}
function showPage(next: 'install' | 'welcome') {
  page.value = next;
  card.value = 0;
  focusDialog();
}
function goTo(index: number) {
  if (index < 0 || index >= CARDS.length || index === card.value) return;
  direction.value = index > card.value ? 'forward' : 'back';
  card.value = index;
  focusDialog();
}

/** Swiping sideways on a touch screen turns the cards. */
let swipe: { x: number; y: number } | null = null;
function onPointerDown(event: PointerEvent) {
  swipe = event.pointerType === 'mouse' ? null : { x: event.clientX, y: event.clientY };
}
function onPointerUp(event: PointerEvent) {
  if (!swipe || page.value !== 'welcome') return;
  const dx = event.clientX - swipe.x;
  const dy = event.clientY - swipe.y;
  swipe = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) goTo(card.value + (dx < 0 ? 1 : -1));
}

function onKey(event: KeyboardEvent) {
  if (privacy.open.value) return;
  if (event.key === 'Escape') emit('close');
  else if (page.value === 'welcome' && event.key === 'ArrowRight') goTo(card.value + 1);
  else if (page.value === 'welcome' && event.key === 'ArrowLeft') goTo(card.value - 1);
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
      aria-labelledby="welcome-title"
      tabindex="-1"
    >
      <template v-if="page === 'install'">
        <header>
          <strong id="welcome-title">{{
            computer ? 'Event Map is made for your phone' : 'Install Event Map first'
          }}</strong>
          <button class="dismiss" aria-label="Close" @click="emit('close')">×</button>
        </header>
        <p v-if="computer" class="intro">
          At <strong>{{ eventName }}</strong> it shows you the venue in 3D, the talks and the way
          there, and works without network. You can look around on this computer too.
        </p>
        <template v-else>
          <p class="intro">
            Installed, Event Map opens full screen from your home screen and keeps working without
            network at <strong>{{ eventName }}</strong>. No app store, nothing to sign up for.
          </p>
          <p v-if="install.platform.os === 'ios'" class="muted">
            On iPhone this matters more: the Home Screen app and {{ install.browser }} keep separate
            data<template v-if="install.platform.browser === 'safari'"
              >, and Safari may delete it after a few weeks without use</template
            >. Install first, then create your identity in the app.
          </p>
        </template>
        <InstallGuide />
        <div class="actions">
          <button class="ui-button" @click="showPage('welcome')">
            {{ computer ? 'Look around on this computer' : 'Continue in the browser' }}
          </button>
        </div>
      </template>

      <template v-else>
        <header>
          <span class="step" aria-hidden="true">{{ card + 1 }} / {{ CARDS.length }}</span>
          <button class="dismiss" aria-label="Close" @click="emit('close')">×</button>
        </header>

        <Transition :name="`card-${direction}`" mode="out-in">
          <div
            :key="card"
            class="card"
            aria-live="polite"
            @pointerdown="onPointerDown"
            @pointerup="onPointerUp"
          >
            <template v-if="CARDS[card] === 'welcome'">
              <IconSparkles class="hero" aria-hidden="true" />
              <strong id="welcome-title" class="title">Welcome to Event Map</strong>
              <p>
                A 3D map of <strong>{{ eventName }}</strong> with its schedule. It works without
                network and needs no account<template v-if="installable"
                  >, and it runs in this browser</template
                >.
              </p>
              <div v-if="identityNext" class="next">
                <p>
                  <strong>Installed.</strong> To add friends, create your identity here in the app.
                  It stays on this device.
                </p>
                <button class="ui-button" @click="emit('createIdentity')">Create identity</button>
              </div>
              <button v-if="installable" class="link" @click="showPage('install')">
                {{ computer ? 'Open it on your phone' : 'How to install the app' }}
              </button>
            </template>

            <template v-else-if="CARDS[card] === 'map'">
              <IconMap class="hero" aria-hidden="true" />
              <strong id="welcome-title" class="title">Floors and view</strong>
              <p>The buttons on the right switch between the floors.</p>
              <p class="muted">
                Red pins mark talks that are on now, green dots points of interest: {{ tap }} one.
              </p>
              <p class="muted">
                {{
                  touch
                    ? 'Slide two fingers up or down to tilt the view.'
                    : 'Drag with the right mouse button to turn and tilt the view.'
                }}
              </p>
            </template>

            <template v-else-if="CARDS[card] === 'me'">
              <IconPin class="hero" aria-hidden="true" />
              <strong id="welcome-title" class="title">Where you are</strong>
              <p v-if="canLocate">
                Your phone can put you on the map and keep you there while the app is open. Indoors
                it is often too imprecise: then {{ tap }} your spot or choose the place you are at.
              </p>
              <p v-else>{{ Tap }} your spot on the map; later, <strong>Me</strong> moves it.</p>
              <div class="choices">
                <button v-if="canLocate" class="ui-button primary" @click="emit('locate')">
                  Use my location
                </button>
                <button
                  class="ui-button"
                  :class="{ primary: !canLocate }"
                  @click="emit('setPosition')"
                >
                  {{ Tap }} my spot
                </button>
              </div>
              <p class="muted">Then <strong>Walk mode</strong> moves you along as you walk.</p>
            </template>

            <template v-else>
              <IconShield class="hero" aria-hidden="true" />
              <strong id="welcome-title" class="title">Friends, privately</strong>
              <p>
                Add friends in person with a code. You see each other on the map while you both
                share.
              </p>
              <template v-if="identity.state.value === 'none'">
                <template v-if="install.iosBrowser.value">
                  <p class="muted">
                    On iPhone, create your identity in the installed app, so it is kept.
                  </p>
                  <button class="link" @click="showPage('install')">How to install</button>
                </template>
                <div v-else class="choices">
                  <button class="ui-button primary" @click="emit('createIdentity')">
                    Create my identity
                  </button>
                </div>
              </template>
              <p class="muted">
                Your position goes only to friends you verified, encrypted for each of them. No
                analytics, no trackers.
              </p>
              <button class="link" @click="privacy.show">What the server and friends see</button>
            </template>
          </div>
        </Transition>

        <nav class="dots" aria-label="Introduction">
          <button
            v-for="(name, index) in CARDS"
            :key="name"
            :class="{ active: index === card }"
            :aria-label="`Card ${index + 1} of ${CARDS.length}`"
            :aria-current="index === card ? 'step' : undefined"
            @click="goTo(index)"
          />
        </nav>

        <div v-if="!last" class="actions">
          <button class="ui-button" @click="emit('close')">Skip</button>
          <span class="grow" />
          <button v-if="card > 0" class="ui-button" @click="goTo(card - 1)">Back</button>
          <button class="ui-button primary" @click="goTo(card + 1)">Next</button>
        </div>
        <div v-else class="actions">
          <button class="ui-button" @click="emit('tour')">Show me around</button>
          <span class="grow" />
          <button v-if="card > 0" class="ui-button" @click="goTo(card - 1)">Back</button>
          <button class="ui-button primary" @click="emit('close')">Done</button>
        </div>

        <!-- On every card, so the dialog keeps its height from card to card. -->
        <p class="license muted">
          Free software under the AGPL-3.0-or-later.
          <a :href="sourceUrl" target="_blank" rel="noopener">Source code</a>
        </p>
      </template>
    </section>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: grid;
  place-items: center;
  background: var(--color-backdrop);
  padding: env(safe-area-inset-top) 0.75rem env(safe-area-inset-bottom);
}
.dialog {
  box-sizing: border-box;
  width: min(100%, 440px);
  max-height: calc(100% - 1.5rem);
  overflow: hidden auto; /* the cards slide in sideways */
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  padding: 0.9rem 1rem 1rem;
  border-radius: calc(12px * var(--rounding));
  background: var(--color-surface);
  border: 1px solid var(--tint-2);
  font-size: var(--text-base);
  line-height: 1.4;
  outline: none;
}
/* On a short screen the dialog scrolls; nothing in it shrinks under the next part. */
.dialog > * {
  flex-shrink: 0;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: var(--text-lg);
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
.muted {
  opacity: 0.75;
}
.license {
  font-size: var(--text-sm);
}
.license a {
  color: inherit;
}
.next {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.75rem;
  padding: 0.55rem 0.7rem;
  border-radius: calc(8px * var(--rounding));
  background: color-mix(in srgb, var(--color-primary) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--color-primary) 35%, transparent);
}
.next p {
  flex: 1 1 14rem;
}
.link {
  border: 0;
  padding: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-decoration: underline;
  opacity: 0.8;
  cursor: pointer;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.2rem;
}
.step {
  font-size: var(--text-sm);
  opacity: 0.6;
}
.card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.6rem;
  min-height: 12rem;
  text-align: center;
  touch-action: pan-y;
}
/* Narrow screens wrap more: as high as the highest card, so the buttons below stay put. */
@media (max-width: 700px) and (min-height: 600px) {
  .card {
    min-height: 15rem;
  }
}
.card .title {
  font-size: var(--text-xl);
}
.card .next {
  text-align: start;
}
.hero {
  width: 2.6rem;
  height: 2.6rem;
  color: var(--color-link);
  margin-top: 0.3rem;
}
.dots {
  display: flex;
  justify-content: center;
  gap: 0.15rem;
}
.dots button {
  width: 1.5rem;
  height: 1.5rem;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}
.dots button::after {
  content: '';
  display: block;
  width: 0.5rem;
  height: 0.5rem;
  margin: auto;
  border-radius: 50%;
  background: var(--tint-5);
  transition:
    background 0.2s,
    transform 0.2s;
}
.dots button.active::after {
  background: var(--color-link);
  transform: scale(1.3);
}
.grow {
  flex: 1;
}
.choices {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.5rem;
}
.card-forward-enter-active,
.card-forward-leave-active,
.card-back-enter-active,
.card-back-leave-active {
  transition:
    opacity 0.15s ease,
    transform 0.15s ease;
}
.card-forward-enter-from,
.card-back-leave-to {
  opacity: 0;
  transform: translateX(1.5rem);
}
.card-forward-leave-to,
.card-back-enter-from {
  opacity: 0;
  transform: translateX(-1.5rem);
}
/* A phone held sideways: no pictures, so the buttons stay on the screen. */
@media (max-height: 500px) {
  .hero {
    display: none;
  }
  .card {
    min-height: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .card-forward-enter-active,
  .card-forward-leave-active,
  .card-back-enter-active,
  .card-back-leave-active {
    transition: none;
  }
}
</style>
