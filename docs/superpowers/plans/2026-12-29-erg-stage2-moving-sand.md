# erg stage 2: moving sand. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The sand rises ahead of the creature, stands in ridges along its sides, and is left as a trench that slides and fades away in about a minute, with basic spray where the body meets it.

**Architecture:** A compute module, `ErgSand`, keeps two scrolling windows of height differences and steps them at 30 Hz: press the body in, slide, fade. Once a frame it writes what is shown (the last two steps blended, with the drawn frame's body pressed in) to a two-layer texture, which the ground's shaders add to the dunes. Spray is born in TypeScript and flies in the vertex shader. The ride isn't changed and never reads the sand.

**Tech Stack:** tslang TypeScript, HLSL (shader model 6.1), NRI (D3D12, Vulkan), CMake/CTest, Python 3. C++ only for one texture state.

**Spec:** `docs/superpowers/specs/2026-12-29-erg-design.md`. This plan covers **stage 2** only: no final body, paddles, dive, shadows, dust from crests, glitter, time of day, sound or Quest work.

**The gate:** stage 1's headset ride has not been done. The user chose to plan stage 2 before it. Nothing here changes the ride, so its answers can still change speed, turns or vignette without touching this work.

**Settled here, for the user to overrule:**
- **The body gets the design's size.** Stage 1 drew it 7 m wide and 6 m tall by mistake; the design says 14 m and 8 m. The path, deck and limits don't change, but the rider sees twice as much back.
- **Sliding looks at the disturbance alone, not the dune under it.** The sand module then needs no ground data. Cost: on a slip face a trench wall can stand steeper than 34 degrees. The limit is a slope of 0.5 (27 degrees) to make up for part of it.
- **Spray is born on the CPU** and moved by a formula on the GPU, not by a compute pass. That keeps it testable: a test proves that it never crosses the deck.
- **A fourth, finer ring of ground** (0.25 m cells, 40 m around the camera), or the sand's edge along the body would be drawn in 1 m steps.

## Global Constraints

- Nobody opens the website the spec names, or its code, models, sounds or shaders. No Dune names or terms anywhere.
- The ride, its limits and its pose are unchanged: every `erg_ride_test.*` and `erg.vr_stub_*` test passes unmodified.
- Units are metres, y up. World positions are `number` (64-bit); the GPU only gets positions relative to the camera or to a window's corner.
- Windows: 1024 x 1024 texels, 0.25 m (256 m) and 2 m (2048 m), centred on the head, wrapped, 30 steps a second. The sand steps with the ride's own steps, one for every three of 1/90 s, so it is the same at any frame rate and stands still while the ride is held.
- Drawing only: the ride never reads the sand back. Reading back is for tests.
- Logic is TypeScript. `core/nri.ts` is generated: change `core/nri/nri_interop.d.ts`, then run `python tools/gen_nri_classes.py`.
- No existing example's output changes.
- Automated runs are headless. None starts SteamVR or shows a window. A GPU case takes a minute at most.
- It must build in `build-release` (gc), `build-release-rtx-own` (rc, despite its name) and `build-own` (own, Debug). Develop in the first; never configure two trees at once; reconfigure after adding a file, import or test.
- Work on branch `erg-stage2`, cut from a freshly fetched `origin/main`. Its first commit is this plan. Never commit `external/Donut`.

## Review Focus

1. **The creature turns back beside its own trail,** which left the fine window and enters it again. Expected: the old trench is still there and doesn't appear or vanish as it comes near. Pinned in Task 2 (`reenter`) and Task 4 (`uturn`).
2. **The creature stands still, or crosses its own fresh trail in a circle.** Expected: ridges and trench stay stable, never growing step by step. Pinned in Task 2 (`stand`).
3. **A long hitch, or the headset taken off.** Expected: no gap in the trench, and nothing fades while the ride is held. Pinned in Task 1 (`tread`) and Task 4 (`held`).
4. **A sharp crest, where the back is only 1 m above the sand.** Expected: no sand over the back, and no spray at the rider. Pinned in Task 2 (`press`) and Task 5 (`spray`).
5. **A ride 400 km out.** Expected: the same sand as at the start. Pinned in Task 2 (`far`).

## File Structure

| File | Responsibility |
| --- | --- |
| `examples/erg/erg_tread.ts` (new) | the body as the sand feels it: 24 footprints from the ride, at a step or as shown. No GPU |
| `examples/erg/erg_sand.ts` (new) | `ErgSand`: buffers, pipelines, the 30 Hz steps, the shown texture. Knows footprints, not the ride |
| `examples/erg/erg_spray.ts` (new) | the puffs: birth, slots, and where one is at a time. No GPU |
| `examples/erg/erg_sand_test.ts` (new) | `ErgSand` alone on hand-made footprints, read back and checked |
| `shaders/erg_sand.hlsl` (new) | `sand_press_cs`, `sand_slide_cs`, `sand_show_cs` |
| `shaders/erg_spray.hlsl` (new) | `spray_vs`, `spray_ps` |
| `erg_boxes.ts`, `erg_ride.ts`, `erg_ride_test.ts`, `erg.ts`, `shaders/erg.hlsl`, `erg_common.hlsli`, `erg.cfg` | changed as the tasks say |

---

### Task 1: The body's size, and its footprints

**Files:** Create `examples/erg/erg_tread.ts`. Modify `erg_boxes.ts`, `erg_ride.ts`, `erg_ride_test.ts`, `CMakeLists.txt` (cases `size`, `tread`, `uturn`).

**Interfaces, produced:**
- `erg_ride.ts`: `BODY_WIDTH = 14.0`, `BODY_HEIGHT = 8.0`; `segmentWidth(i: int): number`, the taper that `erg_boxes.ts` has now, moved here (0.62 of the full width at the head), without the narrowing of every other box, which stays in `erg_boxes.ts`; `Ride.stepCount: int`; `Ride.shownFraction: number`, 0 to 1 between the last two steps; `Ride.segmentAt(i: int, step: int, out: SegmentPose)`, the pose after ride step `step`, for the last 8 steps (the ride keeps the head's `s` of each).
- `RideScript` `"uturn"`: `pace` 1 throughout; steer 0 until 25 s, then 0.8 for the time that turns the head by 180 degrees (a constant found with the test below), then 0.
- `erg_tread.ts`: `class Footprint { x, z, heading, halfWidth, halfLength, clearLeft, clear, clearRight: number }` and `footprints(ride: Ride, step: int, out: Footprint[])`; `step` -1 means as shown now. `clear` is the back's height over `duneHeight` at the segment's middle; `clearLeft` and `clearRight` are the same at its two edges, with the back's roll.

- [ ] **Step 1: Write the failing cases** in `erg_ride_test.ts`:
  - `size`: the widest `segmentWidth` is 14.0, the head's is 8.68, and the boxes' first segment matches it in `ErgBoxes.data`.
  - `tread`: over 60 s of `wander` at 60, 90 and 144 frames a second, and once with a 0.5 s hitch, the footprints of every third step differ by less than 1 cm between frame rates; consecutive ones of one segment are never more than 0.51 m apart; `clear` is in 1.0 to 7.0.
  - `uturn`: 25 s after the turn begins, the heading is 180 degrees (±3) from the start's, and the way back runs 60 to 120 m beside the way out. Limits as in the other script cases.
- [ ] **Step 2: Run** `ctest --test-dir build-release -R "erg_ride_test\.(size|tread|uturn)"`. Expected: they don't compile, or fail on 7.0.
- [ ] **Step 3: Implement.** `erg_boxes.ts` uses `segmentWidth` and `BODY_HEIGHT`, every other box 0.8 m narrower than that.
- [ ] **Step 4: Run** `ctest --test-dir build-release -R "^erg"`. Expected: all pass, the old cases unmodified.
- [ ] **Step 5: Commit** "erg: the body as wide as designed, and its footprints".

### Task 2: The sand's steps

**Files:** Create `examples/erg/erg_sand.ts`, `shaders/erg_sand.hlsl`, `examples/erg/erg_sand_test.ts`. Modify `shaders/erg.cfg`, `CMakeLists.txt` (`add_tslang_nri_example(erg_sand_test ... SHADERS erg_shaders)`, one test per case and API, headless as `compute_nbody_nri -test`).

**Interfaces**
- Consumes: `Footprint` (Task 1).
- Produces `ErgSand`: `init(device: NriDevice, queue: NriQueue, folder: string, queuedFrameNum: int): boolean`; `step(commandBuffer: NriCommandBuffer, slot: int, headX: number, headZ: number, feet: Footprint[], fade: boolean)`, at most 2 a frame; `readback(commandBuffer)` then `read(window: int): boolean` and `heightAt(window: int, x: number, z: number): number`, `freshAt(...)` (nearest texel, for tests); `fill(window: int, height: (x: number, z: number) => number)` for tests; `destroy()`. `SAND_STEP = 1.0 / 30.0`.

**The state.** One storage buffer of `float2` (height difference, freshness): 2 windows x 3 slots x 1024 x 1024 (48 MiB). Texel (i, k) of the world, at `i * spacing`, lives at `(k & 1023) * 1024 + (i & 1023)`. The slots are *from*, *to* and *work*. A step reads *to* and writes *work* (press), then reads *work* and writes *from* (slide), then *from* and *to* change names. A `Storage` to `Storage` barrier follows each dispatch. Fine window first, since it reads the coarse one's last state.

**The press pass, per texel:**

```
v = in the window of `to` ? to[texel] : window is fine ? bilinear(coarse to, place) : 0
if (fade) { v.height = sign * max(|height| * exp(-1/600) - 0.005/30, 0); v.fresh = max(v.fresh - 1/1800, 0) }
f = the footprint whose |along| - halfLength is least          // along, side: the place in its frame
clear = the parabola through clearLeft, clear, clearRight at side
u = |side| / halfWidth;  e = |side| - halfWidth
if |along| < halfLength + 0.25:
    if u < 1:            height = min(height, -min(2.5, 8 - clear) * (1 - u*u));      fresh = 1
    else if e < 4:       height = max(height, min(1.0, clear - 0.5) * ridge(e));      fresh = 1
if f is the head and it lies 0..6 m ahead of its front (a) and u < 1.2:
                         height = max(height, min(1.2, clear - 0.5) * (1 - a/6)^2 * (1 - (u/1.2)^2));  fresh = 1
ridge(e) = e < 1.5 ? smoothstep(0, 1.5, e) : ((4 - e) / 2.5)^2
```

**The slide pass, per texel:** over the 8 neighbours at distance D (spacing, or spacing x √2), the sum of `0.1 * sign(diff) * max(|diff| - 0.5 * D, 0)`, `diff` being the neighbour's height less its own. A neighbour outside the window gives nothing. Freshness is copied.

- [ ] **Step 1: Write the failing cases** in `erg_sand_test.ts`, each printing `Test PASSED` or what differed:
  - `press`: one footprint (heading 0, half width 7, half length 1.875, `clear` 4), one step: -2.5 (±0.05) in the middle, a ridge of 1.0 (±0.1) 1.5 m outside each side, exactly 0 at 12 m. With `clear` 1.0, nothing within 11 m is higher than 0.5.
  - `slide`: both windows filled with a cone (8 m tall; radius 8 m in the fine one, 32 m tall and wide in the coarse one), 1800 steps without fading: no slope over 0.55, and the volume within 0.1 percent of the start's.
  - `fade`: a trench of 2.5 m with gentle sides, 1800 steps: its depth never grows, is 0.8 to 1.1 m after 600 steps and under 0.05 m after 1800; freshness 0 at the end.
  - `stand`: the same 24 footprints in a row for 600 steps: the highest and lowest sand differ by less than 0.05 m between steps 300 and 600.
  - `reenter`: a trench, the head moved 300 m along it and back over 40 s, 95 m to its side: inside 96 m of the head, the two windows differ by less than 0.25 m everywhere on the trench, and it is deeper than 0.1 m (40 s old, it has faded to about 0.25).
  - `far`: `press` around (400000, 400000) gives the bytes that it gives around (0, 0).
- [ ] **Step 2: Run** `ctest --test-dir build-release -R erg_sand_test`. Expected: fail, the module is missing.
- [ ] **Step 3: Implement** the shaders and `ErgSand`. Footprints go to the GPU relative to the window's corner. Constants and footprints are in host buffers with room for each queued frame's 2 steps.
- [ ] **Step 4: Run** again, both APIs. Expected: pass, and `press` agrees to 1 mm between D3D12 and Vulkan.
- [ ] **Step 5: Commit** "erg: sand that is pressed, slides and fades".

### Task 3: What is shown

**Files:** Modify `erg_sand.ts`, `erg_sand.hlsl`, `erg_sand_test.ts`, `core/nri/nri_interop.cpp` and `.d.ts` (a texture state read by vertex and pixel shaders, `VertexShaderResource = 17`, and `TextureState` case 17), then regenerate `core/nri.ts`.

**Interfaces, produced:** `ErgSand.show(commandBuffer: NriCommandBuffer, slot: int, fraction: number, feet: Footprint[])`, leaving the texture in the new state; `ErgSand.view(): NriDescriptor | null`; `centreX`, `centreZ` of the windows as shown.

The texture is `RGBA16_SFLOAT`, 1024 x 1024 x 2 layers, wrapped like the buffer: height, slope along x, slope along z, freshness. `sand_show_cs` works in groups of 8 x 8 with a `groupshared` 10 x 10 of heights: `lerp(from, to, fraction)` (a texel outside *from*'s window takes *to*), then the press above with the shown footprints and no fading. Slopes are central differences.

- [ ] **Step 1: Write the failing cases:** `show`: with a footprint 0.5 m on from the last step's, the shown trench's front edge is where the shown one is, within a texel, at fractions 0, 0.5 and 1; the slopes match differences of the heights read back to 0.02. `seam`: the texels on either side of the wrap are neighbours in the world.
- [ ] **Step 2: Run** them. Expected: fail, there is no `show`.
- [ ] **Step 3: Implement.** Then run `ctest --test-dir build-release -R "erg_sand_test|bokeh_nri|multiview_nri"`. Expected: pass on both APIs, without validation errors.
- [ ] **Step 4: Commit** "erg: the sand as it is shown".

### Task 4: The sand under the ride

**Files:** Modify `erg.ts`, `erg_ground.ts`, `shaders/erg.hlsl`, `shaders/erg_common.hlsli`, `CMakeLists.txt`.

**Interfaces**
- Consumes: `footprints` (Task 1), `ErgSand.step/show/view/readback/heightAt/freshAt` (Tasks 2 and 3).
- Produces: `-sandCheck <straight|uturn|held>`, which with `-test` also checks the sand after the last frame. Profiler pass "sand".

**The ground's rings** become four: 0.25, 1, 4 and 16 m. The first has no heights of its own: its base is the 1 m lattice, interpolated with its slopes, so `GroundTiles` keeps its three. `g_rings` and `g_holes` grow to 4 entries each, and `HOLES_AT`, `SUN_AT` and `CAMERA_AT` with them. Each ring blends into the next as now, sand included.

**The sand in the ground's shaders:**
- `sandAt(position)` samples both layers with a repeating linear sampler at `(world modulo 2048 / spacing + 0.5) / 1024`. By the distance from the windows' centre (the larger of x and z): the fine layer up to 96 m, blended into the coarse one by 120 m, nothing from 1000 m (blended from 880).
- The vertex shader adds the height, less and less from 480 m to 560 m from the camera, where cells are too wide for a trench. The pixel shader adds the slopes to the base's, at every distance.
- Fresh sand has no ripples and is a little darker: `ripples *= 1 - fresh`, `sand *= lerp(1, 0.86, fresh)`.

**The frame:** after `advanceRide`, one `step` for every third ride step passed since the last frame, with that step's footprints; then `show` with the shown footprints and `fraction = (stepCount % 3 + shownFraction) / 3`. No step is ever skipped: the ride takes at most 6 steps a frame, so that is 2 at most. (What is shown is up to one sand step behind the ride; the shown footprints cover that at the body.)

- [ ] **Step 1: Write the failing tests.**
  - `erg.sand_straight.dx12/.vk` (`-script straight`, 40 s): beside the path the head took, 100 m from the head and more, the middle is 0.1 to 2.5 m deep and shallower the older it is; both ridges are above 0; 60 m to either side the sand is exactly 0.
  - `erg.sand_uturn.vk`: on the way back, the old trench beside the head is still at least 0.1 m deep in both windows.
  - `erg.sand_held.vk`, on the stub (`unfocus_frame=400;refocus_frame=700`): nothing changes in the sand while held.
  - `erg.sand_look.dx12/.vk`: from a still camera 10 m above the trail, pixels in the trench differ from the same view before the creature came.
- [ ] **Step 2: Run** `ctest --test-dir build-release -R "erg\.sand"`. Expected: fail on the unknown switch.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `ctest --test-dir build-release -R "^erg"`. Expected: all pass, among them the magenta gap checks (now with four rings), `erg.stream.*` and the eye comparisons, `vrsim_ipd0` still byte for byte.
- [ ] **Step 5: Look at it.** Render the window's view, a side view and one from 60 m above the trail with `-testOutput`; check by eye for steps along the body, sand on the back and a visible window edge. Send them to the user.
- [ ] **Step 6: Commit** "erg: the sand gives way to the creature".

### Task 5: Spray

**Files:** Create `examples/erg/erg_spray.ts`, `shaders/erg_spray.hlsl`. Modify `erg.ts`, `erg_ride_test.ts`, `shaders/erg.cfg`, `CMakeLists.txt`.

**Interfaces, produced:** `ErgSpray`: `step(feet: Footprint[], speed: number, time: number)` once a sand step; `fill(cameraX, cameraY, cameraZ, time: number)`; `data: f32[]`, `count: int`, `PUFF_FLOATS = 8` (place, age, velocity, size); `place(i: int, time: number, out: number[])`: x, y, z and radius, for tests.

- 4096 puffs, the oldest replaced. `round(48 * speed / 15)` are born a step, none at rest, from a fixed-seed generator, so a script always gives the same ones.
- Born along both sides of the first 8 segments, at the ridge's top, thrown outwards at 1 to 3 m/s and upwards at 1.5 to 4 m/s, plus a third of the body's own speed.
- They live 0.8 to 1.6 s: `p + v * t + (0.5, -4.9, 0) * t²`, growing from 0.3 to 1.2 m in radius. The vertex shader uses the same formula as `place`.
- Drawn after the sky: quads facing the camera (the point between the eyes, so that both eyes see the same puff), depth tested but not written, premultiplied alpha of at most 0.3, fading in, out and within 3 m of the camera. Sand's colour, lit, hazed, and under the vignette.

- [ ] **Step 1: Write the failing case** `spray` in `erg_ride_test.ts`: over 120 s of `wander`, `slalom` and `circle`, no puff, radius included, is ever inside the deck's box (4 x 3 m, from its floor to 2.5 m above it, 0.3 m wider all around); no puff is born at rest; at most 4096 live; two runs give the same `data`. And `erg.spray.dx12/.vk`: at full speed, sand-coloured pixels stand against the dark side of the body, where a run at rest has none.
- [ ] **Step 2: Run** them. Expected: fail, the module is missing.
- [ ] **Step 3: Implement.** If the deck case fails, lower the speeds upwards and outwards; don't remove puffs near the deck.
- [ ] **Step 4: Run** `ctest --test-dir build-release -R "^erg"`. Expected: all pass, the eye comparisons too.
- [ ] **Step 5: Commit** "erg: spray along the body".

### Task 6: Measurement, documentation, all builds

**Files:** Modify `docs/erg.md`, `README.md` (its line on erg).

- [ ] **Step 1: Measure** as `docs/erg.md` says, 2698 x 2698 an eye, 4 samples, `-script circle`, by pass. The budget is 9 ms for the whole frame. If it is exceeded, report which pass costs most and stop; don't lower quality silently.
- [ ] **Step 2: Write** the sand, the spray, `-sandCheck` and the new numbers into `docs/erg.md`. Add to the headset checklist: does the sand look solid at the body's sides, does the spray disturb, is the wider back in the way of the view?
- [ ] **Step 3: Build and test in all three trees,** one after another. Expected: `ctest -R "^erg"` passes in each.
- [ ] **Step 4: Run the full suite** in `build-release`. Expected: no failure that `main` doesn't have.
- [ ] **Step 5: Commit** "erg: the moving sand documented and measured". Push and open the PR only when the user asks.
- [ ] **Step 6: The user looks at it,** in the window or the headset. The headset checklist of stage 1 is still open and can be done in the same ride.
