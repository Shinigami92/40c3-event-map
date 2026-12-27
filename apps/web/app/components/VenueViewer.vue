<script setup lang="ts">
import { angleDifference, lerpAngle } from '@event-map/positioning';
import { mapToTrueHeading, type Point2D, type VenueModel } from '@event-map/venue-model';
import {
  buildVenueScene,
  boxesOverlap,
  FRIEND,
  frameView,
  nearestVisible,
  labelAt,
  labelBox,
  layoutLabels,
  NO_INSETS,
  palette,
  type ViewInsets,
  type PlacedLabel,
  type EventMarker,
  type FloorPick,
  type OwnPositionMarker,
  type RouteDisplay,
  type FriendMarker,
  type Pick,
  type VenueScene,
  type LabelBox,
} from '@event-map/venue-scene';
import {
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  PerspectiveCamera,
  Plane,
  Raycaster,
  Scene,
  TOUCH,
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
  /**
   * Follow view: the camera stays behind the own position and looks the way the user looks
   * (see `setHeading`). Dragging sideways emits `turn`; pinching or the wheel zooms.
   */
  follow: boolean;
  /**
   * The part of the view no panel covers, asked for whenever the camera is placed (`resetView`,
   * `focusOn`, `fitPoints`): the picture is fitted to it and centred in it.
   */
  freeArea?: () => ViewInsets;
}>();

const emit = defineEmits<{
  pick: [pick: Pick | null];
  place: [hit: FloorPick];
  /** Degrees to add to the heading (follow view: the user dragged sideways). */
  turn: [degrees: number];
  /** The camera turned: the way it looks, in degrees clockwise from true north (a compass). */
  heading: [degrees: number];
}>();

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

const FOLLOW = {
  /** Camera angle above the horizon: low to see far ahead, high to look down. */
  pitch: 32,
  minPitch: 10,
  maxPitch: 75,
  /** The camera looks at a point this far ahead of the user (metres). */
  lookAhead: 6,
  /** Eye height above the floor (metres). */
  eyeHeight: 1.6,
  minDistance: 5,
  maxDistance: 80,
  /** Degrees per dragged pixel. */
  turnPerPixel: 0.3,
  pitchPerPixel: 0.25,
  /** A drag decides between turning and tilting after moving this far (pixels). */
  axisThreshold: 8,
  /** Time constant of the heading smoothing (seconds): sensors are noisy. */
  smoothing: 0.15,
};
let followDistance = 16;
let followPitch = FOLLOW.pitch;
/** Heading as last given (degrees clockwise from map north), and as currently shown. */
let targetHeading: number | null = null;
let shownHeading: number | null = null;
let lastFrame = 0;
/** How much larger than life person markers are drawn. */
let markerScale = 1;

/** Renders on demand only (camera moved, data changed), to save battery. */
function requestRender() {
  if (frame || !renderer || !camera) return;
  frame = requestAnimationFrame((now) => {
    frame = 0;
    const animating = advanceHeading(now);
    if (props.follow) placeFollowCamera();
    // Person markers grow when zoomed out (1× up close, at most 6×). In the follow view the
    // own marker is right in front of the camera: smaller, so that it does not block the view.
    const distance = controls ? camera!.position.distanceTo(controls.target) : 0;
    markerScale = props.follow
      ? MathUtils.clamp(followDistance / 40, 0.4, 2)
      : Math.min(6, Math.max(1, distance / 50));
    venue?.setMarkerScale(markerScale);
    if (venue) {
      camera!.near = nearestVisible(camera!, venue.topY());
      camera!.updateProjectionMatrix();
    }
    renderer!.render(scene, camera!);
    updateLabels();
    emitHeading();
    if (animating) requestRender();
  });
}

/** Eases the shown heading towards the target; true while it still moves. */
function advanceHeading(now: number): boolean {
  const dt = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 0;
  lastFrame = now;
  if (targetHeading === null) {
    shownHeading = null;
  } else if (shownHeading === null) {
    shownHeading = targetHeading;
  } else {
    shownHeading = lerpAngle(shownHeading, targetHeading, 1 - Math.exp(-dt / FOLLOW.smoothing));
    if (Math.abs(angleDifference(shownHeading, targetHeading)) < 0.05) shownHeading = targetHeading;
  }
  venue?.setOwnHeading(shownHeading);
  const moving = shownHeading !== targetHeading;
  if (!moving) lastFrame = 0;
  return moving;
}

/** Behind and above the own position, looking ahead along the heading. */
function placeFollowCamera() {
  const own = props.ownPosition;
  if (!own || !venue || !camera || !controls) return;
  const heading = MathUtils.degToRad(shownHeading ?? cameraHeading());
  const forward = new Vector3(Math.sin(heading), 0, -Math.cos(heading)); // north = -z
  const eye = venue.worldPosition(own.levelId, own.point);
  eye.y += FOLLOW.eyeHeight;
  const look = eye.clone().addScaledVector(forward, FOLLOW.lookAhead);
  camera.position
    .copy(eye)
    .addScaledVector(forward, -followDistance * Math.cos(MathUtils.degToRad(followPitch)))
    .setY(eye.y + followDistance * Math.sin(MathUtils.degToRad(followPitch)));
  camera.lookAt(look);
  controls.target.copy(look);
}

/** The direction the camera looks in, as a heading (degrees clockwise from map north). */
function cameraHeading(): number {
  if (!camera || !controls) return 0;
  const dx = controls.target.x - camera.position.x;
  const dz = controls.target.z - camera.position.z;
  return (MathUtils.radToDeg(Math.atan2(dx, -dz)) + 360) % 360;
}

/**
 * The map heading of true north: 0 on north-up maps; c3nav maps may be drawn turned
 * (`compass.mapBearing`). The map is shown north-up, like a paper map.
 */
const north = () => -(props.model.compass?.mapBearing ?? 0);

let emittedHeading: number | null = null;
function emitHeading() {
  const heading = cameraHeading();
  if (emittedHeading !== null && Math.abs(angleDifference(emittedHeading, heading)) < 0.5) return;
  emittedHeading = heading;
  emit('heading', mapToTrueHeading(props.model.compass, heading));
}

let northFrame = 0;
/** Turns the map view to face north, keeping the centre, distance and tilt. */
function faceNorth() {
  if (!camera || !controls || props.follow) return;
  cancelAnimationFrame(northFrame);
  const start = MathUtils.degToRad(angleDifference(north(), cameraHeading()));
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const duration = reduceMotion ? 0 : 350;
  const began = performance.now();
  let turned = 0;
  const step = (now: number) => {
    if (!camera || !controls) return;
    const t = duration ? Math.min(1, (now - began) / duration) : 1;
    const eased = 1 - (1 - t) ** 3;
    // Rotating the camera about the target by `a` turns the heading by `a` (see `rotateAbout`).
    const wanted = -start * eased;
    rotateAbout(camera.position, controls.target, wanted - turned);
    turned = wanted;
    controls.update();
    requestRender();
    if (t < 1) northFrame = requestAnimationFrame(step);
  };
  northFrame = requestAnimationFrame(step);
}

/** Sets which way the user looks (null: unknown). Shown on the own marker and in follow. */
function setHeading(degrees: number | null) {
  targetHeading = degrees;
  requestRender();
}

/** Friends' names: this far above the floor (over the marker's head), in this size. */
const FRIEND_LABEL = { lift: 4.2, fontSize: 12, padding: 5 };
/** Before a name that another friend carries too, as in the friend list. */
const SHARED_NAME_MARK = '⚠';
interface FriendLabel {
  id: string;
  text: string;
  /** Another friend carries this name too (C11 of the review of 2026-12-20). */
  warn: boolean;
  x: number;
  y: number;
  fontSize: number;
  color: string;
  lastKnown: boolean;
}
const friendLabels = shallowRef<FriendLabel[]>([]);

/** Under the markers of friends who are gone: when they were seen last. */
const FRIEND_CAPTION = { fontSize: 11, padding: 2, gap: 2 };
interface FriendCaption {
  id: string;
  text: string;
  x: number;
  y: number;
  fontSize: number;
}
const friendCaptions = shallowRef<FriendCaption[]>([]);

/** A venue point `height` metres above its floor on the screen; null outside the view's depth. */
function onScreen(levelId: string, point: Point2D, height: number) {
  const box = container.value;
  if (!venue || !camera || !box) return null;
  const at = venue.worldPosition(levelId, point);
  at.y += height;
  const distance = at.distanceTo(camera.position);
  at.project(camera);
  if (Math.abs(at.z) > 1) return null; // behind the camera or beyond its range
  const pixels = box.clientHeight / (2 * Math.tan(MathUtils.degToRad(camera.fov) / 2));
  return {
    x: ((at.x + 1) / 2) * box.clientWidth,
    y: ((1 - at.y) / 2) * box.clientHeight,
    pixelsPerMeter: pixels / distance,
  };
}

/** Right under a friend's marker, and under the name where that reaches further down. */
function captionPlace(friend: FriendMarker, nameBottom: number) {
  const foot = onScreen(friend.levelId, friend.point, 0);
  const dot = onScreen(friend.levelId, friend.point, FRIEND.height * markerScale);
  if (!foot || !dot) return null;
  const bottom = Math.max(
    foot.y + FRIEND.radius * 1.5 * foot.pixelsPerMeter,
    dot.y + FRIEND.radius * markerScale * dot.pixelsPerMeter,
    nameBottom,
  );
  return { x: foot.x, y: bottom + FRIEND_CAPTION.gap + FRIEND_CAPTION.fontSize * 0.6 };
}

function updateLabels() {
  const box = container.value;
  if (!props.labels || !venue || !camera || !box) {
    placedLabels.value = [];
    friendLabels.value = [];
    friendCaptions.value = [];
    return;
  }
  const width = box.clientWidth;
  const height = box.clientHeight;
  // Friends first: a name over a marker says who it is, and place names keep out of its way.
  const names: FriendLabel[] = [];
  const taken: LabelBox[] = [];
  const gone: { friend: FriendMarker; nameBottom: number }[] = [];
  for (const friend of props.friends) {
    if (!friend.name || venue.displayLevelOf(friend.levelId)?.id !== props.levelId) continue;
    const at = onScreen(friend.levelId, friend.point, FRIEND_LABEL.lift);
    if (!at) continue;
    const { x, y } = at;
    const warn = friend.sharedName ?? false;
    const shown = warn ? `${SHARED_NAME_MARK} ${friend.name}` : friend.name;
    const area = labelBox(shown, FRIEND_LABEL.fontSize, x, y, FRIEND_LABEL.padding);
    if (area.right < 0 || area.left > width || area.bottom < 0 || area.top > height) continue;
    if (taken.some((other) => boxesOverlap(area, other))) continue;
    taken.push(area);
    if (friend.caption) gone.push({ friend, nameBottom: area.bottom });
    names.push({
      id: friend.id,
      text: friend.name,
      warn,
      x,
      y,
      fontSize: FRIEND_LABEL.fontSize,
      color: `#${friend.color.toString(16).padStart(6, '0')}`,
      lastKnown: friend.lastKnown,
    });
  }
  friendLabels.value = names;
  // After all names: who somebody is matters more than when they left.
  const captions: FriendCaption[] = [];
  const { fontSize, padding } = FRIEND_CAPTION;
  for (const { friend, nameBottom } of gone) {
    const at = captionPlace(friend, nameBottom);
    if (!at) continue;
    const area = labelBox(friend.caption!, fontSize, at.x, at.y, padding);
    if (taken.some((other) => boxesOverlap(area, other))) continue;
    taken.push(area);
    captions.push({ id: friend.id, text: friend.caption!, ...at, fontSize });
  }
  friendCaptions.value = captions;
  placedLabels.value = layoutLabels(venue.projectLabels(camera, width, height), {
    width,
    height,
    reserved: taken,
  });
}

function activeBounds(): Box3 | undefined {
  return venue?.displayLevels.find((d) => d.id === props.levelId)?.bounds;
}

function viewSize() {
  const box = container.value;
  return { width: box?.clientWidth || 1, height: box?.clientHeight || 1 };
}
const insets = () => props.freeArea?.() ?? NO_INSETS;
/**
 * Space kept around a fitted picture (CSS pixels): little around a floor, more around points,
 * whose markers and pins reach beyond them.
 */
const FIT_PADDING = { level: 16, points: 48 };
/** How far zooming out goes (metres), and how far a fitted view may stand: inside `far`. */
const MAX_ZOOM_OUT = 1500;
const FIT_MAX_DISTANCE = 4000;

/**
 * What the active level shows, as points on its floor: the outlines of its floors (the
 * surroundings drawn around them would make the venue small), or its bounds without any.
 */
function levelOutline(): Vector3[] {
  const display = venue?.displayLevels.find((d) => d.id === props.levelId);
  if (!display || !venue) return [];
  const members = new Set(display.members.map((level) => level.id));
  const points: Vector3[] = [];
  for (const floor of props.model.floors) {
    if (!members.has(floor.levelId)) continue;
    for (const point of floor.polygon[0]!) points.push(venue.worldPosition(floor.levelId, point));
  }
  if (points.length) return points;
  const { min, max } = display.bounds;
  return [
    new Vector3(min.x, min.y, min.z),
    new Vector3(max.x, min.y, min.z),
    new Vector3(max.x, min.y, max.z),
    new Vector3(min.x, min.y, max.z),
  ];
}

/** Places the camera so that `points` fill the free part of the view; false if it cannot. */
function placeToFit(
  points: Vector3[],
  direction: Vector3,
  minDistance: number,
  padding = FIT_PADDING.points,
): boolean {
  const bounds = activeBounds();
  if (!bounds || !camera || !controls) return false;
  const framing = frameView(camera, direction, points, bounds.min.y + 0.2, {
    view: viewSize(),
    insets: insets(),
    padding,
    minDistance,
    maxDistance: FIT_MAX_DISTANCE,
  });
  if (!framing) return false;
  camera.position.copy(framing.position);
  controls.target.copy(framing.target);
  // A large venue on a narrow phone needs more distance than zooming out allows by default.
  controls.maxDistance = Math.max(MAX_ZOOM_OUT, framing.position.distanceTo(framing.target) * 1.25);
  controls.update();
  requestRender();
  return true;
}

/** Looks at the whole active level from the south, at an angle. */
function resetView() {
  // Along map north first; turned about the vertical axis it faces true north.
  const direction = new Vector3(0, -0.8, -0.6);
  rotateAbout(direction, new Vector3(), MathUtils.degToRad(north()));
  placeToFit(levelOutline(), direction, 20, FIT_PADDING.level);
}

/**
 * Shows these points of a level as large as they fit, keeping the viewing angle; or, `fromAbove`,
 * only the compass direction: the view of walk mode is too low to find a spot in.
 */
function fitPoints(levelId: string, points: Point2D[], { fromAbove = false } = {}) {
  if (!venue || !camera || !controls || !points.length) return;
  const direction = controls.target.clone().sub(camera.position);
  if (fromAbove) direction.setY(0).setLength(0.6).setY(-0.8);
  placeToFit(
    points.map((point) => venue!.worldPosition(levelId, point)),
    direction,
    45,
  );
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
  shownHeading = null;
  resetView();
}

// Picking: a click is a pointer press and release without dragging.
const pointerDown = new Vector2();
const raycaster = new Raycaster();
/**
 * Follow view gestures: pointers currently down, whether this gesture was a pinch, and the
 * axis a one-finger drag locked to (sideways turns, up and down tilts).
 */
const pointers = new Map<number, Vector2>();
let pinched = false;
let dragAxis: 'x' | 'y' | null = null;
function onPointerDown(event: PointerEvent) {
  pointerDown.set(event.clientX, event.clientY);
  if (pointers.size === 0) {
    pinched = false;
    dragAxis = null;
  }
  pointers.set(event.pointerId, new Vector2(event.clientX, event.clientY));
  if (pointers.size > 1) pinched = true;
  if (pointers.size === 2 && !props.follow) startMapGesture();
  try {
    canvas.value?.setPointerCapture(event.pointerId); // keep the drag when leaving the canvas
  } catch {
    // The pointer is already gone (for example a very short tap).
  }
}
function onPointerMove(event: PointerEvent) {
  const last = pointers.get(event.pointerId);
  if (!last) return;
  const current = new Vector2(event.clientX, event.clientY);
  if (!props.follow) {
    if (pointers.size === 2 && event.pointerType === 'touch') {
      const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)![1];
      moveMapGesture(last, current, other);
    }
  } else if (pointers.size === 1 && !pinched) {
    if (!dragAxis) {
      const dx = Math.abs(current.x - pointerDown.x);
      const dy = Math.abs(current.y - pointerDown.y);
      if (Math.max(dx, dy) < FOLLOW.axisThreshold) return; // keep `last` at the start
      dragAxis = dx >= dy ? 'x' : 'y';
    }
    if (dragAxis === 'x') {
      // Dragging the world sideways: to the right turns the view to the left.
      const dx = current.x - last.x;
      if (dx) emit('turn', -dx * FOLLOW.turnPerPixel);
    } else {
      // Dragging up lowers the camera towards the horizon, to see further ahead.
      const dy = current.y - last.y;
      followPitch = MathUtils.clamp(
        followPitch + dy * FOLLOW.pitchPerPixel,
        FOLLOW.minPitch,
        FOLLOW.maxPitch,
      );
      requestRender();
    }
  } else if (pointers.size === 2) {
    const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)![1];
    const before = last.distanceTo(other);
    const after = current.distanceTo(other);
    if (before > 0 && after > 0) zoomFollow(before / after);
  }
  last.copy(current);
}

/*
 * Two-finger map gestures, as in common map apps. MapControls keeps one finger (pan), the mouse
 * and the wheel; two fingers are handled here:
 * - pinch zooms and moving both fingers pans, keeping the map under the fingers;
 * - twisting rotates, once the fingers have turned more than ROTATE_THRESHOLD, so that a pinch
 *   does not turn the map by accident;
 * - sliding both fingers up or down together tilts (and then only tilts).
 */
const MAP_GESTURE = {
  rotateThreshold: 12, // degrees
  tiltStart: 12, // pixels both fingers move vertically before a tilt is recognised
  tiltPerPixel: 0.3, // degrees
  minPolar: 0,
  maxPolar: 80,
};
let mapGesture: {
  mode: 'undecided' | 'transform' | 'tilt';
  start: [Vector2, Vector2];
  startAngle: number;
  startDistance: number;
  rotating: boolean;
} | null = null;

function startMapGesture() {
  const [a, b] = [...pointers.values()];
  if (!a || !b) return;
  mapGesture = {
    mode: 'undecided',
    start: [a.clone(), b.clone()],
    startAngle: Math.atan2(b.y - a.y, b.x - a.x),
    startDistance: a.distanceTo(b),
    rotating: false,
  };
}

const groundPlane = new Plane(new Vector3(0, 1, 0), 0);
/** The point on the active floor's plane under a screen position, if the ray meets it. */
function groundAt(x: number, y: number): Vector3 | null {
  if (!camera || !controls || !canvas.value) return null;
  const rect = canvas.value.getBoundingClientRect();
  raycaster.setFromCamera(
    new Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1),
    camera,
  );
  groundPlane.constant = -controls.target.y;
  return raycaster.ray.intersectPlane(groundPlane, new Vector3());
}

/** Rotates `v` about the vertical axis through `pivot`, by `angle` in the x-z plane. */
function rotateAbout(v: Vector3, pivot: Vector3, angle: number) {
  const x = v.x - pivot.x;
  const z = v.z - pivot.z;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  v.x = pivot.x + x * cos - z * sin;
  v.z = pivot.z + x * sin + z * cos;
}

function moveMapGesture(previous: Vector2, current: Vector2, other: Vector2) {
  if (!mapGesture || !camera || !controls) return;
  const g = mapGesture;
  if (g.mode === 'undecided') {
    // Compare with the gesture's start: which finger moved is not known here, so use both.
    const [s1, s2] = g.start;
    const moved = [...pointers.values()];
    const now1 = moved[0]!.clone();
    const now2 = moved[1]!.clone();
    // The pointer being moved still has its old position in `pointers`.
    if (now1.equals(previous)) now1.copy(current);
    else now2.copy(current);
    const d1 = now1.clone().sub(s1);
    const d2 = now2.clone().sub(s2);
    const level = Math.abs(Math.atan2(s2.y - s1.y, s2.x - s1.x));
    const horizontal = level < Math.PI / 4.5 || level > Math.PI - Math.PI / 4.5;
    // The fingers' moves arrive one after the other, so one is often a step behind.
    const up1 = Math.abs(d1.y);
    const up2 = Math.abs(d2.y);
    const together =
      Math.sign(d1.y) === Math.sign(d2.y) &&
      Math.max(up1, up2) > MAP_GESTURE.tiltStart &&
      Math.min(up1, up2) >= Math.max(up1, up2) / 2 &&
      Math.abs(d1.x) < up1 &&
      Math.abs(d2.x) < up2 &&
      Math.abs(now1.distanceTo(now2) - g.startDistance) < 30;
    if (horizontal && together) g.mode = 'tilt';
    else if (
      Math.max(d1.length(), d2.length()) > 2 * MAP_GESTURE.tiltStart ||
      Math.abs(now1.distanceTo(now2) - g.startDistance) > MAP_GESTURE.tiltStart
    ) {
      g.mode = 'transform'; // a pinch shows at once; a pan after a little more movement
    } else return;
  }

  if (g.mode === 'tilt') {
    // Both fingers up tilts towards the horizon, down looks straight down.
    const midBefore = (previous.y + other.y) / 2;
    const midAfter = (current.y + other.y) / 2;
    const offset = camera.position.clone().sub(controls.target);
    const radius = offset.length();
    const polar = MathUtils.clamp(
      Math.acos(MathUtils.clamp(offset.y / radius, -1, 1)) -
        MathUtils.degToRad((midAfter - midBefore) * MAP_GESTURE.tiltPerPixel),
      MathUtils.degToRad(MAP_GESTURE.minPolar) + 1e-3,
      MathUtils.degToRad(MAP_GESTURE.maxPolar),
    );
    const azimuth = Math.atan2(offset.x, offset.z);
    camera.position.set(
      controls.target.x + radius * Math.sin(polar) * Math.sin(azimuth),
      controls.target.y + radius * Math.cos(polar),
      controls.target.z + radius * Math.sin(polar) * Math.cos(azimuth),
    );
    controls.update();
    requestRender();
    return;
  }

  // Transform. Zoom and rotation follow the fingers on screen (their distance and angle), so
  // that turning the fingers does not zoom on a tilted map; panning keeps the ground point
  // between the fingers under them.
  const first = [...pointers.values()][0] === previous;
  const angleOf = (a: Vector2, b: Vector2) =>
    first ? Math.atan2(b.y - a.y, b.x - a.x) : Math.atan2(a.y - b.y, a.x - b.x);
  const angleBefore = angleOf(previous, other);
  const angleAfter = angleOf(current, other);
  const turned = Math.abs(MathUtils.radToDeg(angleBetween(angleAfter, g.startAngle)));
  if (!g.rotating && turned > MAP_GESTURE.rotateThreshold) g.rotating = true;
  // Fingers turning clockwise on screen turn the map clockwise: the camera turns the other way.
  const angle = g.rotating ? -angleBetween(angleAfter, angleBefore) : 0;

  const midBefore = previous.clone().add(other).multiplyScalar(0.5);
  const midAfter = current.clone().add(other).multiplyScalar(0.5);
  const pivot = groundAt(midAfter.x, midAfter.y);
  const goal = groundAt(midBefore.x, midBefore.y);
  const spanBefore = previous.distanceTo(other);
  const spanAfter = current.distanceTo(other);
  if (!pivot || !goal || spanBefore < 1 || spanAfter < 1) return;

  const distance = camera.position.distanceTo(controls.target);
  const factor =
    MathUtils.clamp(
      (distance * spanBefore) / spanAfter,
      controls.minDistance,
      controls.maxDistance,
    ) / distance;
  for (const v of [camera.position, controls.target]) {
    v.sub(pivot).multiplyScalar(factor).add(pivot);
    rotateAbout(v, pivot, angle);
  }
  // The scaled and turned view keeps `pivot` under the fingers' midpoint; move it so that the
  // ground point that was there before is there again.
  const shift = goal.sub(pivot);
  shift.y = 0;
  camera.position.add(shift);
  controls.target.add(shift);
  controls.update();
  requestRender();
}

/** The difference between two angles in radians, in (-π, π]. */
function angleBetween(a: number, b: number) {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

function zoomFollow(factor: number) {
  followDistance = MathUtils.clamp(followDistance * factor, FOLLOW.minDistance, FOLLOW.maxDistance);
  requestRender();
}
function onWheel(event: WheelEvent) {
  if (!props.follow) return;
  event.preventDefault();
  zoomFollow(Math.exp(event.deltaY * 0.0015));
}
function onPointerUp(event: PointerEvent) {
  const wasPinch = pinched;
  pointers.delete(event.pointerId);
  if (pointers.size < 2) mapGesture = null;
  if (!camera || !venue || !canvas.value) return;
  if (wasPinch) return;
  // A finger moves a little while tapping; a mouse barely does.
  const slop = event.pointerType === 'touch' ? 12 : 6;
  if (pointerDown.distanceTo(new Vector2(event.clientX, event.clientY)) > slop) return;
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
  const view = camera;
  const pixelsPerMeter = rect.height / (2 * Math.tan(MathUtils.degToRad(view.fov) / 2));
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const named =
    labelAt(friendLabels.value, x, y, FRIEND_LABEL.padding) ??
    labelAt(friendCaptions.value, x, y, FRIEND_CAPTION.padding);
  if (named) {
    emit('pick', { kind: 'friend', friendId: named.id });
    return;
  }
  const pick = venue.pick(raycaster, (distance) => pixelsPerMeter / distance);
  // A name on the map stands for its place: a tap on it selects that, unless a pin, a point
  // or a person is under the finger.
  if (props.labels && (!pick || pick.kind === 'area' || pick.kind === 'location')) {
    const label = labelAt(placedLabels.value, x, y);
    if (label) {
      emit('pick', { kind: 'location', locationId: label.locationId });
      return;
    }
  }
  emit('pick', pick);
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
  controls.maxDistance = MAX_ZOOM_OUT;
  controls.zoomToCursor = true;
  // One finger pans; two-finger gestures are ours (see `moveMapGesture`).
  controls.touches = { ONE: TOUCH.PAN, TWO: null };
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
  () => props.follow,
  (follow) => {
    if (!controls) return;
    pointers.clear();
    // In follow view the camera is placed every frame; map gestures would fight it.
    controls.enabled = !follow;
    if (!follow) controls.update();
    requestRender();
  },
);
watch(
  () => props.selectedId,
  (id) => {
    venue?.select(id);
    requestRender();
  },
);

onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  cancelAnimationFrame(northFrame);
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

/**
 * Centres a venue point in the free part of the view, keeping the viewing angle and zooming
 * in if far away.
 */
function focusOn(levelId: string, point: Point2D) {
  if (!venue || !camera || !controls) return;
  const target = venue.worldPosition(levelId, point);
  const offset = camera.position.clone().sub(controls.target);
  const MAX_DISTANCE = 90;
  if (offset.length() > MAX_DISTANCE) offset.setLength(MAX_DISTANCE);
  if (!placeToFit([target], offset.clone().negate(), offset.length())) {
    controls.target.copy(target);
    camera.position.copy(target).add(offset);
    controls.update();
    requestRender();
  }
}

defineExpose({ resetView, focusOn, fitPoints, setHeading, cameraHeading, faceNorth });
</script>

<template>
  <div ref="container" class="viewer">
    <canvas
      ref="canvas"
      class="canvas"
      :class="{ placing }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="
        pointers.delete($event.pointerId);
        mapGesture = null;
      "
      @wheel="onWheel"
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
      <span
        v-for="friend in friendLabels"
        :key="friend.id"
        class="label friend"
        :class="{ 'last-known': friend.lastKnown }"
        :style="{
          transform: `translate(${friend.x}px, ${friend.y}px) translate(-50%, -50%)`,
          fontSize: `${friend.fontSize}px`,
          borderColor: friend.color,
        }"
        ><span v-if="friend.warn" class="warn" title="Another friend has this name too">{{
          SHARED_NAME_MARK
        }}</span
        ><bdi>{{ friend.text }}</bdi></span
      >
      <span
        v-for="caption in friendCaptions"
        :key="caption.id"
        class="label caption"
        :style="{
          transform: `translate(${caption.x}px, ${caption.y}px) translate(-50%, -50%)`,
          fontSize: `${caption.fontSize}px`,
        }"
        >{{ caption.text }}</span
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
  color: var(--color-text-bright);
  font-weight: 600;
  line-height: 1.2;
  text-shadow:
    0 0 3px var(--color-ink),
    0 0 3px var(--color-ink),
    0 0 6px var(--color-ink);
}
.label.selected {
  color: var(--color-route);
}
/* A friend's name: a small plate in the marker's colour, unlike the bare names of places. */
.label.friend {
  padding: 0.05rem 0.4rem;
  border: 1px solid;
  border-radius: calc(999px * var(--rounding));
  background: color-mix(in srgb, var(--color-ink) 80%, transparent);
  text-shadow: none;
}
.label.friend.last-known {
  opacity: 0.6;
}
/* Bare text, a little muted like the marker it belongs to, but still readable. */
.label.caption {
  font-weight: 500;
  opacity: 0.85;
}
.label.friend .warn {
  color: var(--color-warn);
  margin-right: 0.25em;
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
