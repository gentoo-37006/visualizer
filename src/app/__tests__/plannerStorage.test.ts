import { beforeEach, describe, expect, it } from "vitest";
import {
  AUTON_DRAFT_STORAGE_KEY,
  DEFAULT_SIMULATION_PARAMETERS,
  ROBOT_CONSTANTS_STORAGE_KEY,
  SIMULATION_PARAMETERS_STORAGE_KEY,
  loadRobotDimensions,
  loadSimulationParameters,
  MAX_HISTORY_DEPTH,
  limitHistoryDepth,
  loadAutonDraft,
  saveAutonDraft,
  loadSavedPoses,
  SAVED_POSES_STORAGE_KEY,
} from "../plannerStorage";
import { FIELD_SIZE_INCHES, INITIAL_POINT_ID } from "../plannerConstants";
import { toFieldCoords } from "../plannerUtils";
import type { PlannerSnapshot } from "../plannerTypes";

class MemoryStorage {
  private entries = new Map<string, string>();
  getItem(key: string) {
    return this.entries.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.entries.set(key, value);
  }
  removeItem(key: string) {
    this.entries.delete(key);
  }
}

beforeEach(() => {
  // plannerStorage guards on `typeof window`, so the module only reaches storage
  // once a window exists.
  Object.defineProperty(globalThis, "window", {
    value: { localStorage: new MemoryStorage() },
    configurable: true,
    writable: true,
  });
});

it("updates auto-saved turning defaults once without replacing manual settings", () => {
  const old = { maxAngularVelocity: 360, angularAcceleration: 720, angularDeceleration: 720, maxForwardVelocity: 72 };
  const load = (values: object) => {
    window.localStorage.setItem(SIMULATION_PARAMETERS_STORAGE_KEY, JSON.stringify(values));
    return loadSimulationParameters();
  };
  expect(load(old)).toMatchObject({
    maxAngularVelocity: 1080, angularAcceleration: 1080, angularDeceleration: 1080, maxForwardVelocity: 72,
  });
  expect(load({ ...old, angularAcceleration: 500 })).toMatchObject({ ...old, angularAcceleration: 500 });
  expect(load({ ...old, version: 2 })).toMatchObject(old);
});

it("migrates robot speeds and accelerations without preserving controller gains", () => {
  window.localStorage.setItem(ROBOT_CONSTANTS_STORAGE_KEY, JSON.stringify({
    width: 17, length: 15, maxAchievableForwardVelocity: 62, maxAchievableStrafeVelocity: 50, headingFeedback: 5,
  }));
  window.localStorage.setItem(SIMULATION_PARAMETERS_STORAGE_KEY, JSON.stringify({
    angularAcceleration: 400, translationalAcceleration: 52, angularDeceleration: -1,
  }));
  expect(loadRobotDimensions()).toEqual({ width: 17, length: 15 });
  expect(loadSimulationParameters()).toEqual({
    ...DEFAULT_SIMULATION_PARAMETERS, maxForwardVelocity: 62, maxStrafeVelocity: 50,
    angularAcceleration: 400, translationalAcceleration: 52,
  });
  const manual = { ...DEFAULT_SIMULATION_PARAMETERS, maxForwardVelocity: 48, maxAngularVelocity: 290 };
  window.localStorage.setItem(SIMULATION_PARAMETERS_STORAGE_KEY, JSON.stringify(manual));
  expect(loadSimulationParameters()).toEqual(manual);
});

const store = (value: unknown) =>
  window.localStorage.setItem(
    AUTON_DRAFT_STORAGE_KEY,
    typeof value === "string" ? value : JSON.stringify(value)
  );

const startPoint = { id: INITIAL_POINT_ID, nx: 0.5, ny: 0.5, color: "#fff", locked: true, heading: 0 };

it("preserves saved pose definitions and legacy names on refresh", () => {
  const poses = [
    { name: "START_OLD", x: 1, y: 2 },
    { name: "SHOOT", kotlinName: "SHOOT", x: -12, y: -59, heading: 0, source: "Pose(-12.0, -59.0)" },
    { name: "SIDE", x: -64, y: 64, heading: 180, start: { horizontal: { value: -72, offset: 1 }, vertical: { value: 72, offset: -1 }, facing: "SOUTH" } },
  ];
  window.localStorage.setItem(SAVED_POSES_STORAGE_KEY, JSON.stringify(poses));
  expect(loadSavedPoses()).toEqual([{ name: "OLD", x: 1, y: 2, heading: 0 }, poses[1], poses[2]]);
});

it("rejects malformed saved start metadata", () => {
  window.localStorage.setItem(SAVED_POSES_STORAGE_KEY, JSON.stringify([{ name: "BROKEN", x: 0, y: 0, start: { facing: "NORTH" } }]));
  expect(loadSavedPoses()).toEqual([]);
});

describe("auton draft persistence", () => {
  it("round trips a draft through storage", () => {
    const snapshot: PlannerSnapshot = {
      alliance: "BLUE",
      points: [
        startPoint,
        {
          id: "a",
          name: "toBasket",
          nx: 0.25,
          ny: 0.75,
          color: "#abc",
          locked: false,
          pathGeometry: "spline",
          segmentId: "final-segment",
          pathModifiers: ".modifiers { pathSkip at false }",
          segmentModifiers: ".modifiers { maxVelocityConstraint at 10.0 }",
          headingMode: "linear",
          startHeading: 10,
          endHeading: -20,
          linearStartT: 0.2,
          linearEndT: 0.8,
          startControlOffsetNx: 0.05,
          startControlOffsetNy: -0.02,
          endControlOffsetNx: 0.04,
          endControlOffsetNy: 0.03,
          controlPoints: [
            {
              id: "segment-1",
              segmentModifiers: ".modifiers { brakeAtEnd at true }",
              nx: 0.4,
              ny: 0.4,
              pathGeometry: "linear",
              startControlOffsetNx: 0.08,
              startControlOffsetNy: -0.05,
              endControlOffsetNx: 0.02,
              endControlOffsetNy: 0.01,
            },
          ],
          actionTriggers: [{ id: "t1", mode: "submit", t: 0.5, actionName: "INTAKE" }],
        },
      ],
      sequenceItems: [
        { id: "s1", kind: "path", pointId: "a" },
        { id: "s2", kind: "action", name: "LIFT", mode: "run", timeout: 2 },
      ],
    };

    saveAutonDraft(snapshot);
    expect(loadAutonDraft()).toEqual(snapshot);
  });

  it("keeps legacy draft waypoints and spline offsets in the same place in inches", () => {
    const endpoint = {
      id: "a", nx: 0.75, ny: 0.25,
      startControlOffsetNx: 0.05, endControlOffsetNy: -0.1,
      controlPoints: [{ id: "join", nx: 0.25, ny: 0.75, pathGeometry: "spline", endControlOffsetNx: -0.05 }],
    };
    const snapshot = { points: [startPoint, endpoint], sequenceItems: [] };
    store({ ...snapshot, undoStack: [snapshot], redoStack: [snapshot] });

    const migrated = loadAutonDraft()!;
    for (const entry of [migrated, migrated.undoStack![0], migrated.redoStack![0]]) {
      const point = entry.points[1];
      const join = point.controlPoints![0];
      expect(toFieldCoords(point.nx, point.ny)).toEqual({ x: expect.closeTo(36), y: expect.closeTo(36) });
      expect(toFieldCoords(join.nx, join.ny)).toEqual({ x: expect.closeTo(-36), y: expect.closeTo(-36) });
      expect(point.startControlOffsetNx! * FIELD_SIZE_INCHES).toBeCloseTo(7.2);
      expect(point.endControlOffsetNy! * FIELD_SIZE_INCHES).toBeCloseTo(-14.4);
      expect(join.endControlOffsetNx! * FIELD_SIZE_INCHES).toBeCloseTo(-7.2);
    }

    saveAutonDraft(migrated);
    expect(loadAutonDraft()).toEqual(migrated);
  });

  it("round trips undo and redo history with the draft", () => {
    const current: PlannerSnapshot = {
      points: [
        startPoint,
        { id: "a", nx: 0.25, ny: 0.75, color: "#abc", locked: false, pathGeometry: "spline" },
      ],
      sequenceItems: [{ id: "s1", kind: "path", pointId: "a" }],
      alliance: "RED",
    };
    const empty: PlannerSnapshot = { points: [startPoint], sequenceItems: [], alliance: "BLUE" };

    saveAutonDraft({ ...current, undoStack: [empty], redoStack: [current] });

    expect(loadAutonDraft()).toEqual({ ...current, undoStack: [empty], redoStack: [current] });
  });

  it("returns null rather than throwing on unusable storage", () => {
    store("{not json");
    expect(loadAutonDraft()).toBeNull();

    store({ points: "nope" });
    expect(loadAutonDraft()).toBeNull();

    store({ points: [] });
    expect(loadAutonDraft()).toBeNull();

    // If the stored start point is unusable it gets dropped, which would silently
    // promote a path point into the start slot. Callers assume points[0] is the
    // locked start pose, so the whole draft is refused instead.
    store({ points: [{ id: "start", nx: "nowhere", ny: 0.5 }, { id: "a", nx: 0.2, ny: 0.2 }] });
    expect(loadAutonDraft()).toBeNull();
  });

  it("drops points with unusable coordinates", () => {
    store({ points: [startPoint, { id: "a", nx: "left", ny: 0.5 }, { id: "b", nx: 0.2, ny: 0.2 }] });

    const draft = loadAutonDraft();
    expect(draft?.points.map((point) => point.id)).toEqual([INITIAL_POINT_ID, "b"]);
  });

  it("clamps out-of-range coordinates into the field", () => {
    store({ points: [startPoint, { id: "a", nx: 4, ny: -2 }] });

    const draft = loadAutonDraft();
    expect(draft?.points[1].nx).toBe(1);
    expect(draft?.points[1].ny).toBe(0);
  });

  it("keeps the sequence and the point list consistent", () => {
    store({
      points: [startPoint, { id: "orphan", nx: 0.25, ny: 0.25 }],
      sequenceItems: [
        { id: "s1", kind: "path", pointId: "ghost" },
        { id: "s2", kind: "action", name: "GRAB", mode: "run", timeout: 2 },
        { id: "s3", kind: "bogus" },
      ],
    });

    const draft = loadAutonDraft();
    // The dangling path item and the unknown kind are dropped, and the point
    // that no sequence item referenced gets one appended.
    expect(draft?.sequenceItems).toHaveLength(2);
    expect(draft?.sequenceItems[0]).toMatchObject({ kind: "action", name: "GRAB" });
    expect(draft?.sequenceItems[1]).toMatchObject({ kind: "path", pointId: "orphan" });
  });

  it("strips unknown fields instead of passing them through to state", () => {
    store({
      points: [startPoint, { id: "a", nx: 0.3, ny: 0.3, evil: "<script>", headingMode: "sideways" }],
      sequenceItems: [],
    });

    const point = loadAutonDraft()?.points[1] as Record<string, unknown>;
    expect(point).not.toHaveProperty("evil");
    expect(point).not.toHaveProperty("headingMode");
  });

  it("always restores the start point as locked and correctly identified", () => {
    store({ points: [{ ...startPoint, id: "wrong-id", locked: false }, { id: "a", nx: 0.3, ny: 0.3 }] });

    const draft = loadAutonDraft();
    expect(draft?.points[0].id).toBe(INITIAL_POINT_ID);
    expect(draft?.points[0].locked).toBe(true);
  });

  it("drops a second sequence entry pointing at the same path", () => {
    // Drafts saved before reused-path imports were fixed carry two follows of
    // one point. The planner chains a path off its own point, so reordering that
    // draft would splice the same point into the list twice.
    store({
      points: [startPoint, { id: "a", name: "loop", nx: 0.7, ny: 0.5, color: "#0f0", locked: false }],
      sequenceItems: [
        { id: "s1", kind: "path", pointId: "a" },
        { id: "s2", kind: "path", pointId: "a" },
      ],
    });

    const pathItems = loadAutonDraft()!.sequenceItems.filter((item) => item.kind === "path");
    expect(pathItems).toHaveLength(1);
    expect(pathItems[0].pointId).toBe("a");
  });

  it("still gives every path point exactly one sequence entry", () => {
    store({
      points: [
        startPoint,
        { id: "a", nx: 0.7, ny: 0.5, color: "#0f0", locked: false },
        { id: "b", nx: 0.3, ny: 0.5, color: "#00f", locked: false },
      ],
      sequenceItems: [{ id: "s1", kind: "path", pointId: "b" }],
    });

    const items = loadAutonDraft()!.sequenceItems.filter((item) => item.kind === "path");
    expect(items.map((item) => item.pointId).sort()).toEqual(["a", "b"]);
  });

  it("carries the alliance through the draft", () => {
    const snapshot: PlannerSnapshot = { points: [startPoint], sequenceItems: [], alliance: "RED" };
    saveAutonDraft(snapshot);

    expect(loadAutonDraft()?.alliance).toBe("RED");
  });

  it("falls back for a draft written before the alliance was part of a snapshot", () => {
    // Such a draft has no alliance at all; defaulting it would silently move a
    // red auton to blue, so the caller's stored setting seeds it instead.
    store({ points: [startPoint], sequenceItems: [] });

    expect(loadAutonDraft("RED")?.alliance).toBe("RED");
    expect(loadAutonDraft("BLUE")?.alliance).toBe("BLUE");
  });

  it("ignores a nonsense alliance rather than trusting it", () => {
    store({ points: [startPoint], sequenceItems: [], alliance: "PURPLE" });

    expect(loadAutonDraft("RED")?.alliance).toBe("RED");
  });

  it("restores each history entry's own alliance", () => {
    const blue: PlannerSnapshot = { points: [startPoint], sequenceItems: [], alliance: "BLUE" };
    const red: PlannerSnapshot = { points: [startPoint], sequenceItems: [], alliance: "RED" };
    saveAutonDraft({ ...red, undoStack: [blue], redoStack: [] });

    expect(loadAutonDraft()?.undoStack?.[0].alliance).toBe("BLUE");
    expect(loadAutonDraft()?.alliance).toBe("RED");
  });

  it("keeps the alliance when a full draft will not fit", () => {
    const writes: string[] = [];
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: {
          getItem: () => null,
          removeItem: () => {},
          setItem: (_key: string, value: string) => {
            writes.push(value);
            if (writes.length === 1) throw new Error("QuotaExceededError");
          },
        },
      },
      configurable: true,
      writable: true,
    });

    const current: PlannerSnapshot = { points: [startPoint], sequenceItems: [], alliance: "RED" };
    saveAutonDraft({ ...current, undoStack: [current], redoStack: [current] });

    expect(JSON.parse(writes[1]).alliance).toBe("RED");
  });

  it("keeps history bounded so a long session cannot outgrow the quota", () => {
    const short = [1, 2, 3];
    expect(limitHistoryDepth(short)).toBe(short);

    const overlong = Array.from({ length: MAX_HISTORY_DEPTH + 25 }, (_, index) => index);
    const trimmed = limitHistoryDepth(overlong);

    expect(trimmed).toHaveLength(MAX_HISTORY_DEPTH);
    // The oldest entries go, so the most recent undo steps survive.
    expect(trimmed[trimmed.length - 1]).toBe(overlong[overlong.length - 1]);
    expect(trimmed[0]).toBe(25);
  });

  it("slides the window one step at a time, the way editing pushes onto it", () => {
    let stack: string[] = [];
    for (let step = 1; step <= MAX_HISTORY_DEPTH; step++) {
      stack = limitHistoryDepth([...stack, `edit${step}`]);
    }

    expect(stack).toHaveLength(MAX_HISTORY_DEPTH);
    expect(stack[0]).toBe("edit1");

    // The step that overflows drops exactly the oldest one, not a whole batch.
    stack = limitHistoryDepth([...stack, `edit${MAX_HISTORY_DEPTH + 1}`]);
    expect(stack).toHaveLength(MAX_HISTORY_DEPTH);
    expect(stack[0]).toBe("edit2");
    expect(stack[stack.length - 1]).toBe(`edit${MAX_HISTORY_DEPTH + 1}`);

    stack = limitHistoryDepth([...stack, `edit${MAX_HISTORY_DEPTH + 2}`]);
    expect(stack).toHaveLength(MAX_HISTORY_DEPTH);
    expect(stack[0]).toBe("edit3");
  });

  it("trims a stored draft whose history predates the cap", () => {
    const current: PlannerSnapshot = { points: [startPoint], sequenceItems: [], alliance: "BLUE" };
    store({ ...current, undoStack: Array.from({ length: MAX_HISTORY_DEPTH + 10 }, () => current) });

    expect(loadAutonDraft()?.undoStack).toHaveLength(MAX_HISTORY_DEPTH);
  });

  it("gives up history rather than the auton when the draft will not fit", () => {
    const writes: string[] = [];
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: {
          getItem: () => null,
          removeItem: () => {},
          setItem: (_key: string, value: string) => {
            writes.push(value);
            // Only the first, history-carrying write is too big to store.
            if (writes.length === 1) throw new Error("QuotaExceededError");
          },
        },
      },
      configurable: true,
      writable: true,
    });

    const current: PlannerSnapshot = { points: [startPoint], sequenceItems: [], alliance: "BLUE" };
    saveAutonDraft({ ...current, undoStack: [current], redoStack: [current] });

    expect(writes).toHaveLength(2);
    expect(JSON.parse(writes[1])).toEqual({ ...current, fieldSizeInches: FIELD_SIZE_INCHES });
  });

  it("does not throw when storage refuses the write", () => {
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: {
          getItem: () => null,
          removeItem: () => {},
          setItem: () => {
            throw new Error("QuotaExceededError");
          },
        },
      },
      configurable: true,
      writable: true,
    });

    // A full quota must never interrupt editing.
    expect(() => saveAutonDraft({ points: [startPoint], sequenceItems: [], alliance: "BLUE" })).not.toThrow();
  });
});
