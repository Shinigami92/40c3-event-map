<script setup lang="ts">
import IconCalendar from '~icons/lucide/calendar-days';
import IconMap from '~icons/lucide/map';
import IconPin from '~icons/lucide/map-pin';
import IconShield from '~icons/lucide/shield';
import IconUsers from '~icons/lucide/users';

/*
 * What the app is and how to use it, in a few lines (first visit, and the ⓘ button).
 * Asks for nothing: sensor permissions are only requested when a feature needs them.
 *
 * Someone who scans a code on a wall lands here in a browser tab. The first visit outside
 * the installed app therefore starts with installing it (SPEC.md §17): on a phone in this
 * browser or in one that can, on a computer by opening it on the phone.
 */
defineProps<{ eventName: string }>();
const emit = defineEmits<{ close: []; setPosition: []; createIdentity: [] }>();
const privacy = usePrivacyScreen();
const install = useInstall();
const sourceUrl = useRuntimeConfig().public.sourceUrl;
const identity = useIdentity();
/** The installed app without an identity: the install page sent people here to create it. */
const identityNext = computed(() => install.standalone.value && identity.state.value === 'none');
const welcome = useWelcome();
const dialog = ref<HTMLElement | null>(null);
const installable = computed(() => install.guide.value.kind !== 'installed');
const computer = computed(() => install.guide.value.kind === 'computer');
const page = ref<'install' | 'welcome'>(
  welcome.firstVisit.value && installable.value ? 'install' : 'welcome',
);
function showPage(next: 'install' | 'welcome') {
  page.value = next;
  dialog.value?.scrollTo({ top: 0 });
  dialog.value?.focus();
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && !privacy.open.value) emit('close');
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
          <strong id="welcome-title">Welcome to Event Map</strong>
          <button class="dismiss" aria-label="Close" @click="emit('close')">×</button>
        </header>
        <p class="intro">
          A 3D map of <strong>{{ eventName }}</strong> with its schedule. No account, no app
          store<template v-if="installable">: it runs in this browser</template>.
        </p>

        <ul class="how">
          <li>
            <IconMap class="icon" aria-hidden="true" />
            <span
              >Drag to move the map, pinch to zoom, twist to turn, slide two fingers up or down to
              tilt. Change floors on the right.</span
            >
          </li>
          <li>
            <IconCalendar class="icon" aria-hidden="true" />
            <span
              ><strong>Talks</strong> lists what is on, day by day. Tap a talk to see its room and a
              route there.</span
            >
          </li>
          <li>
            <IconPin class="icon" aria-hidden="true" />
            <span
              ><strong>Me</strong> puts you on the map. Indoors phones rarely know where they are,
              so you tap where you are (or try <strong>Use my location</strong>);
              <strong>Follow my steps</strong> then moves it as you walk.</span
            >
          </li>
          <li>
            <IconUsers class="icon" aria-hidden="true" />
            <span
              ><strong>Friends</strong>: add people in person with a code. Seeing each other on the
              map comes later.</span
            >
          </li>
          <li>
            <IconShield class="icon" aria-hidden="true" />
            <span
              >Your position stays on this device. No analytics, no trackers.
              <button class="link" @click="privacy.show">
                What the server and friends can see
              </button></span
            >
          </li>
        </ul>

        <button v-if="installable" class="link install" @click="showPage('install')">
          {{ computer ? 'Open it on your phone' : 'How to install the app' }}
        </button>

        <div v-if="identityNext" class="next">
          <p>
            <strong>Installed.</strong> To add friends, create your identity here in the app. It
            stays on this phone.
          </p>
          <button class="ui-button" @click="emit('createIdentity')">Create identity</button>
        </div>

        <div class="actions">
          <button class="ui-button primary" @click="emit('setPosition')">Set my position</button>
          <button class="ui-button" @click="emit('close')">Look around first</button>
        </div>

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
  background: rgb(0 0 0 / 0.55);
  padding: env(safe-area-inset-top) 0.75rem env(safe-area-inset-bottom);
}
.dialog {
  box-sizing: border-box;
  width: min(100%, 440px);
  max-height: calc(100% - 1.5rem);
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  padding: 0.9rem 1rem 1rem;
  border-radius: 12px;
  background: #1c1f27;
  border: 1px solid rgb(255 255 255 / 0.1);
  font-size: 0.9rem;
  line-height: 1.4;
  outline: none;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 1.05rem;
}
.dismiss {
  border: 0;
  background: none;
  color: inherit;
  font-size: 1.3rem;
  cursor: pointer;
}
p {
  margin: 0;
}
.muted {
  opacity: 0.75;
}
.install {
  align-self: flex-start;
}
.license {
  font-size: 0.8rem;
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
  border-radius: 8px;
  background: rgb(111 168 220 / 0.12);
  border: 1px solid rgb(111 168 220 / 0.35);
}
.next p {
  flex: 1 1 14rem;
}
.how {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.6rem;
}
.how li {
  display: grid;
  grid-template-columns: 1.5rem 1fr;
  gap: 0.6rem;
  align-items: start;
}
.icon {
  width: 1.3rem;
  height: 1.3rem;
  color: #9cc6ef;
  margin-top: 0.05rem;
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
</style>
