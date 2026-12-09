# golden_line -rtx on AMD: the same three ray-traced effects with NRD and FSR

Date: 2026-12-09. Status: design for approval.

## Intent

`golden_line -rtx` (docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md, PRs #385-#393, #396)
shows ray-traced sun shadows, reflections and lighting on the user's RTX 5080, built on three NVIDIA-only pieces:
cluster acceleration structures (RTX Mega Geometry: the terrain chunks and the per-frame grass), DLSS Ray
Reconstruction (the denoiser and upscaler), and DLSS 5 on top. The December design named a later tier for the
user's second machine, **asd-pc2 (AMD Radeon RX 7900 XTX, RDNA3, 24 GB)**. This is that tier.

The user wants the **same three effects** on the 7900 XTX at **60 fps average at 2560x1440 output**, the target
the RTX tier was held to.

## Goals

1. On the RX 7900 XTX, `golden_line -rtx` renders the ride with ray-traced sun shadows, reflections (water,
   train paint/brass/glass, structures) and lighting (sky visibility + one bounce), each toggled live as today
   (`-rtxShadows`, `-rtxReflections`, `-rtxLighting`, the settings panel).
2. 60 fps on average over the director's ride at 2560x1440 output on the 7900 XTX, no hitches from streaming or
   cuts. asd-pc2's monitor runs at 120/144 Hz, so V-sync (on, as every example) does not quantize a 60 fps
   target: the pass line is the average in `-profile`'s "Profile ride" line, not every frame under 16.7 ms.
3. Both APIs: D3D12 and Vulkan.
4. The same path runs on the RTX 5080 when forced, so nearly all development and every CTest happens here;
   asd-pc2 is needed only for the AMD-specific checks and the 60 fps measurement.

## Non-goals

- DLSS 5 / `-dlss5` on this path (NVIDIA-only; `-dlss5` with it is an error).
- RTX Mega Geometry on AMD (no cluster acceleration structures there).
- AMD FSR Ray Regeneration / Radiance Caching (RDNA4 and D3D12 only per FSR SDK 2.4; the 7900 XTX is RDNA3).
- Frame generation, Android, the NRI example (golden_line_nri).
- Matching the NVIDIA tier's image: a different denoiser and upscaler will look different; the goal is a clean,
  stable image of the same effects.

## Anti-goals (failure even if it works)

- Any change to the raster path's output, or to the NVIDIA `-rtx` path's (every existing golden_line and
  golden_line_nri `-test` check stays as it is).
- Silent fallbacks: asked for where it cannot run, the path throws and says why (no ray queries, no FSR, no NRD).
- Copying NRD or FSR SDK files into the repository: both are fetched at configure (NRD is under the NVIDIA RTX
  SDKs license, as RTXCR/RTXPT; the FSR SDK's prebuilt, signed upscaler DLLs ship beside the executable, not in
  git).
- A path that needs Windows Developer Mode or experimental D3D12 features on asd-pc2.
- Hitches: building the terrain's acceleration structures without clusters must stay time-sliced like
  everything else streamed (golden_line_stream.ts).

## Constraints

- The 7900 XTX traces rays far slower than the RTX 5080 (no hardware BVH traversal, no SER; roughly half or less
  of the 5080's ray throughput on scenes like this): rays must be traced at a render resolution below 1440p and
  upscaled, and every ray budget (count, reach, which surfaces cast) is a lever the 60 fps goal may pull.
- asd-pc2 is not reachable from this machine. The user runs the build there and reports back (`-profile` lines,
  `-test` results, screenshots).
- D3D12 today: `-rtx` calls `Donut_EnableD3D12RaytracingPreview` (golden_line.ts:2644) for the cluster API under
  the preview Agility SDK 1.722.1 (PR #381). This path must not, and must run under whatever Agility runtime the
  `release-rtx` build ships without Developer Mode (to be confirmed in stage 1; if the preview runtime refuses
  without Developer Mode, the AMD path needs a build on the retail Agility SDK, which is the builder's call).
- tslang gaps go to `I:\TypeScriptCompiler\TSLANG_ISSUES.md`, as always.

## Approaches considered (the user chose A)

- **A. NRD at render resolution, then FSR upscaling to 1440p (chosen).** The ray results are written as separate
  signals; NVIDIA's NRD denoises them (SIGMA for the sun shadow, ReBLUR or ReLAX for the lighting and the
  reflections); a composite pass rebuilds the lit colour; AMD's FSR upscales it to display size. Best chance at
  both a clean image and 60 fps. Cost: the GL_RTX shaders today sum every ray result into one HDR colour for
  DLSS-RR, so they must be reworked to output the signals NRD wants.
- **B. NRD plus Donut's TAA at native 1440p** (the December note's idea). Less new code, but traces every pixel at
  1440p; expected to miss 60 fps on the 7900 XTX by a wide margin. Rejected.
- **C. FSR alone, with a simple temporal accumulator of the ray results.** Fewest dependencies, but visibly noisy
  and smeary shadows and reflections next to the RTX tier. Rejected.

## Decisions

### Made by the user

- Same three effects; 60 fps average at 1440p on the RX 7900 XTX; approach A.
- asd-pc2's monitor is 120/144 Hz: the target is the ride's average (Goals 2).
- If the image-neutral tuning levers can't reach 60 fps, **accept a bit under 60** rather than a softer upscale
  mode, the older FSR 3.1 upscaler, or a thinned effect (Performance plan).
- Builds reach asd-pc2 as a **private zip** built here (Delivery).

### My calls (the user may overrule)

- **One switch, auto-selected.** `-rtx` on a non-NVIDIA GPU takes this path; on NVIDIA it stays the RTX tier
  unless `-rtxPortable` forces this path (development and CTests). Vendor from the adapter's vendor ID.
  `-rtxPortable` with `-dlss5` is an error. In this document "the portable path".
- **FSR SDK 2.4** (GPUOpen, October 2026), not the older FidelityFX SDK 1.1: it has D3D12 and Vulkan backends and
  runs the ML upscaler, FSR Upscaling 4.1.2, on RDNA3 (the 7900 XTX), falling back to FSR 3.1.6 where the ML
  model can't run (the RTX 5080 during development). Fetched at configure (pinned release), its upscaler DLLs
  copied beside the executable like the NGX DLLs. A small wrapper `core/fsr.{ts,cpp}` (create for a render and
  display size and quality, dispatch with colour, depth, motion, jitter, reset, exposure; query the render size
  per quality). `-rtxQuality` keeps its meaning (the upscaler's quality), mapped onto FSR's modes.
- **NRD fetched on its own** (pinned NRD release from NVIDIA-RTX/NRD), independent of the RTXCR/RTXPT checkouts
  the existing ports use, built static with its shaders compiled as those ports do. A generic wrapper
  `core/nrd.{ts,cpp}` exposing what this path needs: `SIGMA_SHADOW` and one diffuse+specular denoiser
  (`REBLUR_DIFFUSE_SPECULAR` first: hit-distance based and the cheaper of the two; ReLAX if ReBLUR can't be made
  stable on this content). Packing (normal/roughness, radiance + hit distance) through NRD's own
  `NRD.hlsli`, so encodings agree.
- **The signals.** Under a new permutation of the GL_RTX pixel shaders (`<base>_rtxp_ps` wrapper entries, as
  `<base>_rtx_ps` today; separate wrapper entries because ShaderMake can't mix define-less and defined
  permutations), each lit surface writes, at render size:
  - the frame's colour without the three effects' contributions (emissive, the raster parts that stay: fog, sky,
    the unshadowed-but-not-sun terms),
  - the sun's direct light unshadowed, plus the shadow ray's input for SIGMA (penumbra hit distance, 1 sample over
    the sun's disc as today),
  - the indirect diffuse radiance (`rtxAmbient`'s raster ambient x visibility + bounce) demodulated by the diffuse
    albedo, with the lighting ray's hit distance,
  - the reflection radiance (`rtxReflect`) demodulated by the specular albedo, with the reflection ray's hit
    distance,
  - NRD's guides: view-space Z, motion (the existing SceneGuides motion, train motion included), normal +
    roughness in NRD's encoding.
  A composite compute pass at render size rebuilds the lit colour: base + direct x denoised shadow + diffuse
  albedo x denoised diffuse + specular albedo x denoised specular. The builder may move terms between "base" and
  the denoised signals where a material needs it (water, glass), as long as each effect's on/off toggle still
  works and the raster fallbacks stay.
- **Frame order** (mirrors the RTX tier's around DLSS-RR): scene at render size with jitter -> NRD (SIGMA, ReBLUR)
  -> composite -> FSR to display size -> depth upsample -> steam, birds, motes at display size -> bloom, tone
  mapping, HUD. RtxFrame's existing render-size / jitter / guide machinery is reused; the upscaler and denoiser
  behind it differ.
- **Geometry without clusters.**
  - Terrain: one plain triangle BLAS per streamed chunk (as stage 1 had, commit 7ae94d0), built time-sliced on
    stream-in through the same deadline the streaming builders share, released with the existing 8-build hold.
  - Grass, wheat, reeds: **not in the TLAS on this path**; the grass casts no shadow, as on the raster path (which
    has no grass casters in its cascades either; grass is already outside the reflections). Rebuilding thousands of grass BLASes a frame is exactly the
    work clusters exist to avoid; the 7900 XTX can't afford it at 60 fps. The builder may revisit with a measured
    cheap alternative (e.g. a few static clump BLASes instanced per tile).
  - Trees: as now; opacity micromaps where the device reports `Feature.RayTracingOpacityMicromap` (DXR 1.2 or
    `VK_EXT_opacity_micromap`), else the leaves stay non-opaque and the rays' alpha test resolves them (slower,
    correct). The far band (#396) stays; its room is a budget lever.
  - Train, structures: unchanged (already plain BLASes).
- **Errors.** The portable path throws where ray queries, the FSR SDK DLLs or the NRD shaders are missing,
  naming which.
- **Profiling.** `-profile` gains NRD, composite and FSR spans (and the terrain BLAS builds), so the user's ride
  line from asd-pc2 says where the time goes.

## Performance plan

60 fps is not reachable by design alone; it is measured on asd-pc2 and tuned. The levers, in the order the
builder should try them after the first measurement, are the ones that leave the image essentially as it is:

1. The upscaler's quality (render size): Quality 1.5x (1707x960) by default, Balanced 1.7x at most. FSR 4.1.2 (ML)
   stays the upscaler on the 7900 XTX.
2. NRD's settings (ReBLUR's history, pre-pass, SIGMA's tile size) and half-resolution denoising where NRD offers it
   without a visible loss.
3. Ray budgets that don't show: the lighting rays' reach (120 m today) where the far contribution is lost in fog,
   reflection rays only below a roughness where they no longer read, the tree band's room and reach.

If these don't reach 60 fps, **the user's call is to accept a bit under 60**: stage 4 ends with the measured
average reported, not with Performance/Ultra Performance upscaling, FSR 3.1 in place of FSR 4.1.2, half-rate or
checkerboarded lighting, or skipping surfaces (leaves) from an effect. Those stay available as `-rtxQuality` /
switches for the user to try, never the default. What the user reports from asd-pc2 after each stage decides the
next lever.

## Delivery to asd-pc2 (the user's call: private zip)

Each stage that needs asd-pc2 ends with a zip built here and handed to the user privately; nothing goes to a
GitHub release and release.yml is unchanged, so the public-redistribution questions (compiled NRD under the NVIDIA
RTX SDKs license, AMD's signed upscaler DLLs) don't arise. My calls on its shape:

- A packaging script (`tools/package_golden_line_rtx_amd.ps1`) that, from a release build here, collects
  golden_line.exe, its runtime DLLs (Donut interop, Agility SDK `D3D12\` folder, dxcompiler if needed), the FSR
  upscaler DLLs, the compiled shaders and the media golden_line uses, plus a short README.txt with the commands to
  run (`-rtx -test` on both APIs, the `-profile` ride at 2560x1440). Output goes to the build directory, never into
  git.
- The zip runs from any folder on asd-pc2 with only the GPU driver and the Vulkan runtime installed (no VS, tslang
  or SDKs needed there); stage 1 confirms that on the first run.

## Testing

- Every CTest runs here on the RTX 5080 with `-rtxPortable`, headless, on both APIs: `golden_line.rtxp*` tests
  mirroring the RTX tier's checks that still apply (the frame is lit, the TLAS holds terrain/trees/train, each
  effect darkens or brightens its known region when on, the director ride streams with no BLAS reused early),
  plus: NRD and FSR evaluated every frame, the composite reproduces the undenoised colour when the denoisers are
  bypassed (a debug switch), FSR's history reset at the director's cuts.
- The NVIDIA tier's and the raster path's tests stay unchanged and must still pass.
- On asd-pc2 (by the user): `golden_line -rtx -test` on both APIs, the `-profile` ride at 2560x1440, and a few
  stills (`tools/capture_golden_line_rtx.ps1` gains the portable shots).

## Stages (each its own PR)

1. **Runs on AMD.** `-rtxPortable` and auto-selection; no cluster API, no D3D12 preview; terrain as time-sliced
   triangle BLASes; grass by the cascades; FSR SDK fetched and wrapped; the existing combined HDR colour upscaled
   by FSR with no denoiser (noisy, but it runs). The user runs it on asd-pc2: it starts on both APIs, and the
   first `-profile` ride gives the raw cost of the rays.
2. **Shadows denoised.** The signal split for the sun's direct light; NRD fetched and wrapped; SIGMA; composite.
3. **Lighting and reflections denoised.** The diffuse and specular signals, ReBLUR, the full composite.
4. **60 fps.** Tuning on asd-pc2's numbers (Performance plan), README section and screenshots, profile spans.

## Left to the builder

- The exact render-target layout of the signals and their formats (within NRD's input rules).
- ReBLUR vs ReLAX after trying ReBLUR.
- How the vendor is read on each API (adapter description / physical device properties).
- Whether the release-rtx build serves asd-pc2 or a separate preset is needed (Agility runtime, see Constraints);
  the zip is built from whichever it is.
- The FSR and NRD pinned versions (current releases at the time of stage 1 and 2).
