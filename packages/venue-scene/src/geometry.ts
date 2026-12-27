import type { LineString, Point2D, Polygon, VenueFlight } from '@event-map/venue-model';
import {
  BoxGeometry,
  BufferGeometry,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Matrix4,
  Path,
  Shape,
  ShapeGeometry,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/*
 * All geometry here is built in "plan space": x = east, y = north, z = up, in metres,
 * relative to the level's base altitude. The scene rotates plan space into Three.js
 * world space (y up, north = -z), matching `venueToWorld` in @event-map/venue-model.
 */

const toVector = ([x, y]: Point2D) => new Vector2(x, y);

export function polygonToShape(polygon: Polygon): Shape {
  const [outer, ...holes] = polygon;
  const shape = new Shape(outer!.map(toVector));
  for (const hole of holes) shape.holes.push(new Path(hole.map(toVector)));
  return shape;
}

/** Flat polygon at height `z`, facing up. */
export function flatPolygon(polygon: Polygon, z: number): BufferGeometry {
  const geometry = new ShapeGeometry(polygonToShape(polygon));
  geometry.translate(0, 0, z);
  return geometry;
}

/** Polygon extruded upwards from `bottom` by `height`. */
export function extrudedPolygon(polygon: Polygon, bottom: number, height: number): BufferGeometry {
  const geometry = new ExtrudeGeometry(polygonToShape(polygon), {
    depth: Math.max(height, 0.01),
    bevelEnabled: false,
  });
  geometry.translate(0, 0, bottom);
  return geometry;
}

/** A thick line as one box per segment. */
export function extrudedLine(
  line: LineString,
  width: number,
  bottom: number,
  height: number,
): BufferGeometry[] {
  const boxes: BufferGeometry[] = [];
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i]!;
    const [bx, by] = line[i + 1]!;
    const length = Math.hypot(bx - ax, by - ay);
    if (length === 0) continue;
    const box = new BoxGeometry(length, width, Math.max(height, 0.01));
    box.rotateZ(Math.atan2(by - ay, bx - ax));
    box.translate((ax + bx) / 2, (ay + by) / 2, bottom + height / 2);
    boxes.push(box);
  }
  return boxes;
}

/** Line strings as one segment list at height `z`, for `LineSegments`. */
export function lineSegments(lines: readonly LineString[], z: number): BufferGeometry {
  const positions: number[] = [];
  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      const [ax, ay] = line[i]!;
      const [bx, by] = line[i + 1]!;
      positions.push(ax, ay, z, bx, by, z);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  return geometry;
}

/**
 * Merges geometries into one to keep draw calls low and disposes the inputs.
 * Inputs must all be indexed or all non-indexed. Returns null for an empty list.
 */
export function mergeAndDispose(geometries: BufferGeometry[]): BufferGeometry | null {
  if (geometries.length === 0) return null;
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  if (!merged) throw new Error('could not merge geometries with differing attributes');
  return merged;
}

/** Escalators rise at 30° and have a level part at both ends. */
const ESCALATOR = { slope: Math.tan(Math.PI / 6), rise: 0.23, depth: 1, laneWidth: 1.4 } as const;
const STAIRS = { depth: 0.35, topTread: 0.3 } as const;
const HANDRAIL = { height: 0.95, width: 0.12 } as const;
/** End plates lie this much over the floors they meet, so that they do not flicker. */
const PLATE = 0.06;

/** A point of a flight's side view: metres from its low end, and height. */
type SidePoint = [along: number, z: number];

/**
 * An escalator or a straight flight of stairs: the steps with the body under them, the landing
 * if it has one, and the handrails (between the lanes too, where escalators lie side by side).
 */
export function flightGeometry(flight: VenueFlight): {
  body: BufferGeometry;
  handrails: BufferGeometry[];
} {
  const { from, to, width, bottom, top } = flight;
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const along = new Vector3((to[0] - from[0]) / length, (to[1] - from[1]) / length, 0);
  const right = new Vector3(along.y, -along.x, 0);
  /** The side view, `thickness` wide, `offset` to the right of the middle. */
  const slab = (side: SidePoint[], offset: number, thickness: number) => {
    const geometry = new ExtrudeGeometry(new Shape(side.map(toVector)), {
      depth: thickness,
      bevelEnabled: false,
    });
    const start = new Vector3(from[0], from[1], 0).addScaledVector(right, offset - thickness / 2);
    return geometry.applyMatrix4(
      new Matrix4().makeBasis(along, new Vector3(0, 0, 1), right).setPosition(start),
    );
  };
  const { surface, underside, line } =
    flight.kind === 'stairs' && flight.steps?.length
      ? stairProfile(flight.steps, bottom, top)
      : escalatorProfile(length, bottom, top);

  const lanes =
    flight.kind === 'escalator' ? Math.max(1, Math.round(width / ESCALATOR.laneWidth)) : 1;
  const { landing } = flight;
  const steps = slab([...surface, ...underside], 0, width);
  const platform = landing && extrudedPolygon(landing, top + PLATE - STAIRS.depth, STAIRS.depth);
  const rail = [...line, ...line.map(([s, z]): SidePoint => [s, z + HANDRAIL.height]).reverse()];
  return {
    body: platform ? mergeAndDispose([steps, platform])! : steps,
    handrails: Array.from({ length: lanes + 1 }, (_, i) =>
      slab(rail, (i / lanes - 0.5) * width, HANDRAIL.width),
    ),
  };
}

/** Side view from the low end up along the steps, back under them, and the line they follow. */
interface FlightProfile {
  surface: SidePoint[];
  underside: SidePoint[];
  line: SidePoint[];
}

function escalatorProfile(length: number, bottom: number, top: number): FlightProfile {
  const rise = top - bottom;
  const run = Math.min(length, rise / ESCALATOR.slope);
  const flat = (length - run) / 2;
  const steps = Math.max(1, Math.round(rise / ESCALATOR.rise));
  const surface: SidePoint[] = [
    [0, bottom],
    [0, bottom + PLATE],
  ];
  for (let i = 0; i < steps; i++) {
    const at = flat + (i / steps) * run;
    surface.push([at, bottom + PLATE + (i / steps) * rise]);
    surface.push([at, bottom + PLATE + ((i + 1) / steps) * rise]);
  }
  surface.push([length, top + PLATE]);
  const depth = Math.min(ESCALATOR.depth, rise / 2);
  return {
    surface,
    underside: [
      [length, top - depth],
      [flat + run, top - depth],
      [flat + (depth / rise) * run, bottom],
    ],
    line: [
      [0, bottom],
      [flat, bottom],
      [flat + run, top],
      [length, top],
    ],
  };
}

function stairProfile(steps: readonly number[], bottom: number, top: number): FlightProfile {
  const rise = (top - bottom) / steps.length;
  const end = steps.at(-1)! + STAIRS.topTread;
  const height = (i: number) => bottom + i * rise;
  const line: SidePoint[] = [...steps.map((s, i): SidePoint => [s, height(i)]), [end, top]];
  return {
    surface: steps
      .flatMap((s, i): SidePoint[] => [
        [s, height(i)],
        [s, height(i + 1) + (i === steps.length - 1 ? PLATE : 0)],
      ])
      .concat([[end, top + PLATE]]),
    underside: line
      .map(([s, z]): SidePoint => [s, z - STAIRS.depth])
      .filter(([, z]) => z > bottom)
      .reverse()
      .concat([[steps[Math.min(steps.length - 1, Math.ceil(STAIRS.depth / rise))]!, bottom]]),
    line,
  };
}
