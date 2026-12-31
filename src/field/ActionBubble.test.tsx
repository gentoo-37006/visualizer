import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ActionBubble, placeBubble } from "./ActionBubble";
import { robotFrame } from "./geometry";

const viewport = { width: 500, height: 500, padding: 10, border: 2 };
const frame = (x: number, y: number) =>
  robotFrame({ x, y, heading: 0 }, { width: 16, length: 16 }, viewport);

it("keeps the new side until the next obstruction", () => {
  const nearTop = placeBubble(frame(0, 60), viewport, 100, 30, "top");
  expect(nearTop.side).toBe("bottom");
  const center = placeBubble(frame(0, 0), viewport, 150, 60, nearTop.side);
  expect(center.side).toBe("bottom");
  expect(placeBubble(frame(0, -60), viewport, 100, 30, center.side).side).toBe("top");
});

it("slides along the edge and keeps the pointer aimed at the robot", () => {
  const robot = frame(-60, 0);
  const box = placeBubble(robot, viewport, 150, 30, "top");
  expect(box.side).toBe("top");
  expect(box.x).toBe(17);
  expect(box.x + box.tailX).toBeCloseTo(robot.centerX);
});

it("can move to either side and clear a turning robot", () => {
  for (const x of [-60, 60]) {
    const robot = frame(x, 50);
    const box = placeBubble(robot, viewport, 70, 100, "top");
    expect(box.side).toBe(x < 0 ? "right" : "left");
    expect(Math.abs(box.x + box.tailX - robot.centerX)).toBeGreaterThan(robot.width / Math.sqrt(2));
  }
});

it("only shows running action names", () => {
  const render = (actions: unknown) => renderToStaticMarkup(
    <ActionBubble actions={actions} frame={frame(0, 0)} viewport={viewport} />
  );
  expect(render(undefined)).toBe("");
  expect(render([])).toBe("");
  expect(render(["INTAKE", null, " ", "SCORE"])).toContain("Running actions: INTAKE, SCORE");
});

it("attaches the tip to the center even when the label slides", () => {
  for (const side of ["left", "right", "top", "bottom"] as const) {
    const robot = frame(-69, 69);
    const box = placeBubble(robot, viewport, 150, 60, side);
    expect(box.x + box.tipX).toBeCloseTo(robot.centerX);
    expect(box.y + box.tipY).toBeCloseTo(robot.centerY);
  }
});
