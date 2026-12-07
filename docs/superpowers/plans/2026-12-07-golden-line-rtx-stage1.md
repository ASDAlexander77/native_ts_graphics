# golden_line RTX showcase, stage 1: `-rtx`, a TLAS of the terrain and the train, ray-traced sun shadows

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `golden_line -rtx` builds a top-level acceleration structure of the streamed terrain chunks and the train every frame and casts the sun's shadows from them with inline ray queries, on D3D12 and Vulkan, with the raster path untouched.

**Architecture:** A new module `examples/golden_line/golden_line_rtx.ts` owns the ray-tracing scene (BLASes per terrain chunk and per train draw range, a TLAS rebuilt each frame in render space). The TLAS joins the shadow binding set (register space 1) that every lit pipeline already binds, and `sunShadow()` in `shaders/golden_line_shadow.hlsli` gains an `RTX` path that traces a ray for the casters in the TLAS and keeps the cascades for the casters not yet in it. Lit pixel shaders get `GL_RTX=1` permutations, chosen when `-rtx` is on.

**Tech Stack:** tslang (TypeScript), Donut/NVRHI through `core/donut.ts` (`TriangleBlas`, `SceneAccelStructs`, `Frame.buildTopLevelAS`), HLSL inline `RayQuery` (SM 6.5) compiled by ShaderMake from `shaders/golden_line.cfg`, CMake presets, CTest.

**Spec:** `docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md` (stage 1 of 7; later stages get their own plans).

## Global Constraints

- RTX GPUs only for now; `-rtx` throws an exception naming what is missing where it cannot run (here: ray queries, `Feature.RayQuery`; on D3D11 always). No silent fallback.
- The raster path's output does not change: every existing `golden_line` and `golden_line_nri` CTest keeps passing and their `-test` images stay as they are without `-rtx`.
- Both APIs: D3D12 and Vulkan. D3D11 is out (throws).
- Nothing from an RTX SDK is copied into the repository.
- New tslang gaps go into `I:\TypeScriptCompiler\TSLANG_ISSUES.md` (Open section: repro, version, IR, suspect code, workaround).
- Build in a `release-rtx` build folder: DLSS + DLSS-NR + `NVRHI_D3D12_WITH_DXRCLUSTER` (the later stages need all three; stage 1 already builds there). Configure inside vcvars64; build `copy_media` too.
- Render space: x, y as the world's, z minus the floating origin `originZ` (`ORIGIN_STEP` steps); the TLAS is built in render space every frame.

## Review Focus

1. **Floating-origin step** (the ride crosses a 1024 m `ORIGIN_STEP` boundary): shadows must not jump or vanish; every instance's translation uses this frame's `originZ`. Test: Task 3's `-rtx -test` run with `-trainz` just before a boundary (see Task 3 step 6).
2. **Chunks streaming out while their BLAS is still referenced by an in-flight TLAS**: no device removal / validation error on long rides. Test: Task 2's chunk-release path keeps the BLAS alive until the TLAS that used it has finished (one frame deferral); checked by the `-debug` CTests over the 30-frame ride and a director run (Task 5 step 4).
3. **Tunnels and interiors** (`-shot tunnel`, `-shot seat`, `-shot cab`): rays from inside the coach or bore must not light the interior through missing geometry; interiors keep their analytic stand-ins (`cabSunOpen`, `windowSun`). Test: Task 4 step 5 renders `-rtx -shot seat` and `-rtx -shot tunnel` and compares their lit fraction with the raster run (within 3 percentage points).
4. **Self-shadow acne on the terrain and the train paint**: ray origins offset along the sun direction (the receiver positions the shaders already pass in) plus `tMin`; no speckle on flat ground at noon or grazing light at dusk. Test: Task 4 step 5's dusk view (`-time 0.8`) image check (no isolated dark pixels on the lit ballast: the speckle count script).
5. **`-rtx` where ray queries are missing (or D3D11)**: an exception with a readable message, not a crash. Test: Task 2 step 1's `golden_line.rtx_dx11` CTest with `WILL_FAIL` and a `PASS_REGULAR_EXPRESSION` on the message.

---

### Task 1: The `release-rtx` build and the stale DLSS-NR comment

**Files:**
- Modify: `CMakePresets.json` (configure + build presets after `release-rtxmg`)
- Modify: `core/interop/dlss.d.ts:18-19` (the `Donut_CreateDlssNeuralRendering` comment)

**Interfaces:**
- Produces: configure presets `default-rtx` (binaryDir `build-rtx`) and `release-rtx` (binaryDir `build-release-rtx`), inheriting `default` / `release`, with cacheVariables `DONUT_WITH_DLSS=ON`, `DONUT_WITH_DLSS_NR=ON`, `NVRHI_D3D12_WITH_DXRCLUSTER=ON`; build presets of the same names.

- [ ] **Step 1:** Add both presets (description: "golden_line's RTX showcase (-rtx): DLSS, DLSS-NR and the D3D12 cluster API (preview Agility SDK, Developer Mode)").
- [ ] **Step 2:** Correct the comment: DLSS-NR is created "on Vulkan or D3D12, where DLSS-NR is available" (as `core/donut_interop.cpp:13090` says).
- [ ] **Step 3: Configure and build.** In vcvars64: `cmake --preset release-rtx` then `cmake --build build-release-rtx --target golden_line copy_media`. Reuse local deps as `build-release-rtxmg` did (scratchpad `plm/rtxmg_conf.bat`: `FETCHCONTENT_SOURCE_DIR_*` for DXC, DirectX-Headers, Vulkan-Headers, basis_universal, miniaudio, omm_sdk; the 1.722.1 preview package copied to `_deps/d3d_agility_sdk-src` with the source-dir override pointing at that same path; `DONUT_ZSTD_FETCH_DIR=.../external/Donut/thirdparty/zstd/x64`). Expected: configure and build succeed; `CMakeCache.txt` has the three options ON.
- [ ] **Step 4: Run the existing golden_line tests there.** `ctest -R golden_line --timeout 600` in `build-release-rtx`. Expected: all pass (the raster path is unchanged).
- [ ] **Step 5: Commit** `CMakePresets.json`, `core/interop/dlss.d.ts`: "release-rtx preset for golden_line's RTX showcase; DLSS-NR comment: D3D12 too".

### Task 2: `-rtx`, the RTX scene module, terrain chunk BLASes

**Files:**
- Create: `examples/golden_line/golden_line_rtx.ts`
- Modify: `examples/golden_line/golden_line.ts` (args, app options, chunk upload/drop, render, test checks)
- Modify: `CMakeLists.txt` (add `golden_line_rtx.ts` to the golden_line sources; register tests)

**Interfaces:**
- Consumes: `App.createAccelStructInputBuffer(bytes, name)`, `App.createEmptyTriangleBlas(name)`, `TriangleBlas.addGeometry(...)`, `TriangleBlas.build(app, commandList, AccelStructBuildFlags.PreferFastTrace)`, `App.isFeatureSupported(Feature.RayQuery)`, `App.createTopLevelAS(maxInstances)` (the `Donut_CreateTopLevelAS` wrapper), `SceneAccelStructs.addInstanceWithTransform(blas, mask, id, flags, Ref<f32>)`, `Frame.buildTopLevelAS(tlas)`.
- Produces (in `golden_line_rtx.ts`):
  - `export const RTX_MAX_INSTANCES: int = 8192;`
  - `export const RTX_MASK_TERRAIN: int = 1; export const RTX_MASK_TRAIN: int = 2;`
  - `export class RtxScene { constructor(app: App); init(): void /* throws Error("-rtx: ...") */; addChunk(commandList: CommandList, index: int, z0: number, positions: f32[], stride: int, indices: int[]): void; removeChunk(index: int): void; addTrain(train: TrainRenderer, commandList: CommandList): void; build(frame: Frame, originZ: number, train: TrainRenderer): void; topLevelAS(): AccelStructHandle; instanceCount(): int; }`
  - `GoldenLineArgs.rtx: boolean` (`-rtx`), `rtxShadows: boolean` (`-rtxShadows 0|1`, default true).

- [ ] **Step 1: Register the tests (failing).** In `CMakeLists.txt`, in a build with `DONUT_WITH_DLSS` and `NVRHI_D3D12_WITH_DXRCLUSTER` (mirror the `if (DLSS_NR_INCLUDE_DIRS)` guard used for `golden_line ... SUFFIX dlss5`): `add_tslang_example_test(golden_line SUFFIX rtx ARGS -rtx)` (dx12 + vk, as the helper does), and a D3D11 negative test `golden_line.rtx_dx11` (a plain `add_test` running `golden_line.exe -dx11 -rtx -test`) with the test property `PASS_REGULAR_EXPRESSION "-rtx: ray tracing isn't available"` (the exception message the uncaught-exception reporter prints).
- [ ] **Step 2: Run them.** `ctest -R "golden_line.rtx" --timeout 600`. Expected: FAIL (unknown argument / no message).
- [ ] **Step 3: Implement.**
  - `-rtx` / `-rtxShadows` in `GoldenLineArgs` (help text like the others). With `-rtx`, the app is created with `args.options | AppOptions.RayTracing` (alongside the existing `-dlss5` `AppOptions.Dlss`).
  - `RtxScene.init()` throws `Error("-rtx: ray tracing isn't available here (ray queries: an RTX GPU on D3D12 or Vulkan)")` when `!app.isFeatureSupported(Feature.RayQuery)` (D3D11 included).
  - `addChunk`: copies the chunk's positions (the first 3 floats of each `VERTEX_FLOATS`-float vertex, chunk-local: z relative to z0) and all its indices (all three parts) into accel-struct input buffers, builds one `TriangleBlas` (opaque), stores it by chunk index with z0. Called from the chunk upload next to `new ChunkMesh(...)` (`golden_line.ts:922-924`) when `-rtx`.
  - `removeChunk`: moves the chunk's BLAS and buffers to a release list freed on the next `build()` (Review Focus 2). Called next to `this.trees.removeChunk(index)` (`golden_line.ts:830`).
  - `build(frame, originZ, train)`: adds every chunk (`RTX_MASK_TERRAIN`, transform = identity rotation, translation (0, 0, z0 - originZ)), then the train instances (Task 3), then `frame.buildTopLevelAS(tlas)`. Called in `onRender` after the train is placed and `originZ` is known, before any lit pass.
  - `-test` (in the existing test check): with `-rtx`, fail with `"-rtx: the TLAS holds ${n} instances"` unless `instanceCount() >= chunks.length`.
- [ ] **Step 4: Run the tests.** Expected: `golden_line.rtx.dx12`, `golden_line.rtx.vk`, `golden_line.rtx_dx11` PASS (the shadows are still the cascades: Task 4); `-debug` clean.
- [ ] **Step 5: Commit** "golden_line: -rtx, the terrain's chunks in a TLAS".

### Task 3: The train in the TLAS

**Files:**
- Modify: `examples/golden_line/golden_line_train.ts` (accel-struct inputs per mesh, the draw ranges for rays)
- Modify: `examples/golden_line/golden_line_rtx.ts` (`addTrain`, train instances in `build`)

**Interfaces:**
- Consumes: the train's CPU geometry `core.paintGeo`, `lampGeo`, `glassGeo`, `cabGeo` (positions + `indices`) and the saloon arrays (`core.saloonIndices`, its vertices), one vertex stride per `TM_*` (`TRN_PAINT_FLOATS`, `TRN_LAMP_FLOATS`, `TRN_GLASS_FLOATS`, `TRN_CAB_FLOATS`, `TRN_SALOON_FLOATS`); the main draw list (`core.drawMain(false)`, `list.meshes/firsts/counts/objects/pipelines`, skipping `mesh < 0`, `TP_CONTACT`, kinds `>= TP_CAB_SHADOW`, as `drawMotion` does); `core.objects` (`TRN_OBJ_FLOATS` floats per object, the first 12 a row-major 3x4 local-to-world in world space).
- Produces: `TrainRenderer.rtxRanges(): int[]` (flattened `[mesh, first, count, object]` per drawable range, from one `drawMain(false)` at `addTrain` time), `TrainRenderer.rtxGeometry(mesh: int): { positions: f32[], stride: int, indices: int[] }` (or two accessors if tslang prefers flat returns), `TrainRenderer.objectTransform(object: int, originZ: number, out: f32[]): void` (12 floats, translation z minus originZ).

- [ ] **Step 1: Failing test.** Extend Task 2's `-test` check: with `-rtx`, also require `instanceCount() >= chunks.length + train.rtxRanges().length / 4`. Run `golden_line.rtx.*`: FAIL.
- [ ] **Step 2: Implement** `addTrain`: one opaque BLAS per distinct `(mesh, first, count)` range, glass (`TM_GLASS`) left out (it lets the sun through; reflections bring it back in stage 5); in `build`, one instance per range with `objectTransform(object, originZ)`, mask `RTX_MASK_TRAIN`, flags 1 (no culling). `rtxRanges()` and the test's count exclude the glass ranges too.
- [ ] **Step 3: Run.** Expected: PASS on dx12 and vk; `-debug` clean.
- [ ] **Step 4: Commit** "golden_line: -rtx, the train in the TLAS".

### Task 4: Ray-traced sun shadows

**Files:**
- Modify: `shaders/golden_line_shadow.hlsli` (TLAS binding, `sh` fields, the RTX path of `sunShadow`)
- Modify: `shaders/golden_line.cfg` (`-D GL_RTX=1 -m 6_5` permutations of every pixel shader that calls `sunShadow`: `terrain_ps` in golden_line.hlsl, the grass, structures, train and trees lit PS entries listed by `grep sunShadow shaders/golden_line*.hlsl`)
- Modify: `examples/golden_line/golden_line_shadows.ts` (`setDescriptorSet(1)` layout gains `layoutAccelStruct(4)` when RTX; set binds the TLAS; constants gain the RTX fields)
- Modify: `examples/golden_line/golden_line.ts`, `golden_line_grass.ts`, `golden_line_structures.ts`, `golden_line_train.ts`, `golden_line_trees.ts` (pick the `GL_RTX` pixel shaders when `-rtx`; the cascade pass skips terrain and train casters when RTX shadows are on)

**Interfaces:**
- Consumes: `RtxScene.topLevelAS()`, `args.rtxShadows`.
- Produces: HLSL `RaytracingAccelerationStructure t_rtxScene : register(t4, space1);` (under `#if GL_RTX`), `ShadowConstants.rtx` (`float4`: x = 1 when ray-traced shadows are on, y = the sun's angular radius in radians (0.0047), z = tMin (0.02 m), w = unused) appended after `params`; `SunShadows.setRtx(tlas: AccelStructHandle, on: boolean)` in `golden_line_shadows.ts`.

- [ ] **Step 1: Failing test.** In the `-test` check, with `-rtx` and RTX shadows on: read back (the existing readback) the default view and require the train's shadow on the ballast: the mean luminance of the region under the engine's sun-side (the test's existing train-region box, or add `RTX_SHADOW_BOX` = the 64x24 px box below the loco at the default `-test` view, found once and written into the code) to be at most 0.6x the mean of the lit ballast box beside it. First make the cascade pass skip the terrain and train casters under `-rtx` (they move to rays in step 2), then run `golden_line.rtx.*`: FAIL (nothing casts the train's shadow yet).
- [ ] **Step 2: Implement** the `GL_RTX` path of `sunShadow(world, pixel)`: `cascades` as today, but only for casters still drawn into them; then `RayQuery<RAY_FLAG_ACCEPT_FIRST_HIT_AND_END_SEARCH | RAY_FLAG_CULL_NON_OPAQUE>` from `world + sunDir * sh.rtx.z` toward the sun (direction jittered inside the sun's disc by a per-pixel blue-noise / hash of `pixel` and the frame index), `TMax` 2000 m, instance mask `RTX_MASK_TERRAIN | RTX_MASK_TRAIN`; visibility = cascade × (hit ? 0 : 1). The sun direction: `g.lightDir.xyz` (already in every lit shader's Globals).
- [ ] **Step 3: Run** `golden_line.rtx.*` and the full `golden_line` set. Expected: RTX tests PASS; raster tests PASS with unchanged images (compare `-test -testOutput` of the default view before/after this task: byte-identical).
- [ ] **Step 4: Toggle.** `-rtxShadows 0` and a "Ray-traced shadows" checkbox in the settings panel (under the DLSS 5 controls) switch `sh.rtx.x` and the cascade pass back to all casters. Run `-rtx -rtxShadows 0 -test`: passes the raster checks.
- [ ] **Step 5: Review Focus checks.** Render `-rtx -test` and raster `-test` for `-shot seat`, `-shot tunnel`, `-time 0.8` (dusk) on dx12 and vk; lit fraction within 3 points of raster for seat/tunnel; the speckle script (isolated pixels darker than both 4-neighbours by > 24 levels on the lit ballast box) reports 0 at dusk. Fix the offsets if not.
- [ ] **Step 6: Floating origin.** `-rtx -test -trainz 1020` (the train crossing z 1024) on both APIs: PASS, and the shadow box check holds.
- [ ] **Step 7: Commit** "golden_line: -rtx, ray-traced sun shadows from the terrain and the train".

### Task 5: Docs, the visible check, the PR

**Files:**
- Modify: `README.md` (golden_line section: `-rtx`, `-rtxShadows`, the `release-rtx` preset, D3D12 Developer Mode note for later stages)

- [ ] **Step 1:** README paragraph.
- [ ] **Step 2: Full suites.** `ctest` in `build-release-rtx` (everything, `-j 4 --timeout 600`) and the golden_line set in `build-release-dlss-nr`. Expected: all pass.
- [ ] **Step 3: Ask the user before any visible window** (tests are headless; a visible look at `-rtx` on their desktop needs their OK).
- [ ] **Step 4:** Director run `-rtx -director -test -frames 600` (or the `-frames` arg the example uses) on both APIs with `-debug`: PASS (Review Focus 2).
- [ ] **Step 5: Commit** README; branch `golden-line-rtx-stage1`; PR when the user asks.
