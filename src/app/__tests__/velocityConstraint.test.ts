import { expect, it } from "vitest";
import { parsePathPlannerKotlin, serializePathPlannerKotlin } from "../kotlinAutonFile";
import { buildPlaybackTimeline, interpolateHeading } from "../playback";
import { normalizeHeading } from "../plannerUtils";
import { setVelocityConstraint, velocityConstraint } from "../velocityConstraint";

it("edits numeric velocity settings without changing unrelated Kotlin", () => {
  const source = '.modifiers {\n    // maxVelocityConstraint at 42.0\n    pathSkip at false\n}';
  expect(velocityConstraint(source)).toBeUndefined();
  expect(velocityConstraint(".modifiers { maxVelocityConstraint at 10.0 * scale }")).toBeUndefined();
  const added = setVelocityConstraint(source, 20);
  expect(velocityConstraint(added)).toBe(20);
  const changed = setVelocityConstraint(added, 15.25);
  expect(velocityConstraint(changed)).toBe(15.25);
  expect(setVelocityConstraint(changed)).toBe(source);
  expect(velocityConstraint(".modifiers(foresightConfig.maxVelocityConstraint.at(12.0))")).toBe(12);
});

it("brakes before a segment override and resumes the path limit afterwards", () => {
  const parsed = parsePathPlannerKotlin(`val route = Path(
    Linear(Pose(0.0, -60.0), Pose(0.0, -20.0)),
    Linear(Pose(0.0, -20.0), Pose(0.0, 20.0)).modifiers { maxVelocityConstraint at 12.0 },
    Linear(Pose(0.0, 20.0), Pose(0.0, 60.0)),
  ).constantHeading(0.0).modifiers { maxVelocityConstraint at 25.0 }
  autonSequence(Alliance.RED).path(route)`)!;
  const output = serializePathPlannerKotlin(parsed.points, [], parsed.sequenceItems);
  const { points, sequenceItems } = parsePathPlannerKotlin(output)!;
  const [path] = buildPlaybackTimeline(points, sequenceItems).segments;
  if (path.kind !== "path") throw Error("Missing path");
  const peak = (min: number, max: number) => Math.max(...path.simulationFrames
    .filter(frame => frame.distance >= min && frame.distance < max).map(frame => frame.velocity));
  expect(peak(0, 40)).toBeCloseTo(25);
  expect(peak(40, 80)).toBeCloseTo(12);
  expect(peak(80, 120)).toBeCloseTo(25);
});

it("carries speed through a smooth spline join with changing curvature", () => {
  const { points, sequenceItems } = parsePathPlannerKotlin(`val route = Path(
    Spline(Pose(-34.84, -8.11), Pose(-35.04, -26.8), Pose(-36.13, -36.04), Pose(-35.34, -47.57)),
    Spline(Pose(-35.34, -47.57), Pose(-34.55, -59.1), Pose(-30.96, -60.4), Pose(-22.31, -60.1)),
    Spline(Pose(-22.31, -60.1), Pose(-13.66, -59.8), Pose(4.03, -57.71), Pose(12.08, -44.29)),
    Spline(Pose(12.08, -44.29), Pose(20.13, -30.87), Pose(34.05, -36.64), Pose(34.65, -46.58)),
  ).tangentHeading()
  autonSequence(Alliance.RED).path(route)`)!;
  points[0].heading = 180;
  const [path] = buildPlaybackTimeline(points, sequenceItems).segments;
  if (path.kind !== "path") throw Error("Missing path");
  for (const index of [64, 128, 192]) {
    const join = path.simulationFrames.find(frame => frame.distance >= path.cumulativeDistances[index])!;
    expect(join.velocity).toBeGreaterThan(35);
    expect(Math.abs(normalizeHeading(join.heading - path.samples[index].heading))).toBeLessThan(5);
  }
});

it.each([false, true])("tracks a tight spline across the angle wrap (reversed: %s)", reversed => {
  const { points, sequenceItems } = parsePathPlannerKotlin(`val route = Path(
    Spline(Pose(16.66, 31.76), Pose(6.02, 40.9), Pose(0.25, 34.24), Pose(0.25, 11.48)),
  ).${reversed ? "reversedTangentHeading" : "tangentHeading"}()
  autonSequence(Alliance.RED).path(route)`)!;
  points[0].heading = reversed ? 130.67 : -49.33;
  const [path] = buildPlaybackTimeline(points, sequenceItems).segments;
  if (path.kind !== "path") throw Error("Missing path");
  const errors = path.simulationFrames.map(frame => {
    const i = Math.max(1, path.cumulativeDistances.findIndex(d => d >= frame.distance));
    const start = path.cumulativeDistances[i - 1];
    const t = (frame.distance - start) / (path.cumulativeDistances[i] - start);
    const target = interpolateHeading(path.samples[i - 1].heading, path.samples[i].heading, t);
    return Math.abs(normalizeHeading(target - frame.heading));
  });
  expect(Math.max(...errors)).toBeLessThan(5);
  expect(Math.abs(path.simulationFrames.at(-1)!.heading)).toBeCloseTo(reversed ? 0 : 180);
});
