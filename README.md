# Auton Visualizer

A path planner for FTC autonomous routines, made for FTC-37006 Gentoo's MyreLib
auton framework. Drag paths around the field, watch the routine play back
against your robot's motion settings, and export it as Kotlin you can paste
straight into your auton.

## Running it

```bash
npm install
npm run dev
```

On pushes to `main`, [CI](.github/workflows/ci.yml) runs lint, TypeScript checks,
and tests. The workflow does not deploy the site.

Everything is a single client-side page. Your work in progress, robot
settings and poses all live in the browser's local storage, and the app
installs as a PWA and keeps working offline once it has loaded.

After the first successful online visit, pages, scripts, styles, and field/robot
images load cache-first. Each deployment stages a separate complete cache;
the active version stays unchanged until you accept the update snackbar.
Update checks run every minute while visible, and on focus/reconnection. Dismiss
the top snackbar with its X to keep working, or choose Refresh to activate the
downloaded version and reload. The snackbar never blocks the app or takes focus.
The first visit still needs internet, and clearing browser storage removes the
offline copy. Hub telemetry and recording endpoints are never cached.
`/onboard-preview` is excluded from the offline cache and always requests the
latest server version. It does not register a worker or show update prompts.

## Planning a routine

The sidebar holds the sequence in the order the robot runs it.

- **Start Pose** is where the robot is placed on the field. Set X, Y and heading
  by hand, or pick one of the `START_` poses you imported.
- **Add Path** appends a path that ends at a new point, starting where the
  previous one is until you place it. Type exact coordinates into the card, or
  drag it on the field — a new point sits exactly on the one before it, and the
  newer of the two is the one on top that takes the drag.
- **Segments** divide a `Path` into uninterrupted curves. Each path starts with
  one segment, and its last segment defines the path endpoint. Segments can be
  reordered and the robot only stops after the final one.
- **Segment type** is selected separately for every segment. `Linear` connects
  its start and end directly; `Spline` exposes two local cubic Bézier handles.
  At a spline-to-spline join the handles mirror each other. Where a spline meets a
  line, drag the spline handle along the line’s tangent to adjust its length
  while preserving G1 continuity.
- **Heading** picks how the robot is turned along the path — `Constant` holds one
  angle, `Linear` sweeps between two (optionally only across part of the path),
  and `Tangential` faces along the direction of travel, optionally reversed.
- **Path Actions** fire an action partway through a path, at a fraction `t` of
  the way along it.
- **Add Action** inserts an action between paths. `Run` blocks for its timeout;
  `Submit` and `Remove` do not.
- Drag cards to reorder the sequence. Deleting is shift-click, so a stray click
  cannot throw away a routine; the trash button in the header clears everything
  the same way. Shift-clicking a path's eye hides every *other* path, which is
  the quickest way to look at one path on a crowded field.

## Reading the timing

Open **Robot Settings** with the sliders button. Enter the robot width and
length in inches, then enter measured motion limits. Use positive values for
both acceleration and braking. **Reset motion to defaults** keeps the dimensions.

| Setting | Default |
| --- | --- |
| Forward / strafe speed | 60 / 45 in/s |
| Driving acceleration / braking | 60 / 80 in/s² |
| Turn rate | 360°/s |
| Turning acceleration / braking | 720 / 720 °/s² |

Playback estimates travel time by sharing available wheel speed between driving
and turning. It uses the robot's heading to combine forward and strafe speeds,
brakes for the end of the whole path, and finishes the turn before advancing.
These defaults are estimates. Previously saved speeds and accelerations carry
over where available. Playback does not run Pedro's controller.

- The bar under the field plays the whole routine and colours each segment to
  match the path it belongs to.
- FTC's autonomous period is 30 seconds. Run past it and the total turns red
  with the overrun beside it, and a marker appears on the track at the moment
  the period ends — whatever is right of that marker never happens in a match.
- Each path card shows what that path costs, including the turn onto its start
  heading, which is the fastest way to find what to trim.
- Points are positioned by the robot's centre, so a point can sit legally on a
  wall with half the robot inside it. When the footprint crosses a wall the
  robot turns red on the field and the path carries a warning triangle.

## Kotlin import and export

The path editor and saved poses buttons import Kotlin files. Export generates
the auton. Robot dimensions and motion limits are configured in the browser.

**Start Poses** reads every `val START_… = Pose(…)`, including ones written in
terms of `Constants.HALF_WIDTH` / `Constants.HALF_LENGTH`, and offers them as
presets for the start pose.

**Auton** preserves imported `.modifiers { ... }` calls on each `Path`, `Linear`,
and `Spline` through edits and draft reloads. The planner exports the Kotlin
expressions unchanged and does not evaluate them during simulation.

A point that lands on an imported pose is written as `Poses.START_…` rather than raw coordinates, so the generated code
keeps referring to your constants:

```kotlin
val toBasket = Path(
    Spline(
        Poses.START_BASKET,
        Pose(9.6, -4.8),
        Pose(19.2, -9.6),
        Pose(28.8, -14.4),
    ),
).linearHeading(0.0, 90.0)

val toPark = Path(
    Linear(
        Pose(28.8, -14.4),
        Pose(0.0, 0.0),
    ),
    Spline(
        Pose(0.0, 0.0),
        Pose(-9.6, 4.8),
        Pose(-19.2, 9.6),
        Pose(-28.8, 14.4),
    ),
).tangentHeading()

autonSequence(Alliance.RED)
    .path(
        toBasket
            .submitAt(0.5, Actions.LIFT)
    )
    .run(Actions.SCORE, 1.5)
    .path(toPark)
```

Importing that same shape back reconstructs the paths, their segments, the
heading modes, the action ordering and the alliance.

Each `Path` is one uninterrupted pathchain containing one or more `Linear` or
`Spline` curves. A `Linear` has its start and end pose. A cubic `Spline` has its
start, two local control poses and its end. Consecutive curves share an endpoint,
and the robot does not stop between them.

## Field images

The field defaults to the current season's image and can be switched by
double-clicking an empty part of the field. A custom image can be uploaded
there too — it is downscaled and stored locally, and stretched over the square
141.35 × 141.35 inch field the same way the built-in presets are.

## Live tracker

The main editor has **Pathing** and **Replay** tabs above the sidebar.
Replay opens a downloaded match `.jsonl` recording and replays its robot
pose on the field, using the dimensions stored in the file. Scrub the timeline,
change playback speed, toggle the movement trail, and inspect registered states
at the current sample. Switching tabs pauses playback and preserves the planner
and the loaded recording. Recording time is not subject to the planner's
30-second autonomous warning.

Playback occupies its own full-width bottom bar beneath the square field and
sidebar, with the same spacing as the workspace. Live mode uses that bar for
robot connection status, opmode, and pose age instead of playback controls.
Empty playback is disabled and gray. Space exclusively toggles playback once
per press, including when controls have focus; it does nothing in Live mode.
Replay uses a white position marker and white elapsed-time fill on the track.
The Pathing thumb is lightly tinted white; time beyond the 30-second auton limit
is overlaid with red diagonal lines rather than a separate boundary marker.

The latest valid local replay upload is stored in IndexedDB and restored paused
at its beginning after a refresh, including offline and app-update reloads. Large
recordings do not compete with planner settings for localStorage space. Invalid
uploads leave the saved replay intact; storage failures are reported while the
uploaded replay remains usable. Hub-loaded recordings are not persisted this way.

The planner and tracker share the React components in `src/field`: the viewport,
robot footprint, path curves, and movement trail. These components accept field
coordinates in inches and headings in degrees clockwise from +y. They have no
Next.js, telemetry, or simulation dependencies. Planner editing handles remain
in `PlannerHandles`; the tracker owns its polling and connection state separately.

Build the standalone tracker, including React, CSS, field images, and the robot
image, with:

```bash
npm ci
npm run build:tracker
```

The output is `dist/tracker`. The manual **Publish visualizer to Maven Central**
workflow builds and tests the tracker, then publishes the ZIP as
`io.github.gentoo-37006:visualizer` in a deployment named `visualizer-<version>`.
The workflow run number is the patch version of the `0.1` release series. myrelib follows the latest `0.x`
release and downloads it without credentials.

The ZIP includes the project's [MIT license](LICENSE) and the bundled
third-party code notices. Before the first release, verify
`io.github.gentoo-37006` in the [Central Portal](https://central.sonatype.com/).
In **Settings → Secrets and variables → Actions**, add the following secrets,
which can be shared with myrelib at the organization level.

| Secret | Value |
| --- | --- |
| `MAVEN_CENTRAL_USERNAME` | Central Portal token username |
| `MAVEN_CENTRAL_PASSWORD` | Central Portal token password |
| `MAVEN_SIGNING_KEY` | ASCII-armored GPG private key |
| `MAVEN_SIGNING_PASSWORD` | Passphrase for the signing key |

Start a release from **Actions → Publish visualizer to Maven Central → Run
workflow**. Publish the visualizer before running myrelib's publish workflow
for the first time.

To verify the publishing build locally, run this after building the tracker:

```sh
gradle -p viewer-package -PverifyPublication publish
```

The verification artifacts are written to `viewer-package/build/publication-test-repo/`.

Rebuild and fully install the consuming Robot Controller APK after updating
these assets; Sloth does not replace library assets. Connect to the Control Hub's Wi-Fi and open
`http://192.168.43.1:8080/visualizer/`. The Hub serves every asset locally; the page
does not need internet access, Next.js, or ADB. Robot-code changes can continue
to use Sloth after that initial installation. Viewer/bridge changes need another
full install. The `/visualizer` route renders the same tracker in the development app;
on the Hub, its browser code requests live data from `/visualizer/` with `Accept: application/json`. Both builds use the same sidebar,
rounded mode tabs, replay controls, and field renderer. The browser titles are
**Online Visualizer** for the planner and **Onboard Visualizer** for the Hub.

While Hub Replay is visible, recording lists refresh every five seconds and on
focus/reconnection. A growing selected recording reloads only when its size
changes, preserving the playhead, speed, and playing/paused state. Background
connection failures leave the loaded replay usable and are retried automatically.

`/onboard-preview` renders the same onboard UI without telemetry or recording
requests. Use it to check Live/Replay layouts, responsive styling, and the field
image picker on the online site or local development server. It contains no
sample robot data and does not require rebuilding the Hub asset bundle.

Live telemetry displays the active auton path, endpoint markers, progress, and
pose age; stale robot poses fade. Replay retains timestamped `path` geometry
events, including paths followed between pose samples. Seeking shows only paths
started by that time and reports the active `motionPath` state. Both replay
views include recording dates, path counts, and a Followed paths visibility toggle.
Paths use the planner's line styling and shared full-size outer endpoint markers,
without labels, control handles, intermediate segment markers, or completed-path fading. Updated Hub feeds and recordings
include exact line/cubic `curves` so spline shapes and segment boundaries match
the planner; older recordings retain their sampled geometry and final endpoint.

The robot-side implementation, bundled assets, and tests belong to `myrelib`.
Its web handlers live in `gentoo.myrelib.field`; myrelib stays in the APK while
Sloth replaces TeamCode. `BaseRobot` samples cached robot state for both the live
viewer and match recording.

A normal request to `/visualizer/` returns the viewer. With `Accept: application/json`,
the same URL returns a version-1 snapshot with a session ID, sequence number,
active flag, opmode name, sample age in milliseconds, nullable `{x, y, heading}`
pose, nullable `{width, length}` robot dimensions, active path information, and
all sampled `states` and `errors`. The
viewer polls without overlapping requests at up to 20 Hz, keeps at most 30
seconds/600 trail samples, and resets the trail when a new opmode starts.
It distinguishes idle, unavailable, stale, disconnected, and paused feeds.
Live tracking displays the robot's localization estimate; it does not update
localization or command movement. All tracker responses bypass browser caching.
Recording lists and downloads use `/visualizer/recordings` and
`/visualizer/recording?name=...`. The `yb` name is reserved for the robot project's
command-line script; viewer assets and APIs share the `/visualizer/` namespace.
