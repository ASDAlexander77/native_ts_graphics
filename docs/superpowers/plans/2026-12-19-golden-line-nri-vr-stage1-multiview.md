# golden_line_nri_vr stage 1: both eyes in one pass (-vrSim) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** golden_line_nri_vr renders the ride for two eyes in one multiview pass and, with `-vrSim` on desktop Vulkan, shows the eyes side by side, tested in CTest — the rendering half of the VR design, testable without a headset.

**Architecture:** NRI's layer-based multiview exposed through `core/nri/nri_interop.cpp` / `core/nri.ts`; a `GL_MULTIVIEW` permutation of the scene shaders reading a two-eye constant block by `SV_ViewID`; golden_line_nri_vr's scene targets become 2-layer arrays drawn with view mask `0b11`, the per-pixel passes after it run once per layer, and the tone map writes each eye into its half of the window.

**Tech Stack:** tslang TypeScript, NRI (Vulkan; D3D12 not required for `-vrSim`), HLSL via ShaderMake/DXC (SPIR-V `SV_ViewID` → `ViewIndex`), CMake/CTest.

**Spec:** docs/superpowers/specs/2026-12-19-golden-line-nri-vr-design.md (stages: this plan is stage "multiview scene"; it comes before OpenXR because the headset isn't connected yet — OpenXR bring-up is the next plan).

## Global Constraints

- golden_line and golden_line_nri must not change: every existing shader permutation byte-identical, their CTest tests pass unchanged.
- VR adds permutations only (`-D GL_MULTIVIEW=1` lines in `shaders/golden_line.cfg`).
- Multiview is `Multiview::LAYER_BASED`, view mask `0b11` (2 views); requires `features.layerBasedMultiview` and `viewMaxNum >= 2` — otherwise `-vrSim` exits through `unsupported()` (77, SKIPPED).
- `-vrSim` is Vulkan-only in this stage (`-vrSim` with `-dx12` → `unsupported`).
- Eye defaults for `-vrSim`: IPD 0.063 m (`-ipd <m>`), each eye a symmetric 90° vertical fov at the window half's aspect; scene per eye = half the window's width × its height (× render scale as now).
- Every example keeps building with `-mm` gc, rc and own (build `build-release-rtx` (gc) and `build-release-rtx-own` presets at the end).
- Shadows: one cascade set per frame fitted to both eyes (fit from `cullEye`, task 3). The lake mirror: one non-multiview pass from the centre eye. Culling/placement (trees, grass, structures): from `cullEye` (task 3).
- No HUD in `-vrSim` (forced off); the settings panel off.

## Review Focus

1. Eyes swapped (left eye's image in the right half, or the IPD sign reversed) — the -vrSim test pins it: with `-ipd 2` a lineside pole near the camera must appear further right in the left half than in the right half (task 4).
2. `-vrSim -ipd 0`: the two halves must be identical, and equal (within the existing 1/255 noise) to the mono render at the same per-eye size and fov — catches a pass that reads the wrong layer or the wrong eye's constants (task 3).
3. Objects visible to one eye only at the frustum edge popping (culled by the centre eye's fov) — `cullEye` covers both eyes; test: with `-ipd 2` in the seat, each half's outer 8 columns hold geometry (task 3, `vrsim_edges`).
4. Steam/motes drawn for one eye only, or with the other eye's projection (layer-indexed screen-space fields) — the `train` CTest view (steam visible) under `-vrSim -ipd 0` must match its mono render like 2. (task 4).
5. A device without layer-based multiview (some desktop GPUs via NRI's D3D12 path, the Android emulator) — `-vrSim` must exit 77 with a message naming the missing feature, never crash (task 1 test runs on the desktop GPU; the message path checked by forcing the feature check off with `-vrSimForceUnsupported`).

---

### Task 1: Multiview in NRI's interop, proven by a tiny example

**Files:**
- Modify: `core/nri/nri_interop.cpp` (pipeline desc, `Nri_CmdBeginRendering*`, device features, layered MSAA targets, layered attachment views)
- Modify: `core/nri/nri_interop.d.ts`, `core/nri.ts` (wrappers)
- Create: `examples/multiview_nri/multiview_nri.ts`, `shaders/multiview_nri.hlsl`, `shaders/multiview_nri.cfg`
- Modify: `CMakeLists.txt` (shader target, `add_tslang_nri_example(multiview_nri ...)`, `add_tslang_example_test(multiview_nri)`)

**Interfaces:**
- Produces (C, `nri_interop.cpp`):
  - `void Nri_PipelineDescSetViewMask(PipelineDesc* desc, int viewMask)` — sets `viewMask` and `multiview = LAYER_BASED` on the graphics pipeline desc.
  - `void Nri_CmdSetRenderingViewMask(nri::CommandBuffer* cb, int viewMask)` — the view mask every following `Nri_CmdBeginRendering*` call puts in its `AttachmentsDesc` (0 = none), until set again. One global is enough (recording is single-threaded).
  - `int Nri_SupportsLayerMultiview(nri::Device* device)` — 1 when `features.layerBasedMultiview && viewMaxNum >= 2`.
  - `nri::Texture* Nri_CreateLayeredRenderTargetTextureMS(nri::Device*, nri::Queue*, int width, int height, int layerNum, int format, int sampleNum)` and `nri::Texture* Nri_CreateLayeredDepthTextureMS(...)` (same plus depth format) — or extend the existing layered creators with `sampleNum` if their callers are few.
  - `nri::Descriptor* Nri_CreateColorAttachmentArrayView(nri::Texture*, int format, int layerNum)` / `Nri_CreateDepthAttachmentArrayView(...)` — `TEXTURE_2D_ARRAY` attachment views over layers [0, layerNum).
  - `nri::Descriptor* Nri_CreateTextureArrayView(nri::Texture*, int format, int layerNum)` (shader-resource array view) if none exists.
- Produces (TS, `core/nri.ts`): `NriPipelineDesc.setViewMask(mask: int)`, `NriCommandBuffer.setRenderingViewMask(mask: int)`, `NriDevice.supportsLayerMultiview(): boolean`, and the texture/view creators as methods next to their layered siblings (same naming pattern).

- [ ] **Step 1: Write the failing test** — `examples/multiview_nri/multiview_nri.ts` (`-test`): one pass, view mask `0b11`, into a 2-layer 64×64 RGBA8 target; `multiview_nri.hlsl`'s `main_vs` draws a full-screen triangle, `main_ps` outputs red for `SV_ViewID == 0`, green for 1; then two draws copy layer 0 into the window's left half and layer 1 into the right half. Checks (`TestCheck`): `rgb(16, 32) == 0x0000FF` and `rgb(width - 16, 32) == 0x00FF00` (0xBBGGRR); not supported → `unsupported(true, "layer-based multiview")`.
- [ ] **Step 2: Run it, expect a build failure** (`setViewMask` undefined): `cmake --build build-release-rtx --target multiview_nri`.
- [ ] **Step 3: Implement the interop functions and wrappers listed above.**
- [ ] **Step 4: Run** `ctest --test-dir build-release-rtx -R "^multiview_nri" --output-on-failure` — expected `multiview_nri.vk` PASSED; `multiview_nri.dx12` PASSED or SKIPPED (77), never failed. Also run `basic_triangle_nri` and `golden_line_nri` tests: unchanged PASS.
- [ ] **Step 5: Commit** `core/nri*`, `examples/multiview_nri`, `shaders/multiview_nri.*`, `CMakeLists.txt`: "NRI interop: layer-based multiview (multiview_nri)".

### Task 2: GL_MULTIVIEW shader permutations, existing ones byte-identical

**Files:**
- Modify: `shaders/golden_line_common.hlsli` and the scene shaders that read `g.` (golden_line.hlsl, _birds, _grass, _interior, _motes, _steam, _structures, _train(.hlsli), _trees, _water; _dlss5/_rtx* untouched)
- Modify: `shaders/golden_line.cfg` (added lines only)
- Create: `tools/shader_bytecheck.py` (or scratchpad if a similar one exists: reuse the NRI port's byte-check approach)

**Interfaces:**
- Produces (HLSL, under `#ifdef GL_MULTIVIEW`): `cbuffer c_Globals : register(b0) { Globals g_eyes[2]; }` — the full Globals twice (eye 0 = left, eye 1 = right; CPU writes 2 × `GLOBALS_SIZE`); `static uint s_glView;` and `#define g (g_eyes[s_glView])`; entry helpers `GL_VIEW_PARAM` (expands to `, uint glViewId : SV_ViewID` under GL_MULTIVIEW, nothing otherwise) and `GL_VIEW_BEGIN` (`s_glView = glViewId;` / nothing), placed at the start of each scene-pass VS and PS entry. Without GL_MULTIVIEW both expand to nothing and `c_Globals` is unchanged.
- Produces (.cfg): for each VS/PS entry drawn in the scene pass (terrain, sky, tree/leaf/bark/impostor, water, grass/grass_alpha/reed, structures entries, train + interior entries, birds, motes, steam draw entries) one extra line with `-D GL_MULTIVIEW=1`, `-m 6_1` minimum (SV_ViewID needs SM 6.1). Compute and shadow entries get none.

- [ ] **Step 1: Record the baseline** — copy `build-release-rtx/bin/shaders/golden_line*` (DXIL + SPIR-V) to the scratchpad before any edit.
- [ ] **Step 2: Write `tools/shader_bytecheck.py <baseline> <current>`** — exit 1 listing every baseline blob whose bytes differ or that is missing; new files are listed as "added", not failures.
- [ ] **Step 3: Edit the shaders and .cfg as above; rebuild `golden_line_shaders`.**
- [ ] **Step 4: Run the byte check** — expected: 0 changed, N added (the GL_MULTIVIEW permutations), exit 0. Then `ctest -R "^golden_line(_nri)?\." ` in build-release-rtx — all PASS as before (golden_line's `bridge` was nondeterministic before: compare with its baseline behaviour, not 0 diff).
- [ ] **Step 5: Commit** "golden_line shaders: GL_MULTIVIEW permutations (two-eye Globals by SV_ViewID)".

### Task 3: -vrSim: two eyes, 2-layer scene targets, multiview scene pass

**Files:**
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr.ts` and the modules whose draws join the scene pass (`_trees`, `_grass`, `_structures`, `_train`, `_water`, `_birds`) — pipelines created with the GL_MULTIVIEW permutation and `setViewMask(0b11)` when `vr` is on.
- Modify: `CMakeLists.txt` (tests)

**Interfaces:**
- Consumes: Task 1's NRI calls; Task 2's permutation name `GL_MULTIVIEW=1` and the two-eye Globals layout.
- Produces: `GoldenLineNriVrOptions` (the example's Args subclass) gains `vrSim: boolean` (`-vrSim`), `ipd: number` (`-ipd`, default 0.063), `vrSimForceUnsupported: boolean`; the app gains `eyeCount: int` (1 or 2), `eyeEye[2][3]`/`eyeConstants` (two Globals written per copy: `GLOBALS_SIZE * 2` per COPY_MAIN slot), `sceneLayers` (2 in VR), and `cullEye[3]` — the apex of one frustum containing both eyes' frusta: the centre eye moved back along forward by `(ipd / 2) / tan(horizontal half-fov)`, with the same fov and aspect; shadows, tree culling, grass placement and structures take `cullEye` and the per-eye fov/aspect in place of the camera eye (streaming and the floating origin keep the centre eye).
- Eye cameras: from the ride's camera (eye, target, up): right = normalize(forward × up); left eye = eye − right·ipd/2 (layer 0), right eye = eye + right·ipd/2 (layer 1); same orientation, symmetric projection.

- [ ] **Step 1: Write the failing tests** in `CMakeLists.txt`:
  - `add_tslang_example_test(golden_line_nri_vr SUFFIX vrsim ARGS -vrSim)` (vk only; skip dx12 via the helper's API option if it has one, else `-vrSim` on dx12 returns 77).
  - `add_tslang_example_test(golden_line_nri_vr SUFFIX vrsim_ipd0 ARGS -vrSim -ipd 0 -clock 0 -eye 200 30 1500 -target 260 -5 1800)` whose `-test` check, when `ipd == 0`, asserts left half == right half for every pixel (`TestCheck.rgb`, 0 differing pixels).
  - `add_tslang_example_test(golden_line_nri_vr SUFFIX vrsim_edges ARGS -vrSim -ipd 2 -clock 0 -shot seat)` asserting each half's outer 8 columns contain non-sky pixels (`countOtherThan(skyProbe, ...) > 0`).
- [ ] **Step 2: Run** `ctest -R vrsim` — expected FAIL (unknown option `-vrSim`).
- [ ] **Step 3: Implement**: option parsing and the support check (`unsupported(!device.supportsLayerMultiview() || vrSimForceUnsupported || dx12, "layer-based multiview")`); HUD/panel off in VR; scene size = (window width / 2) × height × render scale; hdr / hdrMS / depth (and anything else the scene pass attaches) created as 2-layer textures with array attachment views; the scene pass and the mirror-less draws inside it use `setRenderingViewMask(0b11)` then reset to 0; Globals for both eyes written each frame; shadows/culling/streaming from the centre eye with the widened apex (above); the mirror pass unchanged (mono, centre eye); the water's VR permutation samples the mirror with its eye's projection.
- [ ] **Step 4: Implement the mono comparison** for Review Focus 2: `-vrSim -ipd 0 -test -testOutput a.png` vs the non-VR `-test -testOutput b.png -windowSize <half width> <height>` at the same view: a scratchpad script reports max channel diff; expected ≤ 1/255 outside the existing nondeterministic areas (steam excluded until task 4: add `-noSteam` if the comparison needs it, or compare a view without steam: the lake view above).
- [ ] **Step 5: Run** `ctest -R "^golden_line_nri_vr"` — vrsim, vrsim_ipd0, vrsim_edges PASS on vk; the plain `golden_line_nri_vr` tests PASS (mono path unchanged).
- [ ] **Step 6: Commit** "golden_line_nri_vr: -vrSim, the scene for two eyes in one multiview pass".

### Task 4: Per-eye passes after the scene: steam, motes, resolve, bloom, tone map

**Files:**
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr.ts`, `_steam.ts`, `_motes.ts`, `_bloom.ts`
- Modify: `shaders/golden_line_steam.hlsl`, `golden_line_motes.hlsl`, `golden_line_resolve.hlsl`, `golden_line_bloom.hlsl`, `golden_line.hlsl` (tonemap) only as GL_MULTIVIEW permutations (or a `GL_LAYER` root constant/array index), byte check again
- Modify: `CMakeLists.txt` (tests)

**Interfaces:**
- Consumes: Task 3's 2-layer targets and two-eye Globals.
- Produces: steam and motes drawn in the multiview pass (their screen-space fields per eye: the steam's splat grid computed per eye — two layers of its field textures — since it is view-dependent); resolve/bloom run per layer (loop `layer in 0..eyeCount-1` over single-layer views: simplest, cost acceptable on desktop; the headset stage may fold them later); the tone map draws layer 0 into viewport (0, 0, w/2, h) and layer 1 into (w/2, 0, w/2, h).

- [ ] **Step 1: Write the failing tests**:
  - `add_tslang_example_test(golden_line_nri_vr SUFFIX vrsim_train ARGS -vrSim -ipd 0 -clock 0 -trainz 1120 -eye 24 1.5 1128 -target 12 0.5 1098)` — steam visible; halves identical.
  - `add_tslang_example_test(golden_line_nri_vr SUFFIX vrsim_stereo ARGS -vrSim -ipd 2 -clock 0 -trainz 1120 -eye 24 1.5 1128 -target 12 0.5 1098)` — the engine's front (a dark, high-contrast column) is found further right in the left half than in the right half: compute each half's leftmost column whose pixel at mid-height is darker than 0x303030 and assert `leftHalfX > rightHalfX` (eyes not swapped).
- [ ] **Step 2: Run** — expected FAIL (steam missing or identical-halves check failing in the right half).
- [ ] **Step 3: Implement** the per-eye passes above; byte check on the shaders (existing permutations unchanged).
- [ ] **Step 4: Run** `ctest -R "^golden_line_nri_vr|^golden_line_nri\.|^golden_line\."` in build-release-rtx — all PASS; then build `build-release-rtx-own` (own memory model) and run `ctest -R "^golden_line_nri_vr"` there — PASS; `python tools/android.py build --abi arm64 golden_line_nri_vr` — APK builds.
- [ ] **Step 5: Commit** "golden_line_nri_vr: steam, motes and post per eye; side-by-side -vrSim".

### Task 5: Docs and PR

**Files:**
- Create: `docs/golden_line_vr.md` (what `-vrSim`/`-ipd` do, the tests, what's next: OpenXR on the Quest 3); link from the README's examples list where golden_line_nri is listed.
- [ ] **Step 1: Write the doc; commit** "docs: golden_line_nri_vr".
- [ ] **Step 2: Push the branch; update PR #407's description** (stage 1 contents, tests run, not run on a headset).
