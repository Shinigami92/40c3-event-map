<script setup lang="ts">
import IconCalendar from '~icons/lucide/calendar-days';
import IconMap from '~icons/lucide/map';
import IconPin from '~icons/lucide/map-pin';
import IconShield from '~icons/lucide/shield';
import IconUsers from '~icons/lucide/users';

/*
 * What the app is and how to use it, in a few lines (first visit, and the ⓘ button).
 * Asks for nothing: sensor permissions are only requested when a feature needs them.
 */
defineProps<{ eventName: string }>();
const emit = defineEmits<{ close: []; setPosition: [] }>();
const privacy = usePrivacyScreen();
const dialog = ref<HTMLElement | null>(null);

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
      <header>
        <strong id="welcome-title">Welcome to Event Map</strong>
        <button class="dismiss" aria-label="Close" @click="emit('close')">×</button>
      </header>
      <p class="intro">
        A 3D map of <strong>{{ eventName }}</strong> with its schedule. No account, no app store: it
        runs in this browser.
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
            ><strong>Me</strong> puts you on the map. Indoors phones rarely know where they are, so
            you tap where you are (or try <strong>Use my location</strong>);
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

      <div class="actions">
        <button class="ui-button primary" @click="emit('setPosition')">Set my position</button>
        <button class="ui-button" @click="emit('close')">Look around first</button>
      </div>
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
