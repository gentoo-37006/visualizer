import { nextPoint, visibleTrail, type TrailPoint } from "../field/trail";
import type { FieldPose, RobotSize } from "../field/geometry";
import { parseFollowedPath, type RecordedPath } from "./followedPaths";

export type RecordedSample = { timeMs: number; phase: string; states: Record<string, unknown>; errors: Record<string, string> };
export type Recording = {
  opMode: string; robot: RobotSize; states: string[]; samples: RecordedSample[];
  durationMs: number; incomplete: boolean; droppedSamples: number; sizeLimitReached: boolean;
  paths: RecordedPath[];
  trail: (TrailPoint & { timeMs: number })[];
  startedAt?: number;
};
export const MAX_RECORDING_BYTES = 32 * 1024 * 1024;
export async function readRecordingFile(file: File): Promise<string> {
  if (file.size > MAX_RECORDING_BYTES) throw new Error("Recording exceeds 32 MB");
  return file.text();
}
const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function recordedPose(value: unknown): FieldPose | null {
  return record(value) && finite(value.x) && finite(value.y) && finite(value.heading)
    ? { x: value.x, y: value.y, heading: value.heading } : null;
}

/** An unfinished final line is expected when downloading a recording still being written. */
export function parseRecording(text: string): Recording {
  if (text.length > MAX_RECORDING_BYTES) throw new Error("Recording exceeds 32 MB");
  const lines = text.split("\n");
  const values: Record<string, unknown>[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let value: unknown;
    try { value = JSON.parse(lines[i]); }
    catch {
      if (i === lines.length - 1 && !text.endsWith("\n")) break;
      throw new Error(`Invalid JSON on line ${i + 1}`);
    }
    if (!record(value)) throw new Error(`Invalid record on line ${i + 1}`);
    values.push(value);
  }
  const header = values.shift();
  if (!header || header.type !== "header" || header.version !== 1 || typeof header.opMode !== "string" ||
      !record(header.robot) || !finite(header.robot.width) || header.robot.width <= 0 ||
      !finite(header.robot.length) || header.robot.length <= 0 || !Array.isArray(header.states) ||
      !header.states.every((s) => typeof s === "string" && s.length > 0) || new Set(header.states).size !== header.states.length)
    throw new Error("Unsupported recording header");
  const samples: RecordedSample[] = [];
  const trail: Recording["trail"] = [];
  const paths: RecordedPath[] = [];
  let lastTime = 0;
  let ended = false, droppedSamples = 0, sizeLimitReached = false;
  for (const value of values) {
    if (ended) throw new Error("Data after recording end");
    if (value.type === "end") {
      if (!Number.isSafeInteger(value.droppedSamples) || (value.droppedSamples as number) < 0 || typeof value.sizeLimitReached !== "boolean")
        throw new Error("Invalid recording footer");
      ended = true; droppedSamples = value.droppedSamples as number; sizeLimitReached = value.sizeLimitReached;
      continue;
    }
    if (!finite(value.timeMs) || value.timeMs < lastTime) throw new Error("Invalid recording timestamp");
    lastTime = value.timeMs;
    if (value.type === "path") {
      const path = parseFollowedPath(value);
      if (!path) throw new Error("Invalid path geometry");
      paths.push({ ...path, timeMs: value.timeMs });
      if (paths.length > 100_000) throw new Error("Too many recorded paths");
      continue;
    }
    if (value.type !== "sample" || !finite(value.timeMs) || value.timeMs < 0 ||
        value.timeMs < (samples.at(-1)?.timeMs ?? 0) || typeof value.phase !== "string" ||
        !record(value.states) || !record(value.errors) || !Object.values(value.errors).every((e) => typeof e === "string"))
      throw new Error("Invalid recording sample");
    samples.push(value as unknown as RecordedSample);
    const pose = recordedPose(value.states.pose);
    const point = pose && nextPoint(trail.at(-1), pose);
    if (point) trail.push({ ...point, timeMs: value.timeMs });
    if (samples.length > 100_000) throw new Error("Too many recording samples");
  }
  if (!samples.length) throw new Error("Recording has no samples");
  return { opMode: header.opMode, robot: header.robot as RobotSize, states: header.states as string[], samples,
    paths, trail, startedAt: finite(header.startedAt) && Math.abs(header.startedAt) <= 8.64e15 ? header.startedAt : undefined,
    durationMs: lastTime, incomplete: !ended, droppedSamples, sizeLimitReached };
}

export function sampleIndex(samples: { timeMs: number }[], timeMs: number): number {
  let lo = 0, hi = samples.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (samples[mid].timeMs <= timeMs) lo = mid + 1; else hi = mid; }
  return lo - 1;
}

export function replayPose(samples: RecordedSample[], timeMs: number): FieldPose | null {
  const index = sampleIndex(samples, timeMs);
  const current = samples[index];
  const pose = recordedPose(current?.states.pose);
  if (!pose || !current) return null;
  const next = samples[index + 1];
  const nextPose = recordedPose(next?.states.pose);
  if (!next || !nextPose || timeMs <= current.timeMs) return pose;
  const progress = Math.min(1, (timeMs - current.timeMs) / (next.timeMs - current.timeMs));
  const turn = ((nextPose.heading - pose.heading) % 360 + 540) % 360 - 180;
  return {
    x: pose.x + (nextPose.x - pose.x) * progress,
    y: pose.y + (nextPose.y - pose.y) * progress,
    heading: pose.heading + turn * progress,
  };
}

export function replayTrail(recording: Recording, timeMs: number, pose = replayPose(recording.samples, timeMs)) {
  return visibleTrail(recording.trail, sampleIndex(recording.trail, timeMs), pose);
}
