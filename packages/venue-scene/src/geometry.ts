import type { LineString, Point2D, Polygon } from '@event-map/venue-model';
import {
  BoxGeometry,
  BufferGeometry,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Path,
  Shape,
  ShapeGeometry,
  Vector2,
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
