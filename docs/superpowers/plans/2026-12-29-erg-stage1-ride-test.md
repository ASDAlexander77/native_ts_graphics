# erg stage 1: the ride test. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ride and steer a box-built creature over simple dunes from a level deck, in a window and in a PC headset, so that the user can judge the comfort before any artwork is made.

**Architecture:** The dunes, the smoothed surface the creature follows and the ride are pure TypeScript, tested without a GPU. A direct NRI renderer draws them: height tiles in a storage buffer, nested grid rings, one instanced box pipeline. Flat, `-vrSim` and `-vr` share one path that renders one or two layers with multiview and 4x MSAA, then resolves and tone-maps each eye.

**Tech Stack:** tslang TypeScript, HLSL (shader model 6.1), C++ for two interop additions (OpenXR input, layered MSAA targets), CMake/CTest, Python 3.

**Spec:** `docs/superpowers/specs/2026-12-29-erg-design.md`. This plan covers **stage 1** only: no moving sand, final body, getting off, shadows, spray, bloom, time of day, sound or Quest work.

**Three details settled here, within the spec's intent:** heights go to the GPU in a storage buffer instead of textures, which needs no new interop. Positions are sent relative to the camera, so no floating origin is needed. The creature's path is smoothed over the ground in both directions, not only along the path, so that steering can't make it jump.

## Global Constraints

- Nobody opens the website the spec names, or its code, models, sounds or shaders. No Dune names or terms anywhere.
- Limits on the deck's motion: speed 0 to 15 m/s; forward, vertical and sideways acceleration 1.5 m/s² each; turning radius at least 40 m; turning acceleration 5 degrees/s². The planner aims lower (1.2, 1.2, 1.35 and 3.2) so that the tests can hold the limits themselves. Turning gets the widest margin because changing speed in a curve adds up to 1.7 degrees/s² of its own.
- The deck never rolls or pitches. Each leg moves at most 1 m either way from its 1.5 m middle.
- Units are metres, y up. The wind blows toward +x. Positions are `number` (64-bit) in the world; the GPU only gets positions relative to the camera, so there is no origin shift to hide.
- Logic is TypeScript. `core/nri.ts` is generated: change `core/nri/nri_interop.d.ts`, then run `tools/gen_nri_classes.py`.
- No existing example's output changes. `golden_line_nri_vr`, `multiview_nri` and `openxr_nri` tests pass after every task that touches shared code.
- An option that can't be honoured stops with a reason (exit 77 under `-test`, else 1). Nothing falls back silently.
- Automated runs are headless, on the stub runtime. None starts SteamVR or shows a window.
- It must build in the gc, rc and own memory models: `build-release` (gc), `build-release-rtx-own` (rc, despite its name) and `build-own` (own). Develop in `build-release`, and never configure two trees at once.
- Work on branch `erg-stage1` from `origin/main`. Its first commit is the spec and this plan. Never commit `external/Donut`.

## Review Focus

1. **A long hitch, or the window's title bar held for seconds.** Expected: the ride falls behind and continues smoothly, with no jump. Pinned in Task 5 (`hitch`).
2. **The headset taken off, or the system menu opened, in a full-speed turn.** Expected: everything holds, then the creature starts again from rest within the limits. Pinned in Tasks 5 (`pause`) and 8 (`vr_stub_unfocus`).
3. **The stick thrown from full left to full right, over and over, at full speed.** Expected: wide, slowed turns, every limit held. Pinned in Task 5 (`slalom`).
4. **A ride of hundreds of kilometres.** Expected: no jitter and no gaps in the ground. Pinned in Tasks 5 (`far`) and 6 (`erg.far`).
5. **No controllers.** Expected: the creature steers gently by itself after 5 seconds, and the keyboard still works. Pinned in Task 8 (`vr_stub_no_input`).

## File Structure

| File | Responsibility |
| --- | --- |
| `core/vr_eyes.ts` | eye poses, recentring, quaternions (moved) |
| `core/vr_comfort.ts` | snap turn, fade (moved) |
| `core/nri_multiview.ts` | view mask, picking multiview shader permutations (moved) |
| `core/nri_vr_mirror.ts` | the left eye in the window (moved, shader names made parameters) |
| `examples/erg/erg_dunes.ts` | the ground's height |
| `examples/erg/erg_surface.ts` | the smoothed surface the creature's back follows |
| `examples/erg/erg_ride.ts` | steering, speed, trail, segments, deck, legs, input scripts |
| `examples/erg/erg_ride_test.ts` | the tests of the three above, no GPU |
| `examples/erg/erg_ground.ts` | height tiles: which are needed, built in time slices, uploaded |
| `examples/erg/erg_boxes.ts` | the creature, deck and tiller as box instances |
| `examples/erg/erg.ts` | arguments, targets, pipelines, frame loop, flat and VR |
| `shaders/erg.hlsl`, `erg_common.hlsli`, `erg.cfg` | ground, sky, boxes, output |
| `tools/erg_pose_check.py` | checks a pose dump against the comfort limits |
| `run_erg_steamvr.bat`, `docs/erg.md` | starting it on SteamVR, documentation and headset checklist |

---

### Task 1: Share the VR modules

**Files:**
- Move: `examples/golden_line_nri_vr/golden_line_nri_vr_eyes.ts` to `core/vr_eyes.ts`, `..._places.ts` to `core/vr_comfort.ts`, `..._multiview.ts` to `core/nri_multiview.ts`, `..._mirror.ts` to `core/nri_vr_mirror.ts`
- Modify: their importers in `examples/golden_line_nri_vr/`, header comments, and any path in `docs/golden_line_vr.md`

**Interfaces:**
- Produces, names unchanged: `EyeView`, `Recentre`, `composeView`, `quatMul`, `quatRotate`, `quatYaw`, `quatYawOf`, `quatPitchOf`, `quatFromBasis`; `SnapTurn`, `PlaceFade`; `VR_VIEW_MASK`, `VR_EYES`, `addSceneShader`; `Mirror`.
- Two generalisations, with golden_line passing its present values:
  - `addSceneShader(desc, stage, prefix, entry, permutation, multiview, define = "GL_MULTIVIEW")`: the last is the permutation's define.
  - `Mirror.init(sample, device, queue, vertexShader: string, vertexEntry: string, pixelShader: string, pixelEntry: string, layout, queuedFrameNum)`: full blob paths and entries.

- [ ] **Step 1: Record the baseline.** `ctest --test-dir build-release -R "^golden_line_nri_vr\." --output-on-failure`. Expected: all PASS or skip; note the count.
- [ ] **Step 2: Move the files with `git mv`,** update the imports and make the two generalisations. If tslang rejects the default parameter across modules, pass the define at every call instead.
- [ ] **Step 3: Build and run the same tests.** Expected: the same count passes.
- [ ] **Step 4: Commit** "VR: eyes, comfort, multiview and mirror shared in core".

### Task 2: The left stick in the OpenXR layer

**Files:**
- Modify: `core/nri/nri_openxr.cpp` (`CreateInput`, `Nri_XrSyncInput`), `core/nri/nri_interop.d.ts`, `core/nri.ts` (regenerated), `core/nri/openxr_stub.cpp`, `examples/nri/openxr_nri.ts`
- Test: `CMakeLists.txt`, beside `openxr_nri.stub_input.vk`

**Interfaces:**
- Produces, read by the existing `Nri.xrSyncInput()`:
  - `Nri_XrSteerAxis(): f32`: left stick, -1 left to 1 right.
  - `Nri_XrPaceAxis(): f32`: left stick, -1 back to 1 forward.
  - `Nri_XrInputActive(): int`: 1 when the steer action was active at the last sync.
- Bindings under `/user/hand/left/input/`: `thumbstick/x` and `thumbstick/y` for the Touch and Index controllers, `trackpad/x` and `trackpad/y` for the Vive wand, none for the simple controller. Actions `steer` ("Steer") and `pace` ("Faster, slower") join the set `ride`.
- As with the turn stick, an axis held when the focus comes back reads 0 until it is let go (under 0.3).
- Stub script keys `steer=<n>[,-<n>...]` and `pace=<n>[,-<n>...]`, in the format of `turn=`: full deflection for the 30 frames after frame n.

- [ ] **Step 1: Write the failing test.** `openxr_nri` prints `Input: steer right`, `Input: steer left`, `Input: faster` and `Input: slower` when an axis first passes 0.7 or -0.7. `openxr_nri.stub_left_stick.vk`: script `ready_ms=200;steer=20,-60;pace=100,-140;exit_frame=190`. It passes on the four lines in that order and fails on `OpenXR stub: misuse`.
- [ ] **Step 2: Run it and see it FAIL.**
- [ ] **Step 3: Implement.** The stub now has three float actions. It tells them apart by the binding path suggested for each, and its path check accepts the left hand too.
- [ ] **Step 4: Regenerate `core/nri.ts`, build, and run** `ctest --test-dir build-release -R "^(openxr_nri|golden_line_nri_vr\.vr_stub)" --output-on-failure`. Expected: all PASS.
- [ ] **Step 5: Commit** "OpenXR: the left stick".

### Task 3: 4x MSAA for both eyes

**Files:**
- Modify: `core/nri/nri_interop.cpp` (beside `Nri_CreateMultisampledRenderTarget`), `core/nri/nri_interop.d.ts`, `core/nri.ts` (regenerated), `examples/nri/multiview_nri.ts`, `shaders/multiview_nri.hlsl`, `shaders/multiview_nri.cfg`
- Test: `CMakeLists.txt`

**Interfaces:**
- Produces, on `NriDevice`:
  - `createLayeredMultisampledRenderTarget(queue, width, height, layerNum, format, sampleNum): NriTexture | null`, left in `ColorAttachment`.
  - `createLayeredMultisampledDepthTexture(queue, width, height, layerNum, format, sampleNum): NriTexture | null`, left in `DepthAttachment`.
- Shaders read the colour as `Texture2DMSArray<float4>` through the existing `createTextureArrayView`.

- [ ] **Step 1: Write the failing test.** `multiview_nri -msaa <n>` draws a triangle whose diagonal edge crosses the target into an `n`-sample 2-layer target, with a layered multisampled depth buffer. A second pass per layer averages the samples into the present one-sample target, which is read back. It asserts that both layers have the same coverage, that at least 32 edge pixels are neither empty nor full, and that inner pixels are exactly red in layer 0 and green in layer 1. Add `add_tslang_example_test(multiview_nri SUFFIX msaa ARGS -msaa 4)`, for D3D12 and Vulkan.
- [ ] **Step 2: Run it and see it FAIL.**
- [ ] **Step 3: Implement** both functions. `CreateDepthTexture` already takes a sample and a layer count. If the device lacks the sample count, the test skips (77) with the reason.
- [ ] **Step 4: Run** `ctest --test-dir build-release -R "^multiview_nri" --output-on-failure`. Expected: 4 PASS, no validation messages. If the array view fails for multisampled textures on one API, add a view function for it here.
- [ ] **Step 5: Commit** "NRI: layered multisampled targets".

### Task 4: Dunes and the surface the creature follows

**Files:**
- Create: `examples/erg/erg_dunes.ts`, `examples/erg/erg_surface.ts`, `examples/erg/erg_ride_test.ts`
- Test: `CMakeLists.txt`: `add_tslang_nri_example(erg_ride_test SOURCE examples/erg/erg_ride_test.ts)` inside `if (NOT ANDROID)`, and tests `erg_ride_test.<case>` that run `erg_ride_test <case>` and pass on `Test PASSED`, as `sound_synth_test` does

**Interfaces:**
- Produces:
  - `duneHeight(x: number, z: number): number`
  - `class RideSurface { height(x: number, z: number): number; slope(x: number, z: number, out: number[]): void; prepare(x: number, z: number): void }`. `slope` writes dy/dx and dy/dz. `prepare` builds at most one missing cache tile around the point, so that the ride never builds several in a frame.

**The dunes** (checked numerically while planning; keep the constants together):

```
noise(x, z, c)   quintic value noise in -1..1 on an integer hash of (cell x, cell z, c)
p = x + 30 noise(x/500, z/260, 1);  k = floor(p/280);  t = p - 280k
H = 9 + 2.5 noise(0.73k + 0.5, z/420, 2)          crest height
face = 0.5H / 0.58;  apron = 90;  rise = 280 - face - apron
t < rise:         w = t/rise;  y = H (0.5 w²(3 - 2w) + 0.5 w²)          windward
t < rise + face:  y = H - 0.58 (t - rise)                               slip face
else:             y = 0.5H (1 - (t - rise - face)/apron)²               foot
height = y + 1.5 noise(x/900, z/900, 3)
```

**The surface:** `duneHeight` sampled on a 4 m lattice, blurred by a separable Gaussian of sigma 9 m (cut at 28 m), and used as the control points of a uniform cubic B-spline, which gives continuous slopes and curvature. Cached in tiles of 16 x 16 points, with at most 256 kept, the least recently used dropped.

- [ ] **Step 1: Write the failing tests.** The patches are eight 900 x 260 m areas within 60 km of the origin, sampled every metre:
  - `dunes`: steepest ground at most 34 degrees; relief within a patch 6 to 12 m; the same value on repeated calls; neighbours across every cell border differ by at most 0.7 m a metre.
  - `surface`: surface minus ground within -3 to +3 m (expected about -2.1 to +1.3); slope at most 15 degrees (expected 14.3); `slope` agrees with central differences of `height` within 1e-4; along +x, `sqrt(1.2 / |second derivative|)` is at least 7 m/s everywhere (expected 8.0).
- [ ] **Step 2: Run them and see them FAIL.**
- [ ] **Step 3: Implement both modules.**
- [ ] **Step 4: Run** `ctest --test-dir build-release -R "^erg_ride_test" --output-on-failure`. Expected: PASS. If a bound fails, fix the code, not the bound: the constants above meet all of them.
- [ ] **Step 5: Commit** "erg: the dunes and the ride's surface".

### Task 5: The ride

**Files:**
- Create: `examples/erg/erg_ride.ts`
- Modify: `examples/erg/erg_ride_test.ts`, `CMakeLists.txt`

**Interfaces:**
- Consumes: `RideSurface` (Task 4), `FixedStep` (`core/fixed_step.ts`).
- Produces:
  - `RIDE_STEP = 1.0 / 90.0`, `SEGMENTS: int = 24`, `BODY_LENGTH = 90.0`, `DECK_BEHIND = 12.0`, `EYE_ABOVE_DECK = 1.6`
  - `class RideInput { steer: number; pace: number }`, each -1 to 1
  - `class DeckPose { x; y; z; heading; speed; forwardAcc; sideAcc; upAcc; turnAcc; tiller: number; legs: number[] }`. `y` is the floor's height, `legs` the four lengths.
  - `class SegmentPose { x; y; z; heading; pitch; roll: number }`, at the middle of the back
  - `class Ride`:
    - `constructor(x: number, z: number, heading: number)`: starts at rest with a straight trail behind.
    - `advance(frameTime: number, input: RideInput)`: at most 6 steps a call; the rest of the time is dropped.
    - `deck(out: DeckPose)`, `segment(i: int, out: SegmentPose)`: interpolated between the last two steps.
    - `pause()`: speed 0 at once, target speed kept, pending time dropped.
    - `time: number`, `targetSpeed: number` (starts at 8)
  - `class RideScript { constructor(name: string); input(time: number, out: RideInput) }`, throwing on an unknown name. Names: `cruise`, `straight`, `slalom` (full left and right, 4 s each, full speed wanted), `circle` (full right), `stop` (full speed, then to 0 at 30 s, then full speed again), `auto` (steer 0.35 sin(2π time / 40), 8 m/s).

**How a step works,** in this order:

1. `pace` changes the target speed by 3 m/s per second, held within 0 to 15.
2. `steer` asks for the curvature `steer / 40`. The head's curvature moves toward it by at most the lesser of `0.055 / v` (3.2 degrees/s² over v) and `0.0022 v` per second, and never beyond `1.35 / v²`. The second bound keeps a turn begun near standstill gentle enough for the deck to pass it at 5 m/s.
3. The allowed speed is the least of: the target; `sqrt(1.35 / |curvature|)` for the curvature asked for and for the largest on the trail from the head to the deck; `sqrt(0.055 / |curvature change per metre|)` for the largest on that stretch; and, for each of 60 points 2 m apart ahead of the **deck** along the trail and then the predicted path, the speed that keeps `v² |d²y/ds²|` at 1.2, plus what braking at 1.2 m/s² gains on the way there.
4. The predicted path is tried three times: with the curvature held, and with it moving at its fastest to the left and to the right for 1 second. The lowest speed counts.
5. Speed moves toward the allowed speed at no more than 1.2 m/s². At speed 0 nothing turns.
6. The head advances. The trail stores position, heading and curvature every 0.25 m, for 110 m.

The back's height at a trail point is `RideSurface.height + 4`. The deck is `DECK_BEHIND` metres back on the trail, with its floor 1.5 m above the back there. A leg's length is the floor minus the body's back below that corner (corners 2 m ahead or behind, 1.5 m to a side). Segment pitch comes from the path. Roll is the surface's slope across it, held within 10 degrees. Stage 1 has no body undulation.

- [ ] **Step 1: Write the failing tests.** A checker runs a script and takes the deck's accelerations by differencing its positions over three steps, never from the ride's own numbers. It asserts every limit in Global Constraints, a radius of at least 40 m, legs within 0.5 to 2.5 m, and segments spaced within 1 % of `BODY_LENGTH / SEGMENTS`. Cases:
  - `cruise`, `straight`, `slalom`, `circle`, `stop`: 180 s each, from 8 starting headings 45 degrees apart. `straight` averages at least 11 m/s; `stop` reaches exactly 0 and stays still.
  - `rates`: `slalom` at 60, 90 and 144 frames per second for 60 s: the step states are identical at equal step counts.
  - `hitch`: one frame of 3 s in `slalom`: the deck moves at most 1.1 m across it, and the limits hold.
  - `pause`: `pause()` in a full-speed turn: the deck doesn't move while paused, then the limits hold and the old target speed returns.
  - `far`: `slalom` from x = z = 400,000 m: the limits hold.
- [ ] **Step 2: Run them and see them FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them.** Expected: PASS. Then remove the look-ahead (point 3's last part) once, see `straight` FAIL on the vertical limit, and restore it.
- [ ] **Step 5: Commit** "erg: the ride and its comfort limits".

### Task 6: The window

**Files:**
- Create: `examples/erg/erg.ts`, `examples/erg/erg_ground.ts`, `examples/erg/erg_boxes.ts`, `shaders/erg.hlsl`, `shaders/erg_common.hlsli`, `shaders/erg.cfg`
- Test: `CMakeLists.txt`: `erg_shaders` as `multiview_nri_shaders` is made; `add_tslang_nri_example(erg SOURCE examples/erg/erg.ts SHADERS erg_shaders OPENXR ...)`

**Interfaces:**
- Consumes: `duneHeight`, `Ride`, `RideScript`, `EyeView`, `addSceneShader`.
- Produces:
  - `class GroundTiles`: `init(device, queue, queuedFrameNum)`, `update(x: number, z: number, budgetMs: number)`, `record(commandBuffer, slot: int)`, `ready(): boolean`, `heights(): NriDescriptor`, `destroy()`.
  - `class ErgBoxes`: `fill(ride: Ride, camera: number[])`, then `count: int` and `data: f32[]`, 16 floats an instance: a 3 x 4 matrix relative to the camera, a colour, and 1 for parts of the deck.
  - `EyeConstants`, 256 bytes an eye: view-projection, the camera's position modulo each ring's tile span, the eye's offset from the camera, sun, haze, vignette.
  - `ERGPOSE <frame> <ride time> <deck x y z> <heading> <head x y z> <right 3> <up 3> <forward 3> <speed> <paused> <legs 4>`, printed each frame with `-poseDump`.

**The ground:** three rings with samples 1, 4 and 16 m apart. Each keeps 512 x 512 heights as 8 x 8 tiles of 64 x 64, wrapped by tile, in one storage buffer. Each is drawn out to 160, 640 and 2560 m from the camera, minus the ring inside it, snapped to twice its spacing. In the outer tenth of a ring, heights blend to the next ring's, so that no crack shows. The vertex shader reads heights from the buffer; the pixel shader takes its normal from them. The first frame waits until all tiles are ready. After that, building is limited to 2 ms a frame, nearest tiles first, copied with `copyBufferRegion`.

**The picture:** sun 25 degrees up, a plain sky gradient, distance haze that hides the 2560 m edge, and ripples in the shading only, fading out by 60 m. Those near ripples matter: they show the player how fast they're moving. Boxes get plain sun and sky light. No shadows.

**One render path:** the scene is drawn into a target of 1 or 2 layers at `-msaa` samples (4 by default) with reversed depth, always through array textures. An output pass per eye tone-maps each sample, averages them and writes the image. `ERG_MULTIVIEW` and `ERG_MSAA` are shader permutations.

**Controls:** A and D steer, W and S change the target speed, dragging looks around, Esc closes. **Switches:** `-script <name>`, `-poseDump`, `-msaa <1|2|4|8>`, `-profile`, `-start <x> <z> <heading>`, `-eye` and `-target` (a fixed camera in world metres), `-fov <vertical degrees>` (`vr_eye_compare.py` passes all three), plus the framework's. `-test` renders 30 frames of `cruise`.

- [ ] **Step 1: Write the failing tests.** `-test` reads the last frame back and asserts: sky above and sand below the middle row at both sides; the deck's rail colour in the lower half; no pixel of the magenta clear colour, so no gaps in the ground. Tests: `erg`, `erg.msaa1` (`-msaa 1`), `erg.far` (`-start 400000 400000 0`), `erg.high` (`-eye 0 120 0 -target 800 0 300`, a wide view over all three rings), on D3D12 and Vulkan.
- [ ] **Step 2: Run them and see them FAIL.**
- [ ] **Step 3: Implement** the ground, the boxes, then the frame loop, following `golden_line_nri.ts` for arguments, resize and minimise.
- [ ] **Step 4: Run** `ctest --test-dir build-release -R "^erg" --output-on-failure`. Expected: PASS, no validation messages. Look at the `-testOutput` images yourself: dunes readable, deck level, no cracks between rings.
- [ ] **Step 5: Check the streaming.** `erg -hiddenWindow 5400 -script straight -profile` prints the longest ground update. Expected: under 4 ms on this PC, and no missing tile inside any ring's drawn range (assert it in `GroundTiles`).
- [ ] **Step 6: Commit** "erg: riding in a window".

### Task 7: Both eyes, and the vignette

**Files:**
- Modify: `examples/erg/erg.ts`, `shaders/erg.hlsl`, `shaders/erg_common.hlsli`, `shaders/erg.cfg`
- Test: `CMakeLists.txt`

**Interfaces:**
- Consumes: Tasks 1 and 3, `EyeConstants`.
- Produces: `-vrSim`, `-ipd <m>` (0.063 by default) and `-vrSimFov` (8 angles), as in `golden_line_nri_vr`, on Vulkan; `-vignette <0..1>`; `class Vignette { step(deck: DeckPose, dt: number): number }`.

**The vignette:** its wanted strength is the larger of `|sideAcc|` and `|forwardAcc|` over 1.5, times `-vignette`, held within 0 to 1 and followed over 0.3 s. It darkens everything **except the deck**, from none at 30 degrees off the eye's forward axis to full at 50 degrees, so it is applied in the scene's shaders by view angle. The default is 1 with `-vr` or `-vrSim`, else 0.

- [ ] **Step 1: Write the failing tests:**
  - `erg.vrsim` (Vulkan): `-vrSim -test`, each half checked as in Task 6.
  - `erg.vrsim_ipd0.vk`: `tools/vr_eye_compare.py --ipd 0 --tolerance 0 --max-bad 0`: each eye is the same bytes as the plain render. Both runs use `-vignette 0`.
  - `erg.vrsim_eyes.vk`: the same tool at 0.063, at most 1 % of pixels bad.
  - `erg.vrsim_fov.vk`: asymmetric angles, at most 0.1 % bad.
  - `erg.vignette.vk`: `-vrSim -vignette 1 -vignetteHold 1` (a test switch that fixes the strength): sand in the corners is black, the deck's rail colour is unchanged.
- [ ] **Step 2: Run them and see them FAIL.**
- [ ] **Step 3: Implement.** The rings are centred on the point between the eyes for both.
- [ ] **Step 4: Run them.** Expected: PASS. Swap the eyes once, see `vrsim_eyes` FAIL, and restore.
- [ ] **Step 5: Commit** "erg: both eyes in one pass, and the vignette".

### Task 8: The headset

**Files:**
- Modify: `examples/erg/erg.ts`
- Create: `tools/erg_pose_check.py`
- Test: `CMakeLists.txt`

**Interfaces:**
- Consumes: Tasks 1, 2 and 7. The frame order is `renderXrFrame`'s in `golden_line_nri_vr.ts`.
- Produces: `-vr`, `-scale <f>` (1 by default) and `-nomirror`; `erg_pose_check.py <exe> [--turns <deg,...>] [--auto] [--paused <from> <to>] -- <args>`.

**Behaviour:**
- The anchor is the deck's eye: 1.6 m above the floor at its centre, heading only. The head is recentred on the first frame, and again when the runtime asks.
- The left stick steers and sets the pace, the right stick snap-turns, and W, A, S and D also work. The larger of stick and key counts.
- With no active controller and no key pressed for 5 seconds, the `auto` script steers. Any input ends it. The change goes through the same limits, so it can't jerk.
- Losing the focus calls `Ride.pause()` and holds. Getting it back starts the ride from rest.
- The mirror, headset GPU choice, exit request, and `OpenXR:` errors work as in `golden_line_nri_vr`.
- `-script` replaces the player in `-vr` too.

- [ ] **Step 1: Write the failing tests.** `erg_pose_check.py` checks the pose dump: up is within 0.01 degrees of +y apart from the stub's own head pose; the head stays within 1 mm in the deck's frame; the deck's limits hold; legs are in range; the listed snap turns happen and no others. All on the stub, `-vk -vr -hiddenWindow 900 -poseDump`:
  - `erg.vr_stub_ride.vk` (`-script slalom`)
  - `erg.vr_stub_steer.vk` (stub `steer=60,-200;pace=60`): the heading turns right, then left
  - `erg.vr_stub_turn.vk` (stub `turn=60,120,-180`, `--turns -30,-30,30`)
  - `erg.vr_stub_unfocus.vk` (stub `unfocus_frame=200;refocus_frame=300`, `-script circle`): still while unfocused
  - `erg.vr_stub_no_input.vk` (stub `no_input=1`, `--auto`): it steers by itself after 5 s
  - `erg.vr_stub_recentre.vk` (stub `recentre_frame=60`)
  - `erg.vr_stub.vk` (`-vr -test`), `erg.vr_no_runtime.vk` (passes on `OpenXR: no runtime`), `erg.vr_mirror.vk` (the mirror's own check)
- [ ] **Step 2: Run them and see them FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `ctest --test-dir build-release -R "^(erg|openxr_nri|multiview_nri|golden_line_nri_vr)" --output-on-failure`. Expected: all PASS.
- [ ] **Step 5: Commit** "erg: riding in a headset".

### Task 9: Documentation, measurement and the gate

**Files:**
- Create: `run_erg_steamvr.bat` (as `run_golden_line_steamvr.bat`, with `erg`), `docs/erg.md`
- Modify: `README.md` (one line in the example list, marked as in progress)

- [ ] **Step 1: Write `docs/erg.md`:** build and run, controls, switches, how the ride and its limits work, tests, and the headset checklist below.
- [ ] **Step 2: Measure.** `erg -vk -vr -profile` on the stub, with `-scale` set so that an eye is close to the user's headset (2576 x 2696, from the earlier SteamVR log; the stub's `max_size` may need raising). Write the GPU time and the settings into `docs/erg.md`. The budget is 9 ms. If it is exceeded, report which pass costs most rather than lowering quality silently.
- [ ] **Step 3: Build and test in all three memory models,** one tree after another: `build-release`, `build-release-rtx-own`, `build-own`. Expected: `ctest -R "^erg"` passes in each.
- [ ] **Step 4: Run the full test suite** in `build-release`. Expected: no failure that `main` doesn't have.
- [ ] **Step 5: Commit** "erg: documentation and the SteamVR script". Push and open the PR only when the user asks.
- [ ] **Step 6: The gate. The user rides** with `run_erg_steamvr.bat`, for ten minutes, and answers:
  1. Did you feel sick or uneasy at any point? When: turning, crests, speeding up, stopping?
  2. Do turns feel late, at full speed and when slow?
  3. Is the vignette helping, or in the way? Compare `-vignette 0`.
  4. Is the view's height right, and does the deck feel steady underfoot?
  5. Are 15 m/s and the wide turns too slow, right, or too fast?
  6. Does the frame rate hold? Look at SteamVR's performance graph.

  Record the answers in `docs/erg.md`. If the ride isn't comfortable, change the constants or the ride and repeat this step. Stage 2 isn't planned until the user is satisfied.
