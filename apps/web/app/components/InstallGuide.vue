<script setup lang="ts">
import IconCheck from '~icons/lucide/check';
import IconCopy from '~icons/lucide/copy';
import IconExternal from '~icons/lucide/external-link';

/*
 * How to install Event Map in the browser it runs in (SPEC.md §17), or where to open it
 * instead: Safari or Chrome when this browser cannot install, the phone when this is a
 * computer. The steps depend on the browser (`apps/web/install/platform.ts`).
 */
const install = useInstall();
const guide = install.guide;
const copied = ref(false);
const copyFailed = ref(false);

async function copyLink() {
  try {
    await navigator.clipboard.writeText(install.url);
    copied.value = true;
    copyFailed.value = false;
    setTimeout(() => (copied.value = false), 2500);
  } catch {
    copyFailed.value = true;
  }
}

const host = new URL(install.url).host;
</script>

<template>
  <div class="install-guide">
    <template v-if="guide.kind === 'steps'">
      <button v-if="guide.prompt" class="ui-button primary" @click="install.prompt()">
        Install Event Map
      </button>
      <p v-if="guide.prompt" class="muted">Or from the browser's menu:</p>
      <ol class="steps">
        <li v-for="step in guide.steps" :key="step">{{ step }}</li>
      </ol>
      <p v-if="guide.note" class="muted">{{ guide.note }}</p>
    </template>

    <template v-else-if="guide.kind === 'switch'">
      <p>{{ guide.reason }} Open this page in {{ guide.to }} to install it.</p>
      <div class="actions">
        <a v-if="guide.openUrl" class="ui-button primary" :href="guide.openUrl">
          <IconExternal aria-hidden="true" /> Open in {{ guide.to }}
        </a>
        <button class="ui-button" @click="copyLink">
          <IconCheck v-if="copied" aria-hidden="true" />
          <IconCopy v-else aria-hidden="true" />
          {{ copied ? 'Link copied' : 'Copy link' }}
        </button>
      </div>
      <p class="muted">
        If nothing opens, open {{ guide.to }} yourself and go to <strong>{{ host }}</strong>
        <template v-if="copyFailed"> (copying was not allowed here)</template>.
      </p>
    </template>

    <template v-else-if="guide.kind === 'computer'">
      <div class="phone">
        <QrCode :text="install.url" label="QR code with the address of Event Map" />
        <p>
          Scan this code with your phone's camera, or open <strong>{{ host }}</strong> on your
          phone. Then install it there.
        </p>
      </div>
      <template v-if="guide.prompt || guide.steps.length">
        <p class="muted">To install it on this computer as well:</p>
        <button v-if="guide.prompt" class="ui-button" @click="install.prompt()">
          Install on this computer
        </button>
        <ol v-else class="steps">
          <li v-for="step in guide.steps" :key="step">{{ step }}</li>
        </ol>
      </template>
    </template>
  </div>
</template>

<style scoped>
.install-guide {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
p {
  margin: 0;
}
.install-guide > .ui-button {
  align-self: flex-start;
}
.muted {
  opacity: 0.75;
}
.steps {
  margin: 0;
  padding-left: 1.3rem;
  display: grid;
  gap: 0.35rem;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.actions .ui-button {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  text-decoration: none;
}
.phone {
  display: grid;
  grid-template-columns: 9rem 1fr;
  gap: 0.8rem;
  align-items: center;
}
.phone :deep(.qr) {
  width: 9rem;
}
</style>
