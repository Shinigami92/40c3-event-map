import type { Point2D, Polygon, VenueModel } from '@event-map/venue-model';

/**
 * Renders one level of a venue model as a top-down SVG, for visually checking imports.
 * North is up. Synthetic floors are drawn with a dashed outline.
 */
export function renderLevelSvg(model: VenueModel, levelId: string, pixelsPerMetre = 3): string {
  const level = model.levels.find((l) => l.id === levelId);
  if (!level) throw new Error(`unknown level ${levelId}`);
  const on = <T extends { levelId: string }>(items: T[]) =>
    items.filter((i) => i.levelId === levelId);

  const floors = on(model.floors);
  const allPoints: Point2D[] = [
    ...floors.flatMap((f) => f.polygon[0]!),
    ...on(model.obstacles).flatMap((o) => o.polygon[0]!),
    ...on(model.pois).map((p) => p.position),
  ];
  if (allPoints.length === 0)
    return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><text x="8" y="24">${escapeXml(level.name)}: empty</text></svg>`;

  const margin = 5;
  const minX = Math.min(...allPoints.map((p) => p[0])) - margin;
  const maxX = Math.max(...allPoints.map((p) => p[0])) + margin;
  const minY = Math.min(...allPoints.map((p) => p[1])) - margin;
  const maxY = Math.max(...allPoints.map((p) => p[1])) + margin;
  const width = Math.ceil((maxX - minX) * pixelsPerMetre);
  const height = Math.ceil((maxY - minY) * pixelsPerMetre) + 30;

  // Flip y so that north (larger y) is at the top of the image.
  const px = ([x, y]: Point2D) =>
    `${((x - minX) * pixelsPerMetre).toFixed(1)},${(30 + (maxY - y) * pixelsPerMetre).toFixed(1)}`;
  const path = (polygon: Polygon) => polygon.map((ring) => `M${ring.map(px).join('L')}Z`).join('');
  const line = (points: readonly Point2D[]) => `M${points.map(px).join('L')}`;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<text x="8" y="20" font-family="sans-serif" font-size="16">${escapeXml(`${model.name} — ${level.name} (${level.shortLabel}), base altitude ${level.baseAltitude} m`)}</text>`,
  ];
  for (const floor of floors) {
    parts.push(
      `<path d="${path(floor.polygon)}" fill="#ece7da" stroke="#8a8170" stroke-width="1.5" fill-rule="evenodd"${floor.synthetic ? ' stroke-dasharray="6 4"' : ''}/>`,
    );
  }
  for (const area of on(model.areas)) {
    parts.push(
      `<path d="${path(area.polygon)}" fill="#9cc3ea" fill-opacity="0.45" stroke="#4a7fb5" stroke-width="0.5"/>`,
    );
  }
  for (const ramp of on(model.ramps))
    parts.push(`<path d="${path(ramp.polygon)}" fill="#e3c76b"/>`);
  for (const hole of on(model.holes))
    parts.push(
      `<path d="${path(hole.polygon)}" fill="#ffffff" stroke="#d04040" stroke-width="1"/>`,
    );
  for (const obstacle of on(model.obstacles))
    parts.push(`<path d="${path(obstacle.polygon)}" fill="#7d7d7d"/>`);
  for (const obstacle of on(model.lineObstacles)) {
    parts.push(
      `<path d="${line(obstacle.line)}" fill="none" stroke="#7d7d7d" stroke-width="${Math.max(1, obstacle.width * pixelsPerMetre)}"/>`,
    );
  }
  for (const column of on(model.columns))
    parts.push(`<path d="${path(column.polygon)}" fill="#333333"/>`);
  for (const stair of on(model.stairs))
    parts.push(`<path d="${line(stair.line)}" fill="none" stroke="#b03030" stroke-width="0.8"/>`);
  for (const poi of on(model.pois)) {
    const [cx, cy] = px(poi.position).split(',');
    parts.push(`<circle cx="${cx}" cy="${cy}" r="2.5" fill="#1f8a4c"/>`);
  }
  parts.push('</svg>');
  return parts.join('\n');
}

function escapeXml(text: string): string {
  return text.replace(
    /[<>&"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!,
  );
}
