# golden_line_nri_vr: controllers and places. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In `-vr`, a controller button changes the place (window seat, driver's cab, lineside) through a fade, and a thumbstick snap-turns the view.

**Architecture:** `nri_openxr.cpp` gains one OpenXR action set (a button, an axis). A new pure module, `golden_line_nri_vr_places.ts`, holds the fade's state machine and the snap turn. The ride's existing `setShot` does the change of place while the view is black, and `golden_line_nri_vr_anchor.ts` gives the head's anchor for each place.

**Tech Stack:** tslang TypeScript, C++ (OpenXR 1.0, `XR_KHR_vulkan_enable`), CMake/CTest, Python 3.

**Spec:** `docs/superpowers/specs/2026-12-22-golden-line-steamvr-design.md`. This plan covers its **Controllers**, **Places**, **Turning** and **Keyboard** parts, the first of its two PRs. Settings, mirror, GPU choice and the start script get their own plan.

## Global Constraints

- The place order is seat, cab, lineside, seat. A fade is 0.25 s to black and 0.25 s back.
- A snap turn is 30 degrees a push. The stick fires past 0.7 and must come back under 0.3 before the next.
- The place changes, and the train jumps, only while the view is black: the frame before the change and the frame of it both have fade level 0.
- The cab and the seat follow their vehicle's position, heading and gradient, never its roll, and none of the shot's own shake.
- `golden_line` and `golden_line_nri` must not change in behaviour. What `examples/golden_line/` gains is opt-in and off by default. No shader changes.
- Automated runs are headless on the stub runtime (`XR_RUNTIME_JSON=<bin>/openxr_stub.json`). None starts SteamVR, and none shows a window.
- The controls are shared with the Quest build. Its graphics settings stay as they are.
- `core/nri.ts` is generated: change `core/nri/nri_interop.d.ts` and run `tools/gen_nri_classes.py`.
- It must build with `-mm` gc, rc and own.
- Branch `golden-line-vr-controllers` from `origin/main`. The user's own changes (`run_jit_golden_line.bat`, `external/Donut`) are never committed.

## Review Focus

1. **A button press during a fade or while the train travels.** Expected: ignored until the view is back, never a second change queued or a view stuck black. Pinned in Task 4 (`press=20,26`).
2. **The headset taken off, or the system menu opened, mid-fade.** Expected: the fade waits and finishes after focus returns. Pinned in Task 4 (`unfocus_frame` inside a fade).
3. **The system recentres after a snap turn or in the cab.** Expected: the head returns to the current place, facing its way, not to the seat. Pinned in Task 4 (`recentre_frame` in the cab).
4. **No controllers, or a runtime that refuses the bindings.** Expected: the ride runs in the seat and prints one line; the keyboard still works. Pinned in Task 1 (`no_input=1`).
5. **A turn with the head away from the recentred origin.** Expected: the view turns about the head, which doesn't move. Pinned in Task 3 (the stub's head is off the origin; drift under 1 mm).

---

### Task 1: Controller input in the OpenXR layer and the stub

**Files:**
- Modify: `core/nri/nri_openxr.cpp`, `core/nri/nri_interop.d.ts`, `core/nri.ts` (regenerated), `core/nri/openxr_stub.cpp`, `examples/nri/openxr_nri.ts`
- Test: `CMakeLists.txt` (beside `openxr_nri.stub.vk`)

**Interfaces:**
- Produces, C and `.d.ts`:
  - `Nri_XrSyncInput(): int`: reads the controllers once a frame. 1 on the frame the place button goes down, else 0; 0 when unfocused or without input.
  - `Nri_XrTurnAxis(): f32`: the turn stick's left-right position as of the last sync, -1 left to 1 right, else 0.
- Produces, `core/nri.ts`: `Nri.xrSyncInput(): int`, `Nri.xrTurnAxis(): f32`.
- Produces, stub script keys:
  - `press=<n>[,<n>...]`: the button is down for the 5 frames after frame n has ended.
  - `turn=<n>[,-<n>...]`: the stick is full right for the 30 frames after frame n; a minus sign means full left.
  - `no_input=1`: `xrCreateActionSet` fails with `XR_ERROR_RUNTIME_FAILURE`.

- [ ] **Step 1: Write the failing tests.** `openxr_nri` prints `Input: button` when `xrSyncInput()` is 1, and `Input: turn right` / `Input: turn left` when the axis first passes 0.7 / -0.7. Both tests also fail on `OpenXR stub: misuse`:
  - `openxr_nri.stub_input.vk`: `-vk -hiddenWindow 100000`, script `ready_ms=200;press=20;turn=40,-80;exit_frame=130`. Passes on `Input: button[^I]*Input: turn right[^I]*Input: turn left`.
  - `openxr_nri.stub_no_input.vk`: `-vk -test`, script `ready_ms=200;no_input=1`. Passes on `OpenXR: no controller input.*Test PASSED`.
- [ ] **Step 2: Run them and see them fail.** `ctest --test-dir build-release-rtx-own -R "openxr_nri.stub" --output-on-failure`. Expected: the two new ones FAIL, the old ones PASS.
- [ ] **Step 3: Add the actions to the stub.** Implement `xrStringToPath`, `xrCreateActionSet`, `xrDestroyActionSet`, `xrCreateAction`, `xrSuggestInteractionProfileBindings`, `xrAttachSessionActionSets`, `xrSyncActions`, `xrGetActionStateBoolean` and `xrGetActionStateFloat`. A misuse is printed for: suggesting bindings after attaching, attaching twice, syncing an unattached set, reading a state before any sync. `xrSyncActions` returns `XR_SESSION_NOT_FOCUSED` outside FOCUSED, and states are then inactive.
- [ ] **Step 4: Add the actions to `nri_openxr.cpp`.** Made in `Nri_XrCreateSession`, after the space; destroyed in `Nri_XrDestroy`. A failure prints `OpenXR: no controller input (<result>)` once and leaves the session working. A profile the runtime refuses is skipped; input counts as failed only if all are. Action set `ride`, actions `change_place` (boolean) and `turn` (float), localized "Change place" and "Turn". The bindings, all under `/user/hand/right/input/`:

  | Interaction profile | change_place | turn |
  | --- | --- | --- |
  | `/interaction_profiles/oculus/touch_controller` | `a/click` | `thumbstick/x` |
  | `/interaction_profiles/valve/index_controller` | `a/click` | `thumbstick/x` |
  | `/interaction_profiles/htc/vive_controller` | `menu/click` | `trackpad/x` |
  | `/interaction_profiles/khr/simple_controller` | `select/click` | (none) |

  The button's edge is `isActive && changedSinceLastSync && currentState`.
- [ ] **Step 5: Regenerate `core/nri.ts`, build `openxr_nri`, run the tests.** Expected: all `openxr_nri` tests PASS.
- [ ] **Step 6: Commit** "OpenXR controllers: a button and a turn stick".

### Task 2: Anchors for the three places

**Files:**
- Modify: `examples/golden_line/golden_line_shots.ts` (`TracksideRig`, `CabRig`'s neighbours, `Cameraman`), `examples/golden_line_nri_vr/golden_line_nri_vr_anchor.ts`, `examples/golden_line_nri_vr/golden_line_nri_vr.ts`
- Create: `tools/vr_places_check.py`
- Test: `CMakeLists.txt`

**Interfaces:**
- Produces, in `golden_line_shots.ts`:
  - `shCabBasePose(out: ShotPose)`: vehicle 0, `SH_CAB_EYE` looking at `SH_CAB_AIM`, no shake.
  - `Cameraman.holdTrackside: boolean = false`: when true, `update` never calls `rearm`.
  - `Cameraman.tracksidePassed(c: ShotContext): boolean`: `rearm`'s own condition, `c.sFront - shTrainLength() > spot + 55.0`; false for other shots.
  - `Cameraman.tracksideStand(out: ShotPose): boolean`: false unless the trackside rig runs. The eye is at the rig's spot, side and lateral, 1.65 m above its ground. The target is the point on the line 45 m back toward the oncoming train, at the eye's height. Vehicle -1.
- Produces, in `golden_line_nri_vr_anchor.ts`:
  - `const PLACE_SEAT: int = 0; const PLACE_CAB: int = 1; const PLACE_LINESIDE: int = 2;` and `placeShot(place: int): int`, `placeOfShot(shot: int): int` (any other shot gives `PLACE_SEAT`).
  - `class PlaceAnchor`, replacing `SeatAnchor`: `ride(place: int, matrix: number[])` for the seat and cab (`SeatAnchor.update`'s maths on that place's base pose), `stand(pose: ShotPose)` for the lineside (level, heading to the target), and `position()`, `orientation()`, `static vehicle(place: int): int` (coach, engine 0, and -1).
- Produces, the POSE line: `POSE <frame> <matrix 12> <centre 3> <right 3> <up 3> <forward 3> <place> <fade>`. The matrix is the place's vehicle's, or the coach's at the lineside. The fade is 1 until Task 4. The first 25 values keep their positions, so `vr_pose_check.py` still works.

- [ ] **Step 1: Write the failing tests.** `tools/vr_places_check.py <exe> --expect <place>[,<place>...] [--turns <degrees>[,...]] -- <args>`. For each run of frames in one place it asserts:
  - seat and cab: the head stays within 1 mm in the vehicle's roll-free frame, `|right . y| < 1e-4`, and the vehicle travels over 10 m in total;
  - lineside: the head doesn't move by more than 1 mm between two changes of place, and `|right.y| < 1e-4` in the world;
  - the places seen, in order, are exactly `--expect`.

  Exit 77 passes through. New tests on the stub (`ready_ms=200`), run as `-vk -vr -hiddenWindow 300 -vrPoseDump`: `golden_line_nri_vr.vr_stub_cab.vk` (`-shot cab`, `--expect 1`) and `golden_line_nri_vr.vr_stub_lineside.vk` (`-shot trackside`, `--expect 2`).
- [ ] **Step 2: Run them and see them fail** (`-vr` forces the seat; the POSE line has no place).
- [ ] **Step 3: Implement.** With `-vr`, `-shot cab` and `-shot trackside` are kept; anything else is the seat. `cameraman.holdTrackside` is set with `-vr`. `updateXrEyeViews` takes its anchor from `placeOfShot(this.cameraman.shot)`. `-vrSimSeat` uses `PlaceAnchor` with `PLACE_SEAT`.
- [ ] **Step 4: Run** `ctest --test-dir build-release-rtx-own -R "golden_line_nri_vr\." --output-on-failure`. Expected: PASS, `vrsim_seat` and `vr_stub_recentre` included.
- [ ] **Step 5: Check the other rides are unchanged.** `ctest -R "^golden_line(_nri)?\."` passes, and `git diff` on `examples/golden_line/` shows only additions besides the one `rearm` guard.
- [ ] **Step 6: Commit** "golden_line_nri_vr: the cab and the lineside as places".

### Task 3: Snap turns

**Files:**
- Create: `examples/golden_line_nri_vr/golden_line_nri_vr_places.ts`
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr_eyes.ts`, `examples/golden_line_nri_vr/golden_line_nri_vr.ts`, `tools/vr_places_check.py`
- Test: `CMakeLists.txt`

**Interfaces:**
- Consumes: `Nri.xrSyncInput()`, `Nri.xrTurnAxis()` (Task 1), the POSE line (Task 2).
- Produces:
  - `class SnapTurn { step(axis: number): number }`: the turn to make now in radians, positive to the left. A push to the right gives -30 degrees, once.
  - `Recentre.turn(left: EyeView, right: EyeView, angle: number)`: turns the view by `angle` about the head.

- [ ] **Step 1: Write the failing test.** `--turns` asserts the heading's steps between consecutive frames in the vehicle's frame: every step over 1 degree is listed, each within 0.1 degrees of the expected one, positive to the left, none extra. The 1 mm drift check stays on through them. `golden_line_nri_vr.vr_stub_turn.vk`: script `ready_ms=200;turn=60,120,-180`, `--expect 0 --turns -30,-30,30`.
- [ ] **Step 2: Run it and see it fail** (no turns found).
- [ ] **Step 3: Implement.** Sync once a frame in `renderXrFrame`, only when a frame has begun. For a head centre `h`, the recentre before (`c`, `yaw`) and the turn `a`:

  ```
  yaw' = yaw - a
  c'   = h - R(yaw') R(-yaw) (h - c)      R(y): the turn about +y by y
  ```

  so the head keeps its place in the anchor's frame while the view turns. A new recentre (the system's, or a change of place) drops earlier turns.
- [ ] **Step 4: Run the test.** Expected: PASS. Flip the turn's sign once and see it FAIL, then restore it.
- [ ] **Step 5: Commit** "golden_line_nri_vr: snap turns".

### Task 4: Changing place through a fade

**Files:**
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr_places.ts`, `examples/golden_line_nri_vr/golden_line_nri_vr.ts`, `tools/vr_places_check.py`
- Test: `CMakeLists.txt`

**Interfaces:**
- Consumes: `placeShot`, `placeOfShot`, `holdTrackside`, `tracksidePassed` (Task 2), `RideCore.setShot(shot: int)`, `Cameraman.travelling`, `Cameraman.cuts`.
- Produces: `class PlaceFade`:
  - `level: number`: 1 clear, 0 black.
  - `request(place: int)`: ignored unless the view is clear and still.
  - `step(dt: number, arrived: boolean): int`: the place to change to on this frame, or -1.

  States: clear, fading out, black (asks for the change on the first step after a frame at level 0, then waits for `arrived`), fading in.

- [ ] **Step 1: Write the failing tests.** The check asserts, for every change of place and every lineside jump over 1 m, that the frame before and the frame itself have fade 0, and that the last frame has fade 1. On the stub (`ready_ms=200`), `-hiddenWindow 700` unless given:
  - `vr_stub_places.vk`: `press=60,200,340`, `--expect 0,1,2,0`.
  - `vr_stub_press_twice.vk`: `press=20,26`, `--expect 0,1` (the second falls inside the fade).
  - `vr_stub_fade_unfocus.vk`: `press=60;unfocus_frame=66;refocus_frame=120`, `--expect 0,1`.
  - `vr_stub_cab_recentre.vk`: `press=60;recentre_frame=200`, `--expect 0,1` (the drift check holds the head in the cab).
  - `vr_stub_passed.vk`: `-shot trackside -hiddenWindow 3000`, `--expect 2 --jumps 1`: at least one move ahead of the train, on a black frame.
  - `vr_black.vk`: `-vr -test -vrFade 0` on the stub. `-vrFade <0..1>` pins the level; at 0, `-test` passes only if every pixel of both layers is black.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
  - The fade multiplies `G_TONE`'s exposure, and only in the eyes' constants, so at 0 the tone mapping gives exact black.
  - Its clock is the real frame time (at most `MAX_FRAME_DT`; 1/60 under `-test`), 0 while unfocused, and not stopped by `-clock`.
  - In `renderXrFrame`, before `record`: the button requests the next place; at the lineside, `tracksidePassed` requests the lineside again. `step` returning a place calls `setShot(placeShot(place))` and clears `recentre.done`.
  - `arrived` is `!cameraman.travelling` with `cuts` changed since the request.
- [ ] **Step 4: Run** `ctest --test-dir build-release-rtx-own -R "golden_line_nri_vr\.vr" --output-on-failure`. Expected: PASS.
- [ ] **Step 5: Commit** "golden_line_nri_vr: change place with a button, through a fade".

### Task 5: Keyboard, docs and the three memory models

**Files:**
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr.ts` (`pollInput`, the header comment), `docs/golden_line_vr.md`

- [ ] **Step 1: Keys in `-vr`.** In `pollInput`, 4, C and 2 call `PlaceFade.request` with the seat, the cab and the lineside. 1, 3, 5, D, H and dragging do nothing; W, S and M work as now. Without `-vr` nothing changes.
- [ ] **Step 2: Docs.** In `docs/golden_line_vr.md`: a controls table, the places, `-shot` and `-vrFade` in the switches, the new tests, the stub's keys, and the headset checklist extended (each place, the fade, turns both ways, the button after a train has passed). Say that the seat ran on SteamVR on 2026-12-22 and that the controllers haven't been tried on a headset yet. Remove what is now done from "What's next".
- [ ] **Step 3: Build in all three models.** `golden_line_nri_vr`, `golden_line_nri`, `golden_line` and `openxr_nri` with the `release-rtx-rc`, `default-own` and `release` presets. Expected: no errors.
- [ ] **Step 4: Full runs.** `ctest -R "golden_line|openxr_nri|multiview_nri"` in the rc and own builds. Expected: no failures. Skips are reported by name.
- [ ] **Step 5: Commit** "golden_line_nri_vr: controls' keys and docs".
- [ ] **Step 6: Final review** of the whole branch by one fresh reviewer; real findings fixed and the tests run again. Then the user's headset run, before a PR is opened if they want it first.
