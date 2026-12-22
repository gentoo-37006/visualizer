import { useLayoutEffect, useRef, useState } from "react";
import type { robotFrame, ViewportGeometry } from "./geometry";

type Frame = ReturnType<typeof robotFrame>;
type Side = "top" | "bottom" | "left" | "right";
const sides: Side[] = ["top", "bottom", "left", "right"];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

export function placeBubble(frame: Frame, heading: number, viewport: ViewportGeometry,
  width: number, height: number, previous: Side) {
  const { centerX: cx, centerY: cy } = frame;
  const angle = heading * Math.PI / 180;
  const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
  const dx = (frame.width * cos + frame.height * sin) / 2 + 13;
  const dy = (frame.width * sin + frame.height * cos) / 2 + 13;
  const min = viewport.padding + viewport.border + 5;
  const maxX = viewport.width + 2 * viewport.padding - min - width;
  const maxY = viewport.height + 2 * viewport.padding - min - height;
  const space = {
    top: cy - dy - height - min, bottom: maxY - cy - dy,
    left: cx - dx - width - min, right: maxX - cx - dx,
  };
  // Slide along the current side first. Only switch when the robot would overlap.
  const side = space[previous] >= 0 ? previous
    : sides.reduce((best, candidate) => space[candidate] > space[best] ? candidate : best, previous);
  const x = clamp(side === "left" ? cx - dx - width : side === "right" ? cx + dx : cx - width / 2, min, maxX);
  const y = clamp(side === "top" ? cy - dy - height : side === "bottom" ? cy + dy : cy - height / 2, min, maxY);
  const horizontal = side === "top" || side === "bottom";
  const tailX = horizontal ? clamp(cx - x, 11, width - 11) : side === "left" ? width : 0;
  const tailY = horizontal ? side === "top" ? height : 0 : clamp(cy - y, 11, height - 11);
  const rotation = { top: 0, bottom: 180, left: -90, right: 90 }[side];
  return { x, y, side, tailX, tailY, rotation };
}

export function ActionBubble({ actions, frame, heading, viewport }: {
  actions: unknown; frame: Frame; heading: number; viewport: ViewportGeometry;
}) {
  const [side, setSide] = useState<Side>("top");
  const content = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const names = Array.isArray(actions)
    ? actions.filter((name): name is string => typeof name === "string" && !!name.trim())
    : [];
  const visible = names.length > 0;

  // Measure the site's proportional font only when the label changes size.
  useLayoutEffect(() => {
    const label = content.current;
    if (!label) return;
    const observer = new ResizeObserver(([entry]) => {
      const size = entry.borderBoxSize[0];
      setSize({ width: Math.ceil(size.inlineSize), height: Math.ceil(size.blockSize) });
    });
    observer.observe(label, { box: "border-box" });
    return () => observer.disconnect();
  }, [visible]);

  if (!visible) return null;
  const fontSize = viewport.width < 480 ? 12 : 13;
  const lineHeight = fontSize + 5;
  const maxRows = Math.max(1, Math.floor((viewport.height * 0.35 - 16) / lineHeight));
  const box = placeBubble(frame, heading, viewport, width, height, side);
  if (width && box.side !== side) setSide(box.side);

  return (
    <g data-layer="actions" data-side={box.side} transform={`translate(${box.x} ${box.y})`}
      opacity={width ? 1 : 0} pointerEvents="none" role="img" aria-label={`Running actions: ${names.join(", ")}`}>
      <title>{names.join(", ")}</title>
      <g fill="var(--surface)" stroke="var(--border)" style={{ filter: "drop-shadow(0 4px 8px rgba(0,0,0,0.3))" }}>
        <rect width={width} height={height} rx={8} />
        <path transform={`translate(${box.tailX} ${box.tailY}) rotate(${box.rotation})`} d="M-7 -1 L0 8 L7 -1" />
      </g>
      <foreignObject width={width || 1} height={height || 1}>
        <div ref={content} style={{
          width: "max-content", minWidth: 42, maxWidth: Math.min(viewport.width * 0.56, 300),
          padding: "8px 12px", color: "var(--text-primary)", fontSize, fontWeight: 500,
          lineHeight: `${lineHeight}px`, whiteSpace: "pre-line", overflowWrap: "anywhere",
          display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: maxRows, overflow: "hidden",
        }}>{names.join("\n").replaceAll("_", "_\u200b")}</div>
      </foreignObject>
    </g>
  );
}
