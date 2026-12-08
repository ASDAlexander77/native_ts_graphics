# golden_line RTX showcase, stage 5: ray-traced reflections (water, train)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Under `golden_line -rtx`, the water and the train's paint, brass and glass reflect the scene by rays: one ray a pixel, importance-sampled by roughness, the hit shaded with a simplified hit material lit by the sun (with its own shadow ray) and the sky. `-rtxReflections 0|1` and a settings checkbox toggle it live; off is the raster technique (planar mirror, raster environment terms).

**Architecture:**
- **Hit material.** A new `shaders/golden_line_rtxhit.hlsli` holds `rtxReflect(...)`, the closest-hit query (alpha resolved as the shadow rays resolve it) and the hit material by instance kind:
  - **terrain:** per-chunk records in one pooled buffer, one slot a chunk. The slot comes from the instance payload, the cluster from the geometry index (set to the cluster's number), the triangle from the primitive index.
  - **train:** one buffer of every shadow-casting range's vertices and indices, built at `addTrain`. The payload is the range's number.
  - **trees:** the existing UV tables and foliage texture.
  - **structures:** Task 5, like the train.
  - **miss:** `skyColor`.
- **The same path on both APIs.** There is no position fetch: D3D12 fetch needs SM 6.10, whose rays miss the cluster terrain on the preview runtime (spike, 2026-12-08). Everything stays at `-m 6_9`.
- **Rays from the forward shaders.** As with the shadows, the rays are cast from the forward shaders' `GL_RTX` entries:
  - `water_rtx_ps` (new) replaces the mirror taps;
  - `paint_rtx_ps` replaces the environment terms;
  - colour-only `GL_RTX` entries of `glass_ps`/`lens_ps` replace `outsideReflection`.
- **Water guides.** The water writes DLSS-RR guides of its own. A per-target blend in the interop keeps target 0 blended and overwrites targets 1-2.
- **The mirror pass** is skipped while the rays reflect.

**Tech Stack:** tslang, Donut/NVRHI, inline `RayQuery` (SM 6.9), DLSS-RR, ShaderMake, CTest.

**Spec:** `docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md` (stage 5 of 7). Stages 1-4 merged (PR #385-#389), plus the terrain probe (PR #390).

## Feasibility (spiked 2026-12-08)

- **Vulkan:** position fetch works through inline SPIR-V. **D3D12:** `CommittedTriangleObjectPositions()` needs `ps_6_10`.
  - Production DXC 6.10: the PSOs fail on the preview runtime.
  - Preview DXC 1.10.2605.37: the PSOs are made, but the rays miss the cluster terrain (the train is still hit).
  - Hence the explicit tables below, on both APIs.
- **Terrain cluster ID.** Each terrain cluster's `clusterID` is its number, but reading it needs SM 6.10 `ClusterID()`. Its geometry index (`baseGeometryIndexAndGeometryFlags`, today 0 | opaque) can carry the number instead, as the grass templates' do.

## Global Constraints

- **Raster path unchanged:**
  - without `-rtx`, every golden_line and golden_line_nri CTest passes;
  - the raster stills stay byte-identical (scratchpad `plm/stills.py`);
  - `water_ps`, `paint_ps`, `glass_ps` and `lens_ps` compile to the same code: new code goes in `GL_RTX` entries or in functions the plain entries don't call. golden_line_nri reads the plain `.bin` files raw.
- **No silent fallback.** `-rtxReflections` without `-rtx` throws "-rtxReflections needs -rtx".
- **Shader model 6.9** everywhere (`-m 6_9`); no position fetch, no `ClusterID()`.
- **Shadow calibration stays.** The reflection rays use mask `RTX_MASK_REFLECT = RTX_MASK_TERRAIN | RTX_MASK_TRAIN | RTX_MASK_TREES | RTX_MASK_STRUCTURES` (no grass: the mirror never showed it). The shadow rays keep `RTX_MASK_ALL = 15`, so every calibrated shadow box keeps its numbers.
- **Both APIs.** Build in `build-release-rtx` (`plm/rtx_b.bat golden_line golden_line_nri golden_line_shaders copy_media donut_interop_shared`); the suite in `build-release-rtx` and `build-release-dlss-nr` (`plm/s4_suite.sh`); `-debug` runs validation-clean.
- **`own` memory model:** golden_line builds in `build-release-own` before the PR.
- **Housekeeping:**
  - Edit CRLF files with Python (`newline=''`), never `sed -i`.
  - `core/donut.ts` is generated: change `core/interop/*.d.ts` and rerun `tools/generate_donut_wrappers.py`.
  - tslang gaps go to `I:\TypeScriptCompiler\TSLANG_ISSUES.md`.
- **Image checks** are relative (to `RTX_LIT_BOX` or a sky box) and calibrated at DLSS-RR quality 2 and 3 (logged numbers in the constants' comments, as stages 3-4).

## Review Focus

1. **The live toggle mid-ride** (checkbox, or `-rtxReflectionsAt <frame> <0|1>`). The mirror's targets and pipelines must exist when the rays turn off, and the binding sets must survive `clearBindingCache`. Expected: the planar mirror is back the next frame, with no crash and no stale image. Test (Task 3): `golden_line.rtx_lake_toggle.{dx12,vk}` (`-rtxReflectionsAt 15 0`) logs mirror passes > 0 after frame 15 and passes the lake checks for the mirror.
2. **NaN or Inf from sampling** (grazing views of water, `dot(V, N) <= 0` after the ripple normal, a 0-length half vector). DLSS-RR spreads a NaN over the frame. Expected: no black or white blowouts.
   - `rtxReflect` returns finite radiance (`isfinite`, else 0) and clamps it at 64.
   - Test (Task 3): the `Lit` share check runs on every rtx test; `rtx_lake` at `-time 1` (blue hour) too.
3. **A terrain slot reused while an older TLAS still points at it.** Up to 8 builds hold a chunk's instance. Expected: no wrong-coloured ground in reflections after streaming. Slots are freed through the same 8-build hold as the BLAS buffers. Test (Task 2): the counter `slotsReusedEarly` stays 0 in `rtx_director` (3600 frames); `-test` fails otherwise.
4. **Rough surfaces.** Paint with roughness > `RTX_REFLECT_MAX_ROUGHNESS` (0.6), the soot and the coal keep the raster terms. Expected: no ray, no noise on matte parts. Test (Task 4): `paint_rtx_ps` casts no ray above the cutoff. In a `-rtxView 3` (ray mask) test view, `RTX_MATTE_BOX` (a sooty or rough part, picked in Task 4 Step 2) stays black.
5. **Water seen from the train inside a tunnel or under a bridge:** rays from under cover hit the bore, or nothing. Expected: the reflection is dark under cover, never bright sky. Test (Task 3): the hits' shadow ray and `aerialAt` apply. Hard to place in CTest; covered by the `rtx_director` run's lit check plus a ledgered look at a director tunnel frame (`-testOutput`).

---

### Task 1: The water's own DLSS-RR guides (measured first)

**Files:**
- Modify: `core/interop/pipelines.d.ts` (or wherever `GraphicsPipelineDesc` lives), `core/donut_interop.cpp`, regenerated `core/donut.ts`.
- Modify: `shaders/golden_line_water.hlsl` (`water_rtx_ps` under `GL_RTX`), `shaders/golden_line.cfg`, `examples/golden_line/golden_line_water.ts`, `examples/golden_line/golden_line.ts` (checks), `CMakeLists.txt`.

**Interfaces:**
- Produces:
  - `GraphicsPipelineDesc.setTargetBlendState(target: int, enable: boolean, src, dst, op, srcAlpha, dstAlpha, opAlpha)`: NVRHI's per-target `BlendState::targets[target]`. `setBlendState` stays all-targets.
  - `water_rtx_ps(WaterVaryings) : GuidedTargets`:
    - colour as `water_ps`;
    - albedo guide `(LOOK_SHALLOW * 4, 0)`, metalness 0;
    - normal guide `(N, saturate(sigma * 1.41))`;
    - with `shore < 0.5` it writes the bed's cleared values (`(1,1,1,0)`, `(0,1,0,1)`): no guide edge at the shore.

  Target 0 is blended as today; targets 1-2 have blend off. `WaterRenderer.rtx` picks it.
  - `-rtxView 2` lake check: `RTX_LAKE_WATER_BOX` (picked in Step 2) shows a normal guide with green ≥ 230 and red and blue in 100-155 (n ≈ up).

- [ ] **Step 1: Red.** Add `checkRtxLakeGuides` (it runs when `-preset lake -rtxView 2`) and the CTest `golden_line.rtx_lake_guides.{dx12,vk}` (`-rtx -preset lake -rtxView 2`, PASS regex `RTX lake normal guide`). Run it. Expected: FAIL. The box shows the lake bed's normals or the masked clear, not water normals.
- [ ] **Step 2: Pick the box.** Render `-rtx -preset lake -test -testOutput` with `-rtxView 0` and with `2` (literal Windows paths). Pick `RTX_LAKE_WATER_BOX` on open water away from the shore. Ledger its coordinates.
- [ ] **Step 3: Implement** the per-target blend and `water_rtx_ps`. Rerun. Expected: PASS.
- [ ] **Step 4: Measure what DLSS-RR does with a water ray.** This is a throwaway, not committed. In `water_rtx_ps`, replace the mirror taps with one mirror-direction ray: flat albedo per kind, sky on a miss.
  - Run `-rtx -preset lake -test -testOutput` with the water guides on and masked, at quality 2 and 3; also the director's first lake cut.
  - Ledger the stills, and whether DLSS-RR keeps the reflected bank stable. If it smears with the guides on, rule on the roughness guide value before Task 3.
  - Revert the throwaway.
- [ ] **Step 5: Run** `plm/s4_suite.sh`. Expected: everything passes, stills identical.
- [ ] **Step 6: Commit** in two commits: "interop: per-target blend state", then "golden_line -rtx: the water writes its own DLSS-RR guides".

### Task 2: The hit material (terrain, train and tree tables; `rtxReflect`)

**Files:**
- Create: `shaders/golden_line_rtxhit.hlsli`.
- Modify:
  - `shaders/golden_line_shadow.hlsli`: `RTX_KIND_TRAIN 3`, `RTX_KIND_STRUCTURE 4`, `RTX_MASK_STRUCTURES 16`, `RTX_MASK_REFLECT 23`; `rtx.w` is the reflections' switch.
  - `examples/golden_line/golden_line_rtxterrain.ts`: the geometry index = cluster number; the hit slots.
  - `examples/golden_line/golden_line_rtx.ts`: the train hit buffer, the kinds, the bindings.
  - `examples/golden_line/golden_line_shadows.ts`: t11-t13 in space 1.
  - `shaders/golden_line_rtxprobe.hlsl`; `CMakeLists.txt` (the rtx regex).

**Interfaces:**
- Produces:
  - **Kinds.** Terrain stays kind 0 with payload = hit slot. The train's instances become kind 3 with payload = range number. Masks unchanged.
  - **`RtxTerrain` hit slots:**
    - Constants: `RTX_TERRAIN_HIT_SLOTS`, the most chunks alive at once + 8, measured in Step 1; `RTX_TERRAIN_HIT_SLOT_BYTES`, from the largest chunk.
    - Slot layout (bytes, from `slot * RTX_TERRAIN_HIT_SLOT_BYTES`):
      1. per cluster (up to `RTX_TERRAIN_MAX_CLUSTERS`), `uint2` (firstVertex, firstTriangle);
      2. per triangle, `uint`: 3 × 8-bit local vertex indices;
      3. per cluster vertex, `uint2`: albedo RGB8 and 8 spare bits; the normal octahedral-encoded, 2 × 16 bits.
    - The albedo comes from `terrainHitAlbedo(color, weights, extra)`, a CPU function in golden_line_rtxterrain.ts. It takes `terrainAlbedo`'s per-material base colours (grass, wheat, forest floor, rock, ballast, shore, road) weighted as the shader weights them, without the per-pixel noise.
    - `addChunk` takes the `TerrainMesh` (for the normals, colours, weights and extras), and the call site passes it. A slot is freed through the TLAS's 8-build hold; `slotsReusedEarly` counts any reuse sooner.
  - **The train's hit buffer:**
    - `RtxScene.addTrain` writes one `ByteAddressBuffer` `t_rtxTrainHit`.
    - A range table: per range `uint4` (firstIndex, firstVertex, 0, 0) in combined numbering.
    - Indices: `uint`.
    - Vertex records: `uint4`:
      - normal, octahedral 2 × 16 bits;
      - colour RGB8;
      - roughness and metalness, 2 × 8 bits;
      - the clearcoat flag (`surf.w > 0`).

      Paint, cab and saloon vertices give colour and `surf`. Lamp and glass vertices get colour (0.02, 0.02, 0.02), roughness 0.05, metalness 0.
  - **The trees:** the leaf triangles' foliage RGB at their UV, the bark's `RTX_BARK_ALBEDO = (0.18, 0.13, 0.09)`. The normal faces the ray (`-dir`), turned 40 % toward up.
  - **`golden_line_rtxhit.hlsli`** (included after golden_line_shadow.hlsli, under `GL_RTX_SHADOWS`):
    - `struct RtxHit { float3 albedo; float3 normal; float roughness; float metal; float t; bool hit; }`;
    - `RtxHit rtxTrace(float3 origin, float3 dir, float tMin, float tMax, uint mask)`: closest hit, non-opaque candidates through `rtxCandidateSolid`, the object-to-world from `CommittedObjectToWorld3x4`;
    - `float3 rtxHitRadiance(RtxHit h, float3 origin, float3 dir, float2 pixel)`: sun × `max(dot(n, L), 0)` × `rtxSunVisibility(hitWorld, pixel, RTX_MASK_TERRAIN | RTX_MASK_TRAIN | RTX_MASK_TREES, 0.05)`, plus the hemisphere (`g.hemiGround`/`g.hemiSky` by `n.y`) × albedo; then `applyFog(radiance, hitWorld)`. On a miss: `skyColor(dir, false, true, false, false, false, 0)`.
    - `float3 rtxReflect(float3 world, float3 V, float3 N, float roughness, float2 pixel, float tMin)`: samples GGX's visible normals (alpha = roughness²; the per-pixel hash seeded by `rsh.sun.w` as the sun jitter is), traces `RTX_MASK_REFLECT` up to 4000 m, returns the hit's radiance, finite and at most 64.
  - **The probe:** `rtx_probe_cs` also stores, per terrain hit, the hit material (albedo luminance, normal.y). `terrainFailure` logs `RTX terrain hits: N of 18 shaded` and fails `-rtx: N of 18 terrain hits have no material` unless the albedo luminance is in 0.02-0.8 and `normal.y > 0.3` for every hit.

- [ ] **Step 1: Measure.** On the drone opening and the 3600-frame director run, log the most chunks alive at once and the largest chunk's clusters, triangles and cluster vertices (throwaway). Set the slot constants; ledger the numbers.
- [ ] **Step 2: Red.** Extend the probe and `terrainFailure` (the rtx regex gains `RTX terrain hits: 18 of 18 shaded`), with `rtxTrace` stubbed to return albedo 0. Run `ctest -R "golden_line.rtx\.(dx12|vk)"`. Expected: FAIL "18 of 18 terrain hits have no material".
- [ ] **Step 3: Implement** the slots, the train buffer, the kinds and `golden_line_rtxhit.hlsli`. Rerun. Expected: PASS on both APIs.
- [ ] **Step 4: Red for the hold.** Free slots at once, not through the hold, and run `golden_line.rtx_director.vk`. Expected: `slotsReusedEarly > 0` fails the test. Revert.
- [ ] **Step 5: Run** `plm/s4_suite.sh`. Expected: everything passes, stills identical, the shadow boxes' logged numbers unchanged.
- [ ] **Step 6: Commit** "golden_line -rtx: the hit material: terrain slots, the train's hit buffer, the trees' foliage (no position fetch)".

### Task 3: Water reflections by rays, `-rtxReflections`, the live toggle

**Files:** `shaders/golden_line_water.hlsl`, `examples/golden_line/golden_line_water.ts`, `golden_line_shadows.ts` (`rtx.w`), `golden_line.ts` (args, checkbox, mirror skip, checks), `CMakeLists.txt`.

**Interfaces:**
- Consumes: Task 1's `water_rtx_ps`; Task 2's `rtxReflect`.
- Produces:
  - **`water_rtx_ps` with `rsh.rtx.w > 0.5`.**
    - `mirrored = rtxReflect(world, V, N, sigma * 1.41, pixel, 0.02)` for every body, replacing both the planar taps and the sky/bank fallback. `draw.planar` is ignored.
    - Fresnel, body and glitter as `water_ps`.
    - With `rtx.w == 0` it runs `water_ps`'s mirror code unchanged.
  - **Args:**
    - `-rtxReflections <0|1>` (default 1);
    - `-rtxReflectionsAt <frame> <0|1>` (`-test`, as `-rtxQualityAt`);
    - both throw without `-rtx`.
  - **The settings checkbox** "Ray-traced reflections", next to "Ray-traced shadows".
  - **The mirror pass** (`drawWorld` into the mirror) runs only when `!(rtx && rtxReflections)`. `mirrorPasses` counts it.
  - **Lake checks** (`-preset lake`, `-rtx`):
    - `checkRtxLake`: `RTX_LAKE_BANK_BOX` (the far bank's reflection) over `RTX_LAKE_SKY_BOX` (the sky's reflection) ≤ `RTX_LAKE_BANK_MAX`;
    - `mirrorPasses == 0` with the rays on, `> 0` with them off;
    - log `RTX lake: bank ${b} of sky ${s}, mirror passes ${m}`; fail `-rtx: the lake doesn't reflect its bank (${ratio}, at most ${RTX_LAKE_BANK_MAX})` and `-rtx: the mirror pass ran with the rays reflecting` / `-rtxReflections 0: the mirror pass didn't run`.

- [ ] **Step 1: Write the failing checks and tests.**
  - Add `checkRtxLake` to `rtx_lake`.
  - New CTests:
    - `golden_line.rtx_lake_off.{dx12,vk}` (`-rtx -preset lake -rtxReflections 0`);
    - `golden_line.rtx_lake_toggle.{dx12,vk}` (`-rtxReflectionsAt 15 0`);
    - `golden_line.rtx_lake_blue.{dx12,vk}` (`-rtx -preset lake -time 1`);
    - `golden_line.rtx_reflections_raster` (`-rtxReflections 1` without `-rtx`, PASS regex the throw).
  - The lake tests' regex requires the `RTX lake:` line.

  Run. Expected: FAIL (unknown arg; mirror passes > 0 with the rays on).
- [ ] **Step 2: Pick the boxes.** Render the lake with the mirror (`-rtx -rtxReflections 0`) at quality 2 and 3. Pick the bank and sky boxes. Set `RTX_LAKE_BANK_MAX` halfway between the mirror's ratio and 1.0. Ledger it.
- [ ] **Step 3: Implement.** Rerun. Expected: PASS. The rays' ratio is logged and within the bound.
- [ ] **Step 4: Red.** Set `RTX_MASK_REFLECT` to 0 in `rtxReflect` (only sky is reflected). Run `rtx_lake`. Expected: FAIL `-rtx: the lake doesn't reflect its bank`. Revert.
- [ ] **Step 5: Run** `plm/s4_suite.sh` and `rtx_director`. Expected: everything passes, stills identical.
- [ ] **Step 6: Commit** "golden_line -rtx: the water reflects by rays (-rtxReflections, the settings' checkbox), the mirror pass skipped".

### Task 4: The train's paint, brass and glass

**Files:** `shaders/golden_line_train.hlsl`, `shaders/golden_line_train.hlsli`, `shaders/golden_line_guides.hlsli` (`GL_RTX_COLOR_ENTRY`), `shaders/golden_line.cfg`, `examples/golden_line/golden_line_train.ts`, `golden_line.ts`, `CMakeLists.txt`.

**Interfaces:**
- Consumes: Task 2's `rtxReflect`; Task 3's `rtx.w`.
- Produces:
  - **`paint_rtx_ps` with `rsh.rtx.w > 0.5` and `r ≤ RTX_REFLECT_MAX_ROUGHNESS = 0.6`.** One ray a pixel, from the coat's lobe where `coat > 0.5`, the base's otherwise. Its radiance replaces:
    - `envSpecular(R, r)` in `indirectSpecular`;
    - `envSpecular(R, ccR)` in `ccIndirect`;
    - the horizon-band `sheen` in `outdoorLight` (the band and field are fakes of the reflected scene);
    - the AO's mirror tree line (`lerp(1.0, lerp(0.36, 1.15, horizonLine), mirror)` becomes 1).

    The other lobe keeps `envSpecular`. Above the cutoff everything stays as the raster code. Ray origin: `i.world + Nw * 0.02`, tMin 0.02.
  - **`GL_RTX_COLOR_ENTRY(base, Varyings)`:** `base##_rtx_color_ps`, colour only, for blended pipelines with no guides. It gives `glass_rtx_color_ps` and `lens_rtx_color_ps`, in which `outsideReflection(R)` becomes `rtxReflect(world, V, n, 0.03, pixel, 0.02)` when `rtx.w > 0.5`.
  - **`-rtxView 3`:** the reflection rays' mask in the frame's place, 1 where a pixel cast a ray, 0 elsewhere. A debug view for the review-focus check.
  - **Opening-take check `checkRtxPaint`:** `RTX_PAINT_BOX` (a glossy flank facing the ground or ballast) over `RTX_LIT_BOX` ≤ `RTX_PAINT_MAX` (the ground's reflection darkens it below the raster band's ratio). Also `RTX_MATTE_BOX` is 0 under `-rtxView 3`.

- [ ] **Step 1: Write the failing checks** (`checkRtxPaint` on the opening take with `-rtx`; `golden_line.rtx_ray_mask.{dx12,vk}` for `-rtxView 3`). Run. Expected: FAIL (unknown view; the paint box at the raster ratio).
- [ ] **Step 2: Pick the boxes** at quality 2 and 3 with `-rtxReflections 0` and with the Step 4 code; ledger them, as stage 3.
- [ ] **Step 3: Check the plain stills.** Right after moving the band and AO into functions that the plain entry calls as before, run `plm/stills.py`. Expected: byte-identical.
- [ ] **Step 4: Implement.** Rerun. Expected: PASS.
- [ ] **Step 5: Red.** Set the mask to 0 (sky only) → `checkRtxPaint` FAILs. Revert.
- [ ] **Step 6: Run** `plm/s4_suite.sh`. Expected: everything passes.
- [ ] **Step 7: Commit** "golden_line -rtx: the train's paint, brass and glass reflect by rays".

### Task 5: Structures in the ray-tracing scene (kept by the user, 2026-12-08)

The mirror draws the track, the bridges and the buildings, so with the rays on and no structures in the TLAS, bridges vanish from the water.

**Files:** `examples/golden_line/golden_line_rtx.ts`, `golden_line_structures.ts` (an `rtxRanges()`-like list of meshes and placements), `golden_line.ts`, `CMakeLists.txt`.

**Interfaces:**
- Consumes: Task 2's hit buffer scheme.
- Produces:
  - **BLASes.** One BLAS per structure mesh (plain, built once at stream-in, released through the 8-build hold), instances of kind 4, mask `RTX_MASK_STRUCTURES = 16`. Hit records as the train's: the mesh's vertex colour; roughness 0.8, metalness 0.
  - **Not in the shadow mask.** The cascades keep casting the structures' shadows, so the calibrated boxes are unchanged.
  - **The log line** `RTX: structures ${n} instances` joins the rtx regex. Fail `-rtx: the TLAS holds no structures` on the opening take.
  - **A bridge-over-water check.** Find a director cut or `-shot`/`-eye` view with a bridge over water. Its reflection box under the bridge must be darker with the structures than with the mask bit off (calibrated, ledgered).

- [ ] **Step 1: Red:** the log line and the "holds no structures" check → FAIL.
- [ ] **Step 2: Implement.** Expected: PASS; the bridge check calibrated, red with the bit off, reverted.
- [ ] **Step 3: Run** `plm/s4_suite.sh` and `rtx_director`. Expected: everything passes.
- [ ] **Step 4: Commit** "golden_line -rtx: the structures in the TLAS for the reflections".

### Task 6: Cost, README

**Files:** `README.md`, the spec (only if the roughness cutoff or the masks change its text).

- [ ] **Step 1: Measure.** Run `-rtx -profile` at `-windowSize 2560 1440` (hidden window, release) on the lake and the opening, with `-rtxReflections 1` and `0`; both include the mirror's cost when off. Budget: the reflections' frame delta ≤ 2.5 ms on the RTX 5080. If over:
  1. lower the paint's cutoff to 0.45;
  2. then trace the water's rays with `RAY_FLAG_CULL_NON_OPAQUE` for the trees beyond 150 m.

  Ledger the numbers.
- [ ] **Step 2: README.** The RTX section gets the reflections, `-rtxReflections`, `-rtxView 3`, and the reflection mask without the grass.
- [ ] **Step 3: Run** the full golden_line set in both builds, and build golden_line in `build-release-own`. Expected: everything passes, own builds.
- [ ] **Step 4: Commit** "golden_line -rtx: reflections' cost measured, README".
