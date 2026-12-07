# golden_line RTX showcase, stage 2: the RTX frame shape and DLSS Ray Reconstruction

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `golden_line -rtx` renders the scene without MSAA at DLSS-RR's render resolution with a jittered projection, writes the guides DLSS Ray Reconstruction needs, and lets DLSS-RR denoise, anti-alias and upscale it to the display; the steam, birds and motes are then drawn over its output at display resolution.

**Architecture:**
- The scene pass gains two guide targets in RTX mode: (albedo, metalness) and (normal, roughness). The stage 1 `_rtx` lit pixel shaders write them, and every other scene pipeline masks them off.
- A compute pass derives DLSS-RR's diffuse and specular albedo from those guides.
- The DLSS 5 depth and motion guide pass moves into a shared module, so RTX mode reuses it, the train's own motion included.
- After DLSS-RR, a display-size depth is upsampled from the render depth. The birds, steam and motes draw over the DLSS-RR output, and then the bloom, tone map and HUD run as today.

**Tech Stack:** tslang, Donut/NVRHI (`core/donut.ts`: `App.createDlss`, `createDlssRayReconstruction`, `getDlssOptimalRenderSize`, `DlssRayReconstruction.init`, `CommandList.evaluateDlssRayReconstruction`, `createRenderTargetUAVTexture`, `createFramebufferWithThreeTargets`, `GraphicsPipelineDesc.setTargetColorWriteMask`), HLSL via ShaderMake (`shaders/golden_line.cfg`), CTest.

**Spec:** `docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md` (stage 2 of 7). Stage 1 is merged (PR #385).

## Global Constraints

- **RTX GPUs only.** Without DLSS-RR, `-rtx` throws an exception naming what is missing: "-rtx: DLSS Ray Reconstruction isn't available (a DLSS build, an RTX GPU, nvngx_dlssd.dll beside the executable)". No silent fallback.
- **Raster path unchanged.** Without `-rtx`, every golden_line and golden_line_nri CTest passes and the raster `-test` stills stay byte-identical (default, seat, tunnel; dx12 and vk). `golden_line_nri` reads the plain shader `.bin` files raw: never turn them into permutation blobs, and keep `ShadowConstants`/`SH_FLOATS` unchanged.
- **Frame shape, from the spec.**
  - No MSAA in RTX mode.
  - The scene renders at DLSS-RR's render resolution with a jittered projection.
  - DLSS-RR outputs at display resolution.
  - The steam, birds and motes are drawn over that output at display resolution, depth-tested against the render depth.
  - Then bloom, tone mapping and the HUD, as today.
- **Both APIs:** D3D12 and Vulkan. Build and test in `build-release-rtx`.
  - Configure inside vcvars64.
  - Build `golden_line golden_line_nri copy_media donut_interop_shared`; the last copies the NGX DLLs.
- **`own` memory model** (CI `build-own`):
  - Never return a class's array field.
  - Never store an element of one array into another; flag in place and compact by destructuring swap plus pop.
  - Check `golden_line` in `build-release-own` before the PR.
- **Ray-tracing resources:** every new acceleration structure or texture freed while frames may be in flight follows stage 1's rule (`RELEASE_DELAY`), or is freed only on resize (`releaseTargets`, which Donut calls after a wait for idle).
- **tslang gaps** go to `I:\TypeScriptCompiler\TSLANG_ISSUES.md`. Edit CRLF files with Python (`newline=''`), not Git Bash `sed -i`.
- **`-rtx -dlss5` throws** "-rtx: DLSS 5 over the RTX frame comes in a later stage (stage 7)" until stage 7: the DLSS 5 guides are display-size and the RTX scene isn't.

## Review Focus

1. **The jitter's sign and the motion vectors' convention** (DLSS expects unjittered motion in render pixels, previous minus current, plus the jitter in render pixels). If either is wrong, the output swims, ghosts or blurs. Test (Task 2): `golden_line.rtx_sharp`, the output's edge energy at least 0.85 of an unjittered no-DLSS render of the same view at the same size.
2. **A new take (director cut, `-shot` change, the camera jumping):** DLSS-RR must reset its history, with no ghost of the previous shot. Test (Task 3): the director CTest requires as many DLSS-RR resets as cuts, as the log prints them.
3. **A resize or a quality change while running:** the targets and DLSS-RR are re-made with no crash and no validation error. Test (Task 3): `-rtxQualityAt 10 0` switches the quality at frame 10 of a `-test` run; a CTest runs it with `-debug`.
4. **The water's mirror** (its single-target framebuffer while the scene has three) must not trip Vulkan or D3D12 validation. Test (Task 1): `golden_line.rtx_lake` (`-preset lake`) with `-debug`.
5. **Steam, birds and motes over the upscaled image:** the plume must still pass behind the train and the trees where the render depth says so, and the steam's ground shadow must still land on the land. Test (Task 3): a crop compare of the opening take's plume over the engine against stage 1's `-rtx` render (the plume occluded by the same parts, within 2 px), plus `-test` lit checks.

---

### Task 1: The guide targets at full resolution, no MSAA, DLSS-RR as anti-aliasing

**Files:**
- Create: `examples/golden_line/golden_line_guides.ts`. `SceneGuides`: the depth plus motion pass moved out of `golden_line_dlss5.ts`, with the train's own motion.
- Create: `examples/golden_line/golden_line_rtxframe.ts`. `RtxFrame`: the guide targets, the albedo pass, the jitter, DLSS-RR.
- Create: `shaders/golden_line_rtxframe.hlsl` (`albedo_cs`: the guide split); `shaders/golden_line_guides.hlsli` (`GL_GUIDES` outputs).
- Modify:
  - `examples/golden_line/golden_line_dlss5.ts` (uses `SceneGuides`)
  - `shaders/golden_line_dlss5.hlsl` (the guide shader's jitter input)
  - `shaders/golden_line.cfg`
  - the 15 `_rtx` pixel shader entries in `golden_line.hlsl`, `_trees`, `_grass`, `_train`, `_structures` (the guide outputs under `GL_RTX`)
  - `golden_line.ts`, `golden_line_vegetation.ts`, `golden_line_grass.ts`, `golden_line_structures.ts`, `golden_line_train.ts`, `golden_line_water.ts`, `golden_line_birds.ts`, `golden_line_motes.ts`, `golden_line_steam.ts` (pipelines against a three-target framebuffer: the masks; separate mirror pipelines in RTX mode)
  - `CMakeLists.txt` (sources, tests)

**Interfaces:**
- Produces in `golden_line_guides.ts`:
  - `export class SceneGuides { constructor(app: App, shaderFile: string); init(multisampled: boolean): void; createTargets(sceneGlobals: BufferHandle, sceneDepth: TextureHandle, width: int, height: int): void; releaseTargets(): void; draw(frame: Frame, worldToClip: f32[], a: number, b: number, originZ: number, width: int, height: int, jitterX: number, jitterY: number, cut: boolean, train: TrainRenderer): boolean /* reset */; depth(): TextureHandle | null; motion(): TextureHandle | null; motionFramebuffer: FramebufferHandle | null }`
  - `worldToClip` is the *unjittered* current matrix.
  - The motion is unjittered: previous minus (pixel centre minus jitter), in pixels.
  - The view ray is reconstructed through (pixel centre minus jitter).
- Produces in `golden_line_rtxframe.ts`:
  - `export class RtxFrame { constructor(app: App); init(): void /* throws */; quality: int; renderWidth: int; renderHeight: int; evaluations: int; resets: int; createTargets(sceneGlobals: BufferHandle, width: int, height: int): void /* output size */; releaseTargets(): void; jitter(frame: int): number[] /* [x, y] render px, Halton(2,3) over 32 phases, in -0.5..0.5 */; guideTargets(): TextureHandle[] /* [albedoMetal, normalRoughness] */; output(): TextureHandle; evaluate(commandList: CommandList, color: TextureHandle, depth: TextureHandle, motion: TextureHandle, worldToView: f32[], viewToClip: f32[], jitterX: number, jitterY: number, reset: boolean): void }`
- Produces in HLSL, `golden_line_guides.hlsli`:
  - `#define GL_GUIDES_OUT , out float4 guideAlbedo : SV_Target1, out float4 guideNormal : SV_Target2` (empty without `GL_RTX`)
  - `void writeGuides(out float4 guideAlbedo, out float4 guideNormal, float3 albedo, float metal, float3 normal, float roughness)`
  - Albedo goes to RGBA8_UNORM with metalness in .a. The world normal goes to RGBA16_FLOAT, with roughness in .w.
  - The clear values: albedo (1, 1, 1, 0) and normal (0, 1, 0, 1), which the sky leaves.

- [ ] **Step 1: Register the failing tests.**
  - `add_tslang_example_test(golden_line SUFFIX rtx_lake ARGS -rtx -preset lake)`
  - `add_tslang_example_test(golden_line SUFFIX rtx_guides ARGS -rtx -rtxView 2)`
  - The `-test` check, with `-rtx`: fail with `"-rtx: DLSS-RR ran ${n} of ${TEST_FRAMES} frames"` unless `rtxFrame.evaluations == TEST_FRAMES`.
  - With `-rtxView 2` (the normal guide shown in place of the frame, mapped `n * 0.5 + 0.5`): fail unless at least 40% of the pixels differ from the cleared normal colour (128, 255, 128) by more than 8 in any channel.
  - Run `ctest -R golden_line.rtx`. Expected: FAIL (no DLSS-RR, unknown `-rtxView`).
- [ ] **Step 2: `SceneGuides`.** Move the guide pass and the train-motion hookup out of `Dlss5` unchanged in behaviour, with jitter 0. `Dlss5` keeps only the NGX objects and its evaluation, and draws its guides through a `SceneGuides` it owns. Run `golden_line.dlss5.*`: PASS.
- [ ] **Step 3: No MSAA in RTX mode.** `samples = 1` when `-rtx`. In RTX mode the mirror gets separate pipelines as the multisampled scene does: the trees' and structures' `createPipelines` take `separateMirror = multisampled || rtx`, and the train's `mirrorSeparate` likewise.
- [ ] **Step 4: Guide targets and masks.**
  - In RTX mode `hdrFramebuffer` is `createFramebufferWithThreeTargets(hdr, albedoMetal, normalRoughness, depth)`, cleared to the values above each frame.
  - The 15 `_rtx` entries add `GL_GUIDES_OUT` and call `writeGuides` with the material's own albedo, metalness (0 except the train's metal parts), shading normal and roughness. The executor reads each entry's material code.
  - Every other pipeline created against `hdrFramebuffer` (sky, water, glass, lens, halos, spill, contact, cab, saloon, crystal, clear, wire, glow, lining, birds, motes, steam) sets `setTargetColorWriteMask(1, ColorMask.None)` and `(2, ColorMask.None)`.
- [ ] **Step 5: `RtxFrame` at full resolution (DLAA, quality 5) with jitter.**
  - **Jitter:** each frame's jitter is added to the projection: `worldToClip` rows 0 and 1 gain row 3 × (2·jx/w, −2·jy/h). The unjittered matrix is kept for the guides and DLSS-RR.
  - **Guides:** after the water, `SceneGuides.draw` runs with the jitter, and `albedo_cs` writes `diffuseAlbedo = albedo·(1−metal)` and `specularAlbedo = EnvBRDFApprox(lerp(0.04, albedo, metal), roughness, N·V)` (Karis' mobile fit).
  - **Evaluation:** `evaluate` runs into `output()` with `reset` = cut or first frame or resize.
  - **Downstream:** the bloom and tone map read `output()` instead of `hdr`.
  - **`-rtxView 1|2`:** the tone map pass shows the albedo or normal guide instead.
  - **Errors:** `init()` throws as Global Constraints says. `-rtx -dlss5` throws the stage 7 message.
- [ ] **Step 6: Run.** `ctest -R golden_line --timeout 600` in `build-release-rtx`. Expected: all PASS, and `-debug` is clean on dx12 and vk (`rtx_lake` included). Also check that the raster stills are byte-identical, as stage 1 did (default, seat and tunnel against the base commit's shaders and code: build base in a worktree or compare against saved stills).
- [ ] **Step 7: Commit** "golden_line -rtx: no MSAA, guides, DLSS Ray Reconstruction over the scene".

### Task 2: Render resolution and the jitter checked

**Files:**
- Modify: `golden_line_rtxframe.ts`, `golden_line.ts` (targets at render size, output at display size), `CMakeLists.txt`

**Interfaces:**
- Consumes: `RtxFrame` (Task 1).
- Produces:
  - `GoldenLineArgs.rtxQuality: int`. `-rtxQuality <0..5>` uses NGX's values: 0 performance, 1 balanced, 2 quality, 3 ultra performance, 4 ultra quality, 5 DLAA. The default is 2.
  - `RtxFrame.setQuality(q: int)`: a quality change re-makes the targets on the next frame.

- [ ] **Step 1: Failing test.**
  - `golden_line.rtx_sharp` runs `-rtx -rtxSharpCheck`. It renders the opening take twice inside one run: DLSS-RR at DLAA, then an unjittered DLSS-RR-off render at the same size into `hdr`.
  - It requires the edge energy of the first (mean |Laplacian| of luminance over the frame minus the panel) to be at least 0.85 of the second's.
  - The test also asserts `renderWidth < 1280` at `-rtxQuality 2`.
  - Run: FAIL (render size is still the output size).
- [ ] **Step 2: Implement.**
  - The render size comes from `getDlssOptimalRenderSize(dlss, width, height, quality)`, unpacked as `size % 65536` and `(size - w) / 65536`.
  - The scene, depth, guides and mirror (half the render size) are at render size. `output()`, the bloom, the tone map and `ldr` are at display size.
  - `DlssRayReconstruction.init(renderW, renderH, width, height, quality, 0)` runs again on every size or quality change.
- [ ] **Step 3: Run** `golden_line.rtx*`. Expected: PASS on dx12 and vk; the stage 1 shadow-box check still holds on the output.
- [ ] **Step 4: Commit** "golden_line -rtx: DLSS-RR's render resolution (-rtxQuality)".

### Task 3: Steam, birds and motes at display resolution; cuts, resizes, UI

**Files:**
- Modify: `golden_line_rtxframe.ts` (`upsampleDepth`), `shaders/golden_line_rtxframe.hlsl` (`depth_ps`: nearest render depth written as `SV_Depth` at display size), `golden_line.ts`, `golden_line_steam.ts`, `golden_line_birds.ts`, `golden_line_motes.ts`, `CMakeLists.txt`, `README.md`

**Interfaces:**
- Consumes: Task 1 and Task 2.
- Produces:
  - `RtxFrame.displayFramebuffer(): FramebufferHandle` (`output()` plus a display-size D32 depth, cleared to 0, reversed).
  - `RtxFrame.upsampleDepth(frame: Frame, renderDepth: TextureHandle)`.
  - A log line `RTX: DLSS-RR ${evaluations} frames, ${resets} resets` at exit.

- [ ] **Step 1: Failing tests.**
  - The director CTests (`golden_line.rtx_director.*`) also require `PASS_REGULAR_EXPRESSION` for the resets line with resets ≥ 2. The director cuts at least twice in 3600 frames; the executor confirms the cut count in the log first.
  - `golden_line.rtx_quality_switch` runs `-rtx -debug -test -rtxQualityAt 10 0`.
  - Run: FAIL.
- [ ] **Step 2: Implement.**
  - In RTX mode the birds, the steam (its ground shadow and plume) and the motes move after the DLSS-RR evaluation and `upsampleDepth`, drawn into `displayFramebuffer()`. Their pipelines are made against it, single sampled.
  - The steam's `createPipelines(output(), displayDepth)`.
  - A cut, a shot change, a jump or a resize sets `reset`.
  - `-rtxQualityAt <frame> <q>` (test only) calls `setQuality` at that frame.
  - Settings panel: a "DLSS-RR" combo (Performance / Balanced / Quality / Ultra Performance / Ultra Quality / DLAA) under "Ray-traced shadows".
- [ ] **Step 3: Review Focus 5 check.**
  - Crop the plume over the engine in the opening take (stage 1 `-rtx` against now): the trees and the engine still cover the plume where they did, within 2 px at the edges.
  - The steam's ground shadow is present; the lit fraction is within 3 points of stage 1.
- [ ] **Step 4: Run** the full golden_line set in `build-release-rtx` and the golden_line set in `build-release-dlss-nr`; build `golden_line` in `build-release-own`. Expected: all PASS, own builds.
- [ ] **Step 5: README:** the `-rtx` section gains the frame shape, `-rtxQuality` and the DLSS-RR combo.
- [ ] **Step 6: Commit** "golden_line -rtx: the steam, birds and motes over DLSS-RR's output; cuts and quality changes".
