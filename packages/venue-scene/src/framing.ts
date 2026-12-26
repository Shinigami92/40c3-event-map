import { MathUtils, Plane, Vector3, type PerspectiveCamera } from 'three';

/*
 * Framing: where the camera has to stand so that something fills the part of the map that
 * no panel covers. The app's header, floor buttons, side panels and cards lie on top of the
 * map; fitting to the whole canvas would put half of the venue under them.
 */

/** Distances from the edges of the map view to the part nothing covers, in CSS pixels. */
export interface ViewInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_INSETS: ViewInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * How far away (along the view direction) the nearest thing is that the camera can see, when
 * nothing rises above the height `top`; at least `min`. As the near plane it keeps the depth
 * buffer sharp: with a fixed one, floor and areas 2 cm apart fight for the same pixels as
 * soon as the camera is a few hundred metres away.
 */
export function nearestVisible(camera: PerspectiveCamera, top: number, min = 0.5): number {
  const t = Math.tan(MathUtils.degToRad(camera.getEffectiveFOV() / 2));
  // A ray into a corner of the view is the longest per metre of depth, so it drops the most.
  return Math.max(min, (camera.position.y - top) / Math.hypot(1, t, t * camera.aspect));
}

/** A rectangle like `DOMRect`, in the coordinates of the map view. */
export interface CoveredRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The free part of a view that panels cover in places. Each panel is taken off the edge where
 * that costs the least of what is still free: a header along the top takes a strip off the
 * top, a tall side panel one off the side, a card in a corner whichever is smaller. A panel
 * that would leave less than `minSize` is ignored (a phone's full-screen panel hides the map
 * anyway, and closes before the map is looked at again).
 */
export function freeInsets(
  view: { width: number; height: number },
  panels: readonly CoveredRect[],
  minSize = 160,
): ViewInsets {
  const free = { left: 0, top: 0, right: view.width, bottom: view.height };
  for (const panel of panels) {
    const left = Math.max(panel.left, free.left);
    const right = Math.min(panel.right, free.right);
    const top = Math.max(panel.top, free.top);
    const bottom = Math.min(panel.bottom, free.bottom);
    if (right <= left || bottom <= top) continue; // outside of what is still free
    const width = free.right - free.left;
    const height = free.bottom - free.top;
    // What cutting at each edge would take away, and what would be left.
    const cuts = [
      { edge: 'top', lost: (bottom - free.top) * width, left: free.bottom - bottom },
      { edge: 'bottom', lost: (free.bottom - top) * width, left: top - free.top },
      { edge: 'left', lost: (right - free.left) * height, left: free.right - right },
      { edge: 'right', lost: (free.right - left) * height, left: left - free.left },
    ] as const;
    const best = cuts.filter((cut) => cut.left >= minSize).sort((a, b) => a.lost - b.lost)[0];
    if (!best) continue;
    if (best.edge === 'top') free.top = bottom;
    else if (best.edge === 'bottom') free.bottom = top;
    else if (best.edge === 'left') free.left = right;
    else free.right = left;
  }
  return {
    top: free.top,
    left: free.left,
    right: view.width - free.right,
    bottom: view.height - free.bottom,
  };
}

/** The free rectangle in normalized device coordinates (x right, y up, both −1…1). */
function freeNdc(view: { width: number; height: number }, insets: ViewInsets, padding: number) {
  const left = Math.min(insets.left + padding, view.width / 2 - 1);
  const right = Math.max(view.width - insets.right - padding, view.width / 2 + 1);
  const top = Math.min(insets.top + padding, view.height / 2 - 1);
  const bottom = Math.max(view.height - insets.bottom - padding, view.height / 2 + 1);
  return {
    minX: (left / view.width) * 2 - 1,
    maxX: (right / view.width) * 2 - 1,
    minY: 1 - (bottom / view.height) * 2,
    maxY: 1 - (top / view.height) * 2,
  };
}

export interface Framing {
  position: Vector3;
  /** The point on the floor in the middle of the picture: what map controls orbit around. */
  target: Vector3;
}

export interface FrameOptions {
  /** Size of the map view in CSS pixels. */
  view: { width: number; height: number };
  insets?: ViewInsets;
  /** Kept free around the points, in CSS pixels. */
  padding?: number;
  /** The camera comes no closer to the floor than this (metres), for one or few points. */
  minDistance?: number;
  maxDistance?: number;
}

/**
 * Where a camera that looks along `direction` has to stand so that `points` fill the free
 * part of the view, centred in it. `direction` points from the camera to the scene and must
 * look down; `floorY` is the height of the floor the points lie on. The camera's field of
 * view and aspect are used, its position and rotation are not changed.
 */
export function frameView(
  camera: PerspectiveCamera,
  direction: Vector3,
  points: readonly Vector3[],
  floorY: number,
  options: FrameOptions,
): Framing | null {
  if (!points.length || direction.y >= 0) return null;
  const { view } = options;
  const forward = direction.clone().normalize();
  const right = new Vector3().crossVectors(forward, new Vector3(0, 1, 0)).normalize();
  const up = new Vector3().crossVectors(right, forward).normalize();
  const tanY = Math.tan(MathUtils.degToRad(camera.fov / 2));
  const tanX = tanY * (view.width / Math.max(view.height, 1));
  const area = freeNdc(view, options.insets ?? NO_INSETS, options.padding ?? 0);
  const [areaX, areaY] = [(area.minX + area.maxX) / 2, (area.minY + area.maxY) / 2];

  const centre = points.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(points.length);
  const minDistance = options.minDistance ?? 1;
  const maxDistance = options.maxDistance ?? Infinity;
  let distance = MathUtils.clamp(100, minDistance, maxDistance);
  const position = centre.clone().addScaledVector(forward, -distance);

  /** The points' bounds on screen (normalized), seen from `position`. */
  const bounds = () => {
    let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
    const v = new Vector3();
    for (const point of points) {
      v.copy(point).sub(position);
      const depth = Math.max(v.dot(forward), 1e-3);
      const x = v.dot(right) / (depth * tanX);
      const y = v.dot(up) / (depth * tanY);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    return { minX, maxX, minY, maxY };
  };

  // Perspective makes size and place depend on each other a little: a few rounds settle it.
  for (let round = 0; round < 12; round++) {
    const seen = bounds();
    const scale = Math.max(
      (seen.maxX - seen.minX) / (area.maxX - area.minX),
      (seen.maxY - seen.minY) / (area.maxY - area.minY),
      1e-3,
    );
    const next = MathUtils.clamp(distance * scale, minDistance, maxDistance);
    position.addScaledVector(forward, distance - next);
    distance = next;
    const placed = bounds();
    // Moving the camera sideways moves the picture the other way.
    const depth = Math.max(centre.clone().sub(position).dot(forward), 1e-3);
    position.addScaledVector(right, ((placed.minX + placed.maxX) / 2 - areaX) * depth * tanX);
    position.addScaledVector(up, ((placed.minY + placed.maxY) / 2 - areaY) * depth * tanY);
  }

  const target = new Vector3();
  const floor = new Plane(new Vector3(0, 1, 0), -floorY);
  const reach = -floor.distanceToPoint(position) / forward.y;
  if (!(reach > 0)) return null;
  target.copy(position).addScaledVector(forward, reach);
  return { position, target };
}
