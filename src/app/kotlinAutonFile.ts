import { FIELD_SIZE_INCHES, INITIAL_POINT_ID, LEGACY_FIELD_SIZE_INCHES } from "./plannerConstants";
import type {
  AutonActionMode,
  AutonAlliance,
  AutonSequenceItem,
  HeadingInterpolation,
  PathActionTrigger,
  Point,
} from "./plannerTypes";
import { generateId, getPathSegments, normalizeHeading, resolvePathSegments, toFieldCoords, toNormalizedCoords } from "./plannerUtils";
import { seededColor } from "./plannerColors";

const formatKotlinPoseNumber = (value: number) => value.toFixed(2).replace(/(\.\d)0$/, "$1");

/**
 * Positions along a path run 0 to 1, so a single decimal — fine for inches and
 * degrees — only leaves eleven places to put a trigger, and quietly rewrites a
 * team's own `.submitAt(0.35, ...)` as `0.4` on a round trip. The parser keeps
 * the full value, so the exporter has to as well or the simulation and the
 * generated code disagree about where an action fires.
 */
const formatKotlinPathT = (value: number) => {
  const rounded = Math.round(value * 1000) / 1000;
  return Number.isInteger(rounded) ? rounded.toFixed(1) : String(rounded);
};
const DEFAULT_ROBOT_WIDTH = 16;
const DEFAULT_ROBOT_LENGTH = 16;
const POSE_MATCH_EPSILON = 0.005;
const START_POSE_PREFIX = "START_";
export const DEFAULT_AUTON_ALLIANCE: AutonAlliance = "BLUE";

export type ParsedKotlinAuton = {
  points: Point[];
  sequenceItems: AutonSequenceItem[];
  alliance: AutonAlliance;
};

export type SavedPose = {
  name: string;
  kotlinName?: string;
  x: number;
  y: number;
  heading: number;
  source?: string;
  start?: {
    horizontal: { value: number; offset: -1 | 0 | 1; reference?: string };
    vertical: { value: number; offset: -1 | 0 | 1; reference?: string };
    facing: "NORTH" | "EAST" | "SOUTH" | "WEST";
  };
};

export const savedPoseVariable = (pose: SavedPose) => pose.kotlinName ?? (pose.name.startsWith("START_") ? pose.name : `START_${pose.name}`);
export const findSavedPose = (poses: SavedPose[], name: string) => poses.find(pose => savedPoseVariable(pose) === name)
  ?? poses.find(pose => pose.name === name)
  ?? poses.find(pose => !pose.kotlinName && stripStartPosePrefix(pose.name) === stripStartPosePrefix(name));

const resolveWallPosition = ({ value, reference }: { value: number; reference?: string }) => {
  // Old saved poses cache the wall's coordinate alongside its Kotlin name.
  if (value === LEGACY_FIELD_SIZE_INCHES / 2 && (reference === "EAST_WALL" || reference === "NORTH_WALL")) {
    return FIELD_SIZE_INCHES / 2;
  }
  if (value === -LEGACY_FIELD_SIZE_INCHES / 2 && (reference === "WEST_WALL" || reference === "SOUTH_WALL")) {
    return -FIELD_SIZE_INCHES / 2;
  }
  return value;
};

export function resolveSavedPose(pose: SavedPose, dimensions: { width: number; length: number }): SavedPose {
  if (!pose.start) return pose;
  const sideways = pose.start.facing === "EAST" || pose.start.facing === "WEST";
  return { ...pose,
    x: resolveWallPosition(pose.start.horizontal) + pose.start.horizontal.offset * (sideways ? dimensions.length : dimensions.width) / 2,
    y: resolveWallPosition(pose.start.vertical) + pose.start.vertical.offset * (sideways ? dimensions.width : dimensions.length) / 2,
    heading: { NORTH: 0, EAST: 90, SOUTH: 180, WEST: -90 }[pose.start.facing],
  };
}

export function serializeSavedPosesKotlin(poses: SavedPose[]): string {
  const coordinate = (value: { value: number; offset: number; reference?: string }, axis: "Horizontal" | "Vertical") => {
    if (value.reference && /^(EAST|WEST|NORTH|SOUTH)_WALL$/.test(value.reference)) return value.reference;
    return `${axis}(${formatKotlinPoseNumber(value.value)}, Offset.${value.offset < 0 ? "NEG" : value.offset > 0 ? "POS" : "NONE"})`;
  };
  return poses.map(pose => `val ${savedPoseVariable(pose)} = ${pose.source ?? (pose.start
    ? `startPose(${coordinate(pose.start.horizontal, "Horizontal")}, ${coordinate(pose.start.vertical, "Vertical")}, Heading.${pose.start.facing})`
    : `Pose(${formatKotlinPoseNumber(pose.x)}, ${formatKotlinPoseNumber(pose.y)}, ${formatKotlinPoseNumber(pose.heading)})`)}`).join("\n");
}

export type RobotDimensions = {
  width: number;
  length: number;
};

type ParsedPoseReference = {
  nx: number;
  ny: number;
  heading?: number;
  poseName?: string;
};

export const stripStartPosePrefix = (name: string) =>
  name.startsWith(START_POSE_PREFIX) ? name.slice(START_POSE_PREFIX.length) : name;

export const DEFAULT_ROBOT_DIMENSIONS: RobotDimensions = {
  width: DEFAULT_ROBOT_WIDTH,
  length: DEFAULT_ROBOT_LENGTH,
};

const findMatchingSavedPose = (point: { nx: number; ny: number; poseName?: string }, savedPoses: SavedPose[]) => {
  const coords = toFieldCoords(point.nx, point.ny);
  const pointPoseName = point.poseName?.trim();
  const poseNameMatch = pointPoseName
    ? savedPoses.find(
        (pose) =>
          pose === findSavedPose(savedPoses, pointPoseName) &&
          Math.abs(pose.x - coords.x) <= POSE_MATCH_EPSILON &&
          Math.abs(pose.y - coords.y) <= POSE_MATCH_EPSILON
      )
    : null;

  return poseNameMatch ?? savedPoses.find(
    (pose) =>
      Math.abs(pose.x - coords.x) <= POSE_MATCH_EPSILON &&
      Math.abs(pose.y - coords.y) <= POSE_MATCH_EPSILON
  );
};

const formatKotlinPose = (
  point: { nx: number; ny: number; poseName?: string },
  savedPoses: SavedPose[],
  heading?: number
) => {
  const savedPose = findMatchingSavedPose(point, savedPoses);
  if (savedPose && (heading === undefined || Math.abs(normalizeHeading(heading - (savedPose.heading ?? 0))) <= POSE_MATCH_EPSILON)) {
    return `Poses.${savedPoseVariable(savedPose)}`;
  }

  const coords = toFieldCoords(point.nx, point.ny);
  const headingArgument = heading !== undefined && normalizeHeading(heading) !== 0
    ? `, ${formatKotlinPoseNumber(normalizeHeading(heading))}`
    : "";
  return `Pose(${formatKotlinPoseNumber(coords.x)}, ${formatKotlinPoseNumber(coords.y)}${headingArgument})`;
};

const stripLineComment = (line: string) => line.replace(/\/\/.*$/, "");

const evaluatePoseExpression = (expression: string, width = DEFAULT_ROBOT_WIDTH, length = DEFAULT_ROBOT_LENGTH) => {
  const constants: Record<string, number> = {
    "FieldCoordinateSystem.HALF_FIELD_SIZE": FIELD_SIZE_INCHES / 2,
    "HALF_FIELD_SIZE": FIELD_SIZE_INCHES / 2,
    "Robot.HALF_WIDTH": width / 2,
    "Robot.HALF_LENGTH": length / 2,
    "Constants.WIDTH": width,
    "Constants.LENGTH": length,
    "Constants.HEIGHT": length,
    "Constants.HALF_WIDTH": width / 2,
    "Constants.HALF_LENGTH": length / 2,
    "Constants.HALF_HEIGHT": length / 2,
  };
  const normalizedExpression = Object.entries(constants).reduce(
    (currentExpression, [constantName, value]) =>
      currentExpression.replaceAll(constantName, String(value)),
    expression.trim()
  );

  if (!/^[\d\s.+\-*/()]+$/.test(normalizedExpression)) return null;

  try {
    const value = Function(`"use strict"; return (${normalizedExpression});`)();
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
};

export const parseSavedPosesKotlin = (
  contents: string,
  dimensions: { width?: number; length?: number } = {}
): SavedPose[] => {
  const width = dimensions.width ?? DEFAULT_ROBOT_WIDTH;
  const length = dimensions.length ?? DEFAULT_ROBOT_LENGTH;
  const savedPoses: SavedPose[] = [];

  const mutationCall = String.raw`\.\s*(mirrorX|mirrorY|invert|rotate)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)`;
  const mutationSuffix = new RegExp(`^((?:\\s*${mutationCall})*)[ \\t]*(?=\\r?$|//|;|})`, "m");
  const applyMutations = (pose: SavedPose, suffix: string): SavedPose | null => {
    let result = pose;
    for (const mutation of suffix.matchAll(new RegExp(mutationCall, "g"))) {
      if (mutation[1] === "rotate") {
        const args = splitTopLevelArgs(mutation[2]);
        const values = new Map<string, string>();
        for (const [index, arg] of args.entries()) {
          const named = arg.trim().match(/^(\w+)\s*=\s*([\s\S]+)$/);
          const key = named?.[1] ?? ["angle", "rotateTheta"][index];
          if (!key || !["angle", "rotateTheta"].includes(key) || values.has(key)) return null;
          values.set(key, named?.[2].trim() ?? arg.trim());
        }
        const angle = evaluatePoseExpression(values.get("angle") ?? "", width, length);
        const rotateTheta = values.get("rotateTheta") ?? "false";
        if (angle === null || !["true", "false"].includes(rotateTheta)) return null;
        const radians = -normalizeHeading(angle) * Math.PI / 180;
        const snap = (value: number) => Math.abs(value) < 1e-12 ? 0 : value;
        const cos = snap(Math.cos(radians));
        const sin = snap(Math.sin(radians));
        result = { ...result, x: result.x * cos - result.y * sin, y: result.x * sin + result.y * cos,
          heading: rotateTheta === "true" ? normalizeHeading(result.heading + angle) : result.heading,
          start: undefined };
        continue;
      }
      if (mutation[2].trim()) return null;
      const flipX = mutation[1] !== "mirrorX";
      const flipY = mutation[1] !== "mirrorY";
      const heading = normalizeHeading(mutation[1] === "mirrorX" ? 180 - result.heading : mutation[1] === "mirrorY" ? -result.heading : result.heading + 180);
      const mirrorCoordinate = (coordinate: NonNullable<SavedPose["start"]>["horizontal"], flip: boolean) => {
        if (!flip) return coordinate;
        const oppositeWall: Record<string, string> = { EAST_WALL: "WEST_WALL", WEST_WALL: "EAST_WALL", NORTH_WALL: "SOUTH_WALL", SOUTH_WALL: "NORTH_WALL" };
        return { value: -coordinate.value, offset: -coordinate.offset as -1 | 0 | 1,
          ...(coordinate.reference && oppositeWall[coordinate.reference] ? { reference: oppositeWall[coordinate.reference] } : {}) };
      };
      result = { ...result, x: flipX ? -result.x : result.x, y: flipY ? -result.y : result.y, heading,
        ...(result.start ? { start: {
          horizontal: mirrorCoordinate(result.start.horizontal, flipX),
          vertical: mirrorCoordinate(result.start.vertical, flipY),
          facing: heading === 0 ? "NORTH" : heading === 90 ? "EAST" : heading === -90 ? "WEST" : "SOUTH",
        } } : {}) };
    }
    return result;
  };
  const addMutatedPose = (pose: SavedPose, suffix: string) => {
    const transformed = applyMutations(pose, suffix);
    if (transformed) savedPoses.push(transformed);
    return transformed !== null;
  };

  type FieldCoordinate = { value: number; offset: -1 | 0 | 1; reference?: string };
  const halfFieldSize = FIELD_SIZE_INCHES / 2;
  const horizontalCoordinates = new Map<string, FieldCoordinate>([
    ["EAST_WALL", { value: halfFieldSize, offset: -1 }],
    ["WEST_WALL", { value: -halfFieldSize, offset: 1 }],
  ]);
  const verticalCoordinates = new Map<string, FieldCoordinate>([
    ["NORTH_WALL", { value: halfFieldSize, offset: -1 }],
    ["SOUTH_WALL", { value: -halfFieldSize, offset: 1 }],
  ]);

  const parseOffset = (expression: string): -1 | 0 | 1 | null => {
    const match = expression.trim().match(/(?:Offset\s*\.\s*)?(NEG|NONE|POS)\b/);
    if (!match) return null;
    return match[1] === "NEG" ? -1 : match[1] === "POS" ? 1 : 0;
  };

  const parseCoordinate = (expression: string, axis: "Horizontal" | "Vertical"): FieldCoordinate | null => {
    const trimmedExpression = stripLineComment(expression).trim();
    const referenceMatch = trimmedExpression.match(/^([A-Za-z_][A-Za-z0-9_]*)$/);
    if (referenceMatch) {
      const coordinate = (axis === "Horizontal" ? horizontalCoordinates : verticalCoordinates).get(referenceMatch[1]);
      return coordinate ? { ...coordinate, reference: referenceMatch[1] } : null;
    }

    const constructorMatch = trimmedExpression.match(new RegExp(`^(?:[A-Za-z_][A-Za-z0-9_]*\\.)*${axis}\\s*\\(`));
    if (!constructorMatch) return null;
    const openParenIndex = trimmedExpression.indexOf("(", constructorMatch.index);
    const closeParenIndex = findMatchingParen(trimmedExpression, openParenIndex);
    if (closeParenIndex < 0) return null;

    const args = splitTopLevelArgs(trimmedExpression.slice(openParenIndex + 1, closeParenIndex));
    const value = evaluatePoseExpression(args[0] ?? "", width, length);
    const offset = parseOffset(args[1] ?? "");
    return value === null || offset === null ? null : { value, offset };
  };

  const coordinateRegex = /\bval\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(Horizontal|Vertical)\s*\(/g;
  let coordinateMatch: RegExpExecArray | null;
  while ((coordinateMatch = coordinateRegex.exec(contents)) !== null) {
    const openParenIndex = contents.indexOf("(", coordinateMatch.index);
    const closeParenIndex = findMatchingParen(contents, openParenIndex);
    if (closeParenIndex < 0) continue;

    const coordinate = parseCoordinate(
      `${coordinateMatch[2]}(${contents.slice(openParenIndex + 1, closeParenIndex)})`,
      coordinateMatch[2] as "Horizontal" | "Vertical"
    );
    if (coordinate) {
      (coordinateMatch[2] === "Horizontal" ? horizontalCoordinates : verticalCoordinates).set(coordinateMatch[1], coordinate);
    }
    coordinateRegex.lastIndex = closeParenIndex + 1;
  }

  const startPoseRegex = /\bval\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*Pose\s*)?=\s*startPose\s*\(/g;
  let poseMatch: RegExpExecArray | null;
  while ((poseMatch = startPoseRegex.exec(contents)) !== null) {
    const name = stripStartPosePrefix(poseMatch[1]);

    const openParenIndex = contents.indexOf("(", poseMatch.index);
    const closeParenIndex = findMatchingParen(contents, openParenIndex);
    if (closeParenIndex < 0) continue;

    const args = splitTopLevelArgs(contents.slice(openParenIndex + 1, closeParenIndex)).map(stripLineComment);
    const suffix = contents.slice(closeParenIndex + 1).match(mutationSuffix);
    if (!suffix) continue;
    const horizontal = parseCoordinate(args[0] ?? "", "Horizontal");
    const vertical = parseCoordinate(args[1] ?? "", "Vertical");
    const headingMatch = (args[2] ?? "").match(/(?:Heading\s*\.\s*)?(NORTH|EAST|SOUTH|WEST)\b/);
    if (!horizontal || !vertical || !headingMatch) continue;

    const headings = { NORTH: 0, EAST: 90, SOUTH: 180, WEST: -90 } as const;
    const heading = headings[headingMatch[1] as keyof typeof headings];
    const sideways = heading === 90 || heading === -90;
    const reachX = sideways ? length / 2 : width / 2;
    const reachY = sideways ? width / 2 : length / 2;

    addMutatedPose({
      name,
      ...(poseMatch[1].startsWith(START_POSE_PREFIX) ? {} : { kotlinName: poseMatch[1] }),
      x: horizontal.value + horizontal.offset * reachX,
      y: vertical.value + vertical.offset * reachY,
      heading,
      start: { horizontal, vertical, facing: headingMatch[1] as NonNullable<SavedPose["start"]>["facing"] },
      ...(suffix[1].trim() ? { source: `startPose(${contents.slice(openParenIndex + 1, closeParenIndex)})${suffix[1]}` } : {}),
    }, suffix[1]);
    startPoseRegex.lastIndex = closeParenIndex + 1;
  }

  const directPoseRegex = /\bval\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*Pose\s*)?=\s*Pose\s*\(/g;
  let direct: RegExpExecArray | null;
  while ((direct = directPoseRegex.exec(contents)) !== null) {
    const open = contents.indexOf("(", direct.index);
    const close = findMatchingParen(contents, open);
    if (close < 0) continue;
    const args = splitTopLevelArgs(contents.slice(open + 1, close)).map(stripLineComment);
    const x = evaluatePoseExpression(args[0] ?? "", width, length);
    const y = evaluatePoseExpression(args[1] ?? "", width, length);
    const heading = evaluatePoseExpression(args[2] ?? "0", width, length);
    const suffix = contents.slice(close + 1).match(mutationSuffix);
    if (x !== null && y !== null && heading !== null && suffix) addMutatedPose({ name: direct[1], kotlinName: direct[1], x, y, heading,
      source: `Pose(${contents.slice(open + 1, close)})${suffix[1]}` }, suffix[1]);
    directPoseRegex.lastIndex = close + 1;
  }
  const aliases = [...contents.matchAll(new RegExp(String.raw`\bval\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*Pose\s*)?=\s*((?:Poses\s*\.\s*)?([A-Za-z_][A-Za-z0-9_]*)((?:\s*${mutationCall})*))[ \t]*(?=\r?$|//|;|})`, "gm"))];
  for (let pass = 0; pass < aliases.length; pass++) {
    let added = false;
    for (const alias of aliases) {
      if (savedPoses.some(pose => savedPoseVariable(pose) === alias[1])) continue;
      const base = savedPoses.find(pose => savedPoseVariable(pose) === alias[3]);
      if (!base) continue;
      if (addMutatedPose({ ...base, name: alias[1], kotlinName: alias[1], source: alias[2] }, alias[4])) added = true;
    }
    if (!added) break;
  }
  return savedPoses;
};

const toKotlinVariableName = (name: string, fallback: string) => {
  const trimmedName = name.trim();
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmedName)) return trimmedName;

  const words = trimmedName.match(/[A-Za-z0-9]+/g) ?? [];
  const camelName = words
    .map((word, index) => {
      const normalized = word.toLowerCase();
      if (index === 0) return normalized;
      return normalized.charAt(0).toUpperCase() + normalized.slice(1);
    })
    .join("");
  const variableName = camelName || fallback;
  return /^[A-Za-z_]/.test(variableName) ? variableName : `${fallback}${variableName}`;
};

const createUniquePathNames = (points: Point[]) => {
  const usedNames = new Set<string>();
  return points.slice(1).map((point, pathIndex) => {
    const baseName = toKotlinVariableName(point.name?.trim() || "", `path${pathIndex + 1}`);
    let name = baseName;
    let suffix = 2;

    while (usedNames.has(name)) {
      name = `${baseName}${suffix}`;
      suffix++;
    }

    usedNames.add(name);
    return name;
  });
};

const createPathNameByPointId = (points: Point[]) => {
  const pathNames = createUniquePathNames(points);
  return new Map(points.slice(1).map((point, index) => [point.id, pathNames[index]]));
};

const formatActionCall = (item: AutonSequenceItem) => {
  if (item.kind !== "action") return "";
  if (item.mode === "wait") {
    const seconds = Number.isInteger(item.timeout) ? item.timeout.toFixed(1) : String(item.timeout);
    return `    .wait(${seconds})`;
  }
  const actionName = item.name.trim() || "INTAKE";
  if (item.mode === "run" && item.timeout !== 0) {
    return `    .run(Actions.${actionName}, ${item.timeout.toFixed(1)})`;
  }
  return `    .${item.mode}(Actions.${actionName})`;
};

const formatPathActionTrigger = (trigger: PathActionTrigger) => {
  const actionName = trigger.actionName.trim() || "ACTION";
  return `\n            .${trigger.mode}At(${formatKotlinPathT(trigger.t)}, Actions.${actionName})`;
};

const formatPathCall = (pathName: string, point?: Point, timeout?: number) => {
  const seconds = timeout && timeout > 0 ? (Number.isInteger(timeout) ? timeout.toFixed(1) : String(timeout)) : "";
  const triggers = [...(point?.actionTriggers ?? [])].sort((a, b) => a.t - b.t);
  if (triggers.length === 0) return `    .path(${pathName}${seconds ? ", " + seconds : ""})`;

  return `    .path(
        ${pathName}${triggers.map(formatPathActionTrigger).join("")}${seconds ? ",\n        " + seconds : ""}
    )`;
};

const parseAutonAlliance = (contents: string): AutonAlliance => {
  const autonSequenceMatch = contents.match(/\bautonSequence\s*\(\s*Alliance\.(BLUE|RED)\s*\)/);
  const createForMatch = contents.match(/\.createFor\s*\(\s*Alliance\.(BLUE|RED)\s*\)/);
  const constructorMatch = contents.match(/:\s*Auto\s*\(\s*Alliance\.(BLUE|RED)\s*\)/);
  return (autonSequenceMatch?.[1] ?? createForMatch?.[1] ?? constructorMatch?.[1] ?? DEFAULT_AUTON_ALLIANCE) as AutonAlliance;
};

export const serializePathPlannerKotlin = (
  points: Point[],
  savedPoses: SavedPose[] = [],
  sequenceItems: AutonSequenceItem[] = [],
  options: { alliance?: AutonAlliance } = {}
) => {
  const alliance = options.alliance ?? DEFAULT_AUTON_ALLIANCE;
  const pathPoints = points.slice(1);
  const pathNameByPointId = createPathNameByPointId(points);
  const pointById = new Map(points.map((point) => [point.id, point]));
  const pathNames = pathPoints.map((point, pathIndex) => pathNameByPointId.get(point.id) ?? `path${pathIndex + 1}`);
  const pathDeclarations = pathPoints
    .map((point, pathIndex) => {
      const previousPoint = points[pathIndex];
      const pathName = pathNames[pathIndex];
      const segments = getPathSegments(point);
      const resolvedSegments = resolvePathSegments(previousPoint, segments);
      const segmentDeclarations = resolvedSegments.map((resolved, segmentIndex) => {
        const modifiers = formatModifiers(segments[segmentIndex].segmentModifiers, "segment");
        const segmentStart = segmentIndex === 0 ? previousPoint : segments[segmentIndex - 1];
        const startPose = formatKotlinPose(
          segmentStart,
          savedPoses,
          pathIndex === 0 && segmentIndex === 0 ? previousPoint.heading ?? 0 : undefined
        );
        const endPose = formatKotlinPose(segments[segmentIndex], savedPoses);
        if (!resolved.control1 || !resolved.control2) {
          return `    Linear(\n        ${startPose},\n        ${endPose},\n    )${modifiers},`;
        }
        const control1 = formatKotlinPose({ nx: resolved.control1.x, ny: resolved.control1.y }, []);
        const control2 = formatKotlinPose({ nx: resolved.control2.x, ny: resolved.control2.y }, []);
        return `    Spline(\n        ${startPose},\n        ${control1},\n        ${control2},\n        ${endPose},\n    )${modifiers},`;
      });
      const headingMode = point.headingMode ?? "constant";
      const linearStartT = point.linearStartT ?? 0;
      const linearEndT = point.linearEndT ?? 1;
      const shouldExportLinearT = Math.abs(linearStartT) > 0.0001 || Math.abs(linearEndT - 1) > 0.0001;
      const headingCall =
        headingMode === "linear"
          ? `linearHeading(${formatKotlinPoseNumber(point.startHeading ?? 0)}, ${formatKotlinPoseNumber(point.endHeading ?? 0)}${shouldExportLinearT ? `, ${formatKotlinPathT(linearStartT)}, ${formatKotlinPathT(linearEndT)}` : ""})`
          : headingMode === "tangential"
            ? point.tangentReversed
              ? "reversedTangentHeading()"
              : "tangentHeading()"
            : `constantHeading(${formatKotlinPoseNumber(point.constantHeading ?? 0)})`;

      return `val ${pathName} = Path(
${segmentDeclarations.join("\n")}
).${headingCall}${formatModifiers(point.pathModifiers, "path")}`;
    })
    .join("\n\n");

  const builderItems: AutonSequenceItem[] = sequenceItems.length > 0
    ? sequenceItems
    : pathPoints.map((point) => ({ id: `path-item-${point.id}`, kind: "path" as const, pointId: point.id }));
  const builderCalls = builderItems
    .map((item) => {
      if (item.kind === "action") return formatActionCall(item);
      const pathName = pathNameByPointId.get(item.pointId);
      return pathName ? formatPathCall(pathName, pointById.get(item.pointId), item.timeout) : "";
    })
    .filter(Boolean)
    .join("\n");

  return `${pathDeclarations || "// Add paths in the editor before exporting."}

autonSequence(Alliance.${alliance})${builderCalls ? `\n${builderCalls}` : ""}`;
};

const findMatchingParen = (contents: string, openParenIndex: number) => {
  let depth = 0;
  for (let i = openParenIndex; i < contents.length; i++) {
    const char = contents[i];
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (depth === 0) return i;
  }
  return -1;
};

const splitTopLevelArgs = (contents: string) => {
  const args: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < contents.length; i++) {
    const char = contents[i];
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "," && depth === 0) {
      const arg = contents.slice(start, i).trim();
      if (arg) args.push(arg);
      start = i + 1;
    }
  }

  const finalArg = contents.slice(start).trim();
  if (finalArg) args.push(finalArg);
  return args;
};

const parseKotlinPose = (arg: string, savedPoses: SavedPose[]): ParsedPoseReference | null => {
  const poseReferenceMatch = arg.match(/\bPoses\.([A-Za-z_][A-Za-z0-9_]*)\b/);
  if (poseReferenceMatch) {
    const savedPose = findSavedPose(savedPoses, poseReferenceMatch[1]);
    if (savedPose) {
      const normalizedCoords = toNormalizedCoords(savedPose.x, savedPose.y);
      return {
        ...normalizedCoords,
        heading: savedPose.heading ?? 0,
        poseName: savedPoseVariable(savedPose),
      };
    }
  }

  const match = arg.match(/Pose\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  if (!match) return null;

  const headingMatch = arg.match(/Pose\s*\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*,\s*(-?\d+(?:\.\d+)?)/);
  return {
    ...toNormalizedCoords(Number(match[1]), Number(match[2])),
    heading: normalizeHeading(headingMatch ? Number(headingMatch[1]) : 0),
  };
};

// Keep arbitrary Kotlin expressions opaque to the geometry and action parsers.
// A modifier may contain nested lambdas, calls, comments, or quoted delimiters.
const extractModifierCalls = (source: string) => {
  const calls: string[] = [];
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\.\s*modifiers\s*[{(]|[{}()]/g;
  let contents = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(source))) {
    if (match[0].startsWith("/")) {
      contents += source.slice(cursor, match.index) + " ";
      cursor = tokens.lastIndex;
      continue;
    }
    if (!match[0].startsWith(".")) continue;
    const start = match.index;
    const open = match[0].at(-1);
    const close = open === "{" ? "}" : ")";
    let depth = 1;
    while (depth && (match = tokens.exec(source))) {
      const delimiter = match[0].at(-1);
      if (match[0].startsWith("/") || match[0].startsWith('"') || match[0].startsWith("'")) continue;
      if (delimiter === open) depth++;
      if (delimiter === close) depth--;
    }
    if (depth) return null;
    contents += source.slice(cursor, start) + `.modifiers(${calls.length})`;
    cursor = tokens.lastIndex;
    calls.push(source.slice(start, cursor));
  }
  return { contents: contents + source.slice(cursor), calls };
};

function formatModifiers(source: string | undefined, scope: "segment" | "path") {
  if (!source) return "";
  const extracted = extractModifierCalls(source);
  if (!extracted?.calls.length) return source;
  return extracted.calls.map((call, index) => {
    const prefix = scope === "segment" && index === 0 ? "" : "\n    ";
    const open = call.indexOf("{");
    // Leave legacy argument calls and whitespace-sensitive raw strings untouched.
    if (!call.endsWith("}") || call.includes('"""')) return prefix + call;
    const lines = call.slice(open + 1, -1).replace(/\r\n/g, "\n").split("\n");
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines.at(-1)?.trim()) lines.pop();
    const indent = Math.min(...lines.filter(line => line.trim()).map(line => line.length - line.trimStart().length));
    const body = lines.map(line => line.trim() ? "        " + line.slice(indent).trimEnd() : "").join("\n");
    return prefix + ".modifiers {\n" + body + "\n    }";
  }).join("");
}

export const parsePathPlannerKotlin = (source: string, savedPoses: SavedPose[] = []): ParsedKotlinAuton | null => {
  const extracted = extractModifierCalls(source);
  if (!extracted) return null;
  const { contents, calls } = extracted;

  // Read only calls chained to this constructor or path reference.
  const readChain = (text: string, offset: number) => {
    let modifiers = "";
    let heading: { name: string; args: string } | undefined;
    const method = /\s*\.\s*(\w+)\s*\(/y;
    method.lastIndex = offset;
    let match: RegExpExecArray | null;
    while ((match = method.exec(text))) {
      const end = findMatchingParen(text, method.lastIndex - 1);
      if (end < 0) break;
      if (match[1] === "modifiers") {
        modifiers += calls[Number(text.slice(method.lastIndex, end))] ?? "";
      } else if (match[1].endsWith("Heading")) {
        heading = { name: match[1], args: text.slice(method.lastIndex, end) };
      }
      method.lastIndex = end + 1;
    }
    return { modifiers, heading };
  };

  type ParsedBuilderCall =
    | { kind: "path"; pathName: string; triggers: PathActionTrigger[]; modifiers: string; timeout?: number }
    | {
        kind: "action";
        id: string;
        name: string;
        mode: AutonActionMode;
        timeout: number;
      };
  type ParsedPath = {
    name: string;
    modifiers: string;
    curves: Array<{
      modifiers: string;
      pathGeometry: "linear" | "spline";
      poses: ParsedPoseReference[];
    }>;
    headingMode: HeadingInterpolation;
    constantHeading: number;
    startHeading: number;
    endHeading: number;
    linearStartT: number;
    linearEndT: number;
    tangentReversed: boolean;
  };

  const pathDefinitions = new Map<string, ParsedPath>();
  const pathRegex = /val\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*Path\s*\(/g;
  let pathMatch: RegExpExecArray | null;

  while ((pathMatch = pathRegex.exec(contents)) !== null) {
    const name = pathMatch[1];
    const openParenIndex = contents.indexOf("(", pathMatch.index);
    const closeParenIndex = findMatchingParen(contents, openParenIndex);
    if (closeParenIndex < 0) continue;

    const args = splitTopLevelArgs(contents.slice(openParenIndex + 1, closeParenIndex));
    const curves = args.flatMap((arg) => {
      const curveMatch = arg.match(/^\s*(Linear|Spline)\s*\(/);
      if (!curveMatch) return [];
      const curveOpenParenIndex = arg.indexOf("(", curveMatch.index ?? 0);
      const curveCloseParenIndex = findMatchingParen(arg, curveOpenParenIndex);
      if (curveCloseParenIndex < 0) return [];
      const poses = splitTopLevelArgs(arg.slice(curveOpenParenIndex + 1, curveCloseParenIndex))
        .map((poseArg) => parseKotlinPose(poseArg, savedPoses));
      const expectedPoseCount = curveMatch[1] === "Linear" ? 2 : 4;
      if (poses.length !== expectedPoseCount || poses.some((pose) => pose === null)) return [];
      return [{
        pathGeometry: curveMatch[1] === "Linear" ? "linear" as const : "spline" as const,
        poses: poses as ParsedPoseReference[],
        modifiers: readChain(arg, curveCloseParenIndex + 1).modifiers,
      }];
    });
    if (curves.length === 0 || curves.length !== args.length) {
      pathRegex.lastIndex = closeParenIndex + 1;
      continue;
    }
    const { heading, modifiers } = readChain(contents, closeParenIndex + 1);

    let headingMode: HeadingInterpolation = "constant";
    let constantHeading = 0;
    let startHeading = 0;
    let endHeading = 0;
    let linearStartT = 0;
    let linearEndT = 1;
    let tangentReversed = false;

    if (heading?.name === "linearHeading") {
      headingMode = "linear";
      const values = heading.args
        .split(",")
        .map((value) => parseFloat(value.trim()))
        .filter((value) => !Number.isNaN(value));
      startHeading = normalizeHeading(values[0] ?? 0);
      endHeading = normalizeHeading(values[1] ?? 0);
      linearStartT = Math.max(0, Math.min(1, values[2] ?? 0));
      linearEndT = Math.max(0, Math.min(1, values[3] ?? 1));
    } else if (heading?.name === "tangentHeading" || heading?.name === "reversedTangentHeading") {
      headingMode = "tangential";
      tangentReversed = heading.name === "reversedTangentHeading";
    } else if (heading?.name === "constantHeading") {
      const value = parseFloat(heading.args.trim());
      constantHeading = normalizeHeading(Number.isNaN(value) ? 0 : value);
    }

    pathDefinitions.set(name, { name, curves, modifiers, headingMode, constantHeading, startHeading, endHeading, linearStartT, linearEndT, tangentReversed });
    pathRegex.lastIndex = closeParenIndex + 1;
  }

  const builderCalls: ParsedBuilderCall[] = [];
  const builderCallRegex = /\.(path|submit|remove|run|wait)\s*\(/g;
  let builderCallMatch: RegExpExecArray | null;

  while ((builderCallMatch = builderCallRegex.exec(contents)) !== null) {
    const method = builderCallMatch[1];
    const openParenIndex = contents.indexOf("(", builderCallMatch.index);
    const closeParenIndex = findMatchingParen(contents, openParenIndex);
    if (closeParenIndex < 0) continue;

    const callContents = contents.slice(openParenIndex + 1, closeParenIndex);
    const args = splitTopLevelArgs(callContents);
    if (method === "path") {
      const pathArg = args[0]?.replace(/^path\s*=\s*/, "") ?? "";
      const pathName = pathArg.match(/\b([A-Za-z_][A-Za-z0-9_]*)\b/)?.[1];
      if (pathName) {
        const triggers: PathActionTrigger[] = [...callContents.matchAll(/\.(submitAt|removeAt)\s*\(([^)]*)\)/g)]
          .map((triggerMatch) => {
            const triggerArgs = splitTopLevelArgs(triggerMatch[2]);
            const t = Number.parseFloat(triggerArgs[0] ?? "0");
            const actionName = triggerArgs[1]?.match(/\bActions\.([A-Za-z_][A-Za-z0-9_]*)\b/)?.[1] ?? "ACTION";
            return {
              id: generateId(),
              mode: triggerMatch[1] === "submitAt" ? "submit" as const : "remove" as const,
              t: Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0,
              actionName,
            };
          });
        const { modifiers } = readChain(pathArg, pathArg.indexOf(pathName) + pathName.length);
        const seconds = Number(args[1]?.replace(/^timeoutSeconds\s*=\s*/, "") || undefined);
        const timeout = Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
        builderCalls.push({ kind: "path", pathName, triggers, modifiers, timeout });
      }
      builderCallRegex.lastIndex = closeParenIndex + 1;
      continue;
    }

    if (method === "wait") {
      const seconds = Number(args[0]?.replace(/^seconds\s*=\s*/, "") || undefined);
      if (Number.isFinite(seconds) && seconds >= 0) {
        builderCalls.push({ kind: "action", id: generateId(), name: "ACTION", mode: "wait", timeout: seconds });
      }
      builderCallRegex.lastIndex = closeParenIndex + 1;
      continue;
    }

    const actionName = args[0]?.match(/\bActions\.([A-Za-z_][A-Za-z0-9_]*)\b/)?.[1];
    if (!actionName) {
      builderCallRegex.lastIndex = closeParenIndex + 1;
      continue;
    }

    const mode = method as AutonActionMode;
    const timeout = mode === "run" ? Number.parseFloat(args[1] ?? "0") : 0;
    builderCalls.push({
      kind: "action" as const,
      id: generateId(),
      name: actionName,
      mode,
      timeout: Number.isFinite(timeout) ? timeout : 0,
    });
    builderCallRegex.lastIndex = closeParenIndex + 1;
  }
  // One entry per path call rather than per path name. A cycling auton
  // follows the same declared path several times, and keying any of this by name
  // collapses those calls onto whichever point was built last, so the sequence
  // ends up driving a path the robot is not standing at the start of.
  type FollowedPath = { path: ParsedPath; triggers: PathActionTrigger[] };
  const followedPaths = builderCalls
    .filter((call) => call.kind === "path")
    .map((call) => {
      const path = pathDefinitions.get(call.pathName);
      return { path: path && { ...path, modifiers: path.modifiers + call.modifiers }, triggers: call.triggers };
    })
    .filter((followed): followed is FollowedPath => Boolean(followed.path));
  const orderedPaths: FollowedPath[] =
    followedPaths.length > 0
      ? followedPaths
      : [...pathDefinitions.values()].map((path) => ({ path, triggers: [] as PathActionTrigger[] }));

  const hasWait = builderCalls.some(call => call.kind === "action" && call.mode === "wait");
  if (!orderedPaths.length && !hasWait) return null;

  const firstStart = orderedPaths[0]?.path.curves[0]?.poses[0];
  const importedPoints: Point[] = [
    {
      id: INITIAL_POINT_ID,
      nx: firstStart?.nx ?? 0.5,
      ny: firstStart?.ny ?? 0.5,
      color: seededColor(INITIAL_POINT_ID),
      locked: true,
      heading: firstStart?.heading ?? 0,
      poseName: firstStart?.poseName,
    },
  ];

  // Indexed by follow position so it stays aligned with orderedPaths, including
  // the entries below that produce no point at all.
  const pathPointIdsByFollowIndex: Array<string | null> = [];
  orderedPaths.forEach(({ path, triggers }) => {
    const importedSegments = path.curves.map((curve) => {
      const startPose = curve.poses[0];
      const endPose = curve.poses.at(-1)!;
      return {
        id: generateId(),
        nx: endPose.nx,
        ny: endPose.ny,
        poseName: endPose.poseName,
        pathGeometry: curve.pathGeometry,
        segmentModifiers: curve.modifiers || undefined,
        ...(curve.pathGeometry === "spline"
          ? {
              startControlOffsetNx: curve.poses[1].nx - startPose.nx,
              startControlOffsetNy: curve.poses[1].ny - startPose.ny,
              endControlOffsetNx: endPose.nx - curve.poses[2].nx,
              endControlOffsetNy: endPose.ny - curve.poses[2].ny,
            }
          : {}),
      };
    });
    const endPose = path.curves.at(-1)?.poses.at(-1);
    if (!endPose) {
      pathPointIdsByFollowIndex.push(null);
      return;
    }
    const finalSegment = importedSegments.at(-1)!;

    const pointId = generateId();
    pathPointIdsByFollowIndex.push(pointId);
    importedPoints.push({
      id: pointId,
      name: path.name,
      nx: endPose.nx,
      ny: endPose.ny,
      poseName: endPose.poseName,
      color: seededColor(`path:${path.name}`),
      locked: false,
      headingMode: path.headingMode,
      constantHeading: path.constantHeading,
      startHeading: path.startHeading,
      endHeading: path.endHeading,
      linearStartT: path.linearStartT,
      linearEndT: path.linearEndT,
      tangentReversed: path.tangentReversed,
      pathGeometry: finalSegment.pathGeometry,
      segmentId: finalSegment.id,
      segmentModifiers: finalSegment.segmentModifiers,
      pathModifiers: path.modifiers || undefined,
      startControlOffsetNx: finalSegment.startControlOffsetNx,
      startControlOffsetNy: finalSegment.startControlOffsetNy,
      endControlOffsetNx: finalSegment.endControlOffsetNx,
      endControlOffsetNy: finalSegment.endControlOffsetNy,
      controlPoints: importedSegments.slice(0, -1),
      controlsExpanded: true,
      actionsExpanded: triggers.length > 0,
      actionTriggers: [...triggers].sort((a, b) => a.t - b.t),
    });
  });

  // Walks the follow calls in step with the points built above. A call naming a
  // path that was never declared built no point, so it consumes no position.
  let followIndex = 0;
  const sequenceItems = builderCalls.length > 0
    ? builderCalls
        .map((call): AutonSequenceItem | null => {
          if (call.kind === "action") return call;
          if (!pathDefinitions.has(call.pathName)) return null;
          const pointId = pathPointIdsByFollowIndex[followIndex] ?? null;
          followIndex += 1;
          return pointId ? { id: generateId(), kind: "path", pointId, timeout: call.timeout } : null;
        })
        .filter((item): item is AutonSequenceItem => item !== null)
    : importedPoints.slice(1).map((point) => ({ id: generateId(), kind: "path" as const, pointId: point.id }));

  return importedPoints.length > 1 || hasWait
    ? {
        points: importedPoints,
        sequenceItems,
        alliance: parseAutonAlliance(contents),
      }
    : null;
};
