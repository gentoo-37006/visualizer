import { useLayoutEffect, useRef, useState } from "react";
import type { robotFrame, ViewportGeometry } from "./geometry";

type Frame = ReturnType<typeof robotFrame>;
type Side = "top" | "bottom" | "left" | "right";
const sides: Side[] = ["top", "bottom", "left", "right"];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

export function placeBubble(frame: Frame, viewport: ViewportGeometry,
  width: number, height: number, previous: Side) {
  const { centerX: cx, centerY: cy } = frame;
  // Keep the label clear of the rotating corners without moving its anchor.
  const gap = Math.hypot(frame.width, frame.height) / 2 + 6;
  const min = viewport.padding + viewport.border + 5;
  const maxX = viewport.width + 2 * viewport.padding - min - width;
  const maxY = viewport.height + 2 * viewport.padding - min - height;
  const space = {
    top: cy - gap - height - min, bottom: maxY - cy - gap,
    left: cx - gap - width - min, right: maxX - cx - gap,
  };
  // Slide along the current side first. Only switch when the robot would overlap.
  const side = space[previous] >= 0 ? previous
    : sides.reduce((best, candidate) => space[candidate] > space[best] ? candidate : best, previous);
  const x = clamp(side === "left" ? cx - gap - width : side === "right" ? cx + gap : cx - width / 2, min, maxX);
  const y = clamp(side === "top" ? cy - gap - height : side === "bottom" ? cy + gap : cy - height / 2, min, maxY);
  const horizontal = side === "top" || side === "bottom";
  const tailX = horizontal ? clamp(cx - x, 11, width - 11) : side === "left" ? width : 0;
  const tailY = horizontal ? side === "top" ? height : 0 : clamp(cy - y, 11, height - 11);
  return { x, y, side, tailX, tailY, tipX: cx - x, tipY: cy - y, horizontal };
}

export function ActionBubble({ actions, frame, viewport }: {
  actions: unknown; frame: Frame; viewport: ViewportGeometry;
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
  const box = placeBubble(frame, viewport, width, height, side);
  const { tailX, tailY, tipX, tipY, horizontal } = box;
  if (width && box.side !== side) setSide(box.side);

  return (
    <g data-layer="actions" data-side={box.side} transform={`translate(${box.x} ${box.y})`}
      opacity={width ? 1 : 0} pointerEvents="none" role="img" aria-label={`Running actions: ${names.join(", ")}`}>
      <title>{names.join(", ")}</title>
      <g fill="var(--surface)" stroke="var(--border)" style={{ filter: "drop-shadow(0 4px 8px rgba(0,0,0,0.3))" }}>
        <rect width={width} height={height} rx={8} />
        <path strokeLinejoin="round" d={horizontal
          ? `M${tailX - 6} ${tailY} L${tipX} ${tipY} L${tailX + 6} ${tailY}`
          : `M${tailX} ${tailY - 6} L${tipX} ${tipY} L${tailX} ${tailY + 6}`} />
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
