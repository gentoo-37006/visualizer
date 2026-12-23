import type { FieldPosition } from "./geometry";

const TRAIL_INCHES = 144;
export type TrailPoint = FieldPosition & { distance: number };

export function nextPoint(last: TrailPoint | undefined, pose: FieldPosition) {
  const step = last ? Math.hypot(pose.x - last.x, pose.y - last.y) : 0;
  if (last && !step) return null;
  return { x: pose.x, y: pose.y, distance: (last?.distance ?? 0) + step };
}

export function visibleTrail(points: TrailPoint[], end: number, tip: FieldPosition | null): TrailPoint[] {
  const extra = tip && nextPoint(points[end], tip);
  const last = extra ?? points[end];
  if (!last) return [];
  const cutoff = last.distance - TRAIL_INCHES;
  let start = end;
  while (start >= 0 && points[start].distance >= cutoff) start--;
  const trail = points.slice(start + 1, end + 1);
  if (extra) trail.push(extra);

  // Clip inside the oldest segment so sparse samples don't make the tail jump.
  const a = points[start], b = trail[0];
  if (a && b.distance > cutoff) {
    const t = (cutoff - a.distance) / (b.distance - a.distance);
    trail.unshift({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, distance: cutoff });
  }
  return trail;
}
