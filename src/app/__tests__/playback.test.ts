import { describe, expect, it } from "vitest";
import {
  AUTONOMOUS_PERIOD_SECONDS,
  buildPlaybackTimeline,
  clamp01,
  createPlaybackTrackBackground,
  getPlaybackActionMarkers,
  getPlaybackActions,
  PLAYBACK_ACTION_COLOR,
  getAutonomousOvertime,
  getOutOfBoundsPointIds,
  getPathDurationsByPointId,
  getPlaybackPoseAtTime,
  interpolateHeading,
  isRobotInsideField,
  interpolateHeadingRange,
} from "../playback";
import { DEFAULT_SIMULATION_PARAMETERS } from "../plannerStorage";
import { FIELD_SIZE_INCHES, INITIAL_POINT_ID } from "../plannerConstants";
import type { AutonSequenceItem, Point } from "../plannerTypes";

const ROBOT = { ...DEFAULT_SIMULATION_PARAMETERS, maxStrafeVelocity: 60 };

const start: Point = {
  id: INITIAL_POINT_ID,
  nx: 0.5,
  ny: 0.5,
  color: "#fff",
  locked: true,
  heading: 0,
};

const straightPath: Point = {
  id: "a",
  name: "toBasket",
  nx: 0.75,
  ny: 0.5,
  color: "#0f0",
  locked: false,
  headingMode: "constant",
  constantHeading: 0,
};

it("reconstructs concurrent actions when scrubbing through triggers, runs and waits", () => {
  const path: Point = { ...straightPath, actionTriggers: [
    { id: "stop", mode: "remove", actionName: "INTAKE", t: 0.8 },
    { id: "start", mode: "submit", actionName: "AIM", t: 0.2 },
  ] };
  const timeline = buildPlaybackTimeline([start, path], [
    { id: "1", kind: "action", mode: "submit", name: "INTAKE", timeout: 0 },
    { id: "2", kind: "path", pointId: path.id },
    { id: "3", kind: "action", mode: "run", name: "SHOOT", timeout: 1 },
    { id: "4", kind: "action", mode: "wait", name: "HIDDEN", timeout: 1 },
    { id: "5", kind: "action", mode: "remove", name: "AIM", timeout: 0 },
  ]);
  const [aim, stop] = getPlaybackActionMarkers(timeline);
  expect(getPlaybackActions(timeline, timeline.totalTime)).toEqual([]);
  expect(getPlaybackActions(timeline, timeline.totalTime - 0.5)).toEqual(["AIM"]);
  expect(getPlaybackActions(timeline, timeline.totalTime - 1.5)).toEqual(["AIM", "SHOOT"]);
  expect(getPlaybackActions(timeline, stop.time)).toEqual(["AIM"]);
  expect(getPlaybackActions(timeline, aim.time)).toEqual(["INTAKE", "AIM"]);
  expect(getPlaybackActions(timeline, 0)).toEqual(["INTAKE"]);
});

it("holds the current pose for the exact wait duration", () => {
  const timeline = buildPlaybackTimeline([start], [
    { kind: "action", id: "pause", mode: "wait", name: "INTAKE", timeout: 0.125 },
  ], ROBOT);
  expect(timeline.totalTime).toBe(0.125);
  expect(getPlaybackPoseAtTime(timeline, 0.1, [start]).pose).toMatchObject({ nx: start.nx, ny: start.ny });
});

it("cuts off motion and later triggers and waits at the timeout pose", () => {
  const points = [start, { ...straightPath, actionTriggers: [
    { id: "late", mode: "submit" as const, actionName: "INTAKE", t: 0.9 },
  ] }];
  const path = { kind: "path" as const, id: "drive", pointId: straightPath.id };
  const full = buildPlaybackTimeline(points, [path], ROBOT);
  const timeout = full.totalTime / 3;
  const timeline = buildPlaybackTimeline(points, [{ ...path, timeout },
    { kind: "action", id: "wait", mode: "run", name: "WAIT", timeout: 1 }], ROBOT);
  expect(timeline.totalTime).toBeCloseTo(timeout + 1);
  expect(getPlaybackActionMarkers(full)).toHaveLength(1);
  expect(getPlaybackActionMarkers(timeline)).toHaveLength(0);
  expect(getPlaybackActions(timeline, timeout + 0.5)).toEqual(["WAIT"]);
  expect(getPlaybackPoseAtTime(timeline, timeout + 0.5, points).pose)
    .toEqual(getPlaybackPoseAtTime(full, timeout, points).pose);
  for (const limit of [0, full.totalTime + 1]) {
    expect(buildPlaybackTimeline(points, [{ ...path, timeout: limit }], ROBOT).totalTime).toBe(full.totalTime);
  }
});

const timelineFor = (points: Point[], items: AutonSequenceItem[]) =>
  buildPlaybackTimeline(points, items, ROBOT);

describe("heading interpolation", () => {
  it("takes the short way around the wrap point", () => {
    // 170 -> -170 is 20 degrees forward, not 340 back. The midpoint is the
    // antipode, which is equally correct as +180 or -180.
    const antipodeDistance = (heading: number) => Math.abs(Math.abs(heading) - 180);
    expect(antipodeDistance(interpolateHeading(170, -170, 0.5))).toBeCloseTo(0, 6);
    expect(antipodeDistance(interpolateHeading(-170, 170, 0.5))).toBeCloseTo(0, 6);
    expect(interpolateHeading(0, 90, 0.5)).toBeCloseTo(45, 6);
    expect(interpolateHeading(170, -170, 0.25)).toBeCloseTo(175, 6);
  });

  it("holds the endpoints outside the configured t window", () => {
    expect(interpolateHeadingRange(0, 90, 0.1, 0.25, 0.75)).toBe(0);
    expect(interpolateHeadingRange(0, 90, 0.9, 0.25, 0.75)).toBe(90);
    expect(interpolateHeadingRange(0, 90, 0.5, 0.25, 0.75)).toBeCloseTo(45, 6);
    expect(interpolateHeadingRange(0, 90, 0.375, 0.25, 0.75)).toBeCloseTo(22.5, 6);
  });

  it("degenerates to a step when the window is empty or inverted", () => {
    expect(interpolateHeadingRange(0, 90, 0.2, 0.5, 0.5)).toBe(0);
    expect(interpolateHeadingRange(0, 90, 0.8, 0.5, 0.5)).toBe(90);
    expect(interpolateHeadingRange(0, 90, 0.9, 0.8, 0.2)).toBe(90);
  });

  it("clamps normalised values", () => {
    expect(clamp01(-3)).toBe(0);
    expect(clamp01(7)).toBe(1);
    expect(clamp01(0.4)).toBe(0.4);
  });
});

describe("playback timeline", () => {
  it("is empty for an auton with no movement", () => {
    const timeline = timelineFor([start], []);
    expect(timeline.segments).toHaveLength(0);
    expect(timeline.totalTime).toBe(0);
  });

  it("spends real time driving a straight path", () => {
    const timeline = timelineFor(
      [start, straightPath],
      [{ id: "s1", kind: "path", pointId: "a" }]
    );

    expect(timeline.segments).toHaveLength(1);
    expect(timeline.segments[0].kind).toBe("path");
    expect(timeline.totalTime).toBeGreaterThan(0);
  });

  it("drives every cubic segment in a pathchain without stopping between segments", () => {
    const joinedPath: Point = {
      ...straightPath,
      controlPoints: [
        { id: "join-1", nx: 0.58, ny: 0.35 },
        { id: "join-2", nx: 0.68, ny: 0.62 },
      ],
    };
    const timeline = timelineFor(
      [start, joinedPath],
      [{ id: "s1", kind: "path", pointId: joinedPath.id }]
    );

    expect(timeline.segments).toHaveLength(1);
    const pathSegment = timeline.segments[0];
    expect(pathSegment.kind).toBe("path");
    if (pathSegment.kind !== "path") return;

    expect(pathSegment.samples).toHaveLength(193);
    expect(pathSegment.samples[64]).toMatchObject({ nx: 0.58, ny: 0.35 });
    expect(pathSegment.samples[128]).toMatchObject({ nx: 0.68, ny: 0.62 });
  });

  it("connects linear segment endpoints with straight lines", () => {
    const linearPath: Point = {
      ...straightPath,
      pathGeometry: "linear",
      controlPoints: [{ id: "saved-join", nx: 0.6, ny: 0.2 }],
    };
    const timeline = timelineFor(
      [start, linearPath],
      [{ id: "s1", kind: "path", pointId: linearPath.id }]
    );
    const pathSegment = timeline.segments[0];
    expect(pathSegment.kind).toBe("path");
    if (pathSegment.kind !== "path") return;

    expect(pathSegment.samples).toHaveLength(129);
    expect(pathSegment.samples[32]).toMatchObject({ nx: 0.55, ny: 0.35 });
    expect(pathSegment.samples[64]).toMatchObject({ nx: 0.6, ny: 0.2 });
  });

  it("uses full-path distance for heading at a compound-path join", () => {
    const path: Point = {
      ...straightPath,
      nx: 1,
      pathGeometry: "linear",
      controlPoints: [{ id: "short", nx: 0.6, ny: 0.5, pathGeometry: "linear" }],
      headingMode: "linear",
      startHeading: 0,
      endHeading: 100,
    };
    const timeline = timelineFor([start, path], [{ id: "s1", kind: "path", pointId: path.id }]);
    const segment = timeline.segments[0];

    expect(segment.kind).toBe("path");
    if (segment.kind !== "path") return;
    expect(segment.samples[64].heading).toBeCloseTo(20, 1);
  });

  it("uses geometric completion across an unequal line and spline for the heading window", () => {
    const path: Point = {
      ...straightPath,
      controlPoints: [{ id: "first", nx: 0.55, ny: 0.5, pathGeometry: "linear" }],
      pathGeometry: "spline",
      startControlOffsetNx: 0,
      startControlOffsetNy: 0,
      endControlOffsetNx: 0.2,
      endControlOffsetNy: 0,
      headingMode: "linear",
      startHeading: 10,
      endHeading: 90,
      linearStartT: 0.25,
      linearEndT: 0.75,
    };
    const [segment] = timelineFor([start, path], [{ id: "s1", kind: "path", pointId: path.id }]).segments;
    expect(segment.kind).toBe("path");
    if (segment.kind !== "path") return;

    expect(segment.samples[64].heading).toBe(10);
    const sample = segment.samples[96];
    const completion = (sample.nx - start.nx) / (path.nx - start.nx);
    expect(sample.heading).toBeCloseTo(interpolateHeadingRange(10, 90, completion, 0.25, 0.75), 6);
    expect(sample.heading).not.toBeCloseTo(interpolateHeadingRange(10, 90, sample.pathT, 0.25, 0.75), 1);
    expect(segment.samples.at(-1)?.heading).toBe(90);
  });

  it("does not add a pre-path rotation when the path starts at a different heading", () => {
    const timeline = timelineFor(
      [start, { ...straightPath, constantHeading: 90 }],
      [{ id: "s1", kind: "path", pointId: "a" }]
    );

    expect(timeline.segments.map((segment) => segment.kind)).toEqual(["path"]);
  });

  it("lets a large heading correction consume drivetrain power without creating a separate turn segment", () => {
    const timeline = timelineFor(
      [start, { ...straightPath, constantHeading: 180 }],
      [{ id: "s1", kind: "path", pointId: "a" }]
    );
    const early = getPlaybackPoseAtTime(timeline, 0.1, [start, straightPath]).pose;

    expect(early.nx).toBeGreaterThan(start.nx);
    expect(Math.abs(early.heading)).toBeGreaterThan(0);
    expect(Math.abs(early.heading)).toBeLessThan(180);
  });

  it("settles small heading errors quickly while driving", () => {
    const point = { ...straightPath, constantHeading: 3 };
    const timeline = timelineFor([start, point], [{ id: "s1", kind: "path", pointId: "a" }]);
    const pose = getPlaybackPoseAtTime(timeline, 0.2, [start, point]).pose;
    expect(pose.heading).toBeCloseTo(3, 5);
    expect(pose.nx).toBeGreaterThan(start.nx);
  });

  it("only lets timed run actions consume time", () => {
    const withStart = timelineFor(
      [start],
      [{ id: "s1", kind: "action", name: "LIFT", mode: "submit", timeout: 5 }]
    );
    expect(withStart.totalTime).toBe(0);

    const withRun = timelineFor(
      [start],
      [{ id: "s1", kind: "action", name: "LIFT", mode: "run", timeout: 5 }]
    );
    expect(withRun.totalTime).toBe(5);
    expect(withRun.segments[0].kind).toBe("wait");
  });

  it("lays segments end to end without gaps", () => {
    const timeline = timelineFor(
      [start, { ...straightPath, constantHeading: 45 }],
      [
        { id: "s1", kind: "action", name: "LIFT", mode: "run", timeout: 1 },
        { id: "s2", kind: "path", pointId: "a" },
      ]
    );

    let expectedStart = 0;
    for (const segment of timeline.segments) {
      expect(segment.startTime).toBeCloseTo(expectedStart, 6);
      expectedStart += segment.duration;
    }
    expect(timeline.totalTime).toBeCloseTo(expectedStart, 6);
  });

  it("skips path items whose point no longer exists", () => {
    const timeline = timelineFor([start], [{ id: "s1", kind: "path", pointId: "gone" }]);
    expect(timeline.segments).toHaveLength(0);
  });

  it("takes longer when the robot is slower", () => {
    const items: AutonSequenceItem[] = [{ id: "s1", kind: "path", pointId: "a" }];
    const fast = buildPlaybackTimeline([start, straightPath], items, ROBOT);
    const slow = buildPlaybackTimeline(
      [start, straightPath],
      items,
      { ...ROBOT, maxForwardVelocity: 15, maxStrafeVelocity: 15 }
    );

    expect(slow.totalTime).toBeGreaterThan(fast.totalTime);
  });

  it("reaches the configured forward speed when the path is long enough", () => {
    const longStart = { ...start, nx: 0 };
    const longForwardPath = { ...straightPath, nx: 1, constantHeading: 90 };
    const timeline = buildPlaybackTimeline(
      [longStart, longForwardPath],
      [{ id: "s1", kind: "path", pointId: "a" }],
      ROBOT
    );
    const path = timeline.segments[0];

    expect(path.kind).toBe("path");
    if (path.kind !== "path") return;
    expect(path.profile.cruiseVelocity).toBeGreaterThan(ROBOT.maxForwardVelocity * 0.98);
    expect(path.profile.cruiseVelocity).toBeLessThanOrEqual(ROBOT.maxForwardVelocity);
    expect(path.profile.cruiseTime).toBeGreaterThan(0);
  });

  it("shares wheel speed during turns and respects the maximum turn rate", () => {
    const path = buildPlaybackTimeline(
      [start, { ...straightPath, constantHeading: 120 }],
      [{ id: "s1", kind: "path", pointId: "a" }],
      { ...ROBOT, maxAngularVelocity: 90 }
    ).segments[0];
    if (path.kind !== "path") throw new Error("expected a path");
    const frames = path.simulationFrames;
    let peak = 0;
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1], b = frames[i];
      const turnRate = (b.heading - a.heading) / (b.time - a.time);
      peak = Math.max(peak, turnRate);
      const angle = a.heading * Math.PI / 180;
      const driveShare = b.velocity * (Math.abs(Math.sin(angle)) + Math.abs(Math.cos(angle))) / 60;
      expect(driveShare + Math.abs(turnRate) / 90).toBeLessThanOrEqual(1.00001);
    }
    expect(peak).toBeGreaterThan(40);
    expect(peak).toBeLessThanOrEqual(90.00001);
    expect(frames.at(-1)?.heading).toBeCloseTo(120);
  });

  it("uses angular braking and turn rate even for turns in place", () => {
    const turn = (angularDeceleration: number, maxAngularVelocity: number) => buildPlaybackTimeline(
      [start, { ...straightPath, nx: start.nx, constantHeading: 90 }],
      [{ id: "s1", kind: "path", pointId: "a" }],
      { ...ROBOT, angularDeceleration, maxAngularVelocity }
    );
    const fast = turn(720, 180);
    expect(fast.totalTime).toBeCloseTo(0.75, 1);
    expect(turn(90, 180).totalTime).toBeGreaterThan(fast.totalTime);
    expect(turn(720, 45).totalTime).toBeGreaterThanOrEqual(2);
  });

  it("decelerates visibly before reaching the endpoint", () => {
    const longStart = { ...start, nx: 0, heading: 90 };
    const longPath = { ...straightPath, nx: 1, constantHeading: 90 };
    const timeline = buildPlaybackTimeline(
      [longStart, longPath],
      [{ id: "s1", kind: "path", pointId: "a" }],
      ROBOT
    );
    const path = timeline.segments[0];

    expect(path.kind).toBe("path");
    if (path.kind !== "path") return;
    const frames = path.simulationFrames;
    const brakeStart = frames.findIndex(
      (frame, index) => index > 0 && frame.velocity < frames[index - 1].velocity - 1e-6
    );
    const endpoint = frames.findIndex((frame) => frame.distance >= path.profile.distance);

    expect(brakeStart).toBeGreaterThan(0);
    expect(endpoint - brakeStart).toBeGreaterThan(20);
    expect(frames.at(-1)!.velocity).toBeCloseTo(0);
  });

  it("applies the configured translational inertia", () => {
    const items: AutonSequenceItem[] = [{ id: "s1", kind: "path", pointId: "a" }];
    const highAcceleration = buildPlaybackTimeline(
      [start, straightPath],
      items,
      { ...ROBOT, translationalAcceleration: 120, angularAcceleration: 360 }
    );
    const lowAcceleration = buildPlaybackTimeline(
      [start, straightPath],
      items,
      { ...ROBOT, translationalAcceleration: 10, angularAcceleration: 360 }
    );

    expect(lowAcceleration.totalTime).toBeGreaterThan(highAcceleration.totalTime);
  });

  it("applies the configured angular inertia", () => {
    const point = { ...straightPath, constantHeading: 180 };
    const items: AutonSequenceItem[] = [{ id: "s1", kind: "path", pointId: "a" }];
    const slowTurn = buildPlaybackTimeline(
      [start, point],
      items,
      { ...ROBOT, translationalAcceleration: 60, angularAcceleration: 90 }
    );
    const fastTurn = buildPlaybackTimeline(
      [start, point],
      items,
      { ...ROBOT, translationalAcceleration: 60, angularAcceleration: 720 }
    );

    const slowHeading = Math.abs(getPlaybackPoseAtTime(slowTurn, 0.25, [start, point]).pose.heading);
    const fastHeading = Math.abs(getPlaybackPoseAtTime(fastTurn, 0.25, [start, point]).pose.heading);
    expect(slowHeading).toBeLessThan(fastHeading);
  });

  it("brakes at the requested constant heading", () => {
    const point = { ...straightPath, constantHeading: 90 };
    const timeline = buildPlaybackTimeline(
      [start, point],
      [{ id: "s1", kind: "path", pointId: "a" }],
      { ...ROBOT, translationalAcceleration: 60, angularAcceleration: 360 }
    );
    const path = timeline.segments[0];

    expect(path.kind).toBe("path");
    if (path.kind !== "path") return;

    const headings = path.simulationFrames.map((frame) => frame.heading);
    expect(Math.abs((headings.at(-1) ?? 0) - 90)).toBeLessThan(2);
    expect(Math.max(...headings)).toBeLessThan(92);
  });

  it("keeps turns on the short side of the wrap boundary", () => {
    const wrappedStart = { ...start, heading: 170 };
    const point = { ...straightPath, constantHeading: -170 };
    const timeline = buildPlaybackTimeline(
      [wrappedStart, point],
      [{ id: "s1", kind: "path", pointId: "a" }],
      ROBOT
    );
    const early = getPlaybackPoseAtTime(timeline, 0.1, [wrappedStart, point]).pose;

    expect(early.heading).toBeGreaterThan(170);
  });

  it("anticipates a changing path heading instead of waiting for the local target to move", () => {
    const point = {
      ...straightPath,
      headingMode: "linear" as const,
      startHeading: 0,
      endHeading: 90,
      linearStartT: 0,
      linearEndT: 1,
    };
    const timeline = buildPlaybackTimeline(
      [start, point],
      [{ id: "s1", kind: "path", pointId: "a" }],
      ROBOT
    );
    const path = timeline.segments[0];

    expect(path.kind).toBe("path");
    if (path.kind !== "path") return;
    expect(path.simulationFrames[5].heading).toBeGreaterThan(0);
  });

  it("takes longer when braking is weaker", () => {
    const items: AutonSequenceItem[] = [{ id: "s1", kind: "path", pointId: "a" }];
    const normal = buildPlaybackTimeline([start, straightPath], items, ROBOT);
    const weakBraking = buildPlaybackTimeline(
      [start, straightPath],
      items,
      { ...ROBOT, translationalDeceleration: 5 }
    );

    expect(weakBraking.totalTime).toBeGreaterThan(normal.totalTime);
  });
});

describe("playback pose sampling", () => {
  const points = [start, straightPath];
  const items: AutonSequenceItem[] = [{ id: "s1", kind: "path", pointId: "a" }];

  it("starts at the start pose and ends at the path end", () => {
    const timeline = timelineFor(points, items);

    const first = getPlaybackPoseAtTime(timeline, 0, points).pose;
    expect(first.nx).toBeCloseTo(start.nx, 4);
    expect(first.ny).toBeCloseTo(start.ny, 4);

    const last = getPlaybackPoseAtTime(timeline, timeline.totalTime, points).pose;
    expect(last.nx).toBeCloseTo(straightPath.nx, 3);
    expect(last.ny).toBeCloseTo(straightPath.ny, 3);
  });

  it("advances monotonically along the path", () => {
    const timeline = timelineFor(points, items);
    let previous = -Infinity;

    for (let step = 0; step <= 20; step += 1) {
      const { pose } = getPlaybackPoseAtTime(timeline, (timeline.totalTime * step) / 20, points);
      expect(pose.nx).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = pose.nx;
    }
  });

  it("falls back to the start pose when there is nothing to play", () => {
    const { pose } = getPlaybackPoseAtTime({ segments: [], totalTime: 0 }, 0, points);
    expect(pose.nx).toBe(start.nx);
    expect(pose.ny).toBe(start.ny);
  });
});

describe("autonomous period budget", () => {
  it("colors timed action segments orange", () => {
    const timeline = timelineFor([start], [{ id: "action", kind: "action", name: "SCORE", mode: "run", timeout: 2 }]);
    expect(createPlaybackTrackBackground(timeline)).toContain(`${PLAYBACK_ACTION_COLOR} 0.000%`);
    expect(createPlaybackTrackBackground(timeline)).toContain(`${PLAYBACK_ACTION_COLOR} 100.000%`);
  });

  it("places path actions at simulated travel times with preceding waits included", () => {
    const point: Point = { ...straightPath, actionTriggers: [
      { id: "first", mode: "submit", actionName: "INTAKE", t: 0 },
      { id: "middle", mode: "submit", actionName: "SCORE", t: 0.5 },
      { id: "last", mode: "remove", actionName: "INTAKE", t: 1 },
    ] };
    const timeline = timelineFor([start, point], [
      { id: "wait", kind: "action", name: "WAIT", mode: "run", timeout: 2 },
      { id: "path", kind: "path", pointId: point.id },
    ]);
    const markers = getPlaybackActionMarkers(timeline);
    expect(markers).toHaveLength(3);
    expect(markers[0].time).toBe(2);
    expect(markers[1].time).toBeGreaterThan(2);
    expect(markers[2].time).toBeGreaterThan(markers[1].time);
    expect(markers[2].time).toBeLessThanOrEqual(timeline.totalTime);
    const pose = getPlaybackPoseAtTime(timeline, markers[1].time, [start, point]).pose;
    expect(pose.nx).toBeCloseTo((start.nx + point.nx) / 2, 4);
    expect(markers[2].label).toContain("Remove INTAKE");
  });

  it("places the halfway action at half the full distance of an unequal compound path", () => {
    const point: Point = {
      ...straightPath,
      controlPoints: [{ id: "first", nx: 0.55, ny: 0.5, pathGeometry: "linear" }],
      pathGeometry: "spline",
      startControlOffsetNx: 0,
      startControlOffsetNy: 0,
      endControlOffsetNx: 0.2,
      endControlOffsetNy: 0,
      actionTriggers: [{ id: "middle", mode: "submit", actionName: "SCORE", t: 0.5 }],
    };
    const points = [start, point];
    const timeline = timelineFor(points, [{ id: "path", kind: "path", pointId: point.id }]);
    const [marker] = getPlaybackActionMarkers(timeline);

    expect(getPlaybackPoseAtTime(timeline, marker.time, points).pose.nx).toBeCloseTo(0.625, 4);
    expect(marker.label).toContain("50.0% of distance");
  });

  it("does not create markers for paths without triggers or wait segments", () => {
    expect(getPlaybackActionMarkers(timelineFor([start, straightPath], [{ id: "path", kind: "path", pointId: straightPath.id }]))).toEqual([]);
  });
  it("reports no overtime for an auton that fits", () => {
    expect(getAutonomousOvertime(AUTONOMOUS_PERIOD_SECONDS)).toBe(0);
    expect(getAutonomousOvertime(0)).toBe(0);
    expect(getAutonomousOvertime(Number.NaN)).toBe(0);
  });

  it("reports how far past the period an auton runs", () => {
    expect(getAutonomousOvertime(AUTONOMOUS_PERIOD_SECONDS + 4.5)).toBeCloseTo(4.5, 6);
  });

  it("leaves the deadline overlay out of the segment colors", () => {
    const withinBudget = createPlaybackTrackBackground({
      segments: [],
      totalTime: AUTONOMOUS_PERIOD_SECONDS,
    });
    const overBudget = createPlaybackTrackBackground({
      segments: [],
      totalTime: AUTONOMOUS_PERIOD_SECONDS * 2,
    });

    expect(withinBudget).not.toContain("calc(");
    expect(overBudget).not.toContain("calc(");
    expect(overBudget).not.toContain("#ffffff");
    expect(overBudget).not.toContain("#111827");
  });
});

describe("per-path durations", () => {
  it("includes concurrent heading correction and endpoint settling time", () => {
    const items: AutonSequenceItem[] = [{ id: "s1", kind: "path", pointId: "a" }];
    // The turn must outlast the drive for this to exercise settling time.
    const slowTurn = { ...ROBOT, maxAngularVelocity: 45 };
    const straight = buildPlaybackTimeline([start, straightPath], items, slowTurn);
    const turned = buildPlaybackTimeline([start, { ...straightPath, constantHeading: 90 }], items, slowTurn);

    expect(getPathDurationsByPointId(straight).get("a")).toBeCloseTo(straight.totalTime, 6);
    expect(getPathDurationsByPointId(turned).get("a")).toBeCloseTo(turned.totalTime, 6);
    expect(getPathDurationsByPointId(turned).get("a")!).toBeGreaterThan(
      getPathDurationsByPointId(straight).get("a")!
    );
  });

  it("leaves waits out, so the durations only cover driving", () => {
    const timeline = timelineFor(
      [start, straightPath],
      [
        { id: "s1", kind: "path", pointId: "a" },
        { id: "s2", kind: "action", name: "SCORE", mode: "run", timeout: 5 },
      ]
    );
    const durations = getPathDurationsByPointId(timeline);

    expect(durations.size).toBe(1);
    expect(durations.get("a")).toBeCloseTo(timeline.totalTime - 5, 6);
  });
});

describe("robot footprint against the field walls", () => {
  const square = { width: 16, length: 16 };

  it("fits at the centre of the field", () => {
    expect(isRobotInsideField({ nx: 0.5, ny: 0.5, heading: 0 }, square.width, square.length)).toBe(true);
  });

  it("catches a centre parked on the wall", () => {
    // The point itself is legal; half the robot is inside the wall.
    expect(isRobotInsideField({ nx: 1, ny: 0.5, heading: 0 }, square.width, square.length)).toBe(false);
    expect(isRobotInsideField({ nx: 0.5, ny: 0, heading: 0 }, square.width, square.length)).toBe(false);
  });

  it("allows a robot backed exactly up to the wall", () => {
    const halfRobot = square.width / 2;
    expect(isRobotInsideField({ nx: 1 - halfRobot / FIELD_SIZE_INCHES, ny: 0.5, heading: 0 }, square.width, square.length)).toBe(true);
  });

  it("accounts for the diagonal a turned robot sweeps", () => {
    const nearWall = { nx: 62 / FIELD_SIZE_INCHES + 0.5, ny: 0.5, heading: 45 };
    expect(isRobotInsideField(nearWall, square.width, square.length)).toBe(false);
    expect(isRobotInsideField({ ...nearWall, heading: 0 }, square.width, square.length)).toBe(true);
  });

  it("checks the centre alone when a dimension never parsed", () => {
    expect(isRobotInsideField({ nx: 0.5, ny: 0.5, heading: 0 }, Number.NaN, Number.NaN)).toBe(true);
    expect(isRobotInsideField({ nx: 1, ny: 0.5, heading: 0 }, Number.NaN, Number.NaN)).toBe(true);
  });

  it("uses length along the heading and width across it", () => {
    const longRobot = { width: 12, length: 30 };
    const pose = { nx: 60 / FIELD_SIZE_INCHES + 0.5, ny: 0.5, heading: 0 };

    // Facing up the field, only the 12in width points at the side wall.
    expect(isRobotInsideField(pose, longRobot.width, longRobot.length)).toBe(true);
    // Facing the wall, the 30in length does.
    expect(isRobotInsideField({ ...pose, heading: 90 }, longRobot.width, longRobot.length)).toBe(false);
  });
});

describe("paths that leave the field", () => {
  const items: AutonSequenceItem[] = [{ id: "s1", kind: "path", pointId: "a" }];

  it("stays quiet for a path that keeps the robot inside", () => {
    const timeline = timelineFor([start, straightPath], items);
    expect(getOutOfBoundsPointIds(timeline, 16, 16).size).toBe(0);
  });

  it("names the path that drives the robot into a wall", () => {
    const timeline = timelineFor([start, { ...straightPath, nx: 1 }], items);
    expect([...getOutOfBoundsPointIds(timeline, 16, 16)]).toEqual(["a"]);
  });

  it("flags a start pose that begins inside a wall", () => {
    const timeline = timelineFor([start, straightPath], items);
    const buried = { ...start, nx: 1 };

    expect(getOutOfBoundsPointIds(timeline, 16, 16, start).has(start.id)).toBe(false);
    expect(getOutOfBoundsPointIds(timeline, 16, 16, buried).has(start.id)).toBe(true);
  });

  it("catches a corner swept out by turning in place", () => {
    // Backed up to the wall facing it, the robot fits; turned 45 degrees it does not.
    const againstWall = { ...straightPath, nx: 62 / FIELD_SIZE_INCHES + 0.5, constantHeading: 45 };
    const timeline = timelineFor([start, againstWall], items);
    expect(getOutOfBoundsPointIds(timeline, 16, 16).has("a")).toBe(true);
  });
});
