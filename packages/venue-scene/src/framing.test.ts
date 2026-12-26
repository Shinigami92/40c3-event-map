import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { frameView, freeInsets, nearestVisible, NO_INSETS, type ViewInsets } from './framing.ts';

describe('freeInsets', () => {
  const desktop = { width: 1440, height: 900 };
  const header = { left: 12, top: 12, right: 1368, bottom: 80 };
  const levels = { left: 1371, top: 12, right: 1428, bottom: 558 };

  it('is the whole view without panels', () => {
    expect(freeInsets(desktop, [])).toEqual(NO_INSETS);
  });

  it('takes a header off the top and the floor buttons off the side', () => {
    expect(freeInsets(desktop, [header, levels])).toEqual({
      top: 80,
      right: 1440 - 1371,
      bottom: 0,
      left: 0,
    });
  });

  it('takes a tall side panel off the side and a low card off the bottom', () => {
    const side = { left: 12, top: 92, right: 428, bottom: 888 };
    const card = { left: 952, top: 778, right: 1368, bottom: 888 };
    expect(freeInsets(desktop, [header, side, levels, card])).toEqual({
      top: 80,
      right: 1440 - 1371,
      bottom: 900 - 778,
      left: 428,
    });
  });

  it('takes a tall card in the corner off the side instead', () => {
    const card = { left: 952, top: 394, right: 1368, bottom: 888 };
    expect(freeInsets(desktop, [header, levels, card]).right).toBe(1440 - 952);
  });

  it('stacks a phone: header and route on top, card at the bottom', () => {
    const phone = { width: 390, height: 844 };
    const insets = freeInsets(phone, [
      { left: 12, top: 12, right: 318, bottom: 127 },
      { left: 12, top: 140, right: 318, bottom: 250 },
      { left: 321, top: 12, right: 378, bottom: 607 },
      { left: 12, top: 620, right: 378, bottom: 832 },
    ]);
    expect(insets).toEqual({ top: 250, right: 390 - 321, bottom: 844 - 620, left: 0 });
  });

  it('ignores a panel that would leave nearly nothing', () => {
    const phone = { width: 390, height: 844 };
    const fullScreen = { left: 12, top: 140, right: 378, bottom: 832 };
    expect(freeInsets(phone, [fullScreen])).toEqual(NO_INSETS);
  });
});

describe('frameView', () => {
  const direction = new Vector3(0, -0.8, -0.6);
  /** A camera placed as `frameView` says, to see where points end up on screen. */
  function project(
    points: Vector3[],
    view: { width: number; height: number },
    insets: ViewInsets,
    options: { padding?: number; minDistance?: number } = {},
  ) {
    const camera = new PerspectiveCamera(50, view.width / view.height, 0.5, 5000);
    const framing = frameView(camera, direction, points, 0, { view, insets, ...options })!;
    camera.position.copy(framing.position);
    camera.lookAt(framing.target);
    camera.updateMatrixWorld(true);
    const pixels = points.map((p) => {
      const ndc = p.clone().project(camera);
      return { x: ((ndc.x + 1) / 2) * view.width, y: ((1 - ndc.y) / 2) * view.height };
    });
    return {
      framing,
      left: Math.min(...pixels.map((p) => p.x)),
      right: Math.max(...pixels.map((p) => p.x)),
      top: Math.min(...pixels.map((p) => p.y)),
      bottom: Math.max(...pixels.map((p) => p.y)),
    };
  }
  const rectangle = (width: number, depth: number) => [
    new Vector3(-width / 2, 0, -depth / 2),
    new Vector3(width / 2, 0, -depth / 2),
    new Vector3(width / 2, 0, depth / 2),
    new Vector3(-width / 2, 0, depth / 2),
  ];

  it('fills the free part of a wide view and stays inside it', () => {
    const view = { width: 1440, height: 900 };
    const insets = { top: 80, right: 69, bottom: 0, left: 428 };
    const seen = project(rectangle(300, 120), view, insets);
    expect(seen.left).toBeGreaterThanOrEqual(insets.left - 0.5);
    expect(seen.right).toBeLessThanOrEqual(view.width - insets.right + 0.5);
    expect(seen.top).toBeGreaterThanOrEqual(insets.top - 0.5);
    expect(seen.bottom).toBeLessThanOrEqual(view.height - insets.bottom + 0.5);
    // One of the two directions is used up.
    const usedX = (seen.right - seen.left) / (view.width - insets.left - insets.right);
    const usedY = (seen.bottom - seen.top) / (view.height - insets.top - insets.bottom);
    expect(Math.max(usedX, usedY)).toBeGreaterThan(0.98);
  });

  it('keeps a wide venue inside a narrow phone view', () => {
    const view = { width: 390, height: 844 };
    const insets = { top: 127, right: 69, bottom: 0, left: 0 };
    const seen = project(rectangle(400, 150), view, insets, { padding: 12 });
    expect(seen.left).toBeGreaterThanOrEqual(12 - 0.5);
    expect(seen.right).toBeLessThanOrEqual(view.width - insets.right - 12 + 0.5);
    expect(seen.right - seen.left).toBeGreaterThan(280);
  });

  it('centres in the free part, not in the view', () => {
    const view = { width: 1000, height: 800 };
    const insets = { top: 0, right: 0, bottom: 300, left: 0 };
    const seen = project(rectangle(10, 10), view, insets, { minDistance: 60 });
    expect((seen.left + seen.right) / 2).toBeCloseTo(500, 0);
    expect((seen.top + seen.bottom) / 2).toBeCloseTo(250, 0);
  });

  it('puts the target on the floor', () => {
    const seen = project(rectangle(50, 50), { width: 800, height: 600 }, NO_INSETS);
    expect(seen.framing.target.y).toBeCloseTo(0, 6);
    expect(seen.framing.position.y).toBeGreaterThan(0);
  });

  it('refuses a camera that does not look down', () => {
    const camera = new PerspectiveCamera(50, 1, 0.5, 5000);
    const view = { width: 100, height: 100 };
    expect(frameView(camera, new Vector3(0, 0.1, -1), rectangle(1, 1), 0, { view })).toBeNull();
  });
});

describe('nearestVisible', () => {
  const TOP = 20;
  const look = (height: number, tilt: number, aspect: number) => {
    const camera = new PerspectiveCamera(50, aspect, 0.5, 5000);
    camera.position.set(0, height, 0);
    camera.lookAt(0, height - Math.cos(tilt), -Math.sin(tilt));
    camera.updateMatrixWorld();
    return camera;
  };

  it('never cuts off anything below the top', () => {
    for (const aspect of [0.5, 1, 2.2]) {
      for (const tilt of [0.01, 0.6, 1.2, 1.4]) {
        const camera = look(500, tilt, aspect);
        const near = nearestVisible(camera, TOP);
        // Where the rays through the edges of the view meet the highest thing there is.
        for (const x of [-1, 0, 1]) {
          for (const y of [-1, 0, 1]) {
            const ray = new Vector3(x, y, 0.5).unproject(camera).sub(camera.position).normalize();
            if (ray.y >= 0) continue;
            const hit = ray.multiplyScalar((TOP - 500) / ray.y);
            const depth = hit.dot(camera.getWorldDirection(new Vector3()));
            expect(depth).toBeGreaterThanOrEqual(near - 1e-6);
          }
        }
      }
    }
  });

  it('tells floor and areas apart from far away', () => {
    const camera = look(1200, 0.6, 1.5);
    const near = nearestVisible(camera, TOP);
    const distance = 1500;
    const resolution = distance ** 2 / (near * 2 ** 24);
    expect(resolution).toBeLessThan(0.002);
    expect(distance ** 2 / (0.5 * 2 ** 24)).toBeGreaterThan(0.2); // with the fixed near plane
  });

  it('stays in front of a camera among the things', () => {
    expect(nearestVisible(look(10, 1.2, 1), TOP)).toBe(0.5);
  });
});
