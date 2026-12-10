# golden_line -rtx on AMD, stage 4 (the part without asd-pc2's numbers) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the portable `-rtx` path everything the 60 fps tuning needs before asd-pc2's numbers arrive: the
profile says where the time goes, the Performance plan's image-neutral levers exist as switches (each measured here
on the RTX 5080), and the README and zip document and ship them. **No default changes**: choosing the defaults
waits for asd-pc2's `-profile` ride at 2560x1440 (the user's call, 2026-12-09).

**Architecture:** `GpuProfile` gains spans for the lit scene pass and NRD's dispatches; the ride line appends them.
Four switches reach existing constants: the lighting rays' reach and the reflection rays' roughness gate through
the RTX constant buffer (b1 space1, which grows by one float4), ReBLUR's history length and pre-pass through
`core/nrd`. The capture script gains the portable shots; the zip's README.txt lists the lever runs for asd-pc2.

**Tech Stack:** tslang TypeScript (examples/golden_line), HLSL (ShaderMake), Donut/NVRHI D3D12 + Vulkan, NRD
4.18.0, FSR SDK 2.4.0, CTest, PowerShell.

**Spec:** `docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md` (stage 4, "60 fps"; Performance plan;
Testing). Stages 1-3: PRs #397, #398, #399.

## Global Constraints

- Any change to the raster path's output, or to the NVIDIA `-rtx` path's, is a failure: every existing golden_line
  `-test` check stays as it is. With no switch given, every image is the same as before this stage.
- Silent fallbacks are failures: a switch asked for where it can't apply throws and says why.
- NRD and FSR SDK files are never copied into the repository; `WITH_NRD_SDK` / `WITH_FSR_SDK` stay OFF by default,
  ON only in the `release-rtx` and `release-rtx-portable` presets.
- The zip is built from `release-rtx-portable` (retail Agility runtime), never released publicly.
- Levers that thin the image (Performance/Ultra Performance, FSR 3.1 over 4, half-rate lighting, leaves skipped)
  stay switches the user may try, never defaults.
- Tests run headless (`-test`, `-hiddenWindow`); CMake pass patterns use one `(.|[\r\n])*` wildcard each and never
  contain `;`.
- CRLF files are edited with Python (`newline=''`) or the Edit tool, never `sed -i`; never stage
  `config_and_build.bat` or `external/Donut`; after the interop generator, revert its LF churn on unrelated files.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **No switch given:** the RTX constant buffer grew by a float4. Every existing value must keep its offset, on
   both paths and both APIs. Expected: the full `^golden_line` suite unchanged (Task 2, Step 6).
2. **A lever out of range** (`-rtxLightReach 0` or negative, `-rtxReflectRoughness` outside 0..1,
   `-rtxReblurFrames` outside 1..63, `-rtxNrdPrepass` not 0/1): throws, naming the range (Task 2,
   `rtxp_lever_range`).
3. **An NRD lever where ReBLUR doesn't run** (the NVIDIA path, `-rtxReblur 0`, an FSR-only build): throws, like
   `-rtxReblur` without the portable path (Task 2, `rtxp_lever_nrd_off`).
4. **The nested spans:** NRD's span sits inside the denoise span. Timer query sets must not collide, and each span
   reads "-" where it didn't run (the NVIDIA path has no NRD span). Expected: `rtx_profile` and `rtxp_profile`
   (Task 1).
5. **A cut or a resize with a short ReBLUR history** (`-rtxReblurFrames 4`): history still restarts and refills to
   the lever's length. Expected: the director run with the lever (Task 2, `rtxp_lever_director`).

---

### Task 1: Profile spans: the scene pass and NRD

**Files:**
- Modify: `examples/golden_line/golden_line_profile.ts` (spans, ride line, log line)
- Modify: `examples/golden_line/golden_line.ts` (the scene span around `drawWorld(frame, hdrFramebuffer, ...)` and
  `water.draw(...)`, about line 2574)
- Modify: `examples/golden_line/golden_line_rtxframe.ts` (the NRD span around `denoiser.denoise(...)`, about line 682)
- Test: `CMakeLists.txt` (`golden_line.rtxp_profile.*`, `golden_line.rtx_profile*` patterns)

**Interfaces:**
- Produces: `PROFILE_SCENE: int = 7`, `PROFILE_NRD: int = 8`, `PROFILE_SPANS = 9`. `RtxFrame.denoise(...)` gains a
  last parameter `profile: GpuProfile | null` (it times `PROFILE_NRD` itself).
- The every-120-frames log line appends `, scene <ms> ms, NRD <ms> ms`. The ride line appends
  `, scene <ms> ms, NRD <ms> ms, terrain <ms> ms`. Both use "-" for a span that never ran. Existing tokens keep
  their text and order (other tests match them). The terrain span's average joins the ride totals too.

- [ ] **Step 1: Write the failing test.** `rtxp_profile`'s PASS pattern adds, after `denoise [0-9.]+ ms`:
  `, scene [0-9.]+ ms, NRD [0-9.]+ ms, terrain [0-9.]+ ms`. The NVIDIA `rtx_profile` pattern adds
  `, scene [0-9.]+ ms, NRD - ms` (the NVIDIA path has no NRD). NRD runs only when the build has NRD: in an FSR-only
  build `GL_RTXP_SIGMA` turns it off, so give `rtxp_profile` an alternative pattern there with `NRD - ms`, chosen
  by the same `if` that sets `GL_RTXP_SIGMA`.
- [ ] **Step 2: Run** `ctest -R "golden_line\.rtxp?_profile"` in build-release-rtx. Expected: FAIL (the tokens
  aren't printed).
- [ ] **Step 3: Implement the spans and the line tokens** as in Interfaces. The ride keeps a sum and count per
  new span, like `rideDenoiseSum`.
- [ ] **Step 4: Run Step 2's command.** Expected: PASS. Record a 5080 ride line (portable, dx12 and vk) in the ledger.
- [ ] **Step 5: Commit** "golden_line -profile: the scene pass's and NRD's spans, the terrain's in the ride line".

### Task 2: The levers as switches

**Files:**
- Modify: `examples/golden_line/golden_line.ts` (args, validation, doc comments, checks)
- Modify: `examples/golden_line/golden_line_shadows.ts` (`RTX_SH_FLOATS` 24 -> 28; `c[24]` the reflection
  roughness gate, `c[25..27]` 0; `updateRtx` takes `lightReach: number, reflectRoughness: number`)
- Modify: `shaders/golden_line_shadow.hlsli` (`RtxShadowConstants` gains `float4 budget; // x: the reflection rays'
  roughest surface (golden_line_rtxhit.hlsli)` after `light`)
- Modify: `shaders/golden_line_rtxhit.hlsli`, `shaders/golden_line_train.hlsl` (`RTX_REFLECT_MAX_ROUGHNESS` ->
  `rsh.budget.x`; the constant stays as the default's name on the TS side, `RTX_REFLECT_MAX_ROUGHNESS = 0.6`)
- Modify: `core/nrd.cpp`, `core/interop/nrd.d.ts`, `core/nrd.ts` (regenerated):
  `Donut_SetNrdReblurBudget(nrd, maxFrames: int, prepass: int)`. It sets `maxAccumulatedFrameNum = maxFrames`,
  `maxFastAccumulatedFrameNum = min(6, maxFrames - 1)`, and the diffuse/specular pre-pass radii to 30/50, or 0/0
  with `prepass` 0. Add a no-NRD stub.
- Modify: `examples/golden_line/golden_line_rtxframe.ts` (`reblurFrames`, `reblurPrepass` fields, applied in
  `createDenoiser`)
- Test: `CMakeLists.txt`

**Interfaces:**
- Consumes: Task 1's spans (the lever costs are read from the ride line).
- Produces the switches. Each is valid on the path named, and each default leaves the image as it is:

| Switch | Default | Range | Path |
|---|---|---|---|
| `-rtxLightReach <m>` | 120 (`RTX_LIGHT_REACH`) | > 0 | any `-rtx` |
| `-rtxReflectRoughness <r>` | 0.6 | 0..1 | any `-rtx` |
| `-rtxReblurFrames <n>` | 30 | 1..63 | portable, ReBLUR on |
| `-rtxNrdPrepass <0\|1>` | 1 | 0, 1 | portable, ReBLUR on |

- [ ] **Step 1: Write the failing tests** (CMake):
  - `rtxp_lever_range`: four runs, one per switch with a bad value. FAIL_REGULAR_EXPRESSION `Test PASSED`; PASS
    pattern = the switch's message, `-rtxLightReach must be over 0` etc. (one test per switch,
    `rtxp_lever_range_reach`, `_roughness`, `_frames`, `_prepass`, dx12 only).
  - `rtxp_lever_nrd_off`: `-rtx -rtxReblurFrames 8` (NVIDIA path) and `-rtxPortable -rtxReblur 0 -rtxNrdPrepass 0`.
    PASS: `needs ReBLUR` (both throw).
  - `rtxp_light_reach`: `-rtxPortable ${GL_RTXP_SIGMA} -rtxView 4 -rtxLightReach 2`. `checkRtxSkyVisibility`
    takes the reach. With a reach under `RTX_LIGHT_REACH`, it asserts that the visibility under the engine is at
    least `RTX_SKY_SHORT_MIN` (MEASURED: the midpoint between the default reach's value and reach 2's), in place of
    its usual bound.
  - `rtxp_reflect_roughness`: `-rtxPortable ${GL_RTXP_SIGMA} -rtxReflectRoughness 0`. `checkRtxTrainReflections`
    takes the gate. With 0, it asserts that the panel's share is within `RTX_PANEL_NO_RAYS_BAND` of
    `-rtxReflections 0`'s (MEASURED: both values, both APIs).
  - `rtxp_reblur_frames`: `-rtxPortable -rtxView 7 -rtxReblurFrames 8`. `checkRtxReblurHistory` takes the cap and
    asserts that the coach's history is at most `cap + 0.5` (and at least `min(RTX_REBLUR_HISTORY_MIN, cap / 2)`).
  - `rtxp_nrd_prepass`: `-rtxPortable -rtxView 6 -rtxNrdPrepass 0`. The noise check still runs. Log only: the
    noise number goes to the ledger with its cost, and the test passes on `Test PASSED`.
  - `rtxp_lever_director`: `-rtxPortable -rtxReblurFrames 4 -director -hiddenWindow 2400`. The same pattern as
    `rtxp_director`.
- [ ] **Step 2: Run** `ctest -R "golden_line\.rtxp_(lever|light_reach|reflect_roughness|reblur_frames|nrd_prepass)"`.
  Expected: all FAIL (unknown switches are ignored, so the checks hit their usual bounds or no throw happens).
- [ ] **Step 3: Implement the switches**, their validation (next to `-rtxReblur`'s, about line 2923), the constant
  buffer field and the NRD budget call. Measure the MEASURED values (both APIs) and set each bound at the midpoint
  between the two cases, with the numbers in its comment.
- [ ] **Step 4: Run Step 2's command.** Expected: all PASS.
- [ ] **Step 5: Measure each lever's cost** on the 5080 with the portable profile ride (dx12, `-director -profile
  -hiddenWindow 2400`, `-windowSize 2560 1440`): default; `-rtxQuality 1`; `-rtxLightReach 60`;
  `-rtxReflectRoughness 0.3`; `-rtxReblurFrames 20`; `-rtxNrdPrepass 0`; `-rtxTreeBand 16384`. Record each ride
  line (GPU frame, scene, NRD, denoise, upscale) in the ledger.
- [ ] **Step 6: Run** the full `ctest -R "^golden_line"` in build-release-rtx. Expected: 100%, every pre-existing
  test unchanged.
- [ ] **Step 7: Commit** "golden_line -rtx: the Performance plan's levers as switches (reach, roughness gate,
  ReBLUR's history and pre-pass)".

### Task 3: README, screenshots, the zip

**Files:**
- Modify: `README.md` ("Without NVIDIA": the profile tokens, the lever table with the 5080's costs from Task 2
  Step 5, a note that the defaults wait for asd-pc2; the two portable screenshots)
- Modify: `tools/capture_golden_line_rtx.ps1` (shots `rtxp_opening` = `-rtxPortable`, `rtxp_bridge` =
  `-rtxPortable -preset bridge`; header comment: release-rtx builds both paths)
- Create: `docs/screenshots/golden_line_rtxp_opening.jpg`, `docs/screenshots/golden_line_rtxp_bridge.jpg`
- Modify: `tools/package_golden_line_rtx_amd.ps1` (README.txt: after the default profile ride, the same ride with
  each lever one at a time, at 2560x1440, and a request to send every "Profile ride" line back)

- [ ] **Step 1:** Run `pwsh -File tools/capture_golden_line_rtx.ps1` (release-rtx bin). Expected: the two new
  JPEGs, plus the existing five (byte-identical where their shots are unchanged: revert any that only re-encoded).
- [ ] **Step 2:** Rebuild `release-rtx-portable` and run the stage 3 zip check (`SIGMA+REBLUR`), plus a check that
  README.txt names `-rtxLightReach`. Expected: FAIL before the package change, PASS after.
- [ ] **Step 3:** Run `ctest -R "^golden_line\.rtxp"` in the portable build, and the FSR-only run once
  (`WITH_NRD_SDK=OFF`, then back ON). Expected: 100% each.
- [ ] **Step 4: Commit** "golden_line -rtx portable: README, screenshots and the zip's lever runs". Send the zip
  (desktop only).
