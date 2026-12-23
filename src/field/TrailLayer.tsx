import { FIELD_SIZE_INCHES, fieldToViewport, type ViewportGeometry } from "./geometry";
import type { TrailPoint } from "./trail";

export function TrailLayer({ poses, viewport }: { poses: TrailPoint[]; viewport: ViewportGeometry }) {
  // Keep the 8 + 8 pixel pattern anchored to the original start of travel.
  const scale = (viewport.width - 2 * viewport.border) / FIELD_SIZE_INCHES;
  const offset = ((poses[0]?.distance ?? 0) * scale) % 16;
  const points = poses.map((pose) => {
    const point = fieldToViewport(pose, viewport);
    return `${point.x},${point.y}`;
  }).join(" ");
  return <g data-layer="trail" fill="none" strokeWidth="3" strokeLinejoin="round" pointerEvents="none">
    <polyline points={points} stroke="#000000" strokeLinecap="round" />
    <polyline points={points} stroke="#ffffff" strokeDasharray="8 8" strokeDashoffset={offset} strokeLinecap="butt" />
  </g>;
}
