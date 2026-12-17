<script setup lang="ts">
import { encode } from 'uqr';

/* A QR code as SVG, drawn locally (no service sees the content). */
const props = defineProps<{ text: string; label: string }>();

const qr = computed(() => encode(props.text, { ecc: 'M', border: 2 }));
const path = computed(() =>
  qr.value.data
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
    .join(''),
);
</script>

<template>
  <svg
    class="qr"
    role="img"
    :aria-label="label"
    :viewBox="`0 0 ${qr.size} ${qr.size}`"
    shape-rendering="crispEdges"
  >
    <rect :width="qr.size" :height="qr.size" fill="#fff" />
    <path :d="path" fill="#000" />
  </svg>
</template>

<style scoped>
.qr {
  display: block;
  width: min(100%, 280px);
  aspect-ratio: 1;
  border-radius: calc(8px * var(--rounding));
}
</style>
