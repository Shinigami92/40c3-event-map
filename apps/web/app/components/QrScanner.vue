<script setup lang="ts">
import { SAFETY_CODE_PREFIX } from '@event-map/crypto';
import { parseLink, type ScannedLink } from '@event-map/identity';

/*
 * In-app QR scanner (SPEC.md §10, "Scanner and URL rules"). The camera image never leaves
 * the device: decoding runs here, with the browser's BarcodeDetector where it exists and
 * jsQR otherwise.
 *
 * It reads one kind of code at a time: a friend code (invitation or response), or a safety
 * code, which is plain text and handed on as it was scanned.
 */
const props = withDefaults(defineProps<{ kind?: 'friend' | 'safety' }>(), { kind: 'friend' });
const emit = defineEmits<{ scan: [link: ScannedLink]; text: [text: string]; close: [] }>();

const video = ref<HTMLVideoElement | null>(null);
const problem = ref<string | null>(null);
const hint = ref<string | null>(null);
let stream: MediaStream | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let stopped = false;

interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}

async function nativeDetector(): Promise<Detector | null> {
  const Native = (globalThis as { BarcodeDetector?: any }).BarcodeDetector;
  if (!Native) return null;
  try {
    const formats: string[] = await Native.getSupportedFormats();
    return formats.includes('qr_code') ? new Native({ formats: ['qr_code'] }) : null;
  } catch {
    return null;
  }
}

async function fallbackDetector(): Promise<Detector> {
  const { default: jsQR } = await import('jsqr');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  return {
    async detect(source) {
      const scale = Math.min(1, 720 / Math.max(source.videoWidth, source.videoHeight));
      canvas.width = Math.round(source.videoWidth * scale);
      canvas.height = Math.round(source.videoHeight * scale);
      if (!canvas.width || !canvas.height) return [];
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(image.data, image.width, image.height, {
        inversionAttempts: 'dontInvert',
      });
      return found ? [{ rawValue: found.data }] : [];
    },
  };
}

onMounted(async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    problem.value = window.isSecureContext
      ? 'This browser cannot use the camera. Enter the code instead.'
      : 'The camera needs a secure (https) page. Enter the code instead.';
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
      audio: false,
    });
  } catch {
    problem.value = 'No camera access. Allow it in the browser settings, or enter the code.';
    return;
  }
  if (stopped) return stop();
  video.value!.srcObject = stream;
  await video.value!.play().catch(() => undefined);
  const detector = (await nativeDetector()) ?? (await fallbackDetector());
  const tick = async () => {
    if (stopped || !video.value) return;
    try {
      for (const { rawValue } of await detector.detect(video.value)) {
        if (props.kind === 'safety') {
          if (rawValue.startsWith(SAFETY_CODE_PREFIX)) {
            stop();
            emit('text', rawValue);
            return;
          }
          hint.value = 'That is not a safety code. Your friend opens your entry in their list.';
          continue;
        }
        const link = parseLink(rawValue);
        if (link) {
          stop();
          emit('scan', link);
          return;
        }
        hint.value = 'That is not an Event Map friend code.';
      }
    } catch {
      // A frame that could not be read; try the next one.
    }
    timer = setTimeout(tick, 150);
  };
  void tick();
});

function stop() {
  stopped = true;
  if (timer) clearTimeout(timer);
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
}

onBeforeUnmount(stop);
</script>

<template>
  <div class="scanner">
    <p v-if="problem" class="warn">{{ problem }}</p>
    <template v-else>
      <video ref="video" playsinline muted aria-label="Camera" />
      <p class="muted">{{ hint ?? 'Point the camera at your friend’s code.' }}</p>
    </template>
    <button class="ui-button" @click="emit('close')">Cancel</button>
  </div>
</template>

<style scoped>
.scanner {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  align-items: stretch;
}
video {
  width: 100%;
  max-height: 50vh;
  border-radius: calc(8px * var(--rounding));
  background: #000;
  object-fit: cover;
}
.muted {
  opacity: 0.75;
  margin: 0;
}
.warn {
  color: var(--color-warn);
  margin: 0;
}
button {
  align-self: flex-start;
}
</style>
