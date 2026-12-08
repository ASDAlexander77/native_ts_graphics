# golden_line RTX showcase, stage 6: ray-traced lighting (sky visibility, one bounce)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Under `golden_line -rtx`, the ground, the structures, the train's paint and the trees take their ambient light from rays. One cosine-distributed ray a pixel either escapes to the sky (the raster ambient for that pixel stands) or hits something, whose own light (the hit material lit by the sun through its own shadow ray) is the bounce. `-rtxLighting 0|1` and a settings checkbox toggle it live; off is the raster ambient.

**Architecture:**
- **One ray, two terms.** A new `shaders/golden_line_rtxlight.hlsli` casts the ray (`rtxSkyLight`) through the stage 5 hit material (`rtxTrace`, the hit records by kind). Each traced material's raster indirect diffuse `A` (its hemisphere, environment and fill terms, before its `ao`) becomes `A * visibility + diffuseWeight * bounce`:
  - a miss gives visibility 1 and bounce 0, so open ground stays as the raster draws it;
  - a hit gives visibility 0 and the hit's unfogged light as the bounce (the cosine pdf cancels the 1/π);
  - DLSS-RR denoises the one-sample noise; the albedo guide already demodulates it.
- **What traces.** `terrain_ps`, the structures' `shade` (built, track, masonry, ivy, turf, strawbank, sign), `paint_ps`, and the trees' `shade` for leaves and bark. These keep the raster ambient: the grass (its crop depth and fill model the canopy, and a ray per blade pixel is the frame's biggest cost), the coach interiors (the glass is solid in the TLAS: rays from inside never escape), the water, the glass and lenses, and the impostors.
- **The materials' `ao` stays.** It carries what the TLAS can't see: the cloud shade (`g.cloudShade.w`), the tunnel's `skyOpen`, the crop depth.
- **The rays' scene.** Mask `RTX_MASK_LIGHT = RTX_MASK_REFLECT` (terrain, train, trees, structures; no grass), reach `RTX_LIGHT_REACH` 120 m. A hit seen from behind (`dot(normal, dir) > 0`: under the hill, inside a bore) gives bounce 0: no light leaks into tunnels.

**Tech Stack:** tslang, Donut/NVRHI, inline `RayQuery` (SM 6.9), DLSS-RR, ShaderMake, CTest.

**Spec:** `docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md` (stage 6 of 7: "Lighting: sky visibility (cosine-distributed rays occluding the sky term) and one bounce of diffuse light (the hit material lit by the sun with a shadow ray), replacing the raster ambient/fill terms"). Stages 1-5 merged (PR #385-#391).

## Global Constraints

- **Raster path unchanged:**
  - without `-rtx`, every golden_line and golden_line_nri CTest passes;
  - the raster stills stay byte-identical (`plm/stills.py`);
  - every change to a material is under `#if GL_RTX_SHADOWS`, so the plain entries compile to the same code. golden_line_nri reads the plain `.bin` files raw.
- **No silent fallback.** `-rtxLighting` or `-rtxLightingAt` without `-rtx` throws "-rtxLighting needs -rtx".
- **Earlier calibrations stay.** The shadow rays keep `RTX_MASK_ALL`, the reflections `RTX_MASK_REFLECT`. Every stage 1-5 check must keep passing with the lighting on (the default). Where one moves past its bound, re-measure it with lighting on and off, and ledger a ruling before widening it.
- **Shader model 6.9** everywhere; no position fetch.
- **Both APIs.** Build in `build-release-rtx` (`plm/rtx_b.bat golden_line golden_line_nri golden_line_shaders copy_media donut_interop_shared`). Run the suite in `build-release-rtx` and `build-release-dlss-nr` (`plm/s4_suite.sh`). `-debug` runs are validation-clean.
- **`own` memory model:** golden_line builds in `build-release-own` before the PR. A class can't lend a field or keep another's object: pass per call.
- **Housekeeping:**
  - Edit CRLF files with Python (`newline=''`), never `sed -i`.
  - Multi-line Python goes through the Write tool, not a heredoc.
  - `core/donut.ts` is generated.
  - tslang gaps go to `I:\TypeScriptCompiler\TSLANG_ISSUES.md`.
  - After a temporary shader edit for a red run, rebuild before the next still.
- **Image checks** are relative (to `RTX_LIT_BOX` or a box in the same frame) and calibrated at DLSS-RR quality 2 and 3 on both APIs. The logged numbers go in the constants' comments.

## Review Focus

1. **Light leaking under cover.** Rays from the track inside a tunnel, or from under the viaduct's deck, hit terrain or stone from behind. Expected: dark, never sky-lit. Test (Task 3): the back-face rule, shown red by disabling it in the `-shot tunnel` still (the bore mouth's ballast box picked there), and the `rtx_director` run's lit check.
2. **Open ground keeps the raster look.** A pixel with nothing over it must come out as with the lighting off. Expected: no brightness drift on open fields. Test (Task 1): with `-rtxView 4`, the visibility over `RTX_LIT_BOX`'s open ballast is ≥ 0.9.
3. **NaN or Inf from a hit.** DLSS-RR spreads a NaN over the frame. `rtxSkyLight`'s bounce is finite-checked (else 0) and clamped at `RTX_REFLECT_MAX`. Test (Task 3): the `Lit` share check runs on every rtx test, including `rtx_blue`.
4. **The live toggle.** The checkbox or `-rtxLightingAt <frame> <0|1>` switches the next frame with no stale state (the flag is a constant). Test (Task 1): `golden_line.rtx_lighting_toggle.{dx12,vk}` (`-rtxLightingAt 15 0` in the visibility view). Its check asserts the untraced state after the switch: `RTX_LIT_BOX` shows the frame's colour, below `RTX_OPEN_MIN`.
5. **Untraced materials stay as they are.** The grass, interiors, water, glass and lenses, and impostors. Test (Task 2): the opening's `RTX_GRASS_*` and the train-reflection checks keep their stage 4-5 numbers. Also `rtx_seat` (Task 2, new: `-rtx -shot seat`) passes the `Lit` share, so an interior turned black fails.

---

### Task 1: Sky visibility (terrain and structures), its switch and its view

**Files:**
- Create: `shaders/golden_line_rtxlight.hlsli` (included from `golden_line_common.hlsli` after `golden_line_rtxhit.hlsli`).
- Modify:
  - `shaders/golden_line_shadow.hlsli`: `RtxShadowConstants.light`;
  - `shaders/golden_line.hlsl` (`terrain_ps`), `shaders/golden_line_structures.hlsl` (`shade`);
  - `examples/golden_line/golden_line_shadows.ts`;
  - `examples/golden_line/golden_line.ts` (args, field, checkbox, `-rtxLightingAt`, checks);
  - `CMakeLists.txt`.

**Interfaces:**
- Produces:
  - **Constants.** `RtxShadowConstants` gets `float4 light` after `leafFirst[3]`:
    - x: 1 when the lighting is ray traced;
    - y: the rays' reach in metres (`RTX_LIGHT_REACH` = 120);
    - z: their tMin (`RTX_LIGHT_T_MIN` = 0.05);
    - w: 1 to show the visibility (`-rtxView 4`).

    TS: `RTX_SH_FLOATS` 20 → 24, and `SunShadows.updateRtx(commandList, on, light, frame, reflections, lighting: boolean, lightView: boolean)`.
  - **HLSL** (all under `GL_RTX_SHADOWS`):
    - `#define RTX_MASK_LIGHT RTX_MASK_REFLECT`;
    - `struct RtxSkyLight { float visibility; float3 bounce; }`;
    - `RtxSkyLight rtxSkyLight(float3 world, float3 n, float2 pixel)`: one cosine-weighted direction about `n`. Its seed is `rtxHash` of pixel and `rsh.sun.w` xor `0x85EBCA6B`, a stream apart from the shadows' and reflections'. The ray runs from `world + n * rsh.light.z` to `rsh.light.y`, mask `RTX_MASK_LIGHT`. Task 1's bounce is 0.
    - `float3 rtxAmbient(float3 raster, float3 diffuseWeight, float3 world, float3 n, float2 pixel)`: `raster` when `rsh.light.x <= 0.5`, else `raster * v + diffuseWeight * bounce`. It records v in a static `rtxLightVisibility` (−1 when untraced).
    - `float3 rtxLightView(float3 color)`: when `rsh.light.w > 0.5` and the pixel traced, `rtxLightVisibility` as grey, else `color`. It is applied to each traced material's final (fogged) colour.
  - **Args:**
    - `rtxLighting` (default true), `rtxLightingGiven`;
    - `rtxLightingAt: int = -1`, `rtxLightingAtValue`;
    - `-rtxView 4` sets `light.w`; the frame passes through DLSS-RR as usual;
    - pass field `rtxLighting`; checkbox "Ray-traced lighting" after "Ray-traced reflections".
  - **Checks:**
    - `checkRtxSkyVisibility(app, lighting: boolean)` (opening take, `-rtxView 4`). With lighting: `RTX_SHADOW_BOX` (the ballast under the engine) mean below `RTX_UNDER_ENGINE_MAX`, and `RTX_LIT_BOX` at least `RTX_OPEN_MIN` (0.9 × 255). Without (after `-rtxLightingAt`): `RTX_LIT_BOX` below `RTX_OPEN_MIN` (the frame's colour, untraced). The bounds are measured in Step 2; `RTX_UNDER_ENGINE_MAX` goes between the traced value and the open one.
    - Log `RTX sky visibility: under the engine U, open O`.
    - The spec's per-effect check, frame view: `checkRtxShadow` also bounds `shade / lit` by `RTX_SHADE_TRACED_MAX` while the lighting is on (the train hides part of the sky from the ballast under it). It is measured between lighting on and off in Step 2, and re-measured after Task 3's bounce.

- [ ] **Step 1: Red.** Add the args, the throw, `-rtxView 4`, `checkRtxSkyVisibility` and the CTests:
  - `golden_line.rtx_sky_visibility.{dx12,vk}` (`-rtx -rtxView 4`, regex `RTX sky visibility: [^\r\n]*[\r\n]+Test PASSED`);
  - `golden_line.rtx_lighting_raster` (`-dx12 -rtxLighting 1 -test`, regex `-rtxLighting needs -rtx`);
  - `golden_line.rtx_lighting_toggle.{dx12,vk}` (`-rtx -rtxView 4 -rtxLightingAt 15 0`): logs the visibility and passes with both boxes at the untraced colour's level (the view shows the frame where nothing traced).

  Run them. Expected:
  - `rtx_sky_visibility` FAILs on the open box: nothing traces yet, so it shows the sunlit ballast's colour (~139), below 0.9 × 255. The under-engine box's dark colour may pass by accident; the open box carries the red.
  - `rtx_lighting_raster` FAILs before the throw exists.
- [ ] **Step 2: Implement** the constants, `golden_line_rtxlight.hlsli`, and `rtxAmbient`/`rtxLightView` in `terrain_ps` and the structures' `shade`:
  - terrain: `A` = its `indirectDiffuse` before `*= ao`, plus the `emissive` bounce term `albedo * g.bounce.rgb * 0.75` (the raster's fill, now `* v`); `diffuseWeight` = `albedo * (1 - (singleScattering + multiScattering))`;
  - structures: `A` = `indirectDiffuse` before `*= s.ao`; `diffuseWeight` = `diffuseColor * (1 - (singleD + multiD))`.

  Measure both boxes and the frame view's `shade / lit` at quality 2 and 3 on both APIs, with lighting on and off. Set the bounds and ledger the numbers. Expected: PASS; the toggle test passes; the raster stills are identical.
- [ ] **Step 3: Run** `plm/s4_suite.sh`. Expected: everything passes. A stage 1-5 bound that moves gets re-measured and ruled (Global Constraints).
- [ ] **Step 4: Commit** "golden_line -rtx: sky visibility by rays for the ground and the structures (-rtxLighting, -rtxView 4)".

### Task 2: The train's paint and the trees trace too

**Files:** `shaders/golden_line_train.hlsl` (`paint_ps`), `shaders/golden_line_trees.hlsl` (`Surface`, `shade`, `leaf_ps`, `bark_ps`, `impostor_ps`), `examples/golden_line/golden_line.ts`, `CMakeLists.txt`.

**Interfaces:**
- Consumes: Task 1's `rtxAmbient(raster, diffuseWeight, world, n, pixel)` and `rtxLightView(color)`.
- Produces:
  - Trees' `Surface` gains `float2 pixel` and `bool rayLight`: true in `leaf_ps` and `bark_ps`, false in `impostor_ps`.
  - Paint: `A` = `indirectDiffuse` before `*= ao`, `diffuseWeight` = `diffuseContribution * (1 - (singleD + multiD))`.
  - Trees: `A` = `indirectDiffuse` before `*= s.ao`, `diffuseWeight` = `albedo * (1 - (FssEss + Fms * Ems))`.
  - `RTX_CANOPY_BOX` (picked in Step 1, the shaded inside of the near crown, `-rtxView 4`) mean at most `RTX_CANOPY_MAX`.
  - `RTX_TENDER_SIDE_BOX` (the tender's lower side, under its own overhang or beside the coal) at most `RTX_TENDER_SIDE_MAX` in the visibility view.
  - CTest `golden_line.rtx_seat.{dx12,vk}` (`-rtx -shot seat`): the interior keeps the raster ambient.

- [ ] **Step 1: Red.** Extend `checkRtxSkyVisibility` with the two boxes. Pick them on `-rtx -rtxView 4 -test -testOutput` stills: the crown's interior and a train side that Task 1 shows untraced (the frame's colour). Add `rtx_seat`. Run. Expected: FAIL on the canopy or tender box (they show the untraced colour, not a visibility). `rtx_seat` PASSes already (it guards against a regression, not a feature).
- [ ] **Step 2: Implement** the paint's and the trees' wiring. Measure at quality 2 and 3 on both APIs, set the bounds between traced and untraced, and ledger. Expected: PASS; `rtx_seat` still passes; the stage 4 grass and stage 5 train-reflection checks keep their numbers (ledger them).
- [ ] **Step 3: Run** `plm/s4_suite.sh`. Expected: everything passes, stills identical.
- [ ] **Step 4: Commit** "golden_line -rtx: the train's paint and the trees' ambient by rays".

### Task 3: One bounce, no leaks

**Files:** `shaders/golden_line_rtxhit.hlsli`, `shaders/golden_line_rtxlight.hlsli`, `examples/golden_line/golden_line.ts`, `CMakeLists.txt`.

**Interfaces:**
- Consumes: `rtxTrace`, `rtxHitRadiance` (stage 5).
- Produces:
  - `float3 rtxHitShade(RtxHit h, float2 pixel)`: `rtxHitRadiance`'s hit branch without `applyFog`. `rtxHitRadiance` becomes `applyFog(rtxHitShade(h, pixel), h.world)` on a hit, `skyColor` on a miss. The reflections' output stays identical: ledger the `rtx_river` and train-reflection numbers before and after.
  - `rtxSkyLight`'s bounce on a hit:
    - `rtxHitShade(h, pixel)`, finite-checked (else 0) and clamped at `RTX_REFLECT_MAX`;
    - 0 when `dot(h.surface.normal, dir) > 0` (the hit seen from behind).
  - **Bounce check** (opening take, frame view): `RTX_BOUNCE_BOX`, a shaded surface facing sunlit ground (picked in Step 1, e.g. the engine's or tender's shaded lower side above the sunlit ballast), over `RTX_LIT_BOX`. With the bounce it is at least `RTX_BOUNCE_MIN`, measured between with-bounce and bounce-0. Log `RTX bounce: B of the ballast`.
  - **Leak check** (`-rtx -shot tunnel`, frame view): `RTX_BORE_BOX`, the ballast just inside the bore mouth (picked in Step 1), over a sunlit box at the portal. At most `RTX_BORE_MAX`, measured between the back-face rule on and off. Log `RTX bore: D of the portal`. CTest `golden_line.rtx_tunnel` gets the regex.

- [ ] **Step 1: Pick the boxes.** Diff stills (`-testOutput`, quality 2, dx12) of the bounce forced to 0 against a throwaway bounce. Pick `RTX_BOUNCE_BOX` where they differ most on a shaded train or structure face. On `-shot tunnel`, pick `RTX_BORE_BOX` from the throwaway bounce with the back-face rule off against on. Ledger the coordinates and values, then revert the throwaway.
- [ ] **Step 2: Red.** Add both checks and the regexes. Run with Task 2's code (bounce 0). Expected: the bounce check FAILs. The bore check passes at bounce 0; its red comes in Step 4.
- [ ] **Step 3: Implement** `rtxHitShade`, the bounce and the back-face rule. Expected: the bounce check PASSes on both APIs at quality 2 and 3; the stage 5 reflection numbers are unchanged. Re-measure `RTX_SHADE_TRACED_MAX` (the bounce lightens the ballast under the engine), and ledger it.
- [ ] **Step 4: Red for the leak.** Drop the back-face rule temporarily, rebuild, and run `rtx_tunnel`. Expected: FAIL (`RTX bore` over its bound). Restore it, rebuild, and run again. Expected: PASS. Ledger both numbers.
- [ ] **Step 5: Run** `plm/s4_suite.sh`, and a 40000-frame `-vk -debug -rtx -director -hiddenWindow 40000` ride. Expected: everything passes, stills identical, the ride validation-clean.
- [ ] **Step 6: Commit** "golden_line -rtx: one bounce of the sun's light by the lighting rays; none from behind".

### Task 4: Cost, README

**Files:** `README.md`, `examples/golden_line/golden_line_shadows.ts` (only if a fallback changes the reach), `shaders/golden_line_trees.hlsl` (only for fallback 2).

- [ ] **Step 1: Measure.** Run `plm/s5/t6_profile.py`'s runs with `-rtxLighting 1` and `0` instead of the reflections: 2560x1440, hidden window, 1200 frames, the bridge and the opening, both APIs. Budget: the lighting's frame delta ≤ 3 ms on the RTX 5080 in the opening take. If over:
  1. halve the reach (`RTX_LIGHT_REACH` 60);
  2. then the leaves keep the raster ambient (`rayLight` false in `leaf_ps`; the bark still traces).

  Ledger the numbers, and re-measure the boxes if a fallback changes them.
- [ ] **Step 2: README.** The RTX section gets:
  - the lighting (what traces, what keeps the raster ambient, and why);
  - `-rtxLighting`, the "Ray-traced lighting" checkbox, `-rtxView 4`;
  - the cost;
  - the new tests (`rtx_sky_visibility`, `rtx_lighting_toggle`, `rtx_lighting_raster`, `rtx_seat`, the bounce and bore checks). Say only what each one checks.
- [ ] **Step 3: Run** the full golden_line set in both builds, and build golden_line in `build-release-own`. Expected: everything passes, the own build compiles, and its `golden_line.(dx12|vk)` pass.
- [ ] **Step 4: Commit** "golden_line -rtx: the lighting's cost measured, README".
