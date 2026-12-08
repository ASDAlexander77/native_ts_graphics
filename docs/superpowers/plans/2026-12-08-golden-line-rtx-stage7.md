# golden_line RTX showcase, stage 7: DLSS 5 over the RTX frame, the ride's cost, README

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `golden_line -rtx -dlss5` runs DLSS 5 over the ray-traced, DLSS-RR-denoised frame on both APIs. `-profile` summarizes a whole ride (GPU and wall-clock frame times, worst frames, frames over budget, DLSS 5's own cost). The README's RTX section is finished, with the measured numbers and raster/RTX/DLSS 5 screenshots.

**Architecture:**
- **DLSS 5's guides at the output's size.** Under `-rtx` the scene's depth is at DLSS-RR's render size. DLSS 5 runs at the window's size over the tone-mapped image. So its `SceneGuides` read `RtxFrame.displayDepth()`: the scene's depth brought up to the output's size, which `upsampleDepth` already writes for the steam and birds.
  - DLSS 5's motion comes from `rtxUnjittered`, the unjittered worldToClip at the output's size.
  - At that point the live volatile `Globals` write is the display constants written for the birds: unjittered, output-sized, with `G_CAMERA_FORWARD + 3` rescaled. `guides_ps` reads only `cameraPos`, `cameraForward.xyz`, `cameraRight` and `cameraUp` from them.
  - Its history resets on `cut || firstFrame || jumped`, like DLSS-RR's.
- **Train motion targets, one per guide set.** `TrainRenderer` holds one array of motion pipelines and one binding set today. `createMotionPipelines` appends to the array and overwrites the set, so two guide sets (DLSS-RR's at render size, DLSS 5's at output size) would draw with each other's pipelines and depth. A `TrainMotionTarget` per guide set (its pipelines and its set) replaces that shared state; `SceneGuides` owns its target.
- **One NGX instance.** The pass makes one `Dlss` (`app.createDlss()`) when `-rtx` or `-dlss5` asks for it. `RtxFrame.init` and `Dlss5.init` make their features from it, as rtxpt does (`examples/rtxpt/rtxpt.ts:446-448`). Neither keeps it: the `own` model refuses a class keeping another's object.
- **The ride's cost.** `GpuProfile` keeps whole-ride totals besides its 120-frame averages:
  - GPU frame times: average and worst, from the per-frame timer queries it already reads;
  - wall-clock frame times: average, worst, and the count over 33.3 ms, from `onAnimate`'s elapsed time;
  - a new DLSS 5 span.
  - The first `PROFILE_WARMUP` 120 frames are left out (shader and pipeline creation, the first chunks).
  - It logs one `Profile ride` line at exit.

**Tech Stack:** tslang, Donut/NVRHI, NGX (DLSS-RR, DLSS-NR), ShaderMake, CTest, PowerShell (System.Drawing for the JPEGs).

**Spec:** `docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md`, stage 7 of 7: "DLSS 5 on top, performance pass to the target, README section with screenshots". Stages 1-6 are merged (PR #385-#392).

## Measured before writing (2026-12-08, RTX 5080, 2560x1440, `-director -hiddenWindow 3600`)

- **GPU frame**, the 120-frame averages under `-rtx` at quality 2: 6.3-9.4 ms (D3D12), 6.5-9.3 ms (Vulkan). The spec's 60 fps average holds with DLSS 5 off; no optimisation task is planned against it.
- **Wall-clock hitches** appear in both the RTX and the raster ride, over 33.3 ms:
  - about 75-120 ms every ~25 frames while the director pre-builds the next location ("a piece built every quarter second");
  - 290-650 ms at cuts that build several chunks at once.
- **Their cause is CPU chunk building:** per chunk, generation 36 ms, trees 22 ms, structures 11 ms. RTX adds 4-5 ms (the terrain's cluster cut) to the ~72 ms the raster spends.
- **The user's ruling (2026-12-08):** the chunk-generation hitches are a separate follow-up PR, since they affect the raster mode too. Stage 7 measures and reports them, with no fix. The `Profile ride` line counts them so that follow-up has a number to beat.

## Global Constraints

- **Raster path unchanged.**
  - Without `-rtx`, every golden_line and golden_line_nri CTest passes.
  - The raster stills stay byte-identical (`plm/stills.py`).
  - Raster `-dlss5` (`golden_line.dlss5.*`) keeps passing. Its guides still read the scene's own depth with `this.constants`.
- **No silent fallback.**
  - `-rtx -dlss5` where DLSS 5 can't run throws `Dlss5`'s existing messages.
  - `-dlss5` with `-rtxView` (≠ 0) or `-rtxSharpCheck` throws `"-dlss5 can't be combined with -rtxView or -rtxSharpCheck (they check the scene before DLSS 5)"`.
- **Both APIs.**
  - Build in `build-release-rtx` with `plm/rtx_b.bat golden_line golden_line_nri golden_line_shaders copy_media donut_interop_shared`.
  - Run the suite in `build-release-rtx` and `build-release-dlss-nr` with `plm/s4_suite.sh`.
  - `-debug` runs are validation-clean (the `add_tslang_example_test` tests run with `-debug`).
- **`own` memory model.** golden_line builds in `build-release-own` (`plm/own_b.bat golden_line`) after Task 1 and before the PR. A class can't keep a passed-in object or lend a field: pass per call, return new objects.
- **Housekeeping:**
  - Edit CRLF files with Python (`newline=''`), never `sed -i`.
  - Multi-line Python goes through the Write tool.
  - `core/donut.ts` is generated: no `core/` edits are planned.
  - tslang gaps go to `I:\TypeScriptCompiler\TSLANG_ISSUES.md`.
  - Leave `config_and_build.bat` and `external/Donut` uncommitted.
- **DLSS-NR is non-deterministic run to run.** No image bound may be calibrated on a frame DLSS 5 has touched.
- **Screenshots are taken headless** (`-test -testOutput`); no visible window.

## Review Focus

1. **A DLSS-RR quality change while DLSS 5 runs.** `-rtxQualityAt` (or the combo) recreates the targets, the display depth included, so DLSS 5's guides must be re-bound to the new texture. Expected: no validation error, and DLSS 5 still runs every frame. Test (Task 1): `golden_line.rtx_dlss5_quality_switch.{dx12,vk}` (`-rtx -dlss5 -rtxQualityAt 10 0`).
2. **The train's motion in both guide sets.** A shared pipeline array would draw DLSS 5's train motion with DLSS-RR's render-size depth. Expected: each guide set draws the train's own motion every frame it has history. Test (Task 1): the `rtx_dlss5` check `RTX: train motion into DLSS-RR's guides 29 frames, DLSS 5's 29` (`TEST_FRAMES - 1` each).
3. **A director cut, or a jump, with DLSS 5 on.** Expected: DLSS 5's history resets with DLSS-RR's, so no ghost of the previous take shows. Test (Task 2): `golden_line.rtx_profile.{dx12,vk}` rides the director with `-dlss5` for 1200 frames and passes `DLSS 5 ran N frames, M resets` with M ≥ 2.
4. **Resizing the window under `-rtx -dlss5`.** This takes the same `releaseTargets`/`createTargets` path as Focus 1. Expected: the same re-binding. Covered by Focus 1's test, since there is no resize CTest for golden_line.
5. **`-dlss5` asked for with a view that checks the raw scene.** Expected: an error, not a guide view altered by the network. Test (Task 1): `golden_line.rtx_dlss5_view` (`-dx12 -rtx -dlss5 -rtxView 2 -test`, PASS on the message).

---

### Task 1: DLSS 5 over the RTX frame

**Files:**
- Modify: `examples/golden_line/golden_line.ts`:
  - drop the stage 7 throw (line 811-813) and add the `-rtxView`/`-rtxSharpCheck` throw;
  - add the pass's `ngx: Dlss`;
  - `createTargets` / `releaseTargets`: DLSS 5 reads `rr.displayDepth()` under `-rtx`;
  - frame end: `dlss5.draw` under `-rtx` takes `rtxUnjittered` and `cut || firstFrame || jumped`;
  - the `-test` checks and the exit log lines.
- Modify: `examples/golden_line/golden_line_dlss5.ts` (`init` takes the NGX instance).
- Modify: `examples/golden_line/golden_line_rtxframe.ts` (`init` takes the NGX instance).
- Modify: `examples/golden_line/golden_line_guides.ts` (owns a `TrainMotionTarget`; counts its train-motion draws).
- Modify: `examples/golden_line/golden_line_train.ts` (`TrainMotionTarget` replaces `motionPipelines`/`motionSet`).
- Modify: `CMakeLists.txt` (golden_line RTX test block, after `rtx_quality_switch` at line 3883).

**Interfaces:**
- Produces, all in `golden_line_train.ts`:
  - `export class TrainMotionTarget { pipelines: (GraphicsPipelineHandle | null)[]; set: BindingSet; }`
  - `TrainRenderer.createMotionTarget(framebuffer: FramebufferHandle, sceneGlobals: BufferHandle, depth: TextureHandle): TrainMotionTarget`, which replaces `createMotionPipelines`;
  - `TrainRenderer.releaseMotionTarget(target: TrainMotionTarget)`, which replaces `releaseMotionPipelines`;
  - `TrainRenderer.drawMotion(frame: Frame, target: TrainMotionTarget, framebuffer: FramebufferHandle, previous: f32[], jitterX: number, jitterY: number)`.
- Produces, in `golden_line_guides.ts`:
  - `SceneGuides.createTargets(sceneGlobals, sceneDepth, width, height, train: TrainRenderer)`: also makes its train motion target against its own `motionFramebuffer` and depth;
  - `SceneGuides.releaseTargets(train: TrainRenderer)`;
  - `SceneGuides.trainMotionDraws: int`: the frames `draw` drew the train's motion.
  - The two `train.createMotionPipelines(...)` calls in `golden_line.ts` (lines 1261 and 1269) go away.
- Produces:
  - `RtxFrame.init(ngx: Dlss)`;
  - `Dlss5.init(multisampled: boolean, ngx: Dlss)`, which keeps its two throws: a null `ngx` gives "isn't in this build", a null neural rendering gives "isn't available on this system";
  - `Dlss5.resets: int`, counting the `draw`s that passed reset;
  - `Dlss5.createTargets` and `Dlss5.releaseTargets` gain the `train` parameter and pass it through to the guides.
- Produces, in `GroundAndSkyPass`: a `private ngx: Dlss = new Dlss(null)` field, set by `app.createDlss()` in `init()` before either feature when `args.rtx || args.dlss5`.
- Produces, exit log lines (after `app.run()`, beside the DLSS-RR line):
  - `RTX: train motion into DLSS-RR's guides ${a} frames, DLSS 5's ${b}`, under `-rtx -dlss5`;
  - `DLSS 5 ran ${evaluations} frames, ${resets} resets`, whenever `-dlss5` ran.

- [ ] **Step 1: Red.** Add the CTests below, then build and run them. Expected:
  - `rtx_dlss5` and `rtx_dlss5_quality_switch` FAIL on "-rtx: DLSS 5 over the RTX frame comes in a later stage (stage 7)";
  - `rtx_dlss5_view` FAILs, because that message isn't the expected one.

```cmake
    # DLSS 5 over the RTX frame: its guides at the output's size, the train's motion into both guide sets; a quality
    # change while it runs; and no guide view under it
    add_tslang_example_test(golden_line SUFFIX rtx_dlss5 ARGS -rtx -dlss5)
    set_tests_properties(golden_line.rtx_dlss5.dx12 golden_line.rtx_dlss5.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX: train motion into DLSS-RR's guides 29 frames, DLSS 5's 29[\r\n]+DLSS 5 ran 30 frames, 1 resets"
        # (a PASS regex overrides the exit code: a failed check must fail the test by its message)
        FAIL_REGULAR_EXPRESSION "ERROR|Validation Error|D3D12 ERROR|D3D12 CORRUPTION|layerPrefix='Validation'|Test FAILED|uncaught")
    add_tslang_example_test(golden_line SUFFIX rtx_dlss5_quality_switch ARGS -rtx -dlss5 -rtxQualityAt 10 0)
    add_test(NAME golden_line.rtx_dlss5_view
        COMMAND golden_line -dx12 -rtx -dlss5 -rtxView 2 -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line.rtx_dlss5_view PROPERTIES
        PASS_REGULAR_EXPRESSION "-dlss5 can't be combined with -rtxView or -rtxSharpCheck"
        LABELS dx12
        TIMEOUT 300)
```

  `TEST_FRAMES` is 30. The first frame has no history, so each guide set draws the train's motion on 29. The two exit lines print in that order, right after the DLSS-RR line.

- [ ] **Step 2: Implement** the train motion targets, the shared NGX instance, and DLSS 5's RTX wiring:
  - **The `-test` checks under `-rtx -dlss5`.** Keep the existing `nr.evaluations == TEST_FRAMES` check and every structural RTX check (the TLAS, terrain, trees and grass). Skip the RTX image checks calibrated on the frame: `checkRtxShadow`, `checkRtxBounce`, the train-reflection and sky-visibility boxes, `RTX_LIT_BOX`'s lit share. Skip them the way `hud` skips `checkFrame` (DLSS-NR is non-deterministic). `checkFrame` still runs, as in raster `-dlss5`.
  - If it fails under `-rtx -dlss5`, measure it, skip it there, and ledger the numbers.
- [ ] **Step 3: Run** the new tests and `golden_line.rtx.(dx12|vk)`, `golden_line.dlss5.(dx12|vk)`, `golden_line.rtx_quality_switch.(dx12|vk)` and `golden_line.rtx_director.(dx12|vk)`. Expected: all PASS, validation-clean.
- [ ] **Step 4: Build** golden_line in `build-release-own` (`plm/own_b.bat golden_line`). Expected: it compiles. Where the own model refuses a borrow, rework it per the Global Constraints and ledger it.
- [ ] **Step 5: Run** `plm/s4_suite.sh`. Expected: everything passes and the stills are identical.
- [ ] **Step 6: Commit** "golden_line -rtx: DLSS 5 over the ray-traced frame (output-size guides, a train motion target per guide set, one NGX instance)".

### Task 2: The ride's cost (`-profile`)

**Files:**
- Modify: `examples/golden_line/golden_line_profile.ts`
- Modify: `examples/golden_line/golden_line.ts`:
  - `onAnimate` hands `elapsed` to the profile;
  - the DLSS 5 span goes around `dlss5.draw`;
  - after `app.run()`, the ride line is logged.
- Modify: `CMakeLists.txt` (the RTX test block).

**Interfaces:**
- Consumes: Task 1's `Dlss5.resets` and its `DLSS 5 ran ${evaluations} frames, ${resets} resets` line.
- Produces, all in `golden_line_profile.ts`:
  - `export const PROFILE_DLSS5: int = 4`; `PROFILE_SPANS` becomes 5. The 120-frame line adds `, DLSS 5 ${ms[PROFILE_DLSS5]} ms` before the frame count; `-` when it didn't run.
  - `const PROFILE_WARMUP: int = 120`.
  - `GpuProfile.wall(seconds: number)`, called once a frame from `onAnimate` with the unscaled `elapsed`, not `elapsedSeconds`.
  - `GpuProfile.rideLine(width: int, height: int): string`. It returns `Profile ride ${width}x${height}: ${n} frames, GPU frame ${avg} ms average, ${worst} ms worst; wall ${avg} ms average, ${worst} ms worst, ${hitches} over 33.3 ms; DLSS 5 ${avg} ms` (3 decimals; `-` where there is no sample). It counts frames after `PROFILE_WARMUP`, the GPU ones by the frame the query was read in.

- [ ] **Step 1: Red.** Add the CTests and run them. Expected: FAIL (no `Profile ride` line).

```cmake
    # -profile's ride summary over a minute-long stretch of the director's ride with DLSS 5 on top (no -debug: the
    # numbers are the point): the GPU's frame within the 60 fps budget at 1280x720, DLSS 5 timed, its history
    # reset at the cuts
    foreach(api dx12 vk)
        add_test(NAME golden_line.rtx_profile.${api}
            COMMAND golden_line -${api} -rtx -dlss5 -director -profile -hiddenWindow 1200
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line.rtx_profile.${api} PROPERTIES
            FAIL_REGULAR_EXPRESSION "ERROR|Test FAILED|uncaught"
            PASS_REGULAR_EXPRESSION "DLSS 5 ran [0-9]+ frames, ([2-9]|[1-9][0-9]+) resets[\r\n]+Profile ride 1280x720: 1080 frames, GPU frame ([0-9]|1[0-5])\\.[0-9]+ ms average, [0-9.]+ ms worst; wall [0-9.]+ ms average, [0-9.]+ ms worst, [0-9]+ over 33\\.3 ms; DLSS 5 [0-9]+\\.[0-9]+ ms"
            LABELS ${api}
            RUN_SERIAL TRUE
            TIMEOUT 300)
    endforeach()
```

  - Order the exit logs so the regex holds: the ride line prints right after the DLSS 5 line. Stage 6's lesson: in quoted CMake regexes write `[(]`, not `\(`.
  - If 1200 frames don't reach two director cuts, raise `-hiddenWindow` to the smallest count that does on both APIs. Fix the PASS count (frames − 120) to match, and ledger it.
- [ ] **Step 2: Implement** the spans, `wall`, `rideLine` and the log. Expected: PASS on both APIs.
- [ ] **Step 3: Measure** at 2560x1440 with `-director -hiddenWindow 3600 -profile`, both APIs, recording each run's ride line in the ledger:
  - `-rtx` at `-rtxQuality` 0, 1, 2, 3 and 5;
  - `-rtx -dlss5` at quality 2;
  - the raster ride, with and without `-dlss5`.
  - There is no bound to meet beyond the spec's: a GPU average ≤ 16.7 ms at quality 2 with DLSS 5 off. That was measured as met; if it no longer is, stop and ask.
  - The hitch counts are reported, not fixed (the user's ruling).
- [ ] **Step 4: Run** `plm/s4_suite.sh`. Expected: everything passes and the stills are identical.
- [ ] **Step 5: Commit** "golden_line -profile: the ride's summary (GPU and wall frame times, worst frames, hitches) and DLSS 5's span".

### Task 3: README and screenshots

**Files:**
- Create: `tools/capture_golden_line_rtx.ps1`
- Create: `docs/screenshots/golden_line_raster_opening.jpg`, `golden_line_rtx_opening.jpg`, `golden_line_raster_bridge.jpg`, `golden_line_rtx_bridge.jpg`, `golden_line_rtx_dlss5.jpg`
- Modify: `README.md` (the `### The Golden Line's RTX showcase` section, lines 114-201)

**Interfaces:**
- Consumes: Task 2's ledgered ride lines.

- [ ] **Step 1: Write `tools/capture_golden_line_rtx.ps1`.**
  - Params: `-Bin` (default `build-release-rtx/bin`) and `-Api` (default `dx12`).
  - It runs, headless, each of:

| Shot | Args |
|------|------|
| raster_opening | (none) |
| rtx_opening | `-rtx` |
| raster_bridge | `-preset bridge` |
| rtx_bridge | `-rtx -preset bridge` |
| rtx_dlss5 | `-rtx -dlss5` |

  - Each run is `golden_line.exe -<api> <args> -windowSize 2560 1440 -test -testOutput <temp>.png`.
  - It ignores the exit code, because the calibrated checks are for 1280x720, but throws if the PNG is missing.
  - It saves each PNG scaled to 1280x720 (HighQualityBicubic) as `docs/screenshots/golden_line_<shot>.jpg` at JPEG quality 85, using `capture_screenshots.ps1`'s encoder settings.
- [ ] **Step 2: Run it.** Expected: five JPEGs.
  - Look at each one.
  - The RTX ones must show shadows, reflections on the river and the train, and no black frame.
  - The DLSS 5 one must differ visibly from `rtx_opening`.
- [ ] **Step 3: README.**
  - Reword "is the start of an RTX showcase" as the finished showcase.
  - Replace the bullet "`-dlss5` doesn't combine with `-rtx` yet" with one on `-rtx -dlss5`: DLSS 5 over DLSS-RR's output at the window's size, its guides from the scene's depth brought up to it, and the `-rtxView`/`-rtxSharpCheck` error.
  - Extend the `-profile` bullet with the `Profile ride` line.
  - Add a cost paragraph from Task 2's ledger: the 2560x1440 GPU averages and worst frames per quality and API, DLSS 5's cost, and the raster's for comparison.
  - Add the hitches paragraph: the ride's 75-120 ms frames while the director pre-builds a location, and 290-650 ms at multi-chunk cuts, come from CPU chunk generation in both modes (RTX adds 4-5 ms per chunk). They are left for a separate change.
  - Add a two-column table after the command block: opening raster | `-rtx`; bridge raster | `-rtx`; `-rtx` | `-rtx -dlss5` (reusing `golden_line_rtx_opening.jpg`). Use the same markup as the DLSS 5 table at README lines 211-216, and give the capture command.
  - Extend the tests list with `rtx_dlss5`, `rtx_dlss5_quality_switch`, `rtx_dlss5_view` and `rtx_profile`.
- [ ] **Step 4: Run** the full golden_line set in both builds (`plm/s4_suite.sh`), and build golden_line in `build-release-own`. Expected: everything passes, the own build compiles, and its `golden_line.(dx12|vk)` pass.
- [ ] **Step 5: Commit** "golden_line -rtx: README (DLSS 5 on top, the ride's cost, screenshots)".
