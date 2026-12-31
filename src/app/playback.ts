import { FIELD_SIZE_INCHES, INITIAL_POINT_COLOR } from "./plannerConstants";
import type { AutonSequenceItem, Point, SimulationParameters } from "./plannerTypes";
import { DEFAULT_SIMULATION_PARAMETERS } from "./plannerStorage";
import { velocityConstraint } from "./velocityConstraint";
import {
  getPathSegments,
  normalizeHeading,
  samplePathSegmentsWithParameters,
  type ParameterizedPathSample,
} from "./plannerUtils";

export type PlaybackPose = {
  nx: number;
  ny: number;
  heading: number;
  color?: string;
};

export type MotionProfile = {
  distance: number;
  acceleration: number;
  cruiseVelocity: number;
  brakeAcceleration: number;
  accelerationTime: number;
  cruiseTime: number;
  brakeTime: number;
  accelerationDistance: number;
  cruiseDistance: number;
};

export type PlaybackSegment =
  | {
      kind: "path";
      startTime: number;
      duration: number;
      point: Point;
      samples: Array<PlaybackPose & { pathT: number }>;
      cumulativeDistances: number[];
      profile: MotionProfile;
      simulationFrames: Array<{ time: number; distance: number; heading: number; velocity: number }>;
    }
  | {
      kind: "wait";
      startTime: number;
      duration: number;
      pose: PlaybackPose;
    }
  | {
      kind: "rotate";
      startTime: number;
      duration: number;
      pose: PlaybackPose;
      point: Point;
      startHeading: number;
      endHeading: number;
    };

export type PlaybackTimeline = {
  segments: PlaybackSegment[];
  totalTime: number;
  actions?: PlaybackAction[];
};

type PlaybackAction = {
  time: number;
  name: string;
  mode: "submit" | "remove" | "run";
  duration?: number;
  marker?: PlaybackActionMarker;
};

export function getPlaybackActions(timeline: PlaybackTimeline, time: number) {
  const active = new Map<string, number>();
  for (const action of timeline.actions ?? []) {
    if (action.time > time) break;
    if (action.mode === "remove") active.delete(action.name);
    else if (action.mode === "submit") active.set(action.name, Infinity);
    // Untimed runs have no simulated duration. Show a cue without delaying playback.
    else active.set(action.name, action.time + (action.duration || 0.5));
  }
  return [...active].filter(([, end]) => time < end).map(([name]) => name);
}

export const PLAYBACK_ACTION_COLOR = "#f97316";
export type PlaybackActionMarker = { id: string; time: number; label: string };

export const getPlaybackActionMarkers = (timeline: PlaybackTimeline): PlaybackActionMarker[] =>
  (timeline.actions ?? []).flatMap(action => action.marker ? [action.marker] : []);

function pathActions(segment: Extract<PlaybackSegment, { kind: "path" }>, segmentIndex: number): PlaybackAction[] {
  return (segment.point.actionTriggers ?? []).flatMap((trigger) => {
    if (!Number.isFinite(trigger.t)) return [];
    const fraction = clamp01(trigger.t);
    const distance = fraction * segment.profile.distance;
    const frameIndex = findFirstIndexAtOrAfter(segment.simulationFrames.length, (i) => segment.simulationFrames[i].distance, distance);
    if (frameIndex < 0) return [];
    const frameEnd = segment.simulationFrames[frameIndex];
    const frameStart = segment.simulationFrames[Math.max(0, frameIndex - 1)];
    const frameProgress = frameEnd.distance > frameStart.distance ? clamp01((distance - frameStart.distance) / (frameEnd.distance - frameStart.distance)) : 0;
    const triggerTime = interpolateNumber(frameStart.time, frameEnd.time, frameProgress);
    if (triggerTime > segment.duration) return [];
    const time = segment.startTime + triggerTime;
    const marker = {
      id: `${segmentIndex}-${trigger.id}`,
      time,
      label: `${trigger.mode === "remove" ? "Remove" : "Submit"} ${trigger.actionName} (${segment.point.name ?? "Path"}, ${(fraction * 100).toFixed(1)}% of distance)`,
    };
    return [{ time, name: trigger.actionName, mode: trigger.mode, marker }];
  }).sort((a, b) => a.time - b.time);
}

export const interpolateNumber = (start: number, end: number, t: number) => start + (end - start) * t;

export const interpolateHeading = (start: number, end: number, t: number) => {
  const delta = normalizeHeading(end - start);
  return normalizeHeading(start + delta * t);
};

export const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

const findFirstIndexAtOrAfter = (
  length: number,
  valueAt: (index: number) => number,
  target: number
) => {
  if (length === 0 || valueAt(length - 1) < target) return -1;
  let low = 0;
  let high = length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (valueAt(middle) < target) low = middle + 1;
    else high = middle;
  }
  return low;
};

export const interpolateHeadingRange = (start: number, end: number, t: number, startT = 0, endT = 1) => {
  const clampedStartT = clamp01(startT);
  const clampedEndT = clamp01(endT);
  if (clampedEndT <= clampedStartT) return t < clampedStartT ? normalizeHeading(start) : normalizeHeading(end);
  if (t <= clampedStartT) return normalizeHeading(start);
  if (t >= clampedEndT) return normalizeHeading(end);
  const localT = (t - clampedStartT) / (clampedEndT - clampedStartT);
  return interpolateHeading(start, end, localT);
};

const measureFieldDistance = (a: { nx: number; ny: number }, b: { nx: number; ny: number }) => {
  const ax = (a.nx - 0.5) * FIELD_SIZE_INCHES;
  const ay = (0.5 - a.ny) * FIELD_SIZE_INCHES;
  const bx = (b.nx - 0.5) * FIELD_SIZE_INCHES;
  const by = (0.5 - b.ny) * FIELD_SIZE_INCHES;
  return Math.hypot(bx - ax, by - ay);
};

const getDirectionalComponents = (
  dx: number,
  dy: number,
  heading: number
) => {
  const distance = Math.hypot(dx, dy);
  if (distance <= 0.001) return { forward: 1, strafe: 0 };

  const unitX = dx / distance;
  const unitY = dy / distance;
  const headingRadians = (heading * Math.PI) / 180;
  const forwardX = Math.sin(headingRadians);
  const forwardY = Math.cos(headingRadians);
  const lateralX = Math.cos(headingRadians);
  const lateralY = -Math.sin(headingRadians);
  return {
    forward: Math.abs(unitX * forwardX + unitY * forwardY),
    strafe: Math.abs(unitX * lateralX + unitY * lateralY),
  };
};

const getDirectionalVelocityLimit = (
  dx: number,
  dy: number,
  heading: number,
  forwardLimit: number,
  strafeLimit: number
) => {
  const components = getDirectionalComponents(dx, dy, heading);
  return 1 / (components.forward / forwardLimit + components.strafe / strafeLimit);
};

type MotionSample = PlaybackPose & ParameterizedPathSample;

const getSampleContextAtDistance = (
  samples: MotionSample[],
  cumulativeDistances: number[],
  distance: number
) => {
  const foundEndIndex = findFirstIndexAtOrAfter(
    cumulativeDistances.length,
    (index) => cumulativeDistances[index],
    distance
  );
  const endIndex = foundEndIndex < 0 ? cumulativeDistances.length - 1 : Math.max(1, foundEndIndex);
  const startIndex = Math.max(0, endIndex - 1);
  const startDistance = cumulativeDistances[startIndex] ?? 0;
  const endDistance = cumulativeDistances[endIndex] ?? startDistance;
  const t = endDistance > startDistance ? clamp01((distance - startDistance) / (endDistance - startDistance)) : 0;
  const start = samples[startIndex] ?? samples[0];
  const end = samples[endIndex] ?? start;
  return {
    startIndex, endIndex,
    heading: interpolateHeading(start?.heading ?? 0, end?.heading ?? 0, t),
    tangentX: interpolateNumber(start?.tangentX ?? 0, end?.tangentX ?? 0, t),
    tangentY: interpolateNumber(start?.tangentY ?? 0, end?.tangentY ?? 0, t),
  };
};

const getDirectionAtSample = (sample: Pick<MotionSample, "tangentX" | "tangentY">) => {
  const magnitude = Math.hypot(sample.tangentX, sample.tangentY);
  if (magnitude <= 1e-9) return { dx: 0, dy: 1 };
  return { dx: sample.tangentX / magnitude, dy: -sample.tangentY / magnitude };
};

const createProfileSummary = (
  frames: Array<{ time: number; distance: number; velocity: number }>,
  distance: number,
  acceleration: number,
  brakeAcceleration: number
): MotionProfile => {
  const peakVelocity = frames.reduce((peak, frame) => Math.max(peak, frame.velocity), 0);
  const cruiseThreshold = peakVelocity * 0.995;
  const firstCruise = frames.findIndex((frame) => peakVelocity > 0 && frame.velocity >= cruiseThreshold);
  let lastCruise = -1;
  frames.forEach((frame, index) => {
    if (peakVelocity > 0 && frame.velocity >= cruiseThreshold) lastCruise = index;
  });
  const accelerationTime = firstCruise >= 0 ? frames[firstCruise].time : 0;
  const cruiseTime = firstCruise >= 0 && lastCruise >= firstCruise
    ? frames[lastCruise].time - frames[firstCruise].time
    : 0;
  const accelerationDistance = firstCruise >= 0 ? frames[firstCruise].distance : 0;
  const cruiseDistance = firstCruise >= 0 && lastCruise >= firstCruise
    ? frames[lastCruise].distance - accelerationDistance
    : 0;
  const finalTime = frames.at(-1)?.time ?? 0;

  return {
    distance,
    acceleration,
    cruiseVelocity: peakVelocity,
    brakeAcceleration,
    accelerationTime,
    cruiseTime,
    brakeTime: Math.max(0, finalTime - accelerationTime - cruiseTime),
    accelerationDistance,
    cruiseDistance,
  };
};

const STEP = 0.01;

// The next speed must leave enough room to brake to zero. Sum the distances
// of n fixed steps at v, v - a*dt, ... so the last step lands on the target.
const stoppingSpeed = (distance: number, braking: number) => {
  if (distance <= 0) return 0;
  const steps = Math.max(1, Math.ceil((Math.sqrt(1 + 8 * distance / (braking * STEP ** 2)) - 1) / 2));
  return distance / (steps * STEP) + braking * STEP * (steps - 1) / 2;
};

const approachSpeed = (current: number, target: number, acceleration: number, braking: number) => {
  if (current * target < 0) target = 0;
  const rate = Math.abs(target) > Math.abs(current) ? acceleration : braking;
  return current + Math.max(-rate * STEP, Math.min(rate * STEP, target - current));
};

// A tangent follower has to turn through dHeading while traveling ds.
// Reserve wheel speed for that turn and brake ahead of tighter bends or caps.
function pathSpeedLimits(samples: MotionSample[], distances: number[], limits: SimulationParameters,
  tangent: boolean, caps: (number | undefined)[]) {
  const speeds = samples.map(() => Infinity);
  // Estimate changes in curvature over inches, not sample intervals. A tiny
  // interval at a spline join otherwise acts like a near-zero speed limit.
  const length = distances.at(-1) ?? 0;
  const span = Math.min(8, length / 2);
  const headingAt = (distance: number) => getSampleContextAtDistance(samples, distances, distance).heading;
  for (let i = 1; i < samples.length; i++) {
    const ds = distances[i] - distances[i - 1];
    const cap = caps[samples[i].segmentIndex] ?? Infinity;
    let speed = cap;
    if (tangent && ds > 1e-9) {
      const rate = normalizeHeading(samples[i].heading - samples[i - 1].heading) / ds;
      const turn = Math.abs(rate);
      const center = Math.max(span, Math.min(distances[i], length - span));
      const heading = center === distances[i] ? samples[i].heading : headingAt(center);
      const incoming = normalizeHeading(heading - headingAt(center - span));
      const outgoing = normalizeHeading(headingAt(center + span) - heading);
      const change = Math.abs(outgoing - incoming) / (span * span);
      speed = Math.min(speed, 1 / (1 / limits.maxForwardVelocity + turn / limits.maxAngularVelocity));
      // Angular acceleration includes both a change in speed and a change in curvature.
      if (change > 1e-9) {
        speed = Math.min(speed, Math.sqrt(Math.min(limits.angularAcceleration, limits.angularDeceleration) / change));
      }
    }
    speeds[i - 1] = Math.min(speeds[i - 1], speed);
    speeds[i] = speed;
  }
  for (let i = speeds.length - 2; i >= 0; i--) {
    const ds = distances[i + 1] - distances[i];
    speeds[i] = Math.min(speeds[i], Math.sqrt(speeds[i + 1] ** 2 + 2 * limits.translationalDeceleration * ds));
  }
  return speeds;
}

const simulatePath = (
  samples: MotionSample[],
  cumulativeDistances: number[],
  initialHeading: number,
  limits: SimulationParameters,
  caps: (number | undefined)[],
  tangent: boolean
) => {
  const speedLimits = pathSpeedLimits(samples, cumulativeDistances, limits, tangent, caps);
  const totalDistance = cumulativeDistances.at(-1) ?? 0;
  const finalHeading = samples.at(-1)?.heading ?? initialHeading;
  let distance = 0;
  let velocity = 0;
  let heading = normalizeHeading(initialHeading);
  let angularVelocity = 0;
  const frames = [{ time: 0, distance, heading, velocity }];

  for (let tick = 1; tick <= 120 / STEP; tick++) {
    const sample = getSampleContextAtDistance(samples, cumulativeDistances, distance);
    const { dx, dy } = getDirectionAtSample(sample);
    const driveLimit = getDirectionalVelocityLimit(
      dx, dy, heading, limits.maxForwardVelocity, limits.maxStrafeVelocity
    );
    const remaining = totalDistance - distance;
    // Check the whole next tick, including any segment boundary we may cross.
    const nextDistance = distance + (velocity + limits.translationalAcceleration * STEP) * STEP;
    let speedLimit = speedLimits[sample.startIndex];
    for (let i = sample.endIndex; i < speedLimits.length; i++) {
      const ds = cumulativeDistances[i] - cumulativeDistances[i - 1];
      const t = ds > 0 ? clamp01((nextDistance - cumulativeDistances[i - 1]) / ds) : 1;
      if (speedLimits[i] < speedLimit) {
        speedLimit = Math.sqrt(interpolateNumber(speedLimit ** 2, speedLimits[i] ** 2, t));
      }
      if (t < 1) break;
    }
    const driveDemand = Math.min(1, speedLimit / driveLimit, stoppingSpeed(remaining, limits.translationalDeceleration) / driveLimit);

    // Track the upcoming tangent as a moving target, not a heading to stop at.
    // Lead acceleration slightly so steering starts before entering a bend.
    const preview = 0.09;
    const accelerating = Math.max(0, driveLimit * driveDemand - velocity);
    const previewSpeed = velocity + Math.min(accelerating, 0.75 * preview * limits.translationalAcceleration);
    const lookAhead = tangent
      ? previewSpeed * preview
      : velocity * (STEP + Math.abs(angularVelocity) / (2 * limits.angularDeceleration));
    const target = lookAhead >= remaining
      ? finalHeading
      : getSampleContextAtDistance(samples, cumulativeDistances, distance + lookAhead).heading;
    const error = normalizeHeading(target - heading);
    const tracking = tangent && remaining > 0 && Math.abs(error) < 45;
    const turnSpeed = tracking ? Math.abs(error) / preview : stoppingSpeed(Math.abs(error), limits.angularDeceleration);
    const turnDemand = Math.min(1, turnSpeed / limits.maxAngularVelocity);

    // Share wheel speed between translation and rotation. Reserve room for
    // existing motion that cannot brake away in a single step.
    const demand = Math.max(1, driveDemand + turnDemand);
    const minTurn = Math.max(0, Math.abs(angularVelocity) - limits.angularDeceleration * STEP);
    const driveShare = Math.min(driveDemand / demand, 1 - minTurn / limits.maxAngularVelocity);
    velocity = Math.min(speedLimit, approachSpeed(velocity, driveLimit * driveShare, limits.translationalAcceleration, limits.translationalDeceleration));
    const turnShare = Math.min(tracking ? turnDemand : turnDemand / demand, Math.max(0, 1 - velocity / driveLimit));
    angularVelocity = approachSpeed(
      angularVelocity, Math.sign(error) * turnShare * limits.maxAngularVelocity,
      limits.angularAcceleration, limits.angularDeceleration
    );

    distance = Math.min(totalDistance, distance + velocity * STEP);
    heading = normalizeHeading(heading + angularVelocity * STEP);
    if (totalDistance - distance < 1e-8) distance = totalDistance;
    frames.push({ time: tick * STEP, distance, heading, velocity });
    if (distance === totalDistance && velocity < 1e-8 &&
        Math.abs(normalizeHeading(finalHeading - heading)) < 1e-6 && Math.abs(angularVelocity) < 1e-6) break;
  }

  return {
    frames,
    profile: createProfileSummary(frames, totalDistance, limits.translationalAcceleration, limits.translationalDeceleration),
  };
};

export const buildPlaybackTimeline = (
  points: Point[],
  orderedSequenceItems: AutonSequenceItem[],
  simulationParameters: SimulationParameters = DEFAULT_SIMULATION_PARAMETERS
): PlaybackTimeline => {
  const segments: PlaybackSegment[] = [];
  const actions: PlaybackAction[] = [];
  let elapsedTime = 0;
  let currentPose: PlaybackPose = {
    nx: points[0]?.nx ?? 0.5,
    ny: points[0]?.ny ?? 0.5,
    heading: points[0]?.heading ?? 0,
    color: points[0]?.color ?? INITIAL_POINT_COLOR,
  };

  orderedSequenceItems.forEach((item) => {
    if (item.kind === "action") {
      if (item.mode !== "wait") {
        actions.push({ time: elapsedTime, name: item.name, mode: item.mode, duration: item.timeout });
      }
      if ((item.mode === "run" || item.mode === "wait") && item.timeout > 0) {
        segments.push({
          kind: "wait",
          startTime: elapsedTime,
          duration: item.timeout,
          pose: currentPose,
        });
        elapsedTime += item.timeout;
      }
      return;
    }

    const pointIndex = points.findIndex((point) => point.id === item.pointId);
    const point = points[pointIndex];
    const previousPoint = points[pointIndex - 1];
    if (!point || !previousPoint) return;

    const pathStart = { ...previousPoint, nx: currentPose.nx, ny: currentPose.ny };
    const geometry = getPathSegments(point);
    const pathCap = velocityConstraint(point.pathModifiers);
    const caps = geometry.map(segment => velocityConstraint(segment.segmentModifiers) ?? pathCap);
    const positionSamples = samplePathSegmentsWithParameters(pathStart, geometry, 64)
      .map((sample) => ({ ...sample, nx: sample.x, ny: sample.y }));
    const cumulativeDistances = [0];
    positionSamples.slice(1).forEach((sample, index) => {
      cumulativeDistances.push(
        cumulativeDistances[index] + measureFieldDistance(positionSamples[index], sample)
      );
    });
    const distance = cumulativeDistances.at(-1) ?? 0;
    const headingMode = point.headingMode ?? "constant";
    const samples: MotionSample[] = positionSamples.map((sample, index) => {
      let heading = point.constantHeading ?? 0;
      if (headingMode === "linear") {
        heading = interpolateHeadingRange(
          point.startHeading ?? 0,
          point.endHeading ?? 0,
          distance > 0 ? cumulativeDistances[index] / distance : sample.pathT,
          point.linearStartT ?? 0,
          point.linearEndT ?? 1
        );
      } else if (headingMode === "tangential") {
        const dx = sample.tangentX * FIELD_SIZE_INCHES;
        const dy = -sample.tangentY * FIELD_SIZE_INCHES;
        heading = normalizeHeading((Math.atan2(dx, dy) * 180) / Math.PI);
        if (point.tangentReversed) heading = normalizeHeading(heading + 180);
      }

      return { ...sample, heading };
    });

    const finalHeading = samples.at(-1)?.heading ?? currentPose.heading;
    if (distance > 0.001 || Math.abs(normalizeHeading(finalHeading - currentPose.heading)) > 1e-6) {
      const simulation = simulatePath(
        samples,
        cumulativeDistances,
        currentPose.heading,
        simulationParameters,
        caps,
        headingMode === "tangential"
      );
      const profile = simulation.profile;
      const simulationFrames = simulation.frames;
      const fullDuration = Math.max(simulationFrames.at(-1)?.time ?? 0, 0.001);
      const duration = item.timeout && item.timeout > 0 ? Math.min(item.timeout, fullDuration) : fullDuration;

      const segment: PlaybackSegment = {
        kind: "path",
        startTime: elapsedTime,
        duration,
        point,
        samples,
        cumulativeDistances,
        profile,
        simulationFrames,
      };
      actions.push(...pathActions(segment, segments.length));
      segments.push(segment);
      elapsedTime += duration;
      if (duration < fullDuration) {
        currentPose = pathPoseAtTime(segment, duration, currentPose);
        return;
      }
      const finalSimulatedHeading = simulationFrames[simulationFrames.length - 1]?.heading;
      currentPose = {
        ...(samples[samples.length - 1] ?? currentPose),
        heading: finalSimulatedHeading ?? samples[samples.length - 1]?.heading ?? currentPose.heading,
        color: point.color,
      };
    }
  });

  return { segments, totalTime: elapsedTime, actions };
};

export const getPlaybackPoseAtTime = (
  timeline: PlaybackTimeline,
  clampedPlaybackTime: number,
  points: Point[]
) => {
  const initialPose: PlaybackPose = {
    nx: points[0]?.nx ?? 0.5,
    ny: points[0]?.ny ?? 0.5,
    heading: points[0]?.heading ?? 0,
    color: points[0]?.color ?? INITIAL_POINT_COLOR,
  };
  const activeSegment =
    timeline.segments.find(
      (segment) => clampedPlaybackTime >= segment.startTime && clampedPlaybackTime <= segment.startTime + segment.duration
    ) ?? timeline.segments[timeline.segments.length - 1];
  if (!activeSegment) return { pose: initialPose, activeSegment: undefined };
  if (activeSegment.kind === "wait") return { pose: activeSegment.pose, activeSegment };
  if (activeSegment.kind === "rotate") {
    const t = Math.max(0, Math.min(1, (clampedPlaybackTime - activeSegment.startTime) / activeSegment.duration));
    return {
      pose: {
        ...activeSegment.pose,
        heading: interpolateHeading(activeSegment.startHeading, activeSegment.endHeading, t),
      },
      activeSegment,
    };
  }

  const segmentTime = clampedPlaybackTime - activeSegment.startTime;
  return { pose: pathPoseAtTime(activeSegment, segmentTime, initialPose), activeSegment };
};

function pathPoseAtTime(activeSegment: Extract<PlaybackSegment, { kind: "path" }>, segmentTime: number, initialPose: PlaybackPose): PlaybackPose {
  const foundFrameEndIndex = findFirstIndexAtOrAfter(
    activeSegment.simulationFrames.length,
    (index) => activeSegment.simulationFrames[index].time,
    segmentTime
  );
  const safeFrameEndIndex = foundFrameEndIndex < 0
    ? activeSegment.simulationFrames.length - 1
    : Math.max(1, foundFrameEndIndex);
  const frameStart = activeSegment.simulationFrames[Math.max(0, safeFrameEndIndex - 1)];
  const frameEnd = activeSegment.simulationFrames[safeFrameEndIndex] ?? frameStart;
  const frameT = frameEnd.time > frameStart.time
    ? clamp01((segmentTime - frameStart.time) / (frameEnd.time - frameStart.time))
    : 0;
  const pathDistance = interpolateNumber(frameStart.distance, frameEnd.distance, frameT);
  const startIndex = Math.max(
    0,
    activeSegment.cumulativeDistances.findIndex((distance) => distance >= pathDistance) - 1
  );
  const endIndex = Math.min(activeSegment.samples.length - 1, startIndex + 1);
  const startDistance = activeSegment.cumulativeDistances[startIndex] ?? 0;
  const endDistance = activeSegment.cumulativeDistances[endIndex] ?? startDistance;
  const localT =
    endDistance > startDistance ? Math.max(0, Math.min(1, (pathDistance - startDistance) / (endDistance - startDistance))) : 0;
  const startSample = activeSegment.samples[startIndex] ?? initialPose;
  const endSample = activeSegment.samples[endIndex] ?? startSample;
  const heading = interpolateHeading(frameStart.heading, frameEnd.heading, frameT);

  return {
    nx: interpolateNumber(startSample.nx, endSample.nx, localT),
    ny: interpolateNumber(startSample.ny, endSample.ny, localT),
    heading,
    color: activeSegment.point.color,
  };
}

/**
 * Whether the robot's whole footprint fits inside the field walls at a pose.
 * Path points are clamped by their centre, so a point placed against a wall
 * still leaves half the robot buried in it.
 */
export const isRobotInsideField = (
  pose: { nx: number; ny: number; heading: number },
  robotWidth: number,
  robotLength: number
) => {
  const centerX = (clamp01(pose.nx) - 0.5) * FIELD_SIZE_INCHES;
  const centerY = (0.5 - clamp01(pose.ny)) * FIELD_SIZE_INCHES;
  const headingRadians = (pose.heading * Math.PI) / 180;
  // A dimension that never parsed is no reason to call every pose illegal, so
  // fall back to checking the centre alone.
  const safeDimension = (value: number) => (Number.isFinite(value) ? Math.abs(value) : 0);
  const halfWidth = safeDimension(robotWidth) / 2;
  const halfLength = safeDimension(robotLength) / 2;
  // Heading 0 faces +y, so forward is (sin, cos) and lateral is a quarter turn from it.
  const forwardX = Math.sin(headingRadians);
  const forwardY = Math.cos(headingRadians);
  const halfBound = FIELD_SIZE_INCHES / 2;
  // A rectangle only leaves an axis-aligned box through a corner.
  const reachX = Math.abs(halfLength * forwardX) + Math.abs(halfWidth * forwardY);
  const reachY = Math.abs(halfLength * forwardY) + Math.abs(halfWidth * forwardX);

  return (
    Math.abs(centerX) + reachX <= halfBound + 0.01 && Math.abs(centerY) + reachY <= halfBound + 0.01
  );
};

/** How long an FTC match's autonomous period lasts. */
export const AUTONOMOUS_PERIOD_SECONDS = 30;

export const getAutonomousOvertime = (totalTime: number) =>
  Math.max(0, (Number.isFinite(totalTime) ? totalTime : 0) - AUTONOMOUS_PERIOD_SECONDS);

/**
 * Seconds each path costs the auton. Pedro changes heading while following the
 * curve, so heading interpolation does not create a separate rotation segment.
 */
export const getPathDurationsByPointId = (timeline: PlaybackTimeline) => {
  const durations = new Map<string, number>();

  timeline.segments.forEach((segment) => {
    if (segment.kind === "wait") return;
    durations.set(segment.point.id, (durations.get(segment.point.id) ?? 0) + segment.duration);
  });

  return durations;
};

const ROTATE_BOUNDS_SAMPLE_COUNT = 16;

/**
 * Paths on which the robot clips a field wall somewhere along the way. The
 * canvas only shows the violation at the scrubbed instant, so this is what
 * lets the editor point at the path that needs moving.
 */
export const getOutOfBoundsPointIds = (
  timeline: PlaybackTimeline,
  robotWidth: number,
  robotLength: number,
  startPoint?: Point
) => {
  const pointIds = new Set<string>();
  const fits = (pose: { nx: number; ny: number; heading: number }) =>
    isRobotInsideField(pose, robotWidth, robotLength);

  // The start pose has no segment of its own, and an auton that begins with the
  // robot inside a wall never gets to run at all.
  if (startPoint && !fits({ ...startPoint, heading: startPoint.heading ?? 0 })) {
    pointIds.add(startPoint.id);
  }

  timeline.segments.forEach((segment) => {
    if (segment.kind === "wait") return;

    if (segment.kind === "path") {
      if (!segment.samples.every(fits)) pointIds.add(segment.point.id);
      return;
    }

    // Turning in place sweeps the corners out, so the endpoints alone miss it.
    const sweptHeadings = Array.from({ length: ROTATE_BOUNDS_SAMPLE_COUNT + 1 }, (_, index) =>
      interpolateHeading(segment.startHeading, segment.endHeading, index / ROTATE_BOUNDS_SAMPLE_COUNT)
    );
    if (!sweptHeadings.every((heading) => fits({ ...segment.pose, heading }))) {
      pointIds.add(segment.point.id);
    }
  });

  return pointIds;
};

export const createPlaybackTrackBackground = (timeline: PlaybackTimeline) => {
  if (timeline.totalTime <= 0) return "rgba(148, 163, 184, 0.35)";

  const stops: string[] = [];
  timeline.segments.forEach((segment) => {
    const startPercent = (segment.startTime / timeline.totalTime) * 100;
    const endPercent = ((segment.startTime + segment.duration) / timeline.totalTime) * 100;
    const segmentColor =
      segment.kind === "path"
        ? segment.point.color
        : segment.kind === "rotate"
          ? segment.point.color
          : PLAYBACK_ACTION_COLOR;
    stops.push(`${segmentColor} ${startPercent.toFixed(3)}%`, `${segmentColor} ${endPercent.toFixed(3)}%`);
  });

  return stops.length ? `linear-gradient(to right, ${stops.join(", ")})` : "rgba(148, 163, 184, 0.35)";
};

export const snapSvgPixel = (value: number) => Math.round(value);

export const formatPlaybackTime = (seconds: number) => {
  const safeSeconds = Math.max(0, seconds || 0);
  const minutes = Math.floor(safeSeconds / 60);
  const remainingSeconds = safeSeconds - minutes * 60;
  return `${minutes}:${remainingSeconds.toFixed(1).padStart(4, "0")}`;
};
