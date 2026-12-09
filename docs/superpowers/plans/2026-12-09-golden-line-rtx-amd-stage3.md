# golden_line -rtx on AMD, stage 3: lighting and reflections denoised — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On golden_line `-rtx`'s portable path, the lighting rays' diffuse light (sky visibility and the bounce)
and the reflection rays' light are denoised by NRD's ReBLUR before FSR, as the sun's shadow is by SIGMA since
stage 2, with every stage 1 and 2 check still passing.

**Architecture:**
- The `<base>_rtxp_ps` entries run the material four times instead of twice. Each pass removes one more ray signal:
  1. everything, with the sun unshadowed by rays (as now);
  2. no sun (as now);
  3. no sun, no lighting-ray light;
  4. no sun, no lighting-ray light, no reflection-ray light.
  - Rays are traced only in pass 1; passes 2 to 4 reuse its cache.
- The differences give `direct = p1 - p2`, `diffuse = p2 - p3`, `specular = p3 - p4` and `base = p4`. They add back
  to pass 1 exactly (telescoping), so with the denoisers bypassed the frame is stage 2's.
- At render size, before FSR:
  - the prep pass demodulates the diffuse and specular signals by the diffuse and specular albedo of RtxFrame's
    existing `albedo_cs` (DLSS-RR's), and packs them with their hit distances;
  - SIGMA and ReBLUR run (`REBLUR_DIFFUSE_SPECULAR`);
  - the composite writes `base + direct x shadow + diffuseAlbedo x diffuse + specularAlbedo x specular`.

**Tech Stack:**
- tslang TypeScript;
- Donut/NVRHI on D3D12 and Vulkan;
- HLSL through ShaderMake;
- NRD v4.18.0 (static, from stage 2) and the FSR SDK 2.4.0 from stage 1.

**Spec:** `docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md` (stage 3, "Lighting and reflections
denoised"; Decisions: "NRD fetched on its own", "The signals", "Frame order", "Errors", "Profiling"; Testing).

## Global Constraints

- "one diffuse+specular denoiser (`REBLUR_DIFFUSE_SPECULAR` first: hit-distance based and the cheaper of the two;
  ReLAX if ReBLUR can't be made stable on this content)". Packing goes through NRD's own `NRD.hlsli`
  (`REBLUR_FrontEnd_GetNormHitDist`, `REBLUR_FrontEnd_PackRadianceAndNormHitDist`,
  `REBLUR_BackEnd_UnpackRadianceAndNormHitDist`). It is included only by `shaders/golden_line_nrd.hlsl`, and NRD's
  code is never copied (NVIDIA RTX SDKs license).
- The signals are:
  - "the indirect diffuse radiance (`rtxAmbient`'s raster ambient x visibility + bounce) demodulated by the diffuse
    albedo, with the lighting ray's hit distance";
  - "the reflection radiance (`rtxReflect`) demodulated by the specular albedo, with the reflection ray's hit
    distance".
- "The builder may move terms between 'base' and the denoised signals where a material needs it (water, glass), as
  long as each effect's on/off toggle still works and the raster fallbacks stay." The glass and the lamp lenses
  (colour entries, no split) keep their reflections in base.
- The tests need "the composite reproduces the undenoised colour when the denoisers are bypassed (a debug switch)"
  and "FSR's history reset at the director's cuts".
- "`-profile` gains NRD, composite and FSR spans": stage 2's `denoise` span covers SIGMA, ReBLUR, the prep and the
  composite.
- The NVIDIA tier (`<base>_rtx_ps`, DLSS-RR) and the raster path don't change; their tests must still pass.
- Every CTest runs headless with `-rtxPortable` on the RTX 5080, on both APIs. Each CMake pass pattern uses one
  cross-line wildcard.
- `GL_RTXP_SIGMA` (FSR builds without NRD) gains `-rtxReblur 0`.
- CRLF files are edited with Python (`newline=''`, raw strings) or the Edit tool. The generator's LF churn is
  reverted. Never stage `config_and_build.bat` or `external/Donut`.
- `WITH_NRD_SDK` / `WITH_FSR_SDK` stay OFF by default (on in the two rtx presets only). Nothing of NRD or FSR is
  committed.

## Review Focus

1. **A ray effect switched off** (`-rtxLighting 0`, `-rtxReflections 0`): its signal is zero, and the raster light
   it replaces stays in base, never dropped or doubled. Expected: the stage 2 numbers of the opening take
   (`golden_line.rtxp_lighting_off`, `rtxp_reflections_off`, Task 1).
2. **Removing the lighting** must zero visibility, bounce and `rtxLightShare()` together. A pass that falls back to
   the raster ambient makes the diffuse difference negative, which the `max(.., 0)` would clip, breaking exactness.
   Expected: the bypass test hits stage 2's bands (`rtxp_split`, Task 1).
3. **Blended surfaces** (water: premultiplied; the coach's clear panes and crystal: alpha): the three signals behind
   them fade as the colour does. Expected: the river and the seat view keep their bounds (`rtxp_river`,
   `rtxp_seat`, Task 1).
4. **The surface in front isn't the one that wrote the signals** (glass, lens, interior, sky): the prep marks it out
   of NRD's range with zero radiance, and the composite adds nothing there (Task 2).
5. **Origin rebases, cuts, resizes:** ReBLUR's ~30-frame history survives a floating-origin step (the rebase passed
   to NRD) and restarts at a cut or a resize (`rtxp_director`, `rtxp_quality_switch`, Task 2).

---

### Task 1: The lighting and reflection signals split out, composite bypassing ReBLUR

**Files:**
- Modify: `shaders/golden_line_shadow.hlsli`, `golden_line_rtxlight.hlsli`, `golden_line_rtxhit.hlsli`:
  - `gl_sunPass` runs 1 to 4, and passes 2 to 4 read the ray cache (`gl_sunPass >= 2`);
  - `rtxAmbient` returns 0 in passes 3 and 4 when the lighting rays are on (visibility 0, bounce 0, and
    `rtxLightShare()` 0); with them off it returns the raster, as now;
  - `rtxReflect` returns 0 in pass 4;
  - `RtxHit` gains `float t` (the committed distance, or tMax on a miss);
  - pass 1 records `gl_diffHitT` and `gl_specHitT` (the last lighting and reflection ray, `RTX_SUN_MISS` when none
    was traced or on a miss).
- Modify: `shaders/golden_line_guides.hlsli`: `SplitTargets` becomes seven targets:
  - 0 base;
  - 1 albedo;
  - 2 normal;
  - 3 direct;
  - 4 RGBA32F (sun hit distance, depth, diffuse hit distance, specular hit distance);
  - 5 diffuse (RGBA16F, the colour's alpha);
  - 6 specular (RGBA16F, the colour's alpha).

  `GL_RTXP_BODY` runs the four passes and writes the differences, each `max(.., 0)`. On the portable path the
  normal guide's roughness is the one the reflection ray sampled (the paint's clearcoat `ccR` where `coatRay`), so
  ReBLUR keys on the ray's lobe.
- Modify: `core/donut_interop.cpp`, `core/interop/resources.d.ts`, the generated `core/donut.ts`:
  `Donut_CreateFramebufferWithSevenTargets` / `App.createFramebufferWithSevenTargets`.
- Modify: `examples/golden_line/golden_line_rtxshader.ts`, `golden_line_train.ts`, `golden_line_water.ts` and the
  structures' pipelines:
  - `maskGuides` masks targets 3 to 6 on the split;
  - `unblendSunTarget` unblends target 4;
  - the contact shadow multiplies 3, 5 and 6;
  - the blended panes and crystal blend 3, 5 and 6 with `Zero / InvSrcAlpha`, so what's behind fades with the
    glass (this fixes stage 2's deferred minor);
  - water keeps its premultiplied blend on 3, 5 and 6.
- Modify: `shaders/golden_line_rtxp.hlsli` and `golden_line_rtxp.hlsl`:
  - the raw composite adds `diffuse + specular` (undemodulated), gated as the direct light is;
  - `-rtxView 6` writes `diffuse + specular` alone into the composite's colour (the indirect view).
- Modify: `examples/golden_line/golden_line_rtxframe.ts`:
  - the diffuse and specular targets (RGBA16F) and the target 4 format (RGBA32_FLOAT);
  - clears: 0 for both signal targets; target 4 to (65504, -1, 65504, 65504);
  - `guideTargets()` returns 6 on fsr;
  - `albedo_cs` runs on the FSR path too (Task 2 reads it);
  - a `reblur` flag.
- Modify: `examples/golden_line/golden_line.ts`:
  - `-rtxReblur <0|1>` (default 1; throws without the portable path, like `-rtxSigma`);
  - `-rtxView 6`;
  - the seven-target framebuffer;
  - the exit line becomes `RTX: sun split, <SIGMA|raw visibility>; lighting and reflections <REBLUR|raw>, N composites`.
- Modify: `CMakeLists.txt` tests; `GL_RTXP_SIGMA` without NRD becomes `-rtxSigma 0 -rtxReblur 0`, and the
  director's `GL_RTXP_SPLIT` gains the new clause.

**Interfaces:**
- Produces:
  - `RtxFrame.reblur: boolean`;
  - `RtxFrame.diffuseTexture()` and `specularTexture()`;
  - the RGBA32F distances target;
  - `RtxFrame.diffuseAlbedoTexture()` and `specularAlbedoTexture()`.
- Consumes: stage 2's composite, `guideTargets()` and `GL_RTXP_SIGMA`.

- [ ] **Step 1:** Write the tests:
  - `rtxp_split` (`-rtxSigma 0 -rtxReblur 0`) requires `lighting and reflections raw` in the exit line;
  - `golden_line.rtxp_lighting_off` (`-rtxLighting 0 -rtxReblur 0`) and `rtxp_reflections_off`
    (`-rtxReflections 0 -rtxReblur 0`) require the same line;
  - `golden_line.rtxp_indirect_view` (`-rtxReblur 0 -rtxView 6`) logs `RTX indirect: <mean luminance>` and fails at 0
    (the signals reach the composite).
- [ ] **Step 2:** Run them. Expected: FAIL (unknown args are ignored, but the exit line and the view are missing).
- [ ] **Step 3:** Implement the four passes, the targets, the blends and the raw composite.
- [ ] **Step 4:** Build. Check the DXIL ray-query counts per entry: the four-pass entries must trace exactly what the
  two-pass ones did (terrain 4, paint 6, leaf 4, water 3). Run `ct.sh -R "^golden_line\.rtxp"`. Expected: all pass;
  `rtxp_split` stays inside stage 2's bands. If fp16 moves a band, measure it on both APIs and record a ruling in
  the ledger.
- [ ] **Step 5:** Record `-profile` GPU frame times before and after (the cost of four evaluations and seven targets)
  in the ledger. Commit: "golden_line -rtx portable: the lighting and reflection rays' light split from the rest".

### Task 2: ReBLUR

**Files:**
- Modify: `core/nrd.cpp`, `core/interop/nrd.d.ts`, `core/nrd.ts`:
  - `Donut_SetNrdReblur(Nrd*, float hitA, float hitB, float hitC)` sets `ReblurSettings.hitDistanceParameters` (the
    shader gets the same three values);
  - `Donut_SetNrdCommon` gains a world-origin shift (`worldPrevToWorldMatrix` as a translation) for
    `ORIGIN_STEP` rebases;
  - the `static_assert` covers IN_DIFF_RADIANCE_HITDIST, IN_SPEC_RADIANCE_HITDIST, OUT_DIFF_RADIANCE_HITDIST and
    OUT_SPEC_RADIANCE_HITDIST, with the values taken from `NRDDescs.h`.
- Modify: `shaders/golden_line_nrd.hlsl`:
  - `nrd_prep_cs` packs the diffuse and specular signals: demodulated by the albedo textures (each channel
    `max(albedo, 0.01)`, the same clamp the composite multiplies by), with `REBLUR_FrontEnd_GetNormHitDist(hitT,
    viewZ, hitParams, roughness)` and `REBLUR_FrontEnd_PackRadianceAndNormHitDist`;
  - where the surface in front isn't the writer, or for the sky (depth 0), view Z goes past `denoisingRange` and
    the radiance is 0;
  - `nrd_composite_cs` remodulates `REBLUR_BackEnd_UnpackRadianceAndNormHitDist` and reads the shadow when SIGMA
    runs (each denoiser independently switchable).
- Modify: `examples/golden_line/golden_line_rtxframe.ts`:
  - the NRD denoiser mask (SIGMA, ReBLUR, or both), resized as now;
  - the ReBLUR inputs and outputs (RGBA16F);
  - `setReblur` with NRD's defaults (A 3, B 0.1, C 20), passed to the prep's push constants;
  - the origin shift passed on the frame of a rebase;
  - counts of ReBLUR denoises and resets.
- Modify: `examples/golden_line/golden_line.ts`:
  - the NRD exit line `RTX: NRD <v> <SIGMA|REBLUR|SIGMA+REBLUR> N frames, R resets`;
  - `checkRtxIndirectNoise` on `-rtxView 6`: a second-difference speckle metric as `checkRtxShadowNoise`; choose
    the metric after measuring both modes;
  - the limit is the midpoint between ReBLUR's value and the raw value, with both measured values in the comment.
- Modify: `CMakeLists.txt` tests.

**Interfaces:**
- Consumes: Task 1's signals, distances and albedo textures; stage 2's prep, composite and `denoise`.

- [ ] **Step 1:** Write the tests:
  - `golden_line.rtxp_reblur_noise` (`-rtxView 6`) and `rtxp_reblur_noise_off` (`-rtxReblur 0 -rtxView 6`) log
    `RTX indirect noise: <x> (at most <limit>)` or `(raw, over <limit>)`;
  - the `rtxp_director` pattern requires `RTX: NRD [0-9.]+ SIGMA[+]REBLUR [0-9]+ frames, ([2-9]|[1-9][0-9]+) resets`
    (through `GL_RTXP_SPLIT`);
  - `rtxp_nrd` requires the ReBLUR mask in the NRD creation line.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Measure both modes on both APIs and set the limit.
- [ ] **Step 4:** Run `ct.sh -R "^golden_line\.rtxp"`. Expected: all pass. The opening take's checks run with ReBLUR
  on: shadow, crown, train reflections (window at most 0.3, panel at most 0.02), bounce at least 0.137, and
  `rtxp_sky_visibility`. With `-test`'s 30 frames close to ReBLUR's warm-up, a bound may move: measure it and record
  a ruling, never loosen it silently. `rtxp_quality_switch` and `rtxp_director` must pass.
- [ ] **Step 5:** Commit: "golden_line -rtx portable: NRD ReBLUR denoises the lighting and reflections".

### Task 3: The zip, README, full suite

**Files:**
- Modify: `README.md` "Without NVIDIA": ReBLUR, `-rtxReblur 0`, `-rtxView 6`, the new tests.
- Modify: `tools/package_golden_line_rtx_amd.ps1` README.txt line: "the shadows (SIGMA), the lighting and
  reflections (ReBLUR) are denoised". Its file set is unchanged.

- [ ] **Step 1:** Rebuild `release-rtx-portable`. Run the zip check (stage 2's, with the `-test` run also requiring
  `SIGMA+REBLUR`). Expected: FAIL before the build, PASS after.
- [ ] **Step 2:** Run the full `ctest -R "^golden_line"` in `build-release-rtx` and `ctest -R "^golden_line\.rtxp"` in
  `build-release-rtx-portable`. Also run the FSR-only path once (`WITH_NRD_SDK=OFF`, `ctest -R rtxp`), then switch
  NRD back on. Expected: 100% each.
- [ ] **Step 3:** Record the `-profile` ride line (GPU frame, denoise, upscale) in the ledger. Commit: "golden_line -rtx
  portable: README and the zip for ReBLUR". Send the zip (desktop only).
