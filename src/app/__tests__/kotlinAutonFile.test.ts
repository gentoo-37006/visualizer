import { describe, expect, it } from "vitest";
import { applyPathSegments, getPathSegments } from "../plannerUtils";
import {
  parsePathPlannerKotlin,
  parseSavedPosesKotlin,
  serializePathPlannerKotlin,
  serializeSavedPosesKotlin,
  resolveSavedPose,
  type SavedPose,
} from "../kotlinAutonFile";

/**
 * Exports are the product this tool exists to produce, and teams re-import them
 * to keep editing. Anything the exporter can write, the parser has to read back
 * into the same auton, or a round trip quietly rewrites a team's auton.
 */
const roundTrip = (source: string, savedPoses: SavedPose[] = []) => {
  const parsed = parsePathPlannerKotlin(source, savedPoses);
  expect(parsed, "source should parse").not.toBeNull();
  return serializePathPlannerKotlin(parsed!.points, savedPoses, parsed!.sequenceItems, {
    alliance: parsed!.alliance,
  });
};

describe("path planner kotlin round trip", () => {
  it("aligns segment and path modifiers and keeps waits between timed paths", () => {
    const source = `    val route = Path(
        Linear(Pose(0.0, 0.0), Pose(10.0, 0.0)).modifiers {
            maxVelocityConstraint at 20.0
        },
    ).reversedTangentHeading()
    val reset = Path(Linear(Pose(10.0, 0.0), Pose(0.0, 0.0))).constantHeading(0.0).modifiers {
            maxVelocityConstraint at 25.0
        }
    autonSequence(Alliance.RED).path(route, 2.0).wait(2.0).path(reset, 6.0)`;
    const output = roundTrip(source);
    expect(output).toContain("    ).modifiers {\n        maxVelocityConstraint at 20.0\n    },\n).reversedTangentHeading()");
    expect(output).toContain(").constantHeading(0.0)\n    .modifiers {\n        maxVelocityConstraint at 25.0\n    }");
    expect(output).toContain("    .path(route, 2.0)\n    .wait(2.0)\n    .path(reset, 6.0)");
    expect(roundTrip(output)).toBe(output);
  });

  it("round trips waits without a path or an action name", () => {
    const output = roundTrip("autonSequence(Alliance.RED).wait(seconds = 0.125).wait(0.0)");
    expect(output).toContain(".wait(0.125)\n    .wait(0.0)");
    expect(roundTrip(output)).toBe(output);
  });

  it("preserves path timeouts with or without triggers and drops explicit zeros", () => {
    const source = "val route = Path(Linear(Pose(0.0, 0.0), Pose(12.0, 0.0))).tangentHeading()\nautonSequence(Alliance.RED)";
    expect(roundTrip(source + ".path(route, 0.0)")).toBe(roundTrip(source + ".path(route)"));
    expect(roundTrip(source + ".path(route, 2.0)")).toContain(".path(route, 2.0)");
    const output = roundTrip(source + ".path(path = route.submitAt(0.5, Actions.INTAKE), timeoutSeconds = 1.25)");
    expect(output).toMatch(/\.submitAt\(0\.5, Actions\.INTAKE\),\s+1\.25\s*\)/);
    expect(roundTrip(output)).toBe(output);
  });

  it("preserves independently adjusted tangent lengths between two lines", () => {
    const output = roundTrip(`val route = Path(
    Linear(Pose(0.0, 0.0), Pose(12.0, 0.0)),
    Spline(Pose(12.0, 0.0), Pose(14.0, 0.0), Pose(25.0, 5.0), Pose(25.0, 12.0)),
    Linear(Pose(25.0, 12.0), Pose(25.0, 24.0)),
).tangentHeading()
autonSequence(Alliance.RED).path(route)`);
    expect(output).toContain("Pose(14.0, 0.0)");
    expect(output).toContain("Pose(25.0, 5.0)");
    expect(roundTrip(output)).toBe(output);
  });

  it("keeps Kotlin modifiers on their original paths and segments through edits", () => {
    const first = ".modifiers { maxVelocityConstraint at 10.0 }";
    const last = `.modifiers {
        // Delimiters in comments must be ignored: } )
        maxVelocityConstraint at limits.getOrElse("}") { minOf(10.0, speed) }
    }`;
    const path = ".modifiers { pathSkip at false }.modifiers { brakeAtEnd at true }";
    const source = `val approach = Path(
    Linear(Pose(0.0, 0.0), Pose(10.0, 0.0))${first},
    Spline(Pose(10.0, 0.0), Pose(20.0, 0.0), Pose(30.0, 0.0), Pose(40.0, 0.0))${last},
)${path}.linearHeading(0.0, 90.0)
val park = Path(Linear(Pose(40.0, 0.0), Pose(50.0, 0.0))).tangentHeading()
autonSequence(Alliance.BLUE)
    .path(approach.submitAt(0.5, Actions.INTAKE))
    .path(park)`;
    const parsed = parsePathPlannerKotlin(source)!;
    const point = parsed.points[1];
    const segments = getPathSegments(point);
    segments[1].nx = 0.8;
    parsed.points[1] = applyPathSegments(point, segments);
    const output = serializePathPlannerKotlin(parsed.points, [], parsed.sequenceItems, parsed);
    expect(output).toContain(").modifiers {\n        maxVelocityConstraint at 10.0\n    },");
    expect(output).toContain(`)${last},`);
    expect(output).toContain(`).linearHeading(0.0, 90.0)
    .modifiers {
        pathSkip at false
    }
    .modifiers {
        brakeAtEnd at true
    }`);
    expect(output).toContain(".submitAt(0.5, Actions.INTAKE)");
    expect(output.match(/\.modifiers/g)).toHaveLength(4);
    expect(roundTrip(output)).toBe(output);
  });

  it("isolates modifiers on repeated path calls and preserves older modifier arguments", () => {
    const source = `val loop = Path(Linear(Pose(0.0, 0.0), Pose(10.0, 0.0)))
    .constantHeading(0.0) // .modifiers { ignored }
    .modifiers(foresightConfig.pathSkip.at(false))
autonSequence(Alliance.RED)
    .path(loop.modifiers { maxVelocityConstraint at 10.0 })
    .path(loop.modifiers { maxVelocityConstraint at 20.0 })`;
    const output = roundTrip(source);
    const paths = parsePathPlannerKotlin(output)!.points.slice(1);
    expect(paths.map((point) => point.pathModifiers)).toEqual([10, 20].map((limit) =>
      `.modifiers(foresightConfig.pathSkip.at(false)).modifiers {\n        maxVelocityConstraint at ${limit}.0\n    }`
    ));
  });

  it("preserves pose coordinates and headings to the hundredth", () => {
    const source = `val precise = Path(
    Spline(
        Pose(0.02, 0.0, 0.02),
        Pose(5.12, 3.33),
        Pose(10.42, -3.95),
        Pose(12.34, -8.79),
    ),
).constantHeading(10.12)

autonSequence(Alliance.RED)
    .path(precise)`;
    const savedPoses: SavedPose[] = [{ name: "ORIGIN", x: 0, y: 0, heading: 0 }];
    expect(roundTrip(source, savedPoses)).toBe(source);
    expect(serializeSavedPosesKotlin([{ name: "PRECISE", x: 12.34, y: -8.79, heading: 10.12 }]))
      .toBe("val START_PRECISE = Pose(12.34, -8.79, 10.12)");
  });
  it("omits only the zero timeout argument when exporting run actions", () => {
    const source = `val toBasket = Path(
    Linear(
        Pose(0.0, 0.0),
        Pose(24.0, 0.0),
    ),
).constantHeading(0.0)

autonSequence(Alliance.RED)
    .path(toBasket)
    .run(Actions.INTAKE, 0.0)
    .run(Actions.DEPOSIT, 1.5)`;

    const exported = roundTrip(source);
    expect(exported).toBe(source.replace("Actions.INTAKE, 0.0", "Actions.INTAKE"));
    expect(roundTrip(exported)).toBe(exported);
  });

  it("preserves the manual start heading even when its coordinates match a saved pose", () => {
    const savedPoses: SavedPose[] = [{ name: "ORIGIN", x: 0, y: 0, heading: 0 }];
    const points = [
      { id: "init-point", nx: 0.5, ny: 0.5, color: "#fff", locked: true, heading: -75 },
      { id: "path", nx: 0.75, ny: 0.5, color: "#fff", locked: false, constantHeading: 30 },
    ];

    const output = serializePathPlannerKotlin(points, savedPoses);
    expect(output).toContain("Pose(0.0, 0.0, -75.0)");
    expect(output).toContain("constantHeading(30.0)");
    expect(parsePathPlannerKotlin(output, savedPoses)?.points[0].heading).toBe(-75);
    expect(roundTrip(output, savedPoses)).toBe(output);
  });

  it("preserves mixed segments, headings, triggers and sequence order", () => {
    const source = `val toBasket = Path(
    Spline(
        Pose(-60.0, -36.0),
        Pose(-48.0, -28.0),
        Pose(-36.0, -24.0),
        Pose(-24.0, -12.0),
    ),
    Linear(
        Pose(-24.0, -12.0),
        Pose(12.0, 24.0),
    ),
).constantHeading(45.0)

val toSub = Path(
    Spline(
        Pose(12.0, 24.0),
        Pose(24.0, 28.0),
        Pose(36.0, 32.0),
        Pose(48.0, 36.0),
    ),
).linearHeading(45.0, -90.0, 0.2, 0.8)

val park = Path(
    Spline(
        Pose(48.0, 36.0),
        Pose(52.0, 4.0),
        Pose(56.0, -28.0),
        Pose(60.0, -60.0),
    ),
).reversedTangentHeading()

autonSequence(Alliance.RED)
    .path(
        toBasket
            .submitAt(0.3, Actions.INTAKE)
            .removeAt(0.9, Actions.INTAKE)
    )
    .run(Actions.DEPOSIT, 1.5)
    .path(toSub)
    .submit(Actions.LIFT)
    .path(park)
    .remove(Actions.LIFT)`;

    expect(roundTrip(source)).toBe(source);
  });

  it("keeps tangential headings distinct from their reversed form", () => {
    const source = `val forward = Path(
    Spline(
        Pose(0.0, 0.0),
        Pose(8.0, 0.0),
        Pose(16.0, 0.0),
        Pose(24.0, 0.0),
    ),
).tangentHeading()

autonSequence(Alliance.BLUE)
    .path(forward)`;

    expect(roundTrip(source)).toBe(source);
    expect(roundTrip(source)).not.toContain("reversedTangentHeading");
  });

  it("omits the linear t-range when it spans the whole path", () => {
    const source = `val sweep = Path(
    Spline(
        Pose(0.0, 0.0),
        Pose(8.0, 8.0),
        Pose(16.0, 16.0),
        Pose(24.0, 24.0),
    ),
).linearHeading(0.0, 90.0)

autonSequence(Alliance.BLUE)
    .path(sweep)`;

    expect(roundTrip(source)).toBe(source);
  });

  it("round trips named start poses instead of inlining their coordinates", () => {
    const savedPoses: SavedPose[] = [{ name: "BASKET", x: -60, y: -60, heading: 45 }];
    const source = `val leave = Path(
    Spline(
        Poses.START_BASKET,
        Pose(-40.0, -40.0),
        Pose(-20.0, -20.0),
        Pose(0.0, 0.0),
    ),
).constantHeading(0.0)

autonSequence(Alliance.BLUE)
    .path(leave)`;

    expect(roundTrip(source, savedPoses)).toBe(source);
  });

  it("rejects kotlin that is not an auton export", () => {
    expect(parsePathPlannerKotlin("class Robot { fun main() {} }", [])).toBeNull();
    expect(parsePathPlannerKotlin("", [])).toBeNull();
  });

  it("does not accept the removed flattened v2 path syntax", () => {
    const source = `val legacy = Path(Pose(0.0, 0.0), Pose(24.0, 0.0)).constantHeading(0.0)

autonSequence(Alliance.BLUE)
    .path(legacy)`;

    expect(parsePathPlannerKotlin(source)).toBeNull();
  });

  it("sanitises path names that are not valid kotlin identifiers", () => {
    const contents = serializePathPlannerKotlin(
      [
        { id: "init-point", nx: 0.5, ny: 0.5, color: "#fff", locked: true, heading: 0 },
        { id: "a", name: "to basket!", nx: 0.6, ny: 0.6, color: "#fff", locked: false },
      ],
      [],
      [{ id: "s", kind: "path", pointId: "a" }]
    );

    expect(contents).toContain("val toBasket = Path(");
    expect(contents).not.toContain("to basket!");
  });

  it("gives duplicate path names unique kotlin identifiers", () => {
    const contents = serializePathPlannerKotlin(
      [
        { id: "init-point", nx: 0.5, ny: 0.5, color: "#fff", locked: true, heading: 0 },
        { id: "a", name: "score", nx: 0.6, ny: 0.6, color: "#fff", locked: false },
        { id: "b", name: "score", nx: 0.7, ny: 0.7, color: "#fff", locked: false },
      ],
      [],
      [
        { id: "s1", kind: "path", pointId: "a" },
        { id: "s2", kind: "path", pointId: "b" },
      ]
    );

    expect(contents).toContain("val score = Path(");
    expect(contents).toContain("val score2 = Path(");
  });

  it("exports and imports each segment's own geometry", () => {
    const contents = serializePathPlannerKotlin(
      [
        { id: "init-point", nx: 0.5, ny: 0.5, color: "#fff", locked: true, heading: 0 },
        {
          id: "a",
          name: "direct",
          nx: 0.75,
          ny: 0.5,
          color: "#fff",
          locked: false,
          pathGeometry: "spline",
          segmentId: "final",
          controlPoints: [{ id: "first", nx: 0.6, ny: 0.4, pathGeometry: "linear" }],
        },
      ],
      [],
      [{ id: "s", kind: "path", pointId: "a" }]
    );

    expect(contents).toContain("Linear(");
    expect(contents).toContain("Spline(");
    expect(contents.match(/Pose\(/g)).toHaveLength(6);
    const importedPath = parsePathPlannerKotlin(contents)?.points[1];
    expect(importedPath?.pathGeometry).toBe("spline");
    expect(importedPath?.controlPoints?.[0].pathGeometry).toBe("linear");
    expect(importedPath?.controlPoints).toHaveLength(1);
  });
});

describe("robot dimensions and saved poses", () => {
  it("uses manual robot dimensions for direct Pose declarations", () => {
    expect(
      parseSavedPosesKotlin(
        `val START_WALL = Pose(-72.0 + Constants.HALF_WIDTH, 0.0, 90.0)`,
        { width: 18, length: 16 }
      )
    ).toMatchObject([{ name: "START_WALL", kotlinName: "START_WALL", x: -63, y: 0, heading: 90 }]);
  });

  it("parses start poses defined from field-coordinate constraints", () => {
    const poses = parseSavedPosesKotlin(
      `private val NORTH_WALL = Vertical(HALF_FIELD_SIZE, Offset.NEG)
private val EAST_WALL = Horizontal(HALF_FIELD_SIZE, Offset.NEG)
private val SOUTH_WALL = Vertical(-HALF_FIELD_SIZE, Offset.POS)
private val WEST_WALL = Horizontal(-HALF_FIELD_SIZE, Offset.POS)

val START_RED_DEFAULT = startPose(
    WEST_WALL,
    NORTH_WALL,
    Heading.SOUTH
)
val START_BLUE_DEFAULT = startPose(
    EAST_WALL,
    SOUTH_WALL,
    Heading.NORTH
)`,
      { width: 18, length: 20 }
    );

    expect(poses).toMatchObject([
      { name: "RED_DEFAULT", x: -61.675, y: 60.675, heading: 180 },
      { name: "BLUE_DEFAULT", x: 61.675, y: -60.675, heading: 0 },
    ]);
  });

  it("parses biobuzz start poses using imported Pose companion walls", () => {
    const source = `package org.firstinspires.ftc.teamcode.config

import gentoo.myrelib.math.Pose
import gentoo.myrelib.math.Pose.Companion.EAST_WALL
import gentoo.myrelib.math.Pose.Companion.NORTH_WALL
import gentoo.myrelib.math.Pose.Companion.SOUTH_WALL
import gentoo.myrelib.math.Pose.Companion.WEST_WALL
import gentoo.myrelib.math.Pose.Heading
import gentoo.myrelib.math.Pose.Horizontal
import gentoo.myrelib.math.Pose.Offset
import gentoo.myrelib.math.Pose.Vertical
import org.firstinspires.ftc.teamcode.Robot

object Poses {
    val START_RED_DEFAULT = startPose(WEST_WALL, NORTH_WALL, Heading.SOUTH,)
    val START_RED_CLOSE = startPose(Horizontal(-24.0, Offset.POS), SOUTH_WALL, Heading.SOUTH,)
    val START_BLUE_DEFAULT = startPose(EAST_WALL, SOUTH_WALL, Heading.NORTH,)
    val START_BLUE_CLOSE = startPose(Horizontal(24.0, Offset.NEG), NORTH_WALL, Heading.NORTH,)

    fun startPose(horizontal: Horizontal, vertical: Vertical, heading: Heading): Pose =
        Pose.startPose(horizontal, vertical, heading, Robot.HALF_LENGTH, Robot.HALF_WIDTH)
}`;

    expect(parseSavedPosesKotlin(source)).toMatchObject([
      { name: "RED_DEFAULT", x: -62.675, y: 62.675, heading: 180 },
      { name: "RED_CLOSE", x: -16, y: -62.675, heading: 180 },
      { name: "BLUE_DEFAULT", x: 62.675, y: -62.675, heading: 0 },
      { name: "BLUE_CLOSE", x: 16, y: 62.675, heading: 0 },
    ]);
    expect(parseSavedPosesKotlin(source, { width: 18, length: 20 })).toMatchObject([
      { name: "RED_DEFAULT", x: -61.675, y: 60.675, heading: 180 },
      { name: "RED_CLOSE", x: -15, y: -60.675, heading: 180 },
      { name: "BLUE_DEFAULT", x: 61.675, y: -60.675, heading: 0 },
      { name: "BLUE_CLOSE", x: 15, y: 60.675, heading: 0 },
    ]);
  });

  it("parses inline field coordinates and uses the heading-relative robot footprint", () => {
    const poses = parseSavedPosesKotlin(
      `val START_SIDEWAYS = startPose(
    Horizontal(-24.0, Offset.NEG),
    Vertical(-72.0, Offset.POS),
    Heading.EAST
)`,
      { width: 18, length: 20 }
    );

    expect(poses).toMatchObject([
      { name: "SIDEWAYS", x: -34, y: -63, heading: 90 },
    ]);
  });

  it("recognizes startPose declarations without requiring a START name", () => {
    const poses = parseSavedPosesKotlin(
      `val audienceSide: Pose = startPose(
    Horizontal(24.0, Offset.NONE),
    Vertical(48.0, Offset.NEG),
    Heading.WEST
)`,
      { width: 18, length: 20 }
    );

    expect(poses).toMatchObject([
      { name: "audienceSide", kotlinName: "audienceSide", x: 24, y: 39, heading: -90 },
    ]);

    const auton = `val path1 = Path(
    Linear(
        Poses.audienceSide,
        Pose(0.0, 0.0),
    ),
).constantHeading(0.0)

autonSequence(Alliance.BLUE)
    .path(path1)`;
    expect(roundTrip(auton, poses)).toContain("Poses.audienceSide");
  });

  it("keeps the precision of a trigger's t through a round trip", () => {
    const source = `val toBasket = Path(
    Linear(
        Pose(0.0, 0.0),
        Pose(24.0, 0.0),
    ),
).constantHeading(0.0)

autonSequence(Alliance.BLUE)
    .path(
        toBasket
            .submitAt(0.35, Actions.LIFT)
            .removeAt(0.875, Actions.INTAKE)
    )`;

    const output = roundTrip(source);
    expect(output).toContain("submitAt(0.35, Actions.LIFT)");
    expect(output).toContain("removeAt(0.875, Actions.INTAKE)");
  });

  it("keeps the precision of a linear heading's t window through a round trip", () => {
    const source = `val toBasket = Path(
    Linear(
        Pose(0.0, 0.0),
        Pose(24.0, 0.0),
    ),
).linearHeading(0.0, 90.0, 0.25, 0.75)

autonSequence(Alliance.BLUE)
    .path(toBasket)`;

    expect(roundTrip(source)).toContain("linearHeading(0.0, 90.0, 0.25, 0.75)");
  });

  it("gives a path followed more than once its own point each time", () => {
    // The usual FTC cycle: out and back, twice, reusing the declared paths.
    const source = `val toSample = Path(Linear(Pose(0.0, 0.0), Pose(36.0, 0.0))).constantHeading(0.0)

val toBasket = Path(Linear(Pose(36.0, 0.0), Pose(0.0, 24.0))).constantHeading(45.0)

autonSequence(Alliance.BLUE)
    .path(toSample)
    .path(toBasket)
    .path(toSample)
    .path(toBasket)`;

    const parsed = parsePathPlannerKotlin(source);
    const pathItems = parsed!.sequenceItems.filter((item) => item.kind === "path");
    const referenced = new Set(pathItems.map((item) => item.pointId));

    expect(pathItems).toHaveLength(4);
    // Every path call needs its own point, or the sequence drives a path the
    // robot is not standing at the start of.
    expect(referenced.size).toBe(4);
    expect(parsed!.points.slice(1).every((point) => referenced.has(point.id))).toBe(true);
  });

  it("keeps each path call's own triggers when a path is reused", () => {
    const source = `val loop = Path(Linear(Pose(0.0, 0.0), Pose(24.0, 0.0))).constantHeading(0.0)

autonSequence(Alliance.BLUE)
    .path(
        loop
            .submitAt(0.2, Actions.FIRST)
    )
    .path(
        loop
            .submitAt(0.8, Actions.SECOND)
    )`;

    const parsed = parsePathPlannerKotlin(source);
    const triggerNames = parsed!.points.slice(1).map((point) =>
      (point.actionTriggers ?? []).map((trigger) => trigger.actionName)
    );

    expect(triggerNames).toEqual([["FIRST"], ["SECOND"]]);
  });

  it("round trips a reused path without rewriting the sequence", () => {
    const source = `val loop = Path(
    Linear(
        Pose(0.0, 0.0),
        Pose(24.0, 0.0),
    ),
).constantHeading(0.0)

autonSequence(Alliance.BLUE)
    .path(loop)
    .path(loop)`;

    // Re-exporting must at least be stable: a second trip cannot keep mutating it.
    const once = roundTrip(source);
    const twice = roundTrip(once);
    expect(twice).toBe(once);
  });

});

 describe("saved pose definitions", () => {
  it("imports the rotated flower poses and preserves their expressions", () => {
    const source = `val FLOWER_NORTH = Pose(-24.0, 58.5)
val FLOWER_EAST = FLOWER_NORTH.rotate(90.0)
val FLOWER_SOUTH = FLOWER_NORTH.rotate(180.0)
val FLOWER_WEST = FLOWER_NORTH.rotate(270.0)`;
    const poses = parseSavedPosesKotlin(source);
    expect(poses).toMatchObject([
      { kotlinName: "FLOWER_NORTH", x: -24, y: 58.5, heading: 0 },
      { kotlinName: "FLOWER_EAST", x: 58.5, y: 24, heading: 0 },
      { kotlinName: "FLOWER_SOUTH", x: 24, y: -58.5, heading: 0 },
      { kotlinName: "FLOWER_WEST", x: -58.5, y: -24, heading: 0 },
    ]);
    expect(serializeSavedPosesKotlin(poses)).toBe(source);
    expect(parseSavedPosesKotlin(serializeSavedPosesKotlin(poses))).toEqual(poses);
  });

  it.each([
    ["90.0", 20, -10, 30],
    ["angle = 90.0", 20, -10, 30],
    ["90.0, true", 20, -10, 120],
    ["angle = 90.0, rotateTheta = true", 20, -10, 120],
    ["rotateTheta = true, angle = -90.0", -20, 10, -60],
    ["(45.0 + 45.0), rotateTheta = false", 20, -10, 30],
    ["450.0, true", 20, -10, 120],
  ])("supports rotate(%s) on constructors and aliases", (args, x, y, heading) => {
    const source = `val BASE = Pose(10.0, 20.0, 30.0)
val DIRECT = Pose(10.0, 20.0, 30.0).rotate(${args})
val NAMED = Poses.BASE.rotate(${args})`;
    const poses = parseSavedPosesKotlin(source);
    expect(poses.slice(1)).toMatchObject([{ x, y, heading }, { x, y, heading }]);
    expect(parseSavedPosesKotlin(serializeSavedPosesKotlin(poses))).toEqual(poses);
  });

  it("rotates arbitrary angles and composes rotations with reflections", () => {
    const poses = parseSavedPosesKotlin(`val DIAGONAL = Pose(10.0, 20.0, 30.0).rotate(45.0, true)
val CHAIN = DIAGONAL.mirrorX().rotate(-45.0).invert()`);
    expect(poses[0].x).toBeCloseTo(30 / Math.sqrt(2));
    expect(poses[0].y).toBeCloseTo(10 / Math.sqrt(2));
    expect(poses[0].heading).toBe(75);
    expect(poses[1].x).toBeCloseTo(-20);
    expect(poses[1].y).toBeCloseTo(-10);
    expect(poses[1].heading).toBe(-75);
    expect(parseSavedPosesKotlin(serializeSavedPosesKotlin(poses))).toEqual(poses);
  });

  it("does not retain unrotated start alignment after a rotation", () => {
    const poses = parseSavedPosesKotlin(`val START_BASE = startPose(WEST_WALL, NORTH_WALL, Heading.SOUTH)
val TURNED = START_BASE.rotate(90.0, true)`);
    expect(poses[1]).toMatchObject({ x: 62.675, y: 62.675, heading: -90 });
    expect(poses[1].start).toBeUndefined();
    expect(resolveSavedPose(poses[1], { width: 18, length: 20 })).toEqual(poses[1]);
    expect(parseSavedPosesKotlin(serializeSavedPosesKotlin(poses))).toEqual(poses);
  });

  it("skips invalid rotation arguments instead of importing untransformed values", () => {
    const source = `val BASE = Pose(10.0, 20.0)
val EMPTY = BASE.rotate()
val UNKNOWN = BASE.rotate(unknown)
val BAD_BOOL = BASE.rotate(90.0, maybe)
val EXTRA = BASE.rotate(90.0, true, false)
val DUPLICATE = BASE.rotate(90.0, angle = 45.0)
val CONSTRUCTOR = Pose(10.0, 20.0).rotate(angle = invalid)
val MIRROR_ARGS = BASE.mirrorX(90.0)`;
    expect(parseSavedPosesKotlin(source)).toHaveLength(1);
  });

  it("imports the mirrored and inverted shooting poses from Biobuzz", () => {
    const source = `val SHOOT_RED_CLOSE = Pose(-13.8, -59.0)
val SHOOT_RED_FAR = SHOOT_RED_CLOSE.mirrorX()
val SHOOT_BLUE_CLOSE = SHOOT_RED_CLOSE.invert()
val SHOOT_BLUE_FAR = SHOOT_RED_FAR.invert()`;
    const poses = parseSavedPosesKotlin(source);
    expect(poses).toMatchObject([
      { kotlinName: "SHOOT_RED_CLOSE", x: -13.8, y: -59, heading: 0 },
      { kotlinName: "SHOOT_RED_FAR", x: -13.8, y: 59, heading: 180 },
      { kotlinName: "SHOOT_BLUE_CLOSE", x: 13.8, y: 59, heading: 180 },
      { kotlinName: "SHOOT_BLUE_FAR", x: 13.8, y: -59, heading: 0 },
    ]);
    expect(serializeSavedPosesKotlin(poses)).toBe(source);
    expect(parseSavedPosesKotlin(serializeSavedPosesKotlin(poses))).toEqual(poses);
  });

  it.each([
    ["mirrorX()", 10, -20, 150],
    ["mirrorY()", -10, 20, -30],
    ["invert()", -10, -20, -150],
    ["mirrorX().mirrorY()", -10, -20, -150],
    ["mirrorY().invert()", 10, -20, 150],
    ["invert().invert()", 10, 20, 30],
  ])("applies %s to constructors and named poses", (mutation, x, y, heading) => {
    const source = `val BASE = Pose(10.0, 20.0, 30.0)
val DIRECT = Pose(10.0, 20.0, 30.0).${mutation}
val NAMED = Poses.BASE.${mutation}`;
    const poses = parseSavedPosesKotlin(source);
    expect(poses.slice(1)).toMatchObject([{ x, y, heading }, { x, y, heading }]);
    expect(parseSavedPosesKotlin(serializeSavedPosesKotlin(poses))).toEqual(poses);
  });

  it("resolves multi-line chains and dependent aliases in dependency order", () => {
    const source = `val LAST: Pose = SECOND.invert()
val SECOND = BASE
    .mirrorX ( )
    .mirrorY()
val BASE = Pose(10.0, 20.0, 30.0)`;
    const poses = parseSavedPosesKotlin(source);
    expect(poses).toMatchObject([
      { kotlinName: "BASE", x: 10, y: 20, heading: 30 },
      { kotlinName: "SECOND", x: -10, y: -20, heading: -150 },
      { kotlinName: "LAST", x: 10, y: 20, heading: 30 },
    ]);
    expect(parseSavedPosesKotlin(serializeSavedPosesKotlin(poses))).toEqual(poses);
  });

  it("preserves transformed start-pose alignment and dimension offsets", () => {
    const poses = parseSavedPosesKotlin(`val START_BASE = startPose(WEST_WALL, NORTH_WALL, Heading.SOUTH)
val START_MIRROR = START_BASE.mirrorY()
val START_DIRECT = startPose(WEST_WALL, NORTH_WALL, Heading.SOUTH).mirrorY()`);
    for (const pose of poses.slice(1)) {
      expect(pose).toMatchObject({ x: 62.675, y: 62.675, start: { horizontal: { reference: "EAST_WALL", offset: -1 }, facing: "SOUTH" } });
      expect(resolveSavedPose(pose, { width: 18, length: 20 })).toMatchObject({ x: 61.675, y: 60.675 });
    }
    expect(parseSavedPosesKotlin(serializeSavedPosesKotlin(poses))).toEqual(poses);
  });

  it("skips unsupported mutations, missing references, and cyclic aliases", () => {
    const poses = parseSavedPosesKotlin(`val BASE = Pose(10.0, 20.0)
val UNKNOWN = BASE.unsupported()
val PARTIAL = Pose(1.0, 2.0).mirrorX().unsupported()
val MISSING = ABSENT.mirrorY()
val CYCLE_A = CYCLE_B.invert()
val CYCLE_B = CYCLE_A.invert()`);
    expect(poses).toMatchObject([{ kotlinName: "BASE", x: 10, y: 20 }]);
  });

  it("imports regular poses and inverted aliases without renaming them", () => {
    const poses = parseSavedPosesKotlin("val SHOOT_RED = Pose(-12.2, -59.0)\nval SHOOT_BLUE = SHOOT_RED.invert()");
    expect(poses).toMatchObject([{ kotlinName: "SHOOT_RED", x: -12.2, y: -59, heading: 0 }, { kotlinName: "SHOOT_BLUE", x: 12.2, y: 59, heading: 180 }]);
    expect(serializeSavedPosesKotlin(poses)).toBe("val SHOOT_RED = Pose(-12.2, -59.0)\nval SHOOT_BLUE = SHOOT_RED.invert()");
    expect(parseSavedPosesKotlin(serializeSavedPosesKotlin(poses))).toEqual(poses);
  });
  it("resolves cached wall references to the new field edge while preserving explicit coordinates", () => {
    const wallPose: SavedPose = {
      name: "OLD",
      x: -64,
      y: 64,
      heading: 0,
      start: {
        horizontal: { value: -72, offset: 1, reference: "WEST_WALL" },
        vertical: { value: 72, offset: -1 },
        facing: "NORTH",
      },
    };
    expect(resolveSavedPose(wallPose, { width: 16, length: 16 })).toMatchObject({ x: -62.675, y: 64 });
  });

  it("retains start alignment and recalculates the sideways footprint", () => {
    const [pose] = parseSavedPosesKotlin("val START_SIDE = startPose(WEST_WALL, Vertical(24.0, Offset.NEG), Heading.EAST)");
    expect(pose.start).toEqual({ horizontal: { value: -70.675, offset: 1, reference: "WEST_WALL" }, vertical: { value: 24, offset: -1 }, facing: "EAST" });
    expect(resolveSavedPose(pose, { width: 14, length: 20 })).toMatchObject({ x: -60.675, y: 17, heading: 90 });
    expect(parseSavedPosesKotlin(serializeSavedPosesKotlin([pose]))).toEqual([pose]);
  });
  it("preserves named presets on every path endpoint", () => {
    const poses = parseSavedPosesKotlin("val START_RED = startPose(WEST_WALL, NORTH_WALL, Heading.SOUTH)\nval SHOOT = Pose(-12.2, -59.0)\nval GOAL = Pose(20.0, 30.0)");
    const exported = roundTrip("val path = Path(Linear(Poses.START_RED, Poses.SHOOT), Linear(Poses.SHOOT, Poses.GOAL)).tangentHeading()\nautonSequence(Alliance.RED).path(path)", poses);
    expect(exported).toContain("Poses.START_RED");
    expect(exported).toContain("Poses.SHOOT");
    expect(exported).toContain("Poses.GOAL");
  });
});
