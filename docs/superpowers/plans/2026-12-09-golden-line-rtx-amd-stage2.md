# golden_line -rtx on AMD, stage 2: shadows denoised — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On golden_line `-rtx`'s portable path, the sun's ray-traced shadow is denoised by NRD's SIGMA before FSR
upscales the frame, so the shadows stop crawling, with every stage 1 check still passing.

**Architecture:**
- Each lit pixel shader gets a `<base>_rtxp_ps` entry. It runs the material twice:
  - pass 1 with the sun, unshadowed by rays (cascades only); it traces every ray and caches the results;
  - pass 2 with no sun, reusing pass 1's ray results.
- That gives `base` (pass 2) and `direct = pass1 - pass2`, the sun's direct light. It also gives the primary shadow
  ray's hit distance.
- At render size, three passes then run before FSR:
  - a prep pass packs NRD's inputs;
  - SIGMA denoises the shadow;
  - a composite writes `base + direct x shadow`.
- NRD is fetched on its own (v4.18.0) and wrapped generically in `core/nrd.{cpp,ts}`, ready for stage 3's ReBLUR.

**Tech Stack:**
- tslang TypeScript, examples compiled to native;
- Donut/NVRHI on D3D12 and Vulkan;
- HLSL through ShaderMake;
- NRD v4.18.0 (NVIDIA RTX SDKs license) and the FSR SDK 2.4.0 from stage 1.

**Spec:** `docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md` (stage 2, "Shadows denoised"; Decisions: "NRD fetched
on its own", "The signals", "Frame order", "Errors", "Profiling").

## Global Constraints

- "NRD fetched on its own (pinned NRD release from NVIDIA-RTX/NRD), independent of the RTXCR/RTXPT checkouts the
  existing ports use, built static with its shaders compiled as those ports do."
- Pin: `https://github.com/NVIDIA-RTX/NRD/archive/refs/tags/v4.18.0.zip` with its `URL_HASH SHA256` (computed on
  download, as stage 1 did for the FSR SDK). Nothing of NRD is committed: it is under the NVIDIA RTX SDKs license.
- `WITH_NRD_SDK` is OFF by default and ON in the `release-rtx` and `release-rtx-portable` presets only, the same as
  `WITH_FSR_SDK`, so compiled NRD never reaches a public release.
- "Packing ... through NRD's own `NRD.hlsli`, so encodings agree." The lit shaders don't include it. Only the new
  `shaders/golden_line_nrd.hlsl` does: it is compiled only when NRD is fetched, so golden_line_nri and other builds
  are untouched.
- "The portable path throws where ray queries, the FSR SDK DLLs or the NRD shaders are missing, naming which."
- "`-profile` gains NRD, composite and FSR spans."
- "The NVIDIA tier's and the raster path's tests stay unchanged and must still pass." The `<base>_rtx_ps` entries
  and DLSS-RR's path don't change.
- Frame order: "scene at render size with jitter -> NRD (SIGMA ...) -> composite -> FSR to display size -> depth
  upsample -> steam, birds, motes at display size -> bloom, tone mapping, HUD".
- Every CTest runs on the RTX 5080 with `-rtxPortable`, headless, on both APIs. CMake pass patterns use one
  cross-line wildcard each (stage 1 ruling: two make CMake's regex hang).
- CRLF files are edited with Python (`newline=''`, raw strings) or the Edit tool, never `sed -i`. The interop
  generator's LF churn on untouched files is reverted.
- Never stage `config_and_build.bat` or `external/Donut`.

## Review Focus

1. **Transparent surfaces over lit ones** (the coach's windows, the lamp lenses): the sun light of what's behind
   must fade with the glass's alpha, not be added on top. Expected: the coach's interior and the windows look as
   on stage 1 (`golden_line.rtxp_seat`, Task 2).
2. **Ray-traced shadows switched off** (`-rtxShadows 0` or the settings toggle): the split must still add the full
   direct light, never double it or drop it. Expected: the trees come back in the cascades and the frame is as
   bright as stage 1's (`golden_line.rtxp_off`, Task 2).
3. **A quality change or resize while running:** NRD's textures and history are remade at the new render size,
   never dispatched at the old one (`golden_line.rtxp_quality_switch` with SIGMA, Task 3).
4. **The director's cuts:** SIGMA's history restarts with FSR's (`golden_line.rtxp_director`, the NRD exit line,
   Task 3).
5. **NRD's shaders missing from the zip:** a clear error naming the folder, checked once from the unpacked zip
   (Task 4).

---

### Task 1: NRD fetched and wrapped (`core/nrd`)

**Files:**
- Modify: `CMakeLists.txt`:
  - a `WITH_NRD_SDK` block after the FSR SDK block: fetch, `add_subdirectory`, `donut_compile_shaders` of NRD's
    shaders into `bin/shaders/nrd`, link `NRD` into golden_line and donut_interop_shared;
  - `core/nrd.cpp` added to golden_line's sources and to JIT_MODULE_SOURCES;
  - a `FATAL_ERROR` when it's combined with `RTXCR_DIR` or `RTXPT_DIR` (both build their own `NRD` target).
- Modify: `CMakePresets.json`: `"WITH_NRD_SDK": "ON"` in `release-rtx` and `release-rtx-portable`.
- Create: `core/nrd.cpp`, `core/interop/nrd.d.ts` (CRLF), generated `core/nrd.ts`.
- Modify: `core/donut_interop.d.ts` (reference), `tools/generate_donut_wrappers.py` ("nrd" -> "Nrd", module
  ("nrd", "core/nrd.cpp")), `tools/check_interop_types.py` ("Nrd": "NrdHandle", ("Donut_CreateNrd", "device")).

**Interfaces:**
- Produces (C, `core/nrd.cpp`, `extern "C"`), all NVRHI handles as in `core/fsr.cpp`:
  - `Nrd* Donut_CreateNrd(void* device, int denoisers, int width, int height)`: `denoisers` bit 1 is
    SIGMA_SHADOW (identifier 1), bit 2 is REBLUR_DIFFUSE_SPECULAR (identifier 2, for stage 3). It returns null and
    logs the cause (the instance, a format, or a shader file and its folder) on failure.
  - `void Donut_DestroyNrd(Nrd*)`
  - `const char* Donut_GetNrdVersion(Nrd*)`, e.g. "4.18.0", from `nrd::GetLibraryDesc()`.
  - `int Donut_ResizeNrd(Nrd*, int width, int height)`: remakes the pools; the next denoise restarts the history.
  - `void Donut_SetNrdCommon(Nrd*, float* worldToView, float* viewToClip, double jitterX, double jitterY, int width, int height, int frameIndex, int reset, double denoisingRange)`
    takes Donut's row-vector matrices (16 floats, unjittered projection), keeps the previous frame's matrices and
    jitter itself, and sets motionVectorScale (1/width, 1/height, 0).
  - `void Donut_SetNrdSigma(Nrd*, double lightX, double lightY, double lightZ)`: the direction to the sun.
  - `void Donut_SetNrdResource(Nrd*, int resourceType, nvrhi::ITexture* texture)`: `resourceType` is a
    `nrd::ResourceType` value.
  - `int Donut_DenoiseNrd(Nrd*, nvrhi::ICommandList*, int denoisers)`: sets states, runs NRD's dispatches, then
    `clearState()`; returns 0 when an input is unset.
- Produces (TS, `core/nrd.ts`, generated): `class Nrd` with `create(device, denoisers, width, height)`, `destroy`,
  `getVersion`, `resize`, `setCommon`, `setSigma`, `setResource`, `denoise(commandList: CommandListHandle, denoisers)`.
- The NVRHI side (pool textures, pipelines from `shaders/nrd/<dxil|spirv>`, binding layouts with NRD's SPIR-V
  offsets, constants, samplers, the matrix conversion) follows our own `core/rtxcr.cpp` `RtxcrNrd` code. It's
  generalized to several denoisers in one instance and to `nrd::ResourceType` slots, and adapted to 4.18.0's API.
  `core/rtxcr.cpp` is not changed.

- [ ] **Step 1:** Write the test: `golden_line.rtxp_nrd.{dx12,vk}` (`add_tslang_example_test ... SUFFIX rtxp_nrd ARGS -rtxPortable`)
  with pass pattern `RTX: NRD 4\.18\.0 SIGMA [0-9]+x[0-9]+[^\r\n]*(.|[\r\n])*Test PASSED`.
- [ ] **Step 2:** Run it: `ct.sh -R "rtxp_nrd"`. Expected: FAIL, no such line.
- [ ] **Step 3:** Implement the CMake block, `core/nrd.cpp`, `nrd.d.ts`, and regenerate `core/nrd.ts`. In
  `RtxFrame` (`golden_line_rtxframe.ts`), on the portable path, `initNrd()` creates `Nrd(device, 1, renderW, renderH)`
  after the FSR context and logs `RTX: NRD <version> SIGMA <w>x<h>`. A null result throws
  `-rtx: NRD isn't available (shaders/nrd/<dxil|spirv> beside the executable; see the log's NRD line)`.
  `createTargets` resizes it, and `destroy()` destroys it.
- [ ] **Step 4:** Build (`build_rtx.bat`), run `ct.sh -R "rtxp_nrd|rtxp\."`. Expected: PASS on both APIs.
- [ ] **Step 5:** Commit: "golden_line -rtx portable: fetch NRD 4.18.0, core/nrd wrapper".

### Task 2: The sun's direct light split from the rest (`<base>_rtxp_ps`), composite bypassing the denoiser

**Files:**
- Modify: `shaders/golden_line_guides.hlsli`: `GL_RTXP_ENTRIES`, `GL_RTXP_ENTRIES_FACE`, `GL_RTXP_COLOR_ENTRY`,
  and the statics `gl_sunPass` (0 off, 1 sun, 2 no sun) and `gl_sunHitT`.
- Modify: `shaders/golden_line_shadow.hlsli`:
  - `sunShadowRays` under `gl_sunPass`: pass 1 returns the cascades alone, and where they are above 0 traces the
    ray once, recording `gl_sunHitT` (`CommittedRayT()`, or 65504 on a miss) and the visibility;
  - pass 2 returns 0 without tracing;
  - `rtxSunVisibility` gains a hit-distance out variant for this.
- Modify: `shaders/golden_line_rtxlight.hlsli` and `shaders/golden_line_rtxhit.hlsli`: `rtxAmbient`'s,
  `rtxLightShare`'s and `rtxReflect`'s ray results are cached in statics on pass 1 and reused on pass 2. Cache the
  ray-derived values, not results that depend on the caller's arguments.
- Modify: the six lit shader files: one `GL_RTXP_ENTRIES*` line beside each `GL_RTX_ENTRIES*`, and
  `GL_RTXP_COLOR_ENTRY` for glass and lens.
- Modify: `shaders/golden_line.cfg`: a `-E <base>_rtxp_ps -D GL_RTX=1 -m 6_9` line per `_rtx_ps` line, and
  `<base>_rtxp_color_ps` lines.
- Create: `shaders/golden_line_rtxp.hlsl` (in golden_line.cfg): `rtxp_composite_cs` writes `base + direct x shadow`.
  The shadow comes from the denoised texture (t3) or, in bypass mode, from the raw hit distance (t2:
  `hitT < 65504 ? 0 : 1`).
- Modify: `examples/golden_line/golden_line_rtxshader.ts`:
  - `litPixelShader(app, file, entry, rtx, rtxp)` picks `_rtxp_ps` when rtxp;
  - `maskGuides(desc, rtx, rtxp)` also masks targets 3 and 4 when rtxp;
  - `litColorShader` picks `_rtxp_color_ps`, and its pipeline blends target 3 as target 0 and masks target 4.
  - Update every caller.
- Modify: `examples/golden_line/golden_line_rtxframe.ts`:
  - on the portable path, `guideTargets()` returns 4 targets: albedo, normal, `RtxDirect` (RGBA16F), `RtxSunHitT`
    (R16F);
  - `clearGuides` clears direct to 0 and the hit distance to 65504;
  - a `composite` UAV (RGBA16F) is what FSR reads;
  - `evaluate` dispatches the composite before FSR;
  - a field `sigma = true`.
- Modify: `examples/golden_line/golden_line.ts`: Args `rtxSigma: int = 1` (`-rtxSigma 0`: the composite uses the
  rays' raw visibility; it needs the portable path, else it throws "-rtxSigma needs -rtx's portable path").
- Modify: `CMakeLists.txt` tests.

**Interfaces:**
- Consumes: Task 1's nothing (the bypass needs no NRD).
- Produces: `RtxFrame.guideTargets()` order `[albedoMetal, normalRoughness, direct, sunHitT]` on the portable path.
  `RtxFrame.compositeTexture()` is the composite UAV. HLSL `gl_sunPass`, `gl_sunHitT`.

- [ ] **Step 1:** Write the tests:
  - `golden_line.rtxp_split.{dx12,vk}` (`-rtxPortable -rtxSigma 0`): the split with raw visibility reproduces
    stage 1's frame, so the opening take's numbers match stage 1's to float rounding. Pass pattern
    `RTX shadow: [0-9.]+ of [0-9.]+ [(]0\.3906[0-9]*` for dx12 and `[(]0\.3914[0-9]*` for vk, as in stage 1's runs
    (0.39069629, 0.39145947), then `(.|[\r\n])*Test PASSED`.
  - `golden_line.rtxp_seat.{dx12,vk}` and `golden_line.rtxp_off.{dx12,vk}` mirror `rtx_seat` and `rtx_off`'s args
    and patterns with `-rtxPortable`.
- [ ] **Step 2:** Run them. Expected: `rtxp_split` FAILs (`-rtxSigma` unknown); `rtxp_seat` and `rtxp_off` PASS on
  stage 1's code. They pin behaviour the split must keep.
- [ ] **Step 3:** Implement the shaders, the entries, the targets, the composite and the switch.
- [ ] **Step 4:** Build, then run `ct.sh -R "rtxp"`. Expected: every rtxp test passes. `rtxp` and `rtxp_split` give
  the same `RTX shadow`, `tree shadow`, `crown`, `reflections` and `bounce` numbers as stage 1 (±1e-4); SIGMA isn't
  on yet, so the composite runs in bypass in both.
- [ ] **Step 5:** Check that the rays are still traced once. Compile `terrain_rtx_ps` and `terrain_rtxp_ps` with the
  build's dxc (`-T ps_6_9 -D GL_RTX=1`, golden_line.cfg's includes, `-Fc`) and count `AllocateRayQuery` in each
  listing. Expected: the same count. If they differ, pass 2 isn't constant-folded: rule on it and fix the caching
  before going on.
- [ ] **Step 6:** Commit: "golden_line -rtx portable: the sun's direct light split from the rest, composite before FSR".

### Task 3: SIGMA

**Files:**
- Create: `shaders/golden_line_nrd.hlsl` and `shaders/golden_line_nrd.cfg`, compiled in the `WITH_NRD_SDK` block
  with NRD's `Shaders` folder (its `NRD.hlsli` and the generated `NRDConfig.hlsli`) on the include path, into
  `bin/shaders/golden_line`. Its `nrd_prep_cs` writes, at render size:
  - normal and roughness, `NRD_FrontEnd_PackNormalAndRoughness` from the RGBA16F guide, into the format NRD's
    encoding 2 asks for (R10G10B10A2_UNORM);
  - view Z (R32F) from the reversed depth and the inverse projection;
  - the penumbra (R16F), `SIGMA_FrontEnd_PackPenumbra(hitT, tan(sun angular radius))`; the angular radius is the
    one `rtxSunVisibility` samples, `rsh.rtx.y`.
- Modify: `examples/golden_line/golden_line_rtxframe.ts`:
  - `evaluate` runs prep -> `Nrd.setCommon` (reset with FSR's) -> `setSigma(sun direction)` -> `setResource`
    (IN_MV = the scene's motion, IN_NORMAL_ROUGHNESS, IN_VIEWZ, IN_PENUMBRA, OUT_SHADOW_TRANSLUCENCY RG16F) ->
    `denoise` -> composite reading `SIGMA_BackEnd_UnpackShadow` (unpacked in the composite: `x*x`, NRD's own
    definition, documented) -> FSR;
  - it counts denoises and resets;
  - `nrdName()` returns "NRD 4.18.0".
- Modify: `examples/golden_line/golden_line.ts`:
  - the exit line `RTX: NRD <version> SIGMA N frames, R resets` after the FSR line, portable path only, and only
    when SIGMA ran;
  - `PROFILE_DENOISE` around prep + NRD + composite.
- Modify: `examples/golden_line/golden_line_profile.ts`: `PROFILE_DENOISE = 6`, `PROFILE_SPANS = 7`; the ride line
  appends ", denoise X ms" after ", upscale X ms".
- Modify: `CMakeLists.txt` tests.

**Interfaces:**
- Consumes: Task 1's `Nrd`, Task 2's `guideTargets()`, `compositeTexture()` and `rtxSigma`.
- The `nrd::ResourceType` values used are listed as named constants at the top of `golden_line_rtxframe.ts`, taken
  from NRD 4.18.0's `Include/NRDDescs.h`, with a comment naming the file.

- [ ] **Step 1:** Write the tests:
  - `golden_line.rtxp_sigma_noise.{dx12,vk}` (`-rtxPortable`) and `golden_line.rtxp_sigma_noise_off.{dx12,vk}`
    (`-rtxPortable -rtxSigma 0`).
  - A new check `checkRtxShadowNoise(app)` in golden_line.ts runs under `-rtx -test` on the portable path. It
    computes the mean absolute luminance difference between horizontally neighbouring pixels, divided by the mean
    luminance, over `RTX_SHADOW_BOX` (the train's shadow edge on the ballast). It logs
    `RTX shadow noise: <x> (at most <limit>)` and fails above the limit only when SIGMA ran.
  - Set the limit from measurements as stage 1 did for the bounce: run both, take the midpoint between the
    denoised and raw values, and comment both in the code.
  - The `rtxp_director` pattern adds `RTX: NRD [0-9.]+ SIGMA [0-9]+ frames, ([2-9]|[1-9][0-9]+) resets` in place of
    the FSR line.
  - The `rtxp_profile` pattern adds `, denoise [0-9.]+ ms`.
- [ ] **Step 2:** Run them. Expected: `rtxp_sigma_noise` FAILs (no noise line yet); `rtxp_director` and
  `rtxp_profile` FAIL on the new patterns.
- [ ] **Step 3:** Implement the prep shader, the SIGMA dispatch, the composite input, the profile span and the exit
  line. Measure and set the noise limit.
- [ ] **Step 4:** Build, then run `ct.sh -R "^golden_line\.rtxp"`. Expected: all pass. The `rtxp` checks (shadow at
  most 0.395, tree shadow, crown at least 62.8, reflections, bounce at least 0.137) still pass with SIGMA on. If a
  bound moves, measure, rule and record it in the ledger; don't loosen it silently. `rtxp_quality_switch` passes,
  with NRD resized.
- [ ] **Step 5:** Commit: "golden_line -rtx portable: NRD SIGMA denoises the sun's shadow".

### Task 4: The zip, README, full suite

**Files:**
- Modify: `tools/package_golden_line_rtx_amd.ps1`: adds `shaders/nrd`. `shaders/golden_line` already covers the
  NRD prep shader. README.txt is unchanged except for one line: "the shadows are denoised (NRD SIGMA)".
- Modify: `README.md` "Without NVIDIA" section:
  - SIGMA denoises the shadows;
  - `-rtxSigma 0`;
  - `WITH_NRD_SDK` (as `WITH_FSR_SDK`);
  - the new tests;
  - the profile's denoise span.
- Modify: `docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md` only if a ruling changed a decision.

- [ ] **Step 1:** Extend `.superpowers/sdd/<plan>/zipcheck2.ps1` (or a copy) so that:
  - `shaders/nrd` must be in the zip;
  - the run with `shaders/nrd` renamed must fail with `NRD isn't available`.
  Run it. Expected: FAIL (shaders/nrd missing from the zip).
- [ ] **Step 2:** Update the script and README. Build `release-rtx-portable`, with `WITH_NRD_SDK` ON from its
  preset; re-run `cmake --preset` there, since it's a cache change. Run the zip check. Expected: all ok, both APIs
  PASS from the bare folder.
- [ ] **Step 3:** Run the full `ctest -R "^golden_line"` in `build-release-rtx` and `ctest -R "^golden_line\.rtxp"` in
  `build-release-rtx-portable`. Expected: 100% on both.
- [ ] **Step 4:** Commit: "golden_line -rtx portable: NRD in the asd-pc2 zip, README". Send the zip
  (`build-release-rtx-portable/golden_line_rtx_amd.zip`, desktop only: over 30 MB).
