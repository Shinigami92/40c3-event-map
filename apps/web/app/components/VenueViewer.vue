<script setup lang="ts">
import type { Point2D, VenueModel } from '@event-map/venue-model';
import {
  buildVenueScene,
  layoutLabels,
  palette,
  type PlacedLabel,
  type EventMarker,
  type FloorPick,
  type OwnPositionMarker,
  type RouteDisplay,
  type FriendMarker,
  type Pick,
  type VenueScene,
} from '@event-map/venue-scene';
import {
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Box3,
} from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';

const props = defineProps<{
  model: VenueModel;
  /** ID of the floor level to show (see `groupDisplayLevels`). */
  levelId: string;
  /** Draw lower levels translucent below the active one. */
  showBelow: boolean;
  selectedId: string | null;
  /** Pins and tints for locations with running or upcoming events. */
  markers: EventMarker[];
  ownPosition: OwnPositionMarker | null;
  route: RouteDisplay | null;
  friends: FriendMarker[];
  /** Placement mode: taps set a position on the floor instead of selecting things. */
  placing: boolean;
  /** Show location names on the map. */
  labels: boolean;
}>();

const emit = defineEmits<{ pick: [pick: Pick | null]; place: [hit: FloorPick] }>();

const container = useTemplateRef<HTMLDivElement>('container');
const canvas = useTemplateRef<HTMLCanvasElement>('canvas');

// Three.js objects are deliberately kept out of Vue's reactivity system.
let renderer: WebGLRenderer | null = null;
let camera: PerspectiveCamera | null = null;
let controls: MapControls | null = null;
let venue: VenueScene | null = null;
let resizeObserver: ResizeObserver | null = null;
const scene = new Scene();
/** Labels currently on screen (HTML on top of the canvas: crisp text, cheap to lay out). */
const placedLabels = shallowRef<PlacedLabel[]>([]);
let frame = 0;

/** Renders on demand only (camera moved, data changed), to save battery. */
function requestRender() {
  if (frame || !renderer || !camera) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    // Person markers grow when zoomed out (1× up close, at most 6×).
    const distance = controls ? camera!.position.distanceTo(controls.target) : 0;
    venue?.setMarkerScale(Math.min(6, Math.max(1, distance / 50)));
    renderer!.render(scene, camera!);
    updateLabels();
  });
}

function updateLabels() {
  const box = container.value;
  if (!props.labels || !venue || !camera || !box) {
    placedLabels.value = [];
    return;
  }
  const width = box.clientWidth;
  const height = box.clientHeight;
  placedLabels.value = layoutLabels(venue.projectLabels(camera, width, height), {
    width,
    height,
  });
}

function activeBounds(): Box3 | undefined {
  return venue?.displayLevels.find((d) => d.id === props.levelId)?.bounds;
}

/** Looks at the whole active level from the south, at an angle. */
function resetView() {
  const bounds = activeBounds();
  if (!bounds || !camera || !controls) return;
  const center = bounds.getCenter(new Vector3());
  center.y = bounds.min.y + 0.2;
  const size = bounds.getSize(new Vector3());
  const radius = Math.max(size.x, size.z / Math.min(camera.aspect, 1)) / 2;
  const distance = (radius / Math.tan(MathUtils.degToRad(camera.fov / 2))) * 0.75;
  camera.position.set(center.x, center.y + distance * 0.8, center.z + distance * 0.6);
  controls.target.copy(center);
  controls.update();
  requestRender();
}

/** Keeps the camera's view direction when switching levels; only moves it vertically. */
function followLevelHeight() {
  const bounds = activeBounds();
  if (!bounds || !camera || !controls) return;
  const delta = bounds.min.y + 0.2 - controls.target.y;
  camera.position.y += delta;
  controls.target.y += delta;
  controls.update();
}

function applyLevel() {
  venue?.showLevel(props.levelId, { showBelow: props.showBelow });
  requestRender();
}

function buildScene(model: VenueModel) {
  if (venue) {
    scene.remove(venue.root);
    venue.dispose();
  }
  venue = buildVenueScene(model);
  scene.add(venue.root);
  applyLevel();
  venue.setEventMarkers(props.markers);
  venue.setOwnPosition(props.ownPosition);
  venue.setRoute(props.route);
  venue.setFriends(props.friends);
  venue.select(props.selectedId);
  resetView();
}

// Picking: a click is a pointer press and release without dragging.
const pointerDown = new Vector2();
const raycaster = new Raycaster();
function onPointerDown(event: PointerEvent) {
  pointerDown.set(event.clientX, event.clientY);
}
function onPointerUp(event: PointerEvent) {
  if (!camera || !venue || !canvas.value) return;
  if (pointerDown.distanceTo(new Vector2(event.clientX, event.clientY)) > 6) return;
  const rect = canvas.value.getBoundingClientRect();
  const ndc = new Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  if (props.placing) {
    const hit = venue.pickFloor(raycaster);
    if (hit) emit('place', hit);
    return;
  }
  emit('pick', venue.pick(raycaster));
}

onMounted(() => {
  renderer = new WebGLRenderer({ canvas: canvas.value!, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  scene.background = null;
  renderer.setClearColor(palette.background);

  camera = new PerspectiveCamera(50, 1, 0.5, 5000);

  scene.add(new HemisphereLight(0xffffff, 0x404050, 2.2));
  const sun = new DirectionalLight(0xffffff, 1.6);
  sun.position.set(-1, 3, 2);
  scene.add(sun);

  controls = new MapControls(camera, canvas.value!);
  controls.maxPolarAngle = MathUtils.degToRad(80);
  controls.minDistance = 5;
  controls.maxDistance = 1500;
  controls.zoomToCursor = true;
  controls.addEventListener('change', requestRender);

  resizeObserver = new ResizeObserver(([entry]) => {
    if (!entry || !renderer || !camera) return;
    const { width, height } = entry.contentRect;
    renderer.setSize(width, height, false);
    camera.aspect = width / Math.max(height, 1);
    camera.updateProjectionMatrix();
    requestRender();
  });
  resizeObserver.observe(container.value!);
  const { width, height } = container.value!.getBoundingClientRect();
  renderer.setSize(width, height, false);
  camera.aspect = width / Math.max(height, 1);
  camera.updateProjectionMatrix();

  buildScene(props.model);
});

watch(
  () => props.model,
  (model) => buildScene(model),
);
watch(
  () => props.levelId,
  () => {
    applyLevel();
    followLevelHeight();
  },
);
watch(() => props.showBelow, applyLevel);
watch(() => props.labels, requestRender);
watch(
  () => props.selectedId,
  (id) => {
    venue?.select(id);
    requestRender();
  },
);

onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  resizeObserver?.disconnect();
  controls?.dispose();
  venue?.dispose();
  renderer?.dispose();
});

watch(
  () => props.markers,
  (markers) => {
    venue?.setEventMarkers(markers);
    requestRender();
  },
);
watch(
  () => props.ownPosition,
  (marker) => {
    venue?.setOwnPosition(marker);
    requestRender();
  },
);
watch(
  () => props.friends,
  (friends) => {
    venue?.setFriends(friends);
    requestRender();
  },
);
watch(
  () => props.route,
  (route) => {
    venue?.setRoute(route);
    requestRender();
  },
);

/** Centres a venue point, keeping the viewing angle and zooming in if far away. */
function focusOn(levelId: string, point: Point2D) {
  if (!venue || !camera || !controls) return;
  const target = venue.worldPosition(levelId, point);
  const offset = camera.position.clone().sub(controls.target);
  const MAX_DISTANCE = 90;
  if (offset.length() > MAX_DISTANCE) offset.setLength(MAX_DISTANCE);
  controls.target.copy(target);
  camera.position.copy(target).add(offset);
  controls.update();
  requestRender();
}

defineExpose({ resetView, focusOn });
</script>

<template>
  <div ref="container" class="viewer">
    <canvas
      ref="canvas"
      class="canvas"
      :class="{ placing }"
      @pointerdown="onPointerDown"
      @pointerup="onPointerUp"
      @contextmenu.prevent
    />
    <div class="labels" aria-hidden="true">
      <span
        v-for="label in placedLabels"
        :key="label.locationId"
        class="label"
        :class="{ selected: label.locationId === selectedId }"
        :style="{
          transform: `translate(${label.x}px, ${label.y}px) translate(-50%, -50%)`,
          fontSize: `${label.fontSize}px`,
        }"
        >{{ label.text }}</span
      >
    </div>
  </div>
</template>

<style scoped>
.viewer {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
/* Labels never take pointer events: dragging and tapping go to the map. */
.labels {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.label {
  position: absolute;
  left: 0;
  top: 0;
  white-space: nowrap;
  color: #f4f6fb;
  font-weight: 600;
  line-height: 1.2;
  text-shadow:
    0 0 3px #10131a,
    0 0 3px #10131a,
    0 0 6px #10131a;
}
.label.selected {
  color: #22d3ee;
}
.canvas.placing {
  cursor: crosshair;
}
.canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
}
</style>
