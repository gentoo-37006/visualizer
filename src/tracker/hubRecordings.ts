import { MAX_RECORDING_BYTES } from "./replay";

export type HubRecording = { name: string; bytes: number };

export function recordingForRefresh(files: HubRecording[], selected: string): HubRecording | undefined {
  // A refresh can update the selected file, but only the first load may pick a different one.
  return selected ? files.find(file => file.name === selected) : files[0];
}

const recordingName = /^(?:\d+|\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z)-[a-f\d-]+\.jsonl$/i;

export function hubRecordingTimestamp(name: string): number {
  if (!recordingName.test(name)) return Number.NaN;
  if (!name.includes("T")) return new Date(Number(name.split("-")[0])).getTime();
  return Date.parse(name.slice(0, 24).replace(/T(\d{2})-(\d{2})-(\d{2})/, "T$1:$2:$3"));
}

export function formatHubRecordingTimestamp(name: string): string {
  return new Date(hubRecordingTimestamp(name)).toLocaleString(undefined, { timeZoneName: "short" });
}
export async function listHubRecordings(signal: AbortSignal): Promise<HubRecording[]> {
  const response = await fetch("/visualizer/recordings", { cache: "no-store", signal });
  if (!response.ok) throw new Error("Could not list Hub recordings");
  const data: unknown = await response.json();
  if (!Array.isArray(data) || !data.every((file) => typeof file?.name === "string" && recordingName.test(file.name) && Number.isFinite(hubRecordingTimestamp(file.name)) && Number.isSafeInteger(file.bytes) && file.bytes >= 0))
    throw new Error("Invalid Hub recording list");
  if (new Set(data.map(file => file.name)).size !== data.length) throw new Error("Invalid Hub recording list");
  return data;
}
export async function readHubRecording(file: HubRecording, signal: AbortSignal): Promise<string> {
  if (!Number.isFinite(hubRecordingTimestamp(file.name))) throw new Error("Invalid recording name");
  if (file.bytes > MAX_RECORDING_BYTES) throw new Error("Recording exceeds 32 MB");
  const response = await fetch(`/visualizer/recording?name=${encodeURIComponent(file.name)}`, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Could not load Hub recording");
  const text = await response.text();
  if (new TextEncoder().encode(text).length > MAX_RECORDING_BYTES) throw new Error("Recording exceeds 32 MB");
  return text;
}
