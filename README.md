# Native TypeScript Graphics: DirectX 12 and Vulkan samples in TypeScript

**Real-time 3D graphics, ray tracing, mesh shaders and GPU compute written in TypeScript and
compiled to native code.** 112 graphics samples for **D3D12 and Vulkan** (and Vulkan on
**Android**), built with [tslang](https://github.com/ASDAlexander77/TypeScriptCompiler), a native
TypeScript compiler (LLVM), on top of NVIDIA's [Donut](https://github.com/NVIDIA-RTX/Donut)
rendering framework and [NVRHI](https://github.com/NVIDIA-RTX/NVRHI).

The examples are ports of well-known samples from NVIDIA Donut-Samples, Khronos Vulkan-Samples,
Microsoft DirectX-Graphics-Samples, Xbox ATG Samples and NVIDIA DXR Tutorials: hardware ray tracing
(DXR, Vulkan ray tracing, ray queries, opacity micromaps, shader execution reordering), mesh and
task shaders, work graphs, variable rate shading, async compute, bindless resources, HDR,
order-independent transparency, tessellation, texture compression (BC, Basis Universal / KTX 2)
and more. No JavaScript engine, no WebGPU: the TypeScript is compiled ahead of time to an object
file and linked like C++.

## About tslang

This project was built using [**tslang**](https://github.com/ASDAlexander77/TypeScriptCompiler)
(github.com/ASDAlexander77/TypeScriptCompiler), a native compiler for TypeScript. Instead of
running TypeScript on a JavaScript engine, tslang compiles it through MLIR and LLVM to machine code,
so a program becomes an ordinary native executable (or object file) with no JavaScript runtime. It
adds what native graphics code needs on top of the language: typed numerics (`int`, `f32`, ...),
`Ref<T>` pointers, and declarations for calling C and C++ functions. It can also run a `.ts` file
directly under its JIT, without a separate build step.

Here every example, the shared wrappers in `core/` and the build's CMake language support rely on it:
the examples are TypeScript compiled by tslang and linked against the C++ Donut and NVRHI libraries.
The project also serves as a large real-world test of the compiler.

![Ray traced particles rendered by a TypeScript program with DirectX 12 ray queries](docs/screenshots/rt_particles.jpg)

TypeScript is a trademark of Microsoft; this project is not affiliated with or endorsed by
Microsoft.

## Contents

- [About tslang](#about-tslang)
- [Quick start](#quick-start)
- [Example gallery](#example-gallery)
  - [Donut-Samples ports](#donut-samples-ports)
  - [Vulkan-Samples ports](#vulkan-samples-ports)
  - [DirectX-Graphics-Samples ports](#directx-graphics-samples-ports)
  - [Xbox ATG Samples ports](#xbox-atg-samples-ports)
  - [NVIDIA DXR Tutorials port](#nvidia-dxr-tutorials-port)
  - [Original examples](#original-examples)
- [External assets](#external-assets)
- [Repository layout](#repository-layout)
- [How the TypeScript build works](#how-the-typescript-build-works)
- [Calling NVRHI directly](#calling-nvrhi-directly)
- [Memory model](#memory-model)
- [Android](#android)
- [Tests](#tests)
  - [Software rendering](#software-rendering)
  - [Media without the sample checkouts](#media-without-the-sample-checkouts)
  - [Smoke tests and screenshots](#smoke-tests-and-screenshots)
- [Releases](#releases)
- [Credits](#credits)

## Quick start

Requirements: Windows with Visual Studio 2022 (C++), CMake 3.26+ and Ninja (the `TSLANG`
language needs the Ninja generator), the Vulkan SDK
(`VULKAN_SDK`, for DXC), Python 3, and a D3D12 or Vulkan GPU (ray tracing and mesh shader examples
need hardware that supports them). tslang is found on the `PATH` or in `tools/tslang`; if it isn't
there, configure downloads the pinned release from GitHub. Build from a *x64 Native Tools* / Developer
PowerShell prompt so the MSVC linker is found:

```
git clone --recursive https://github.com/ASDAlexander77/native_ts_graphics.git
cd native_ts_graphics
cmake --preset default
cmake --build --preset default
```

`release` builds into `build-release`. The executables land in `build/bin`, next to their
shaders and media:

```
build/bin/basic_triangle.exe -dx12
build/bin/rt_particles.exe -vk
```

`-dx12`, `-vk` (and `-dx11` where an example supports it) pick the graphics API, `-debug` enables
the debug and validation layers.

### DLSS and DLSS 5 (`feature_demo`)

`dlss` / `release-dlss` add DLSS anti-aliasing to `feature_demo`. `dlss-nr` / `release-dlss-nr` do the same and
also add **DLSS 5**, NVIDIA's DLSS 3D-Guided Neural Rendering (DLSS-NR): a neural pass over the tone-mapped
image, guided by the depth and motion vectors, with RTX Remix's settings (model A/B/C, intensity, structure and
tone strength, auto mask, character intensity). It needs an RTX GPU, driver 616.92 or newer, and runs on Vulkan
or D3D12 (the SDK only has Vulkan helpers; the D3D12 path drives the same NGX feature directly).

```
cmake --preset release-dlss-nr
cmake --build --preset release-dlss-nr
build-release-dlss-nr/bin/feature_demo.exe -vk -dlss -dlss5
run_jit_dlss_nr.bat            # the same under the JIT
```

- `-dlss` starts in the DLSS AA mode, `-dlss5` starts with DLSS 5 on; otherwise tick "DLSS 5 (Neural Rendering)"
  in the settings window, under the anti-aliasing mode. It needs the TemporalAA or DLSS mode (it uses motion
  vectors), and the checkbox only shows once DLSS-NR initializes.
- The effect is subtle (about 6-8/255 on average in Sponza): toggle the checkbox with the camera still.
- `golden_line -dlss5` runs it over the Golden Line's tone-mapped image, before the HUD ("DLSS 5" in its window
  toggles it), from the scene's depth (its first sample under MSAA) and the camera's motion vectors, which a small
  pass derives from that depth and the previous frame's camera, with the train drawn over them from its vehicles'
  previous transforms. `-dlss5` throws where DLSS 5 can't run (no DLSS build, no RTX GPU, an old driver).
- The DLSS-NR SDK is fetched from RTX Remix's package remote at configure time (`DONUT_WITH_DLSS_NR`, ~370 MB;
  both DLSS options need `DONUT_WITH_DLSS=ON`, which the presets set). Its NVIDIA RTX SDKs license doesn't allow
  committing the headers or DLL.

### The Golden Line's RTX showcase (`golden_line -rtx`)

`golden_line -rtx` is an RTX showcase for the Golden Line: ray-traced shadows, reflections and lighting over RTX Mega
Geometry's cluster acceleration structures, denoised by DLSS Ray Reconstruction, with DLSS 5 on top (not part of the
original page; the design is in [docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md](docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md)).
The streamed terrain chunks, the train's solid parts, the trees and the grass near the camera are in a top-level
acceleration structure rebuilt every frame (examples/golden_line/golden_line_rtx.ts), and the lit shaders trace the
sun's shadows from them with inline ray queries (`GL_RTX` in shaders/golden_line_shadow.hlsli), one ray per pixel over
the sun's disc; the structures still cast into the shadow cascades. The terrain is RTX Mega Geometry's
(examples/golden_line/golden_line_rtxterrain.ts): each streamed chunk is cut on the CPU into clusters of at most 256
triangles and vertices, whose cluster acceleration structures and the chunk's cluster BLAS the GPU builds (core/clas.cpp,
the cluster operations clustered_geometry uses), at once for the chunks within 400 m of the camera and one more a frame
ahead. The trees (examples/golden_line/golden_line_rtxtrees.ts)
are written into the TLAS's instance buffer each frame by a compute pass, placed as the draws place them: within
190 m as their full mesh, their leaves cut out by opacity micromaps baked at start-up from the foliage's alpha by the
Opacity Micro-Map SDK's GPU baker (the micro-triangles they leave unknown alpha-tested by the rays), out to 960 m as
their solid far caster; past that, out to the raster's own 2900 m and thinned as its impostors are, the far casters
again for the reflection and lighting rays (their own instance mask: the shadows don't change). The grass, wheat, flowers and reeds within 52 m of the camera are RTX Mega Geometry's too
(examples/golden_line/golden_line_rtxgrass.ts): the clump meshes are cut once into cluster templates, and every frame
compute passes (`GRASS_RTX` in shaders/golden_line_grass.hlsl) bin the clumps the placement put in view into 8 m tiles
and write their vertices, swayed as the raster sways them and turned to the sun; the GPU instantiates their clusters
from the templates and builds a cluster BLAS per tile, and the rays cut the blades out by the atlas' alpha. The frame is DLSS Ray Reconstruction's
(examples/golden_line/golden_line_rtxframe.ts): no MSAA, the scene drawn at DLSS-RR's render size with a jittered
projection into the HDR target and two guides (albedo and metalness, normal and roughness, written by the lit
materials, shaders/golden_line_guides.hlsli), with the depth and motion guides DLSS 5 uses
(examples/golden_line/golden_line_guides.ts); DLSS-RR denoises, anti-aliases and upscales it to the window's size,
and the steam, the birds and the dust motes are drawn over its output against the scene's depth brought up to that
size, then the bloom, the tone mapping, DLSS 5 (`-dlss5`) and the HUD as before. It needs ray queries and DLSS-RR (an RTX GPU on D3D12
or Vulkan, `nvngx_dlssd.dll` beside the executable), opacity micromaps (a `WITH_OMM_SDK` build; D3D12 raytracing
tier 1.2 through the Agility SDK runtime, or Vulkan's `VK_EXT_opacity_micromap`) and cluster acceleration structures
(D3D12's raytracing preview, which `-rtx` enables before the device and which needs Windows' Developer Mode, or Vulkan's
`VK_NV_cluster_acceleration_structure`), and throws elsewhere, D3D11 included. The water and the train's paint, brass,
glass and lamps reflect by rays (GGX-sampled from their roughness, the paint's up to 0.6), which hit the terrain, the
train, the trees and the structures placed alone (the viaducts, the bridges, the towns' buildings, in the TLAS for the
reflections only) but not the grass, as the planar mirror never showed it; the mirror pass is skipped while they're on.
The ambient light comes from rays too: one cosine-distributed ray a pixel from the ground, the structures, the
train's paint and the trees (leaves and bark) keeps the raster's ambient where it reaches the sky and takes it away
where it hits something, whose own light (lit by the sun through its shadow ray) comes back as one bounce, and none
from a surface hit from behind. The grass (its crop depth already shades it), the coach interiors (the glass is solid to
the rays), the water, the glass and lamps, and the far trees' impostors keep the raster's ambient. On an RTX 5080 at 2560x1440 the grass' passes and cluster operations take 0.36 ms (D3D12) to 0.5 ms
(Vulkan) of GPU time a frame and the TLAS build 0.23-0.25 ms; tracing the shadow rays through the grass adds about
2.9 ms to the frame (5.9 ms with `-rtxGrassRadius 0`, 8.7 ms without, D3D12, the opening take). The reflections cost
less than the mirror pass they replace: the frame is 0.26 ms (D3D12) to 0.34 ms (Vulkan) shorter with them over the
river under the viaduct (`-preset bridge`), 0.08-0.12 ms in the opening take. The lighting rays add 0.78 ms (D3D12)
to 0.88 ms (Vulkan) to the frame in the opening take, 1.3-1.5 ms over the river.

Over 3600 frames of the director's ride (`-director -profile -hiddenWindow 3600 -windowSize 2560 1440`, which the
hidden window fits to a 2560x1421 client area on a 1440-high desktop; the first 120 frames left out), the GPU's frame
on the RTX 5080 averages, D3D12 / Vulkan, with its worst frame in brackets:

| | GPU frame, D3D12 | GPU frame, Vulkan |
|---|---|---|
| raster (4x MSAA) | 2.71 ms (4.82) | 2.88 ms (5.05) |
| raster, `-dlss5` | 5.99 ms (8.10) | 6.35 ms (8.98) |
| `-rtx`, DLSS-RR Ultra Performance (`-rtxQuality 3`) | 3.72 ms (5.81) | 3.89 ms (6.35) |
| `-rtx`, Performance (`-rtxQuality 0`) | 5.23 ms (7.64) | 5.35 ms (7.71) |
| `-rtx`, Balanced (`-rtxQuality 1`) | 6.06 ms (8.70) | 6.31 ms (9.62) |
| `-rtx`, Quality (the default) | 7.13 ms (13.54) | 7.28 ms (14.05) |
| `-rtx`, DLAA (`-rtxQuality 5`) | 13.84 ms (24.12) | 13.77 ms (23.92) |
| `-rtx -dlss5`, Quality | 11.21 ms (17.93) | 11.41 ms (17.99) |

so every quality keeps the ride's average within 60 fps, and DLSS 5 itself takes 3.2-3.3 ms at that size. The
wall clock is another matter: in either mode the ride has 33-51 frames over 33.3 ms, 75-120 ms ones every
~25 frames while the director builds the place it cuts to next and 290-650 ms ones at the cuts that build several
chunks at once. They are the CPU's chunk building (about 72 ms a chunk: the terrain 36 ms, its trees 22 ms, its
structures 11 ms; `-rtx` adds 4-5 ms, the terrain's cluster cut), not the acceleration structures, and are left for a
change of their own.

| | Raster | `-rtx` |
|---|---|---|
| The opening take | ![The opening take, rasterized](docs/screenshots/golden_line_raster_opening.jpg) | ![The opening take with -rtx](docs/screenshots/golden_line_rtx_opening.jpg) |
| The river under the viaduct (`-preset bridge`) | ![The river under the viaduct, rasterized](docs/screenshots/golden_line_raster_bridge.jpg) | ![The river under the viaduct with -rtx](docs/screenshots/golden_line_rtx_bridge.jpg) |

| | `-rtx` | `-rtx -dlss5` |
|---|---|---|
| The opening take | ![The opening take with -rtx](docs/screenshots/golden_line_rtx_opening.jpg) | ![The opening take with -rtx and DLSS 5](docs/screenshots/golden_line_rtx_dlss5.jpg) |

The pictures are D3D12 frames rendered at 2560x1440 and scaled to half, by `pwsh -File tools/capture_golden_line_rtx.ps1`.

```
cmake --preset release-rtx
cmake --build --preset release-rtx
build-release-rtx/bin/golden_line.exe -vk -rtx
```

- `release-rtx` (and the debug `default-rtx`) builds with DLSS, DLSS-NR and the D3D12 cluster API (the preview
  Agility SDK); `-rtx` on D3D12 needs Windows Developer Mode.
- `-rtxReflections 0` starts with the ray-traced reflections off (the planar mirror for the water, the raster's
  reflections for the train); "Ray-traced reflections" in the settings window toggles them. Either needs `-rtx`.
- `-rtxLighting 0` starts with the ray-traced ambient light off (the raster's); "Ray-traced lighting" in the settings
  window toggles it. It needs `-rtx`.
- `-rtxShadows 0` starts with the ray-traced shadows off (the cascades for every caster, the trees included, as
  without `-rtx`); "Ray-traced shadows" in the settings window toggles them.
- `-rtxQuality <0..5>` picks DLSS-RR's quality, NGX's order: 0 Performance, 1 Balanced, 2 Quality (the default),
  3 Ultra Performance, 5 DLAA (the scene at the window's size); DLSS-RR has no 4, Ultra Quality (it throws). The "DLSS-RR" list in the settings
  window changes it while running. `-rtxView 1`, `2` or `3` shows the albedo, the normal or the roughness guide instead of the frame; `-rtxView 4`
  shows the lighting rays' sky visibility (white where a pixel's ray reached the sky, black where it hit, grey where
  nothing traced).
- `-rtxGrassRadius <m>` (0 to 56; 52 by default) is how far from the camera the grass is in the TLAS; 0 leaves it out.
- `-rtxTreeBand <n>` (0 to 65536, the default) is how many instances the trees past 960 m may take in the TLAS (for
  the reflection and lighting rays); 0 leaves them out.
- `-profile` logs the GPU's milliseconds every 120 frames: the frame, and with `-rtx` the terrain's BLAS builds,
  the grass' passes, the TLAS build and the upscaler (DLSS-RR, or FSR on the portable path), and with `-dlss5` DLSS 5;
  at exit, a `Profile ride` line sums the ride up after its first 120 frames: the GPU's frame (average and worst), the
  wall clock's (average, worst, and how many took over 33.3 ms), DLSS 5's and the upscaler's. `-windowSize <width> <height>` sizes the window (1280x720 by default).
- `-rtx -dlss5` runs DLSS 5 over DLSS-RR's output at the window's size, its depth and motion guides from the scene's
  depth brought up to it (the train's own motion drawn into them as into DLSS-RR's), one NGX instance for both.
  `-dlss5` with `-rtxView` or `-rtxSharpCheck` is an error: they check the scene before DLSS 5.
- The `golden_line.rtx*` tests check that every chunk, the train and the trees in reach are in the TLAS, the chunks as
  cluster BLASes with none near the camera left unbuilt (and that
  too many trees for its room fail the test, `rtx_tree_overflow`), that the grass within the radius is there (and
  that too many clumps for its cluster room fail the test, `rtx_grass_overflow`), that the train's and a poplar's
  shadows fall on the ballast in the opening take, a near crown isn't darkened by its own leaves, and the wheat
  shades itself by rays without the blades turning solid, that the trees leave the cascades
  while the rays cast (and come back with `-rtxShadows 0`, `rtx_off`), that DLSS-RR ran every frame at a render size below the window's,
  that the lake's mirror and the guides draw cleanly (`rtx_lake`, `rtx_guides`), that the river under the viaduct
  writes its own guides (`rtx_water_guides`) and reflects its bank and the viaduct by rays without the mirror pass
  (`rtx_river`, `rtx_river_q3`), by the mirror with them off or turned off while running (`rtx_river_off`,
  `rtx_river_toggle`), that the train's windows and paint reflect the scene (the opening take), that the blue hour's
  frame with the reflections stays lit, with no frame-wide black from a bad sample (`rtx_blue`), that
  `-rtxReflections` without `-rtx` is an error (`rtx_reflections_raster`), that the lighting rays see the sky over open
  ballast and not beside the engine's wheels, and less of it in a crown and on the tender's lower side
  (`rtx_sky_visibility`), that turning them off while running stops them (`rtx_lighting_toggle`), that they darken the
  ballast in the train's shadow and bounce the sunlit ground's light onto the coach's shaded side (the opening take,
  `rtx`), that `-rtxLighting` without `-rtx` is an error (`rtx_lighting_raster`), that the coach's interior stays lit
  (`rtx_seat`), that DLSS-RR's output keeps the scene's
  edges (`rtx_sharp`, which catches a wrong jitter), that a quality change while running works
  (`rtx_quality_switch`), that a minute of the director's ride frees streamed-out chunks and resets DLSS-RR's
  history at the cuts (`rtx_director`), that DLSS 5 runs every frame over the RTX frame with the train's motion in
  both guide sets (`rtx_dlss5`), through a quality change (`rtx_dlss5_quality_switch`), and not under a guide view
  (`rtx_dlss5_view`), and that 2400 frames of the director's ride with DLSS 5 keeps the GPU's frame within the 60 fps budget
  at 1280x720 on the RTX 5080 and resets DLSS 5 at a cut (`rtx_profile`); `golden_line.rtx_dx11` checks the error on D3D11.

#### Without NVIDIA: the portable path (AMD)

On a GPU that isn't NVIDIA's (the target is an AMD Radeon RX 7900 XTX), `-rtx` takes a portable path
([design](docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md)): the same three effects from the same
TLAS and shaders, without NVIDIA's pieces. The terrain's chunks are plain triangle BLASes (each chunk's clusters its
geometries, built on the same per-frame budget), the grass isn't in the TLAS (it casts no shadow, as without `-rtx`),
the trees' leaves use opacity micromaps where the GPU has them and are alpha-tested by the rays where it hasn't, and
AMD FSR upscales the scene in DLSS-RR's place. The sun's shadow is denoised by NVIDIA's NRD SIGMA: the lit shaders
write the sun's direct light apart from the rest, with the shadow ray's hit distance, and a composite puts it back
times SIGMA's shadow before FSR. The lighting rays' light (the sky's and the bounce) and the reflection rays' light are
written apart the same way, with their rays' hit distances, and NRD ReBLUR denoises them (demodulated by the diffuse and
specular albedo) before the composite puts them back; the guides' motion carries the view depth's change (NRD's 2.5D
motion), so the train riding with the camera keeps its history. DLSS 5 isn't
available (`-dlss5` with it is an error). Built with the `release-rtx-portable` preset (the
retail Agility SDK, no DLSS), D3D12 needs no Developer Mode; `release-rtx` builds it too, beside the NVIDIA path, on
the preview Agility SDK.

| | The portable path (`-rtxPortable`, on the RTX 5080) |
|---|---|
| The opening take | ![The opening take on the portable path](docs/screenshots/golden_line_rtxp_opening.jpg) |
| The river under the viaduct (`-preset bridge`) | ![The river under the viaduct on the portable path](docs/screenshots/golden_line_rtxp_bridge.jpg) |

The FSR SDK (v2.4.0, `WITH_FSR_SDK`, on in the `release-rtx` and `release-rtx-portable` presets, off otherwise) is
fetched at configure time; its signed loader and
upscaler DLLs (`amd_fidelityfx_*.dll`, with its license) are copied beside the executables, never committed. The
loader offers the upscalers the GPU can run: FSR 4's ML upscaler on AMD's RDNA GPUs, FSR 3.1 anywhere (on an RTX GPU
it offers 3.1.6 and 2.3.4); the newest is used. NRD (v4.18.0, `WITH_NRD_SDK`, on in the same two presets) is fetched
the same way and linked statically; its shaders (`shaders/nrd`) are compiled beside the example's, never committed.

- `-rtxPortable` (implies `-rtx`) forces the portable path on an NVIDIA GPU, which is how it's developed and tested.
- `-rtxQuality` keeps its numbers, mapped onto FSR's modes: 0 Performance (2x), 1 Balanced (1.7x), 2 Quality (1.5x,
  the default), 3 Ultra Performance (3x), 5 Native AA; 4 is an error.
- `-rtxFsr <3|4>` asks for that FSR upscaler (the newest of it offered); it throws, naming the ones offered, where it
  isn't. Without it, where the newest can't be made, FSR 3 is used and the log says so.
- `-rtxNoOmm` (with the portable path) leaves the micromaps out even where the GPU has them.
- `-rtxSigma 0` (with the portable path) composites the rays' raw shadow instead of SIGMA's; `-rtxView 5` shows the
  shadow the composite used (white lit).
- `-rtxReblur 0` (with the portable path) puts back the rays' raw lighting and reflections instead of ReBLUR's;
  `-rtxView 6` shows the lighting and reflection rays' light the composite put back, `-rtxView 7` ReBLUR's history
  length (the shorter of the diffuse and specular, 30 frames white).
- `-profile` adds the composite's time, SIGMA's and ReBLUR's with it, as `denoise` beside `upscale`; the ride's line
  also gives the lit scene pass (`scene`: the world and the water at render size, the rays they trace included), NRD's
  own dispatches (`NRD`, inside `denoise`) and the terrain's BLAS updates (`terrain`).
- The Performance plan's levers, each a switch at the default the images were made with (the defaults for the RX
  7900 XTX wait for its own measurements). Their cost on the RTX 5080 (the portable path, D3D12, the director's ride at
  2560x1440; the default 9.0-9.2 ms a GPU frame, about 0.2 ms apart run to run):

  | Switch | What it trades | GPU frame |
  |---|---|---|
  | `-rtxQuality 1` | FSR Balanced (1.7x) in place of Quality (1.5x) | 7.9 ms |
  | `-rtxTreeBand <n>` | fewer far trees in the TLAS (16384 of 65536: the scene pass 6.9 -> 5.5 ms) | 7.9 ms |
  | `-rtxNrdPrepass 0` | ReBLUR without its pre-pass blur | 8.4 ms |
  | `-rtxLightReach <m>` | the lighting rays' reach (120 m; 60 here) | 8.9 ms |
  | `-rtxReflectRoughness <0..1>` | the roughest paint the reflection rays reflect from (0.6; 0.3 here) | 8.9 ms |
  | `-rtxReblurFrames <1..63>` | ReBLUR's history (30; 20 here): steadier or quicker, at no cost | 8.9-9.2 ms |

  `-rtxLightReach` and `-rtxReflectRoughness` work on either `-rtx` path; ReBLUR's two need ReBLUR. A value out of
  range throws, naming the range.
- `tools/package_golden_line_rtx_amd.ps1 -BuildDir build-release-rtx-portable` makes a zip that runs the example on
  another machine (only the GPU driver and the Vulkan runtime needed there: the Visual C++ runtime the FSR DLLs need
  goes in app-local), with a README.txt of the commands to run. It refuses a build with the preview Agility runtime.
- The `golden_line.rtxp*` tests run the portable path on the RTX 5080: the opening take's checks of the RTX path (the
  chunks as triangle BLASes the probe's rays hit, the trees in the TLAS, no grass, the shadows, the crowns, the train's
  reflections, the bounce), without micromaps (`rtxp_no_omm`), the river (`rtxp_river`), the lighting rays' sky
  visibility (`rtxp_sky_visibility`), FSR's quality change, sharpness and FSR 3 (`rtxp_quality_switch`, `rtxp_sharp`,
  `rtxp_fsr3`), the errors (`rtxp_dlss5`, `rtxp_fsr_unknown`), a minute of the director's ride freeing chunks and
  resetting FSR and SIGMA at the cuts (`rtxp_director`), the ride's profile line (`rtxp_profile`), NRD made
  (`rtxp_nrd`), the sun split from the rest (`rtxp_split`), SIGMA's shadow less speckled than the rays' raw one
  (`rtxp_sigma_noise`, `rtxp_sigma_noise_off`), the lighting and reflections taken out and shown apart
  (`rtxp_lighting_off`, `rtxp_reflections_off`, `rtxp_indirect_view`), ReBLUR's light less speckled than the raw
  light (`rtxp_reblur_noise`, `rtxp_reblur_noise_off`), the levers' ranges and effects (`rtxp_lever_range_*`,
  `rtxp_lever_nrd_*`, `rtxp_light_reach`, `rtxp_reflect_roughness`, `rtxp_reblur_frames`, `rtxp_nrd_prepass`,
  `rtxp_lever_director`) and its history kept on the moving train
  (`rtxp_reblur_history`).

### DLSS 5 off and on

`feature_demo` and, with `RTXCR_DIR` (see [External assets](#external-assets)), `rtxcr_pathtracer` and `rtxcr_raster` take `-dlss`
and `-dlss5` (so does `rtxpt`, with `RTXPT_DIR`), in a build with `DONUT_WITH_DLSS_NR`. DLSS 5 runs over the tone-mapped image of either renderer, from the
depth and motion vectors of its G-buffer, so the claire scene shows it on skin, glasses and hair, and Sponza Plus on stone and cloth. The pictures
are the same frame with DLSS on, DLSS 5 off (left) and on (right), Model A at its defaults, DirectX 12, cropped (the face, the
robot in Sponza, or the kitchen's stove):

| | DLSS 5 off | DLSS 5 on |
|---|---|---|
| `rtxcr_pathtracer`, 1 sample per pixel, NRD denoiser, DLSS instead of accumulating | ![rtxcr_pathtracer with DLSS 5 off](docs/screenshots/rtxcr_pathtracer_dlss5_off.jpg) | ![rtxcr_pathtracer with DLSS 5 on](docs/screenshots/rtxcr_pathtracer_dlss5_on.jpg) |
| `rtxcr_raster`, forward shading, DLSS as the anti-aliasing | ![rtxcr_raster with DLSS 5 off](docs/screenshots/rtxcr_raster_dlss5_off.jpg) | ![rtxcr_raster with DLSS 5 on](docs/screenshots/rtxcr_raster_dlss5_on.jpg) |
| `rtxpt`, kitchen, real-time mode (1 path per pixel, NRD ReBLUR), DLSS as the anti-aliasing | ![rtxpt with DLSS 5 off](docs/screenshots/rtxpt_dlss5_off.jpg) | ![rtxpt with DLSS 5 on](docs/screenshots/rtxpt_dlss5_on.jpg) |
| `feature_demo`, Sponza Plus, DLSS as the anti-aliasing | ![feature_demo with DLSS 5 off](docs/screenshots/feature_demo_dlss5_off.jpg) | ![feature_demo with DLSS 5 on](docs/screenshots/feature_demo_dlss5_on.jpg) |

```
build-release-dlss-nr/bin/feature_demo.exe -dx12 -dlss -dlss5
build-release-rtxcr/bin/rtxcr_pathtracer.exe -dx12 -denoiser 1 -dlss -dlss5 --scene E:/RTXCR/assets/claire.scene.json
build-release-rtxcr/bin/rtxcr_raster.exe -dx12 -dlss -dlss5 --scene E:/RTXCR/assets/claire.scene.json
build-release-rtxpt/bin/rtxpt.exe -dx12 -overrideToRealtimeMode -overrideAutoexposureOff -dlss -overrideDLSSMode 6 -dlss5 --scene E:/RTXPT/Assets/kitchen.scene.json
```

The path tracer's pictures use the NRD denoiser (`-denoiser 1`), which gives DLSS 5 a clean image to work from. Drop `-dlss5` (or untick "DLSS 5 (Neural Rendering)" in the window) for the left column. The images come from
`-test -testOutput <file>`, which renders without a window.

## Example gallery

Every example is a single TypeScript file in [`examples/`](examples) with its HLSL shaders in
[`shaders/`](shaders). Click a screenshot to open its source. Screenshots are taken with
`tools/capture_screenshots.ps1` on D3D12 (or Vulkan for Vulkan-only examples).

### Donut-Samples ports

Ported from [NVIDIA Donut-Samples](https://github.com/NVIDIA-RTX/Donut-Samples).

<table>
<tr><td valign="top" width="33%"><a href="examples/basic_triangle.ts"><img src="docs/screenshots/basic_triangle.jpg" alt="Basic Triangle (TypeScript, DirectX 12 / Vulkan). Hello world: one vertex-colored triangle drawn with D3D12 or Vulkan" width="270"></a><br><a href="examples/basic_triangle.ts"><b>Basic Triangle</b></a><br><sub>Hello world: one vertex-colored triangle drawn with D3D12 or Vulkan.</sub></td><td valign="top" width="33%"><a href="examples/vertex_buffer.ts"><img src="docs/screenshots/vertex_buffer.jpg" alt="Vertex Buffer (TypeScript, DirectX 12 / Vulkan). Textured cubes drawn from vertex and index buffers" width="270"></a><br><a href="examples/vertex_buffer.ts"><b>Vertex Buffer</b></a><br><sub>Textured cubes drawn from vertex and index buffers.</sub></td><td valign="top" width="33%"><a href="examples/deferred_shading.ts"><img src="docs/screenshots/deferred_shading.jpg" alt="Deferred Shading (TypeScript, DirectX 12 / Vulkan). Donut's G-buffer fill and deferred lighting passes" width="270"></a><br><a href="examples/deferred_shading.ts"><b>Deferred Shading</b></a><br><sub>Donut's G-buffer fill and deferred lighting passes.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/threaded_rendering.ts"><img src="docs/screenshots/threaded_rendering.jpg" alt="Threaded Rendering (TypeScript, DirectX 12 / Vulkan). Sponza rendered into the six faces of a cube map, each face recorded on its own worker thread" width="270"></a><br><a href="examples/threaded_rendering.ts"><b>Threaded Rendering</b></a><br><sub>Sponza rendered into the six faces of a cube map, each face recorded on its own worker thread.</sub></td><td valign="top" width="33%"><a href="examples/async_compute.ts"><img src="docs/screenshots/async_compute.jpg" alt="Async Compute (TypeScript, DirectX 12 / Vulkan). A compute-queue worker thread animates textures that the render thread shows" width="270"></a><br><a href="examples/async_compute.ts"><b>Async Compute</b></a><br><sub>A compute-queue worker thread animates textures that the render thread shows.</sub></td><td valign="top" width="33%"><a href="examples/meshlets.ts"><img src="docs/screenshots/meshlets.jpg" alt="Meshlets (TypeScript, DirectX 12 / Vulkan). Geometry drawn by mesh shaders from meshlets" width="270"></a><br><a href="examples/meshlets.ts"><b>Meshlets</b></a><br><sub>Geometry drawn by mesh shaders from meshlets.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/shader_specializations.ts"><img src="docs/screenshots/shader_specializations.jpg" alt="Shader Specializations (TypeScript, DirectX 12 / Vulkan). Vulkan specialization constants picking shader variants" width="270"></a><br><a href="examples/shader_specializations.ts"><b>Shader Specializations</b></a><br><sub>Vulkan specialization constants picking shader variants.</sub></td><td valign="top" width="33%"><a href="examples/rt_triangle.ts"><img src="docs/screenshots/rt_triangle.jpg" alt="Ray Traced Triangle (TypeScript, DirectX 12 / Vulkan). The minimal hardware ray tracing pipeline (DXR / Vulkan RT)" width="270"></a><br><a href="examples/rt_triangle.ts"><b>Ray Traced Triangle</b></a><br><sub>The minimal hardware ray tracing pipeline (DXR / Vulkan RT).</sub></td><td valign="top" width="33%"><a href="examples/rt_shadows.ts"><img src="docs/screenshots/rt_shadows.jpg" alt="Ray Traced Shadows (TypeScript, DirectX 12 / Vulkan). Ray traced sun shadows on Sponza" width="270"></a><br><a href="examples/rt_shadows.ts"><b>Ray Traced Shadows</b></a><br><sub>Ray traced sun shadows on Sponza.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/rt_reflections.ts"><img src="docs/screenshots/rt_reflections.jpg" alt="Ray Traced Reflections (TypeScript, DirectX 12 / Vulkan). Ray traced shadows and reflections on Sponza (D3D12)" width="270"></a><br><a href="examples/rt_reflections.ts"><b>Ray Traced Reflections</b></a><br><sub>Ray traced shadows and reflections on Sponza (D3D12).</sub></td><td valign="top" width="33%"><a href="examples/rt_bindless.ts"><img src="docs/screenshots/rt_bindless.jpg" alt="Bindless Ray Tracing (TypeScript, DirectX 12 / Vulkan). Bindless ray tracing of an animated scene, by pipeline or inline ray queries" width="270"></a><br><a href="examples/rt_bindless.ts"><b>Bindless Ray Tracing</b></a><br><sub>Bindless ray tracing of an animated scene, by pipeline or inline ray queries.</sub></td><td valign="top" width="33%"><a href="examples/rt_particles.ts"><img src="docs/screenshots/rt_particles.jpg" alt="Ray Traced Particles (TypeScript, DirectX 12 / Vulkan). Billboard and intersection particles traced with ray queries and multi-layer alpha blending" width="270"></a><br><a href="examples/rt_particles.ts"><b>Ray Traced Particles</b></a><br><sub>Billboard and intersection particles traced with ray queries and multi-layer alpha blending.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/bindless_rendering.ts"><img src="docs/screenshots/bindless_rendering.jpg" alt="Bindless Rendering (TypeScript, DirectX 12 / Vulkan). Sponza drawn with no vertex buffers bound: vertices and textures fetched bindlessly" width="270"></a><br><a href="examples/bindless_rendering.ts"><b>Bindless Rendering</b></a><br><sub>Sponza drawn with no vertex buffers bound: vertices and textures fetched bindlessly.</sub></td><td valign="top" width="33%"><a href="examples/variable_shading.ts"><img src="docs/screenshots/variable_shading.jpg" alt="Variable Rate Shading (TypeScript, DirectX 12 / Vulkan). Sponza with a compute-generated shading rate surface" width="270"></a><br><a href="examples/variable_shading.ts"><b>Variable Rate Shading</b></a><br><sub>Sponza with a compute-generated shading rate surface.</sub></td><td valign="top" width="33%"><a href="examples/work_graphs.ts"><img src="docs/screenshots/work_graphs.jpg" alt="Work Graphs (TypeScript, DirectX 12 / Vulkan). Deferred shading driven by a D3D12 work graph (shader model 6.8)" width="270"></a><br><a href="examples/work_graphs.ts"><b>Work Graphs</b></a><br><sub>Deferred shading driven by a D3D12 work graph (shader model 6.8).</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/feature_demo.ts"><img src="docs/screenshots/feature_demo.jpg" alt="Feature Demo (TypeScript, DirectX 12 / Vulkan). Donut's full renderer: deferred/forward, cascaded shadows, SSAO, TAA, bloom, tone mapping, light probes" width="270"></a><br><a href="examples/feature_demo.ts"><b>Feature Demo</b></a><br><sub>Donut's full renderer: deferred/forward, cascaded shadows, SSAO, TAA, bloom, tone mapping, light probes.</sub></td><td valign="top" width="33%"><a href="examples/headless.ts"><b>Headless</b></a><br><sub>Compute only, no window: runs a compute shader and checks its result (no screenshot).</sub></td></tr>
</table>

### Vulkan-Samples ports

Ported from [Khronos Vulkan-Samples](https://github.com/KhronosGroup/Vulkan-Samples) (Hologram from its
predecessor, [LunarG VulkanSamples](https://github.com/LunarG/VulkanSamples)).

<table>
<tr><td valign="top" width="33%"><a href="examples/compute_nbody.ts"><img src="docs/screenshots/compute_nbody.jpg" alt="Compute N-Body (TypeScript, DirectX 12 / Vulkan). An N-body gravity simulation in compute shaders, drawn as additive sprites" width="270"></a><br><a href="examples/compute_nbody.ts"><b>Compute N-Body</b></a><br><sub>An N-body gravity simulation in compute shaders, drawn as additive sprites.</sub></td><td valign="top" width="33%"><a href="examples/terrain_tessellation.ts"><img src="docs/screenshots/terrain_tessellation.jpg" alt="Terrain Tessellation (TypeScript, DirectX 12 / Vulkan). A heightmap terrain of patches tessellated by their size on screen" width="270"></a><br><a href="examples/terrain_tessellation.ts"><b>Terrain Tessellation</b></a><br><sub>A heightmap terrain of patches tessellated by their size on screen.</sub></td><td valign="top" width="33%"><a href="examples/instancing.ts"><img src="docs/screenshots/instancing.jpg" alt="Instancing (TypeScript, DirectX 12 / Vulkan). Thousands of rocks around a planet in one instanced draw" width="270"></a><br><a href="examples/instancing.ts"><b>Instancing</b></a><br><sub>Thousands of rocks around a planet in one instanced draw.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/hdr.ts"><img src="docs/screenshots/hdr.jpg" alt="HDR (TypeScript, DirectX 12 / Vulkan). A reflective object in an HDR environment with exposure and two-pass bloom" width="270"></a><br><a href="examples/hdr.ts"><b>HDR</b></a><br><sub>A reflective object in an HDR environment with exposure and two-pass bloom.</sub></td><td valign="top" width="33%"><a href="examples/ray_tracing_extended.ts"><img src="docs/screenshots/ray_tracing_extended.jpg" alt="Ray Tracing Extended (TypeScript, DirectX 12 / Vulkan). Sponza ray traced with shadows, AO, a refracting sheet and per-frame BLAS/TLAS updates" width="270"></a><br><a href="examples/ray_tracing_extended.ts"><b>Ray Tracing Extended</b></a><br><sub>Sponza ray traced with shadows, AO, a refracting sheet and per-frame BLAS/TLAS updates.</sub></td><td valign="top" width="33%"><a href="examples/ray_tracing_invocation_reorder.ts"><img src="docs/screenshots/ray_tracing_invocation_reorder.jpg" alt="Ray Tracing Invocation Reorder (TypeScript, DirectX 12 / Vulkan). Shader execution reordering of primary rays (SM 6.9 hit objects / SPV_NV_shader_invocation_reorder)" width="270"></a><br><a href="examples/ray_tracing_invocation_reorder.ts"><b>Ray Tracing Invocation Reorder</b></a><br><sub>Shader execution reordering of primary rays (SM 6.9 hit objects / SPV_NV_shader_invocation_reorder).</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/ray_tracing_position_fetch.ts"><img src="docs/screenshots/ray_tracing_position_fetch.jpg" alt="Ray Tracing Position Fetch (TypeScript, DirectX 12 / Vulkan). Closest-hit shaders reading vertex positions from the acceleration structure (Vulkan)" width="270"></a><br><a href="examples/ray_tracing_position_fetch.ts"><b>Ray Tracing Position Fetch</b></a><br><sub>Closest-hit shaders reading vertex positions from the acceleration structure (Vulkan).</sub></td><td valign="top" width="33%"><a href="examples/ray_tracing_reflection.ts"><img src="docs/screenshots/ray_tracing_reflection.jpg" alt="Ray Tracing Reflection (TypeScript, DirectX 12 / Vulkan). Cubes between two mirrors, reflection rays bounced up to 64 times" width="270"></a><br><a href="examples/ray_tracing_reflection.ts"><b>Ray Tracing Reflection</b></a><br><sub>Cubes between two mirrors, reflection rays bounced up to 64 times.</sub></td><td valign="top" width="33%"><a href="examples/ray_queries.ts"><img src="docs/screenshots/ray_queries.jpg" alt="Ray Queries (TypeScript, DirectX 12 / Vulkan). Rasterized Sponza shaded by inline ray queries: ambient occlusion and shadows" width="270"></a><br><a href="examples/ray_queries.ts"><b>Ray Queries</b></a><br><sub>Rasterized Sponza shaded by inline ray queries: ambient occlusion and shadows.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/multi_draw_indirect.ts"><img src="docs/screenshots/multi_draw_indirect.jpg" alt="Multi-Draw Indirect (TypeScript, DirectX 12 / Vulkan). 225 meshes in one indirect draw, culled on the CPU or in a compute shader" width="270"></a><br><a href="examples/multi_draw_indirect.ts"><b>Multi-Draw Indirect</b></a><br><sub>225 meshes in one indirect draw, culled on the CPU or in a compute shader.</sub></td><td valign="top" width="33%"><a href="examples/async_compute_bloom.ts"><img src="docs/screenshots/async_compute_bloom.jpg" alt="Async Compute Bloom (TypeScript, DirectX 12 / Vulkan). A 4K HDR forward pass with bloom computed on the async compute queue" width="270"></a><br><a href="examples/async_compute_bloom.ts"><b>Async Compute Bloom</b></a><br><sub>A 4K HDR forward pass with bloom computed on the async compute queue.</sub></td><td valign="top" width="33%"><a href="examples/oit_linked_lists.ts"><img src="docs/screenshots/oit_linked_lists.jpg" alt="OIT Linked Lists (TypeScript, DirectX 12 / Vulkan). Order-independent transparency with per-pixel fragment linked lists" width="270"></a><br><a href="examples/oit_linked_lists.ts"><b>OIT Linked Lists</b></a><br><sub>Order-independent transparency with per-pixel fragment linked lists.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/oit_depth_peeling.ts"><img src="docs/screenshots/oit_depth_peeling.jpg" alt="OIT Depth Peeling (TypeScript, DirectX 12 / Vulkan). Order-independent transparency by depth peeling, up to 8 layers" width="270"></a><br><a href="examples/oit_depth_peeling.ts"><b>OIT Depth Peeling</b></a><br><sub>Order-independent transparency by depth peeling, up to 8 layers.</sub></td><td valign="top" width="33%"><a href="examples/gshader_to_mshader.ts"><img src="docs/screenshots/gshader_to_mshader.jpg" alt="Geometry Shader to Mesh Shader (TypeScript, DirectX 12 / Vulkan). Normals drawn by a geometry shader or by an equivalent mesh shader" width="270"></a><br><a href="examples/gshader_to_mshader.ts"><b>Geometry Shader to Mesh Shader</b></a><br><sub>Normals drawn by a geometry shader or by an equivalent mesh shader.</sub></td><td valign="top" width="33%"><a href="examples/mesh_shading.ts"><img src="docs/screenshots/mesh_shading.jpg" alt="Mesh Shading (TypeScript, DirectX 12 / Vulkan). A single mesh shader workgroup outputs a triangle" width="270"></a><br><a href="examples/mesh_shading.ts"><b>Mesh Shading</b></a><br><sub>A single mesh shader workgroup outputs a triangle.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/mesh_shader_culling.ts"><img src="docs/screenshots/mesh_shader_culling.jpg" alt="Mesh Shader Culling (TypeScript, DirectX 12 / Vulkan). Task (amplification) shaders cull meshlets before mesh shading" width="270"></a><br><a href="examples/mesh_shader_culling.ts"><b>Mesh Shader Culling</b></a><br><sub>Task (amplification) shaders cull meshlets before mesh shading.</sub></td><td valign="top" width="33%"><a href="examples/sparse_image.ts"><img src="docs/screenshots/sparse_image.jpg" alt="Sparse Image (TypeScript, DirectX 12 / Vulkan). A huge texture whose pages are mapped and streamed in as the view needs them" width="270"></a><br><a href="examples/sparse_image.ts"><b>Sparse Image</b></a><br><sub>A huge texture whose pages are mapped and streamed in as the view needs them.</sub></td><td valign="top" width="33%"><a href="examples/conservative_rasterization.ts"><img src="docs/screenshots/conservative_rasterization.jpg" alt="Conservative Rasterization (TypeScript, DirectX 12 / Vulkan). A low-resolution triangle with and without conservative rasterization" width="270"></a><br><a href="examples/conservative_rasterization.ts"><b>Conservative Rasterization</b></a><br><sub>A low-resolution triangle with and without conservative rasterization.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/conditional_rendering.ts"><img src="docs/screenshots/conditional_rendering.jpg" alt="Conditional Rendering (TypeScript, DirectX 12 / Vulkan). glTF nodes drawn or skipped by GPU predication" width="270"></a><br><a href="examples/conditional_rendering.ts"><b>Conditional Rendering</b></a><br><sub>glTF nodes drawn or skipped by GPU predication.</sub></td><td valign="top" width="33%"><a href="examples/rasterization_order_attachment_access.ts"><img src="docs/screenshots/rasterization_order_attachment_access.jpg" alt="Rasterization Order Attachment Access (TypeScript, DirectX 12 / Vulkan). Programmable blending ordered by rasterizer ordered views / fragment shader interlock" width="270"></a><br><a href="examples/rasterization_order_attachment_access.ts"><b>Rasterization Order Attachment Access</b></a><br><sub>Programmable blending ordered by rasterizer ordered views / fragment shader interlock.</sub></td><td valign="top" width="33%"><a href="examples/fragment_shader_barycentric.ts"><img src="docs/screenshots/fragment_shader_barycentric.jpg" alt="Fragment Shader Barycentric (TypeScript, DirectX 12 / Vulkan). Pixel shaders reading barycentrics and per-vertex attributes" width="270"></a><br><a href="examples/fragment_shader_barycentric.ts"><b>Fragment Shader Barycentric</b></a><br><sub>Pixel shaders reading barycentrics and per-vertex attributes.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/16bit_arithmetic.ts"><img src="docs/screenshots/16bit_arithmetic.jpg" alt="16-bit Arithmetic (TypeScript, DirectX 12 / Vulkan). A compute shader rendering blobs in FP32 or native FP16" width="270"></a><br><a href="examples/16bit_arithmetic.ts"><b>16-bit Arithmetic</b></a><br><sub>A compute shader rendering blobs in FP32 or native FP16.</sub></td><td valign="top" width="33%"><a href="examples/compute_shader_derivatives.ts"><img src="docs/screenshots/compute_shader_derivatives.jpg" alt="Compute Shader Derivatives (TypeScript, DirectX 12 / Vulkan). Derivatives in compute shaders (SM 6.6) to find a pattern's edges" width="270"></a><br><a href="examples/compute_shader_derivatives.ts"><b>Compute Shader Derivatives</b></a><br><sub>Derivatives in compute shaders (SM 6.6) to find a pattern's edges.</sub></td><td valign="top" width="33%"><a href="examples/logic_op_dynamic_state.ts"><img src="docs/screenshots/logic_op_dynamic_state.jpg" alt="Logic Op Dynamic State (TypeScript, DirectX 12 / Vulkan). A cube combined with the background by a framebuffer logic operation" width="270"></a><br><a href="examples/logic_op_dynamic_state.ts"><b>Logic Op Dynamic State</b></a><br><sub>A cube combined with the background by a framebuffer logic operation.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/render_octomap.ts"><img src="docs/screenshots/render_octomap.jpg" alt="Render Octomap (TypeScript, DirectX 12 / Vulkan). A SLAM map as instanced voxels, a glTF mesh and Gaussian splats" width="270"></a><br><a href="examples/render_octomap.ts"><b>Render Octomap</b></a><br><sub>A SLAM map as instanced voxels, a glTF mesh and Gaussian splats.</sub></td><td valign="top" width="33%"><a href="examples/msaa.ts"><img src="docs/screenshots/msaa.jpg" alt="MSAA (TypeScript, DirectX 12 / Vulkan). Multisample anti-aliasing with color and depth resolves" width="270"></a><br><a href="examples/msaa.ts"><b>MSAA</b></a><br><sub>Multisample anti-aliasing with color and depth resolves.</sub></td><td valign="top" width="33%"><a href="examples/dynamic_blending.ts"><img src="docs/screenshots/dynamic_blending.jpg" alt="Dynamic Blending (TypeScript, DirectX 12 / Vulkan). Blend state, advanced blend operations and color write masks switched live" width="270"></a><br><a href="examples/dynamic_blending.ts"><b>Dynamic Blending</b></a><br><sub>Blend state, advanced blend operations and color write masks switched live.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/texture_mipmap_generation.ts"><img src="docs/screenshots/texture_mipmap_generation.jpg" alt="Texture Mipmap Generation (TypeScript, DirectX 12 / Vulkan). A mip chain generated on the GPU, compared with no mips and anisotropic filtering" width="270"></a><br><a href="examples/texture_mipmap_generation.ts"><b>Texture Mipmap Generation</b></a><br><sub>A mip chain generated on the GPU, compared with no mips and anisotropic filtering.</sub></td><td valign="top" width="33%"><a href="examples/fragment_shading_rate.ts"><img src="docs/screenshots/fragment_shading_rate.jpg" alt="Fragment Shading Rate (TypeScript, DirectX 12 / Vulkan). Variable rate shading from a CPU-made shading rate image" width="270"></a><br><a href="examples/fragment_shading_rate.ts"><b>Fragment Shading Rate</b></a><br><sub>Variable rate shading from a CPU-made shading rate image.</sub></td><td valign="top" width="33%"><a href="examples/fragment_shading_rate_dynamic.ts"><img src="docs/screenshots/fragment_shading_rate_dynamic.jpg" alt="Dynamic Fragment Shading Rate (TypeScript, DirectX 12 / Vulkan). A shading rate image computed each frame from the scene's frequency content" width="270"></a><br><a href="examples/fragment_shading_rate_dynamic.ts"><b>Dynamic Fragment Shading Rate</b></a><br><sub>A shading rate image computed each frame from the scene's frequency content.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/texture_compression_comparison.ts"><img src="docs/screenshots/texture_compression_comparison.jpg" alt="Texture Compression Comparison (TypeScript, DirectX 12 / Vulkan). Sponza with Basis Universal KTX 2 textures transcoded at load into BC7, BC3 or RGBA8" width="270"></a><br><a href="examples/texture_compression_comparison.ts"><b>Texture Compression Comparison</b></a><br><sub>Sponza with Basis Universal KTX 2 textures transcoded at load into BC7, BC3 or RGBA8.</sub></td><td valign="top" width="33%"><a href="examples/texture_compression_basisu.ts"><img src="docs/screenshots/texture_compression_basisu.jpg" alt="Basis Universal Textures (TypeScript, DirectX 12 / Vulkan). UASTC and ETC1S KTX 2 images transcoded on the CPU, timed" width="270"></a><br><a href="examples/texture_compression_basisu.ts"><b>Basis Universal Textures</b></a><br><sub>UASTC and ETC1S KTX 2 images transcoded on the CPU, timed.</sub></td><td valign="top" width="33%"><a href="examples/shader_quad_control.ts"><img src="docs/screenshots/shader_quad_control.jpg" alt="Shader Quad Control (TypeScript, DirectX 12 / Vulkan). Pixel shaders running in full quads with quad operations" width="270"></a><br><a href="examples/shader_quad_control.ts"><b>Shader Quad Control</b></a><br><sub>Pixel shaders running in full quads with quad operations.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/dynamic_line_rasterization.ts"><img src="docs/screenshots/dynamic_line_rasterization.jpg" alt="Dynamic Line Rasterization (TypeScript, DirectX 12 / Vulkan). Rectangular, Bresenham and smooth lines with width and stipple" width="270"></a><br><a href="examples/dynamic_line_rasterization.ts"><b>Dynamic Line Rasterization</b></a><br><sub>Rectangular, Bresenham and smooth lines with width and stipple.</sub></td><td valign="top" width="33%"><a href="examples/extended_dynamic_state2.ts"><img src="docs/screenshots/extended_dynamic_state2.jpg" alt="Extended Dynamic State 2 (TypeScript, DirectX 12 / Vulkan). Depth bias, rasterizer discard and primitive restart switched live" width="270"></a><br><a href="examples/extended_dynamic_state2.ts"><b>Extended Dynamic State 2</b></a><br><sub>Depth bias, rasterizer discard and primitive restart switched live.</sub></td><td valign="top" width="33%"><a href="examples/memory_budget.ts"><img src="docs/screenshots/memory_budget.jpg" alt="Memory Budget (TypeScript, DirectX 12 / Vulkan). Instanced rocks with the memory heaps' usage and budget" width="270"></a><br><a href="examples/memory_budget.ts"><b>Memory Budget</b></a><br><sub>Instanced rocks with the memory heaps' usage and budget.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/mobile_nerf.ts"><img src="docs/screenshots/mobile_nerf.jpg" alt="Mobile NeRF (TypeScript, DirectX 12 / Vulkan). Neural radiance fields baked into meshes, decoded by a small MLP in the pixel shader" width="270"></a><br><a href="examples/mobile_nerf.ts"><b>Mobile NeRF</b></a><br><sub>Neural radiance fields baked into meshes, decoded by a small MLP in the pixel shader.</sub></td><td valign="top" width="33%"><a href="examples/mobile_nerf_rayquery.ts"><img src="docs/screenshots/mobile_nerf_rayquery.jpg" alt="Mobile NeRF Ray Query (TypeScript, DirectX 12 / Vulkan). MobileNeRF models found by inline ray queries instead of rasterization" width="270"></a><br><a href="examples/mobile_nerf_rayquery.ts"><b>Mobile NeRF Ray Query</b></a><br><sub>MobileNeRF models found by inline ray queries instead of rasterization.</sub></td><td valign="top" width="33%"><a href="examples/dynamic_primitive_clipping.ts"><img src="docs/screenshots/dynamic_primitive_clipping.jpg" alt="Dynamic Primitive Clipping (TypeScript, DirectX 12 / Vulkan). User clip distances (SV_ClipDistance) and depth clipping" width="270"></a><br><a href="examples/dynamic_primitive_clipping.ts"><b>Dynamic Primitive Clipping</b></a><br><sub>User clip distances (SV_ClipDistance) and depth clipping.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/timestamp_queries.ts"><img src="docs/screenshots/timestamp_queries.jpg" alt="Timestamp Queries (TypeScript, DirectX 12 / Vulkan). GPU time of each render pass measured with timer queries" width="270"></a><br><a href="examples/timestamp_queries.ts"><b>Timestamp Queries</b></a><br><sub>GPU time of each render pass measured with timer queries.</sub></td><td valign="top" width="33%"><a href="examples/patch_control_points.ts"><img src="docs/screenshots/patch_control_points.jpg" alt="Patch Control Points (TypeScript, DirectX 12 / Vulkan). Tessellated wireframe terrain with dynamic patch control points" width="270"></a><br><a href="examples/patch_control_points.ts"><b>Patch Control Points</b></a><br><sub>Tessellated wireframe terrain with dynamic patch control points.</sub></td><td valign="top" width="33%"><a href="examples/descriptor_indexing.ts"><img src="docs/screenshots/descriptor_indexing.jpg" alt="Descriptor Indexing (TypeScript, DirectX 12 / Vulkan). Bindless texture arrays: non-uniform indexing and update-after-bind" width="270"></a><br><a href="examples/descriptor_indexing.ts"><b>Descriptor Indexing</b></a><br><sub>Bindless texture arrays: non-uniform indexing and update-after-bind.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/timeline_semaphore.ts"><img src="docs/screenshots/timeline_semaphore.jpg" alt="Timeline Semaphore (TypeScript, DirectX 12 / Vulkan). Conway's Game of Life on the compute queue, drawn by the graphics queue" width="270"></a><br><a href="examples/timeline_semaphore.ts"><b>Timeline Semaphore</b></a><br><sub>Conway's Game of Life on the compute queue, drawn by the graphics queue.</sub></td><td valign="top" width="33%"><a href="examples/color_write_enable.ts"><img src="docs/screenshots/color_write_enable.jpg" alt="Color Write Enable (TypeScript, DirectX 12 / Vulkan). Per-target color write enables combined into one image" width="270"></a><br><a href="examples/color_write_enable.ts"><b>Color Write Enable</b></a><br><sub>Per-target color write enables combined into one image.</sub></td><td valign="top" width="33%"><a href="examples/dynamic_multisample_rasterization.ts"><img src="docs/screenshots/dynamic_multisample_rasterization.jpg" alt="Dynamic Multisample Rasterization (TypeScript, DirectX 12 / Vulkan). The Space Module scene drawn with a sample count picked at run time" width="270"></a><br><a href="examples/dynamic_multisample_rasterization.ts"><b>Dynamic Multisample Rasterization</b></a><br><sub>The Space Module scene drawn with a sample count picked at run time.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/vertex_dynamic_state.ts"><img src="docs/screenshots/vertex_dynamic_state.jpg" alt="Vertex Dynamic State (TypeScript, DirectX 12 / Vulkan). Two vertex layouts drawn with dynamic vertex input" width="270"></a><br><a href="examples/vertex_dynamic_state.ts"><b>Vertex Dynamic State</b></a><br><sub>Two vertex layouts drawn with dynamic vertex input.</sub></td><td valign="top" width="33%"><a href="examples/dynamic_rendering.ts"><img src="docs/screenshots/dynamic_rendering.jpg" alt="Dynamic Rendering (TypeScript, DirectX 12 / Vulkan). A reflective geosphere in a skybox, rendered without render pass objects" width="270"></a><br><a href="examples/dynamic_rendering.ts"><b>Dynamic Rendering</b></a><br><sub>A reflective geosphere in a skybox, rendered without render pass objects.</sub></td><td valign="top" width="33%"><a href="examples/graphics_pipeline_library.ts"><img src="docs/screenshots/graphics_pipeline_library.jpg" alt="Graphics Pipeline Library (TypeScript, DirectX 12 / Vulkan). Teapots, each with its own pipeline and a random lighting model; &quot;Add pipeline&quot; adds more" width="270"></a><br><a href="examples/graphics_pipeline_library.ts"><b>Graphics Pipeline Library</b></a><br><sub>Teapots, each with its own pipeline and a random lighting model; "Add pipeline" adds more.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/dynamic_uniform_buffers.ts"><img src="docs/screenshots/dynamic_uniform_buffers.jpg" alt="Dynamic Uniform Buffers (TypeScript, DirectX 12 / Vulkan). 125 cubes with model matrices in slices of one uniform buffer" width="270"></a><br><a href="examples/dynamic_uniform_buffers.ts"><b>Dynamic Uniform Buffers</b></a><br><sub>125 cubes with model matrices in slices of one uniform buffer.</sub></td><td valign="top" width="33%"><a href="examples/texture_loading.ts"><img src="docs/screenshots/texture_loading.jpg" alt="Texture Loading (TypeScript, DirectX 12 / Vulkan). A mipmapped texture with an adjustable level-of-detail bias" width="270"></a><br><a href="examples/texture_loading.ts"><b>Texture Loading</b></a><br><sub>A mipmapped texture with an adjustable level-of-detail bias.</sub></td><td valign="top" width="33%"><a href="examples/separate_image_sampler.ts"><img src="docs/screenshots/separate_image_sampler.jpg" alt="Separate Image Sampler (TypeScript, DirectX 12 / Vulkan). A sampler bound apart from its image, linear or nearest filtering" width="270"></a><br><a href="examples/separate_image_sampler.ts"><b>Separate Image Sampler</b></a><br><sub>A sampler bound apart from its image, linear or nearest filtering.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/dynamic_rendering_local_read.ts"><img src="docs/screenshots/dynamic_rendering_local_read.jpg" alt="Dynamic Rendering Local Read (TypeScript, DirectX 12 / Vulkan). Deferred shading with 64 point lights, then forward-rendered glass" width="270"></a><br><a href="examples/dynamic_rendering_local_read.ts"><b>Dynamic Rendering Local Read</b></a><br><sub>Deferred shading with 64 point lights, then forward-rendered glass.</sub></td><td valign="top" width="33%"><a href="examples/shader_object.ts"><img src="docs/screenshots/shader_object.jpg" alt="Shader Object (TypeScript, DirectX 12 / Vulkan). Vertex, geometry and fragment shaders combined at draw time, then post-processed" width="270"></a><br><a href="examples/shader_object.ts"><b>Shader Object</b></a><br><sub>Vertex, geometry and fragment shaders combined at draw time, then post-processed.</sub></td><td valign="top" width="33%"><a href="examples/calibrated_timestamps.ts"><img src="docs/screenshots/calibrated_timestamps.jpg" alt="Calibrated Timestamps (TypeScript, DirectX 12 / Vulkan). The HDR scene with pieces of its code timed by the GPU clock through calibrated timestamps" width="270"></a><br><a href="examples/calibrated_timestamps.ts"><b>Calibrated Timestamps</b></a><br><sub>The HDR scene with pieces of its code timed by the GPU clock through calibrated timestamps.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/host_image_copy.ts"><img src="docs/screenshots/host_image_copy.jpg" alt="Host Image Copy (TypeScript, DirectX 12 / Vulkan). A textured cube whose texture the CPU writes straight into the image" width="270"></a><br><a href="examples/host_image_copy.ts"><b>Host Image Copy</b></a><br><sub>A textured cube whose texture the CPU writes straight into the image, no staging buffer.</sub></td><td valign="top" width="33%"><a href="examples/buffer_device_address.ts"><img src="docs/screenshots/buffer_device_address.jpg" alt="Buffer Device Address (TypeScript, Vulkan). 64 meshes animated and drawn through GPU pointers only, no descriptors" width="270"></a><br><a href="examples/buffer_device_address.ts"><b>Buffer Device Address</b></a><br><sub>64 meshes animated and drawn through GPU pointers alone, no descriptors (Vulkan only).</sub></td><td valign="top" width="33%"><a href="examples/shader_debugprintf.ts"><img src="docs/screenshots/shader_debugprintf.jpg" alt="Shader debugprintf (TypeScript, Vulkan). Lit spheres whose vertex shader prints positions with printf, shown in the UI" width="270"></a><br><a href="examples/shader_debugprintf.ts"><b>Shader debugprintf</b></a><br><sub>A vertex shader printing positions with printf, read back by the validation layer and shown in the UI (Vulkan only, with the Vulkan SDK).</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/push_descriptors.ts"><img src="docs/screenshots/push_descriptors.jpg" alt="Push Descriptors (TypeScript, Vulkan). Two textured crates whose descriptors are pushed into the command buffer with each draw" width="270"></a><br><a href="examples/push_descriptors.ts"><b>Push Descriptors</b></a><br><sub>Two crates whose descriptors are pushed into the command buffer with each draw, no descriptor sets (Vulkan only).</sub></td><td valign="top" width="33%"><a href="examples/descriptor_buffer_basic.ts"><img src="docs/screenshots/descriptor_buffer_basic.jpg" alt="Descriptor Buffers (TypeScript, Vulkan). Two textured crates whose descriptor sets live in plain buffers the CPU writes" width="270"></a><br><a href="examples/descriptor_buffer_basic.ts"><b>Descriptor Buffers</b></a><br><sub>The same crates, their descriptor sets in buffers the CPU writes descriptors into, no pools (Vulkan only).</sub></td><td valign="top" width="33%"><a href="examples/hologram/hologram.ts"><img src="docs/screenshots/hologram.jpg" alt="Hologram (TypeScript, DirectX 12 / Vulkan). 5000 pyramids, icospheres and teapots drifting and blended, their draws recorded by worker threads" width="270"></a><br><a href="examples/hologram/hologram.ts"><b>Hologram</b></a><br><sub>5000 pyramids, icospheres and teapots drifting and blended, their draws recorded on worker threads into command lists of their own.</sub></td></tr>
</table>

### DirectX-Graphics-Samples ports

Ported from [Microsoft DirectX-Graphics-Samples](https://github.com/microsoft/DirectX-Graphics-Samples).

<table>
<tr><td valign="top" width="33%"><a href="examples/procedural_geometry.ts"><img src="docs/screenshots/procedural_geometry.jpg" alt="Raytracing Procedural Geometry (TypeScript, DirectX 12 / Vulkan). Analytic shapes, metaballs, SDFs and a fractal intersected by intersection shaders" width="270"></a><br><a href="examples/procedural_geometry.ts"><b>Raytracing Procedural Geometry</b></a><br><sub>Analytic shapes, metaballs, SDFs and a fractal intersected by intersection shaders.</sub></td><td valign="top" width="33%"><a href="examples/opacity_micromaps/opacity_micromaps.ts"><img src="docs/screenshots/opacity_micromaps.jpg" alt="Raytracing Opacity Micromaps (TypeScript, DirectX 12 / Vulkan). An alpha-tested tree whose leaves skip the any-hit shader thanks to opacity micromaps (DXR 1.2), baked offline or at run time by the Opacity Micro-Map SDK's GPU baker" width="270"></a><br><a href="examples/opacity_micromaps/opacity_micromaps.ts"><b>Raytracing Opacity Micromaps</b></a><br><sub>An alpha-tested tree whose leaves skip the any-hit shader thanks to opacity micromaps (DXR 1.2), baked offline or at run time (<code>-bake</code>) by the Opacity Micro-Map SDK's GPU baker.</sub></td><td valign="top" width="33%"><a href="examples/wave_intrinsics.ts"><img src="docs/screenshots/wave_intrinsics.jpg" alt="SM6 Wave Intrinsics (TypeScript, DirectX 12 / Vulkan). Wave intrinsics visualized per pixel: lane indices, reductions, prefix sums, quad shuffles" width="270"></a><br><a href="examples/wave_intrinsics.ts"><b>SM6 Wave Intrinsics</b></a><br><sub>Wave intrinsics visualized per pixel: lane indices, reductions, prefix sums, quad shuffles.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/depth_bounds_test.ts"><img src="docs/screenshots/depth_bounds_test.jpg" alt="Depth Bounds Test (TypeScript, DirectX 12 / Vulkan). A triangle clipped by an animated depth bounds test" width="270"></a><br><a href="examples/depth_bounds_test.ts"><b>Depth Bounds Test</b></a><br><sub>A triangle clipped by an animated depth bounds test.</sub></td><td valign="top" width="33%"><a href="examples/predication_queries.ts"><img src="docs/screenshots/predication_queries.jpg" alt="Predication Queries (TypeScript, DirectX 12 / Vulkan). A quad drawn only if last frame's occlusion query saw it" width="270"></a><br><a href="examples/predication_queries.ts"><b>Predication Queries</b></a><br><sub>A quad drawn only if last frame's occlusion query saw it.</sub></td><td valign="top" width="33%"><a href="examples/small_resources.ts"><img src="docs/screenshots/small_resources.jpg" alt="Small Resources (TypeScript, DirectX 12 / Vulkan). 77 small textures placed at 4 KB alignment vs committed at 64 KB" width="270"></a><br><a href="examples/small_resources.ts"><b>Small Resources</b></a><br><sub>77 small textures placed at 4 KB alignment vs committed at 64 KB.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/meshlet_render.ts"><img src="docs/screenshots/meshlet_render.jpg" alt="Meshlet Render (TypeScript, DirectX 12 / Vulkan). The Stanford dragon drawn by a mesh shader alone, each meshlet in its own color" width="270"></a><br><a href="examples/meshlet_render.ts"><b>Meshlet Render</b></a><br><sub>The Stanford dragon drawn by a mesh shader alone, each meshlet in its own color.</sub></td><td valign="top" width="33%"><a href="examples/meshlet_cull.ts"><img src="docs/screenshots/meshlet_cull.jpg" alt="Meshlet Cull (TypeScript, DirectX 12 / Vulkan). Amplification shaders cull meshlets by frustum and normal cone; a picked meshlet shows its bounding sphere and cone" width="270"></a><br><a href="examples/meshlet_cull.ts"><b>Meshlet Cull</b></a><br><sub>Amplification shaders cull meshlets by frustum and normal cone; a picked meshlet shows its bounding sphere and cone.</sub></td><td valign="top" width="33%"><a href="examples/meshlet_instancing.ts"><img src="docs/screenshots/meshlet_instancing.jpg" alt="Meshlet Instancing (TypeScript, DirectX 12 / Vulkan). A cube of toy robots drawn by a mesh shader, several instances of each last meshlet packed into one group" width="270"></a><br><a href="examples/meshlet_instancing.ts"><b>Meshlet Instancing</b></a><br><sub>A cube of toy robots drawn by a mesh shader, several instances of each last meshlet packed into one group.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/dynamic_lod.ts"><img src="docs/screenshots/dynamic_lod.jpg" alt="Dynamic LOD (TypeScript, DirectX 12 / Vulkan). Amplification shaders cull instances and pick one of six levels of detail by screen size" width="270"></a><br><a href="examples/dynamic_lod.ts"><b>Dynamic LOD</b></a><br><sub>Amplification shaders cull instances and pick one of six levels of detail by screen size.</sub></td><td valign="top" width="33%"><a href="examples/execute_indirect.ts"><img src="docs/screenshots/execute_indirect.jpg" alt="Execute Indirect (TypeScript, DirectX 12 / Vulkan). A compute shader culls 1024 indirect draw commands; the draw takes their count from a buffer" width="270"></a><br><a href="examples/execute_indirect.ts"><b>Execute Indirect</b></a><br><sub>A compute shader culls 1024 indirect draw commands; the draw takes their count from a buffer.</sub></td><td valign="top" width="33%"><a href="examples/dynamic_indexing.ts"><img src="docs/screenshots/dynamic_indexing.jpg" alt="Dynamic Indexing (TypeScript, DirectX 12 / Vulkan). 120 cities, each draw picking its material from an array of 120 textures" width="270"></a><br><a href="examples/dynamic_indexing.ts"><b>Dynamic Indexing</b></a><br><sub>120 cities, each draw picking its material from an array of 120 textures.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/hdr_display.ts"><img src="docs/screenshots/hdr_display.jpg" alt="HDR Display (TypeScript, DirectX 12 / Vulkan). SDR and HDR gradients and the Rec.709 and Rec.2020 gamuts, presented to 8-bit sRGB, 10-bit ST.2084 or 16-bit scRGB swap chains" width="270"></a><br><a href="examples/hdr_display.ts"><b>HDR Display</b></a><br><sub>SDR and HDR gradients and the Rec.709 / Rec.2020 gamuts on 8-bit sRGB, 10-bit ST.2084 or 16-bit scRGB swap chains.</sub></td><td valign="top" width="33%"><a href="examples/n_body_gravity.ts"><img src="docs/screenshots/n_body_gravity.jpg" alt="n-Body Gravity (TypeScript, DirectX 12 / Vulkan). 10000 particles pulling on each other, simulated by a compute shader on the async compute queue and drawn as geometry shader sprites" width="270"></a><br><a href="examples/n_body_gravity.ts"><b>n-Body Gravity</b></a><br><sub>10,000 particles all pulling on each other: a compute shader on the async compute queue, drawn as geometry shader sprites.</sub></td><td valign="top" width="33%"><a href="examples/denoised_rtao/denoised_rtao.ts"><img src="docs/screenshots/denoised_rtao.jpg" alt="Denoised RTAO (TypeScript, DirectX 12 / Vulkan). Ray traced ambient occlusion at 1 ray per pixel, denoised spatio-temporally, over PBRT scenes and animated grass" width="270"></a><br><a href="examples/denoised_rtao/denoised_rtao.ts"><b>Denoised RTAO</b></a><br><sub>Ray traced AO at 1 ray per pixel, denoised spatio-temporally (temporal reprojection, a-trous filter) over PBRT models and animated grass.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/multithreading.ts"><img src="docs/screenshots/multithreading.jpg" alt="Multithreading (TypeScript, DirectX 12 / Vulkan). The SquidRoom scene lit by three moving spotlights with PCF shadows, its 1025 draws recorded on three worker threads" width="270"></a><br><a href="examples/multithreading.ts"><b>Multithreading</b></a><br><sub>A room of 1025 draws lit by three moving spotlights with PCF shadows, its shadow and scene passes recorded on three worker threads.</sub></td><td valign="top" width="33%"><a href="examples/bundles.ts"><img src="docs/screenshots/bundles.jpg" alt="Bundles (TypeScript, DirectX 12 / Vulkan). 30 copies of a city drawn with two alternating pipeline states from draws recorded once and replayed every frame" width="270"></a><br><a href="examples/bundles.ts"><b>Bundles</b></a><br><sub>30 cities drawn with two alternating pipeline states, from draws recorded once and replayed every frame (D3D12 bundles).</sub></td><td valign="top" width="33%"><a href="examples/raytracing_simple_lighting.ts"><img src="docs/screenshots/raytracing_simple_lighting.jpg" alt="Raytracing Simple Lighting (TypeScript, DirectX 12 / Vulkan). A ray traced cube lit by a point light circling it, its normals interpolated from vertex data read in the closest hit shader" width="270"></a><br><a href="examples/raytracing_simple_lighting.ts"><b>Raytracing Simple Lighting</b></a><br><sub>A ray traced cube lit by a circling point light, the closest hit shader reading its 16-bit indices and vertex normals.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/reserved_resources.ts"><img src="docs/screenshots/reserved_resources.jpg" alt="Reserved Resources (TypeScript, DirectX 12 / Vulkan). One level of a tiled texture at a time mapped to memory, picked with the arrow keys" width="270"></a><br><a href="examples/reserved_resources.ts"><b>Reserved Resources</b></a><br><sub>One level of a tiled texture at a time mapped to memory, picked with the arrow keys.</sub></td><td valign="top" width="33%"><a href="examples/raytracing_library_subobjects.ts"><img src="docs/screenshots/raytracing_library_subobjects.jpg" alt="Raytracing Library Subobjects (TypeScript, DirectX 12). A ray traced cube whose root signatures, hit group and configs are defined in its HLSL" width="270"></a><br><a href="examples/raytracing_library_subobjects.ts"><b>Raytracing Library Subobjects</b></a><br><sub>A ray traced cube whose root signatures, hit group and configs are defined in its HLSL (D3D12 only).</sub></td><td valign="top" width="33%"><a href="examples/generic_programs.ts"><img src="docs/screenshots/generic_programs.jpg" alt="Generic Programs (TypeScript, DirectX 12). Two triangles drawn with generic programs, graphics pipelines made as state objects" width="270"></a><br><a href="examples/generic_programs.ts"><b>Generic Programs</b></a><br><sub>Two triangles drawn with generic programs: graphics pipelines made as state objects (D3D12 only).</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/sakura_forest_ser/sakura_forest_ser.ts"><img src="docs/screenshots/sakura_forest_ser.jpg" alt="Sakura Forest SER (TypeScript, DirectX 12). A ray traced sakura forest of 13525 instances whose primary rays are reordered with Shader Execution Reordering" width="270"></a><br><a href="examples/sakura_forest_ser/sakura_forest_ser.ts"><b>Sakura Forest SER</b></a><br><sub>A ray traced sakura forest whose primary rays go through hit objects and Shader Execution Reordering (D3D12 only).</sub></td><td valign="top" width="33%"><a href="examples/memory_management/memory_management.ts"><img src="docs/screenshots/memory_management.jpg" alt="Memory Management (TypeScript, DirectX 12). Large images streamed into video memory a mip level at a time under the memory budget, with mip overlays and a memory graph" width="270"></a><br><a href="examples/memory_management/memory_management.ts"><b>Memory Management</b></a><br><sub>Images streamed a mip level at a time under the memory budget: tiled resources, MakeResident / Evict, a paging thread (DirectX 12 only).</sub></td><td valign="top" width="33%"><a href="examples/raytracing_hello_world.ts"><img src="docs/screenshots/raytracing_hello_world.jpg" alt="Raytracing Hello World (TypeScript, DirectX 12 / Vulkan). One triangle ray traced in screen space, showing the hit barycentrics inside a stencil window" width="270"></a><br><a href="examples/raytracing_hello_world.ts"><b>Raytracing Hello World</b></a><br><sub>One triangle ray traced in screen space: hit barycentrics inside a stencil window, dispatch coordinates around it.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/raytracing_hello_ser.ts"><img src="docs/screenshots/raytracing_hello_ser.jpg" alt="Raytracing Hello SER (TypeScript, DirectX 12 / Vulkan). A full screen quad ray traced with hit objects, every fourth column of rays doing extra work and reordered by it" width="270"></a><br><a href="examples/raytracing_hello_ser.ts"><b>Raytracing Hello SER</b></a><br><sub>Shader Execution Reordering at its simplest: hit objects, threads reordered by a heavy/light work hint (<code>-noreorder</code> to compare).</sub></td><td valign="top" width="33%"><a href="examples/partitioned_tlas.ts"><img src="docs/screenshots/partitioned_tlas.jpg" alt="Partitioned TLAS Dominoes (TypeScript, DirectX 12 preview / Vulkan). A grid of dominoes toppled by GPU physics, a partitioned TLAS updated by instance writes the GPU counts, colored by partition" width="270"></a><br><a href="examples/partitioned_tlas.ts"><b>Partitioned TLAS Dominoes</b></a><br><sub>Dominoes toppled by GPU physics, a partitioned TLAS updated in place by GPU-counted instance writes (or a refitted TLAS), sketch-style compositing. Needs what <code>ptlas</code> needs.</sub></td><td valign="top" width="33%"><a href="examples/clustered_geometry/clustered_geometry.ts"><img src="docs/screenshots/clustered_geometry.jpg" alt="Clustered Geometry (TypeScript, DirectX 12 preview / Vulkan). Glass and chrome spheres, a torus, a cube and a Klein bottle on a glass checker slab, a spiral of clones, every cluster in a color of its own" width="270"></a><br><a href="examples/clustered_geometry/clustered_geometry.ts"><b>Clustered Geometry</b></a><br><sub>Objects split into clusters of up to 256 triangles, a CLAS each and a cluster BLAS per object, built by GPU-driven operations; an animated sphere instantiated from cluster templates every frame; per-cluster colors by <code>ClusterID()</code> (shader model 6.10); the sample's traditional-BLAS comparison, COMPRESSED1 vertices, allocation and rebuild modes on keys. D3D12 preview, as <code>ptlas</code>, or Vulkan with <code>VK_NV_cluster_acceleration_structure</code> (FLOAT32_3 vertices only).</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/raytracing_mini_engine/raytracing_mini_engine.ts"><img src="docs/screenshots/raytracing_mini_engine.jpg" alt="Raytracing MiniEngine (TypeScript, DirectX 12 / Vulkan). Sponza ray traced: diffuse hit shading with the sun's shadow map, sunlit floor and banners" width="270"></a><br><a href="examples/raytracing_mini_engine/raytracing_mini_engine.ts"><b>Raytracing MiniEngine</b></a><br><sub>MiniEngine's Sponza (its <code>sponza.h3d</code>) as a BLAS per mesh and the sample's seven modes on keys 1 to 7: rasterized, barycentrics of primary and reflection rays, shadow rays, diffuse hit shading with shadow maps or shadow rays, reflections. MiniEngine's frame around it too (depth prepass, shadow map, SSAO, its TAA blend and sharpening): every mode matches the sample bit for bit on D3D12; its point lights and particles left out.</sub></td><td></td><td></td></tr>
</table>

### Xbox ATG Samples ports

Ported from [Microsoft Xbox-ATG-Samples](https://github.com/microsoft/Xbox-ATG-Samples).

<table>
<tr><td valign="top" width="33%"><a href="examples/fast_block_compress/fast_block_compress.ts"><img src="docs/screenshots/fast_block_compress.jpg" alt="Fast Block Compress (TypeScript, DirectX 12 / Vulkan). BC1, BC3 and BC5 texture compression at run time in compute shaders or on the CPU" width="270"></a><br><a href="examples/fast_block_compress/fast_block_compress.ts"><b>Fast Block Compress</b></a><br><sub>BC1, BC3 and BC5 texture compression at run time in compute shaders or on the CPU.</sub></td><td valign="top" width="33%"><a href="examples/simple_hdr.ts"><img src="docs/screenshots/simple_hdr.jpg" alt="Simple HDR (TypeScript, DirectX 12 / Vulkan). HDR10 output (Rec.2020, ST.2084) with blocks brighter than paper white" width="270"></a><br><a href="examples/simple_hdr.ts"><b>Simple HDR</b></a><br><sub>HDR10 output (Rec.2020, ST.2084) with blocks brighter than paper white.</sub></td><td valign="top" width="33%"><a href="examples/bokeh.ts"><img src="docs/screenshots/bokeh.jpg" alt="Bokeh (TypeScript, DirectX 12 / Vulkan). Depth of field with bokeh sprites expanded by a geometry shader" width="270"></a><br><a href="examples/bokeh.ts"><b>Bokeh</b></a><br><sub>Depth of field with bokeh sprites expanded by a geometry shader.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/raytracing_ao.ts"><img src="docs/screenshots/raytracing_ao.jpg" alt="Raytracing AO (TypeScript, DirectX 12 / Vulkan). Ray traced ambient occlusion side by side with MiniEngine's SSAO" width="270"></a><br><a href="examples/raytracing_ao.ts"><b>Raytracing AO</b></a><br><sub>Ray traced ambient occlusion side by side with MiniEngine's SSAO.</sub></td><td valign="top" width="33%"><a href="examples/simple_pbr.ts"><img src="docs/screenshots/simple_pbr.jpg" alt="Simple PBR (TypeScript, DirectX 12 / Vulkan). Physically based rendering with image based lighting and ACES tone mapping" width="270"></a><br><a href="examples/simple_pbr.ts"><b>Simple PBR</b></a><br><sub>Physically based rendering with image based lighting and ACES tone mapping.</sub></td><td valign="top" width="33%"><a href="examples/simple_compute.ts"><img src="docs/screenshots/simple_compute.jpg" alt="Simple Compute (TypeScript, DirectX 12 / Vulkan). A Mandelbrot fractal by a compute shader, synchronous or on the async compute queue" width="270"></a><br><a href="examples/simple_compute.ts"><b>Simple Compute</b></a><br><sub>A Mandelbrot fractal by a compute shader, synchronous or on the async compute queue.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/simple_bezier.ts"><img src="docs/screenshots/simple_bezier.jpg" alt="Simple Bezier (TypeScript, DirectX 12 / Vulkan). A Mobius strip of Bezier patches tessellated by hull and domain shaders" width="270"></a><br><a href="examples/simple_bezier.ts"><b>Simple Bezier</b></a><br><sub>A Mobius strip of Bezier patches tessellated by hull and domain shaders.</sub></td><td valign="top" width="33%"><a href="examples/mouse_cursor.ts"><img src="docs/screenshots/mouse_cursor.jpg" alt="Mouse Cursor (TypeScript, DirectX 12 / Vulkan). Absolute, relative (captured) and custom mouse cursor modes" width="270"></a><br><a href="examples/mouse_cursor.ts"><b>Mouse Cursor</b></a><br><sub>Absolute, relative (captured) and custom mouse cursor modes.</sub></td><td valign="top" width="33%"><a href="examples/collision.ts"><img src="docs/screenshots/collision.jpg" alt="Collision (TypeScript, DirectX 12 / Vulkan). DirectXMath collision tests between frustums, boxes, spheres, triangles and rays" width="270"></a><br><a href="examples/collision.ts"><b>Collision</b></a><br><sub>DirectXMath collision tests between frustums, boxes, spheres, triangles and rays.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/video_texture/video_texture.ts"><img src="docs/screenshots/video_texture.jpg" alt="Video Texture (TypeScript, DirectX 12 / Vulkan). A video decoded by Media Foundation into a texture on a spinning cube" width="270"></a><br><a href="examples/video_texture/video_texture.ts"><b>Video Texture</b></a><br><sub>A video decoded by Media Foundation into a texture on a spinning cube.</sub></td></tr>
</table>

### NVIDIA DXR Tutorials port

Ported from [NVIDIA DxrTutorials](https://github.com/NVIDIAGameWorks/DxrTutorials).

<table>
<tr><td valign="top" width="33%"><a href="examples/dxr_refit.ts"><img src="docs/screenshots/dxr_refit.jpg" alt="DXR Refit (TypeScript, DirectX 12 / Vulkan). Rotating triangles with shadow rays; the top-level acceleration structure refitted every frame" width="270"></a><br><a href="examples/dxr_refit.ts"><b>DXR Refit</b></a><br><sub>Rotating triangles with shadow rays; the top-level acceleration structure refitted every frame.</sub></td></tr>
</table>

### Original examples

<table>
<tr><td valign="top" width="33%"><a href="examples/atom_orbitals.ts"><img src="docs/screenshots/atom_orbitals.jpg" alt="Atom Orbitals (TypeScript, DirectX 12 / Vulkan). Hydrogen's electron as a Bohmian flow: particles drawn from |psi|^2 move with the guidance velocity, colored by the phase of psi" width="270"></a><br><a href="examples/atom_orbitals.ts"><b>Atom Orbitals</b></a><br><sub>Hydrogen's electron as a Bohmian flow: particles drawn from |psi|^2 move with the guidance velocity, colored by the phase of psi.</sub></td><td valign="top" width="33%"><a href="examples/compute_nbody_collisions.ts"><img src="docs/screenshots/compute_nbody_collisions.jpg" alt="Compute N-Body Collisions (TypeScript, DirectX 12 / Vulkan). compute_nbody with a third compute pass: particles bounce off each other" width="270"></a><br><a href="examples/compute_nbody_collisions.ts"><b>Compute N-Body Collisions</b></a><br><sub>compute_nbody with a third compute pass: particles bounce off each other.</sub></td><td valign="top" width="33%"><a href="examples/environment_map.ts"><img src="docs/screenshots/environment_map.jpg" alt="Environment Map (TypeScript, DirectX 12 / Vulkan). Sponza under an environment map with planar shadow maps, DDS or KTX 2" width="270"></a><br><a href="examples/environment_map.ts"><b>Environment Map</b></a><br><sub>Sponza under an environment map with planar shadow maps, DDS or KTX 2.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/gravity_light_bending.ts"><img src="docs/screenshots/gravity_light_bending.jpg" alt="Gravity Light Bending (TypeScript, DirectX 12 / Vulkan). Light rays bent by the gravity of orbiting bodies, and the sky lensed behind them" width="270"></a><br><a href="examples/gravity_light_bending.ts"><b>Gravity Light Bending</b></a><br><sub>Light rays bent by the gravity of orbiting bodies, and the sky lensed behind them.</sub></td><td valign="top" width="33%"><a href="examples/ptlas.ts"><img src="docs/screenshots/ptlas.jpg" alt="Partitioned TLAS (TypeScript, DirectX 12 preview / Vulkan). A grid of cubes in 16 partitions kept up to date by sparse instance writes, updates and partition translations, checked against an ordinary TLAS" width="270"></a><br><a href="examples/ptlas.ts"><b>Partitioned TLAS</b></a><br><sub>A grid of cubes in 16 partitions kept up to date by sparse instance writes, updates and partition translations, checked against an ordinary TLAS.</sub></td></tr>
</table>

`ptlas` builds a partitioned top-level acceleration structure (PTLAS): Vulkan's `VK_NV_partitioned_acceleration_structure`
and D3D12's [preview PTLAS](https://devblogs.microsoft.com/directx/clas-ptlas-preview). A compute shader writes each
frame's operations: instance writes for what moved (orbiting cubes, a spinning tile, half of which spins in the global
partition and is then written back into its own), instance updates swapping the BLAS of half a tile's cubes, and a
translation per partition. The ray generation shader traces the PTLAS and an ordinary TLAS rebuilt from the same
instances, and paints any pixel where they disagree magenta (`-reference` shows the ordinary TLAS's image). NVRHI only
binds the PTLAS; `core/ptlas.cpp` sizes and builds it natively. D3D12 needs the preview Agility SDK (fetched at
configure time, `WITH_D3D12_PREVIEW_SDK`, on by default; ahead-of-time builds only), Windows' Developer Mode and a driver
reporting PTLAS support (NVIDIA 621.14 does, 617.42 doesn't); without them, `ptlas.dx12` is skipped.

## External assets

Some examples render scenes too large for this repository. Point CMake at a checkout of the
original samples' assets and they are copied (or converted to DDS) next to the executables at
build time:

| CMake variable | What it is | Examples that need it |
| --- | --- | --- |
| `DONUT_SAMPLES_MEDIA_DIR` | Donut-Samples `media` folder (glTF-Sample-Assets, fonts) | Sponza scenes, `feature_demo`, the ATG ports' text |
| `VULKAN_SAMPLES_ASSETS_DIR` | Khronos Vulkan-Samples `assets` folder | most Vulkan-Samples ports |
| `XBOX_ATG_SAMPLES_DIR` | Xbox-ATG-Samples checkout | `fast_block_compress`, `bokeh`, `raytracing_ao`, `simple_pbr`, `mouse_cursor`, `video_texture` |
| `DIRECTX_GRAPHICS_SAMPLES_DIR` | DirectX-Graphics-Samples checkout | `opacity_micromaps`, `meshlet_render`, `meshlet_cull`, `meshlet_instancing`, `dynamic_lod`, `dynamic_indexing`, `denoised_rtao`, `multithreading`, `bundles`, `sakura_forest_ser` (a checkout from August 2025 or later), `memory_management` (its TileGrid.dds; without it, only the generated images) |

```
cmake --preset default -DVULKAN_SAMPLES_ASSETS_DIR=E:/Vulkan-Samples/assets
```

### Opt-in submodules

The sample repositories, and the RTX SDK checkouts below, are also submodules under `external/`, pinned
to the commits the examples were checked against. They are marked `update = none`, so a clone with
`--recursive` or a plain `git submodule update --init` leaves them out (several are gigabytes). Fetch the
ones you need with `--checkout`:

```
git submodule update --init --checkout external/Vulkan-Samples-Assets
git submodule update --init --checkout --recursive external/RTXCR
```

| Submodule | Sets, when its variable is empty or names a folder that doesn't exist |
| --- | --- |
| `external/Donut-Samples` | `DONUT_SAMPLES_MEDIA_DIR` (its `media`; needs `git -C external/Donut-Samples submodule update --init --depth 1 media/glTF-Sample-Assets`) |
| `external/Vulkan-Samples-Assets` | `VULKAN_SAMPLES_ASSETS_DIR` |
| `external/Xbox-ATG-Samples` | `XBOX_ATG_SAMPLES_DIR` |
| `external/DirectX-Graphics-Samples` | `DIRECTX_GRAPHICS_SAMPLES_DIR` |
| `external/Streamline_Sample` | `STREAMLINE_SAMPLE_DIR` |
| `external/RTXCR`, `RTXPT`, `RTXDI`, `RTXMG` | `RTXCR_DIR` and the others, only when set (by their presets) to a folder that doesn't exist |

The RTX SDKs are used only when their variable is set, because each has its own preset, and `RTXPT_DIR`
together with `RTXDI_DIR` is an error. Fetch them with `--recursive`, since they need their own
submodules and assets. RTXPT and RTXMG also need one configure with their own CMake, as described below.
A submodule stores only a commit, so nothing of the RTX SDKs is in this repository. An explicit
`-D<VAR>=<path>` to an existing folder always wins over the submodule. On Windows, set
`git config --global core.longpaths true` first: some paths in RTXDI's FullSample go past 260
characters in a checkout below a deep folder (a worktree, for example).

`opacity_micromaps -bake` bakes the tree's opacity micromaps at run time instead of loading the sample's
files, with the GPU baker of NVIDIA's [Opacity Micro-Map SDK](https://github.com/NVIDIAGameWorks/Opacity-MicroMap-SDK)
(`examples/opacity_micromaps/omm_bake.cpp`, D3D12 and Vulkan). The SDK is under the NVIDIA RTX SDKs License, so it is fetched at configure
time into the build folder rather than committed (`WITH_OMM_SDK`, on by default; Windows). `-subd <1-12>` and `-2state`
pick the set to start with, `-bakeScale <s>` sets the SDK's dynamic subdivision scale (2 by default, which reproduces
the files' subdivision levels), and `-noAhs` / `-showAhs` turn the any-hit shader off or show where it ran.

One example builds from a checkout of its own, and nothing of it is copied into this repository:
`rtxcr_pathtracer`, a port of NVIDIA's [RTX Character Rendering](https://github.com/NVIDIA-RTX/RTXCR)
pathtracer sample (hair and skin; D3D12 and Vulkan, hair as linear swept spheres on D3D12). The sample is
under the NVIDIA RTX SDKs License, which doesn't allow that: with `-DRTXCR_DIR=<checkout>` (submodules
and assets pulled, as its README says) the sample's shaders compile where they are, `core/rtxcr.cpp`
includes its headers, and the example loads the scene from the checkout's `assets`:

```
cmake --preset default -DRTXCR_DIR=E:/RTXCR
build/bin/rtxcr_pathtracer.exe --scene E:/RTXCR/assets/claire.scene.json
```

(`--scene .../claire.animation.scene.json -enableAnimation 1` for the animated hair; `-vk` for Vulkan,
where the hair is DOTS.) It accumulates samples while the camera stands still, or with `-denoiser 1`
(`-nrdMode 0` ReBLUR, `1` ReLAX; the "Denoiser" section of the window) denoises each frame with the
checkout's NRD (`external/RayTracingDenoiser`, built by this repository's CMake with its shaders in
`bin/shaders/nrd`, `core/rtxcr.cpp` driving it) instead. With `-dlss` (a build with `DONUT_WITH_DLSS`, see
[DLSS and DLSS 5](#dlss-and-dlss-5-feature_demo)) NVIDIA DLSS integrates the frames over time, 1:1, instead of
accumulating them (over the denoised frames with `-denoiser 1`), and `-dlss5` adds DLSS 5 (DLSS-NR, needs
`DONUT_WITH_DLSS_NR`) over the tone-mapped image, both from the G-buffer's depth and motion vectors (the window's
"DLSS" section). The sample's DLSS ray reconstruction, the other upscalers and frame generation are not ported. With `RTXCR_DIR`, the
build uses that checkout's NVAPI (and NVAPI's opacity micromaps, not DXR 1.2's) for the D3D12 swept
spheres. This software contains source code provided by NVIDIA Corporation.

`rtxcr_raster` renders the same scene without ray tracing, with the same `RTXCR_DIR` and `--scene`: Donut's
forward shading pass over the scene, the hair curves tessellated into polytubes or DOTS (`-hairTessellationType 0|1`)
by `core/rtxcr.cpp`, and a pixel shader of its own (`shaders/rtxcr_raster_ps.hlsl`, Donut's forward shader with
RTXCR's far-field hair BCSDF for the hair materials). The sun casts a shadow map and the environment map is
the background, with a flat sky as ambient light (not the path tracer's environment lighting); there is no
subsurface scattering for the skin. With `--scene .../claire.animation.scene.json -enableAnimation 1` (or the
window's "Animate") the hair moves as in the path tracer (the sample's morph target pass, its shader compiled in
place from `shaders/rtxcr_raster_morph.cfg`); the motion vectors are the camera's only, so with `-taa` and
`-dlss` the moving strands may trail. The strands are sub-pixel, so the forward pass is
multisampled (`-msaa`, 8 by default), or anti-aliased over time with `-taa`, `-dlss` (DLSS instead of TAA) and `-dlss5`
(DLSS 5 over the tone-mapped image, on top of `-dlss`, or `-taa`): those render one jittered sample per pixel with
motion vectors.

`rtxpt` is a port of NVIDIA's [RTX Path Tracing](https://github.com/NVIDIA-RTX/RTXPT) sample (v1.9.0; D3D12
and Vulkan), built the same way from a checkout: the sample is under the NVIDIA RTX SDKs License, so nothing of
it is copied here. With `-DRTXPT_DIR=<checkout>` (submodules and assets pulled, and configured once by its own
CMake, which downloads the DXC its run-time shader compiler uses) the sample's renderer library, its shaders and
its NRD compile where they are, `examples/rtxpt/rtxpt.cpp` drives them and `examples/rtxpt/rtxpt.ts` is the sample's host
(settings, camera, UI). The `default-rtxpt` and `release-rtxpt` presets build into `build-rtxpt` and
`build-release-rtxpt`:

```
cmake --preset default-rtxpt -DRTXPT_DIR=E:/RTXPT
cmake --build build-rtxpt --target rtxpt
build-rtxpt/bin/rtxpt.exe --scene E:/RTXPT/Assets/kitchen.scene.json
```

It renders in the scene's mode, or `-overrideToReferenceMode` / `-overrideToRealtimeMode`. The reference mode
accumulates samples while the camera stands still. The real-time mode traces one path per pixel and, as the sample
by default, hands it to DLSS Ray Reconstruction (DLSS-RR, `-realtimeAA 3`), which denoises, anti-aliases and
upscales it, in a build with `DONUT_WITH_DLSS` (the `rtxpt` presets have it). `-realtimeAA 2` (or `-dlss`) is DLSS
over the sample's NRD (`-nrdMethod 0` ReBLUR, `1` ReLAX; `-standaloneDenoiser 0` for the noisy image), `1` Donut's
TAA over NRD, `0` neither. Both DLSS modes render below the window's size and upscale (`-overrideDLSSMode 1`
performance, `2` balanced, the default, `3` quality, `4` ultra performance, `6` DLAA, the full size); where they
aren't available it falls back from DLSS-RR to DLSS to TAA. The sample runs them through Streamline;
`core/donut_interop.cpp` drives DLSS-RR's NGX feature with the same inputs (the path tracer's albedos, normals and
roughness, specular motion vectors and the view's matrices). `-dlss5` adds DLSS 5 (DLSS-NR, with
`DONUT_WITH_DLSS_NR`) over the tone-mapped image in either mode, as in `rtxcr_pathtracer`. Lights are sampled by
the sample's NEE-AT (`-NEEType 0` uniform, `1` power, `2` NEE-AT). SHaRC, ReSTIR DI/GI, sub-sampling and opacity
micromaps are not ported.

The sample's game (SampleGame, `core/rtxpt_game.ts`) runs in scenes with game settings, such as
`bistro-programmer-art.scene.json`: it reads the props in the checkout's `Assets/SampleGame/<scene file name>`
folder at run time, places their models and moves them along their keyframe animations, and drives their lights
(blinking lights, the police ship's lights). `-propCameraAttach <prop>` rides the camera on a prop (or "Attach" in
the window's "Interactive elements"), and `-propShowTags <tags>` shows the props tagged so. The sample's
developer-only game settings (camera recording, saving props, moving them with the numpad) and its mouse picking
of props are not ported. This software contains source code provided by NVIDIA Corporation.

![rtxpt's SampleGame in the Bistro: the camera rides the police ship, real-time path tracing with DLSS-RR](docs/screenshots/rtxpt_samplegame_dlss_rr.jpg)

SampleGame in the Bistro with the camera on the police ship, 25 s in: the real-time mode, one path per pixel,
DLSS-RR denoising and upscaling it (balanced, from 1114x626 to 1920x1080), DirectX 12, a Release build:

```
build-release-rtxpt/bin/rtxpt.exe -dx12 -width 1920 -height 1080 -overrideToRealtimeMode -propCameraAttach SHIP_police_squad --scene E:/RTXPT/Assets/bistro-programmer-art.scene.json
```

The game runs on a plain Donut scene (`GameWorld`: the scene graph, the scene file's models, and
`core/donut_interop.cpp`'s JSON and file functions), so `feature_demo` runs it too, with Donut's rasterizer, in
any scene file with a GameSettings node (the same `-propCameraAttach` and `-propShowTags`). The props and the prop
camera work as in rtxpt; of the game's 70 lights in the Bistro, Donut's deferred lighting (16 lights at most, with
the sun) lights only 15:

```
build/bin/feature_demo.exe -dx12 -propCameraAttach SHIP_police_squad E:/RTXPT/Assets/bistro-programmer-art.scene.json
```

`rtxmg_demo` is a port of NVIDIA's [RTX Mega Geometry](https://github.com/NVIDIA-RTX/RTXMG) demo (v2.2.0), its
cluster tessellation path: Catmull-Clark subdivision surfaces tessellated into clusters every frame, their CLASes
and BLASes rebuilt on the GPU, HiZ-culled, path traced with accumulation and tone mapped as the demo does. RTXMG
is under the NVIDIA RTX SDKs License too, so it is built the same way: with `-DRTXMG_DIR=<checkout>` (submodules
and assets pulled, and configured once by its own CMake) its library (`rtxmg`, with OpenSubdiv's `osd_lite` and
the demo's environment map) builds from the checkout against this repository's Donut, the demo's shaders compile
in place (`shaders/rtxmg_demo.cfg` names them), `examples/rtxmg_demo/rtxmg.cpp` drives the library (scene, cluster tessellator,
HiZ, TLAS, environment map sampling) and `examples/rtxmg_demo/rtxmg_demo.ts` is the demo's app (the path tracer's pipeline,
shader table and bindings, the trace, the blit, the window). The `default-rtxmg` and `release-rtxmg` presets build
into `build-rtxmg` and `build-release-rtxmg` (`run_rtxmg.bat` runs the Release build):

```
cmake --preset release-rtxmg -DRTXMG_DIR=E:/Gits/RTXMG
cmake --build build-release-rtxmg --target rtxmg_demo
build-release-rtxmg/bin/rtxmg_demo.exe -dx12 --media E:/Gits/RTXMG/assets --scene subdivision/amy_kitchenset.scene.json
```

On Vulkan it builds the clusters with `VK_NV_cluster_acceleration_structure`; on D3D12 with NVRHI's native DXR
clusters (`NVRHI_D3D12_WITH_DXRCLUSTER`, which the `-rtxmg` presets turn on): the 1.722 preview Agility SDK, fetched
at configure time, its DXC for the path tracer's shader model 6.10 variant, Windows' Developer Mode and an NVIDIA
driver 621.01 or newer. `-mode pt|primary|ao` picks the demo's shading mode (path tracing by default; primary rays
and AO show the base color), `-spp` and `-maxBounces` override the scene file's, `-exposure` sets the exposure and
`-p` the camera (`"[eye][at][up]fov"`, as the demo's shot lists). As in the reference frames the firefly clamp is off
(`-firefly <max>` sets one). The frames match the demo's own (built from the same checkout) with 256 accumulated
samples, and D3D12's match Vulkan's to noise. The cluster LOD path (the Zorah scene) and DLSS ray reconstruction,
the demo's only denoiser, are not ported, nor its UI and camera controls (the camera stays at the scene's view or
`-p`). This software contains source code provided by NVIDIA
Corporation.

| Path traced, 4096 samples accumulated | Primary rays (`-mode primary`), the base color |
| --- | --- |
| ![rtxmg_demo: the kitchen set's subdivision surfaces, tessellated into clusters and path traced](docs/screenshots/rtxmg_demo.jpg) | ![rtxmg_demo: the kitchen set's base colors from primary rays](docs/screenshots/rtxmg_demo_primary.jpg) |

The kitchen set at 1280x720, DirectX 12 with native DXR clusters, a Release build (the few white specks are the
fireflies the demo doesn't clamp either):

```
build-release-rtxmg/bin/rtxmg_demo.exe -dx12 -test -frames 4096 -testOutput rtxmg_demo.png -width 1280 -height 720 --media E:/Gits/RTXMG/assets --scene subdivision/amy_kitchenset.scene.json
build-release-rtxmg/bin/rtxmg_demo.exe -dx12 -test -frames 64 -mode primary -testOutput rtxmg_demo_primary.png -width 1280 -height 720 --media E:/Gits/RTXMG/assets --scene subdivision/amy_kitchenset.scene.json
```

`rtxdi_minimal` is a port of the Minimal Sample of NVIDIA's [RTXDI](https://github.com/NVIDIA-RTX/RTXDI) SDK (3.0.0;
D3D12 and Vulkan): the Arcade scene lit only by its emissive triangles, with ReSTIR DI fused into one compute pass
(primary rays, initial light sampling, spatio-temporal resampling, shading, with ray traced visibility). RTXDI is under
the NVIDIA RTX SDKs License, so (as with RTXPT) nothing of it is copied here: `-DRTXDI_DIR=<checkout>` (with its assets
pulled) builds the RTXDI runtime library from the checkout (`rtxdi_runtime`), compiles the sample's shaders in place
(`shaders/rtxdi_minimal.cfg` names them), `examples/rtxdi_minimal/rtxdi.cpp` drives the library, `examples/rtxdi_minimal/rtxdi_minimal.cpp` lays out the
buffers the sample's shaders read, and `examples/rtxdi_minimal/rtxdi_di.ts` and `examples/rtxdi_minimal/rtxdi_minimal.ts` are the sample's host (the
light preparation pass, the render pass, the settings window), written in this repository with the sample's values and
behaviour. The scene loads from the checkout's `Assets` (linked next to `bin/`) before the first frame, where the
sample loads it asynchronously behind a splash screen. A build directory takes either `RTXDI_DIR` or `RTXPT_DIR`, not
both (RTXPT bundles its own RTXDI library). The `default-rtxdi` and `release-rtxdi` presets build into `build-rtxdi`
and `build-release-rtxdi`:

```
cmake --preset release-rtxdi -DRTXDI_DIR=E:/Gits/RTXDI
cmake --build build-release-rtxdi --target rtxdi_minimal
build-release-rtxdi/bin/rtxdi_minimal.exe -dx12
```

It takes the window's settings on the command line (`-noResampling`, `-unbiased`, `-initialSamples`, `-spatialSamples`,
`-brdfSamples`, `-brdfCutoff`), `-camera px py pz tx ty tz` for the starting view (the camera stays controllable), and
`-moveCamera dx dy dz` to move the camera by that much every frame. `-dumpFrame N -dumpPath file` saves frame N's HDR
color (before the blit) as a float file, and `-test -frames n` renders n frames headless. Compared against
`MinimalSample.exe` built from the same checkout, locally patched for the comparison (a synchronous scene load, so its
first frame is frame index 0 as the port's, a frame dump and a window size switch: the stock sample has none of them),
with the same settings, resolution (1280x720) and API, frame index 60 is bit for bit the reference's on D3D12 and
Vulkan (default, `-noResampling` and `-unbiased`); with the camera moving the reference differs from itself run to run,
and the port's difference to it is within that. Both APIs run with no validation messages. The CTest cases are sanity
checks, not reference compares (the reference dumps aren't in the repository). This software contains source code
provided by NVIDIA Corporation.

![rtxdi_minimal: the Arcade lit by its emissive triangles through ReSTIR DI](docs/screenshots/rtxdi_minimal.jpg)

The Arcade at 1280x720, frame index 60, D3D12, from a Debug build (`build-rtxdi`). The dump is converted to the JPG by
clamping the HDR color to [0,1] and sRGB encoding it, as the blit to the sample's 8-bit sRGB swapchain shows it:

```
build-rtxdi/bin/rtxdi_minimal.exe -dx12 -test -width 1280 -height 720 -dumpFrame 60 -dumpPath rtxdi_minimal_hdr.bin
```

`streamline_demo` is a port of NVIDIA's [Streamline Sample](https://github.com/NVIDIA-RTX/Streamline_Sample)
(2.12.0): the Sponza-plus scene with the ray traced (or deferred) lighting frame and the Streamline features DLSS
Super Resolution, DLSS Ray Reconstruction, DeepDVC, Reflex (with PC Latency) and DLSS Frame Generation, on D3D12
and Vulkan. The sample is under the NVIDIA RTX SDKs License, so (as with RTXCR and RTXPT) nothing of it is copied:
`-DSTREAMLINE_SAMPLE_DIR=<checkout>` makes its ray-gen HLSL compile in place (`shaders/streamline_demo.cfg`) and
its scene load from there. The Streamline SDK 2.12.0 (MIT) release zip (~232 MB) is fetched at configure time by
the `streamline` / `release-streamline` presets (`WITH_STREAMLINE`); its plugins and the NGX DLLs are copied to
`bin/streamline` (with their license files) and never committed. It needs an RTX GPU; a feature the GPU or
driver lacks is reported at startup with the reason, and its controls in the UI are greyed out with it:

```
cmake --preset streamline -DSTREAMLINE_SAMPLE_DIR=E:/Gits/Streamline_Sample
cmake --build --preset streamline --target streamline_demo
build-streamline/bin/streamline_demo.exe -dx12 -dlss 3 -reflex 1 --scene E:/Gits/Streamline_Sample/media/sponza-plus.scene.json
```

Switches: `-noRT` (deferred lighting), `-aa none|taa`, `-pauseAnimation`, `-dlss <mode>` (DLSS-SR, the sample's
`-DLSS_mode` numbers), `-dlssRR <mode>` (DLSS-RR; anti-aliasing stays off under it), `-deepdvc`, `-reflex 0..2`
and `-reflexFpsCap <n>`, `-dlssg 2..4` (frame generation multiplier; it forces Reflex on), `-slDisable` (no
Streamline: every feature reports unsupported), `-slLog` (Streamline's log) and `-width`/`-height` (1920x1080
default). The UI has the lighting and anti-aliasing settings, the DLSS-SR and DLSS-RR modes, DeepDVC (intensity,
saturation boost), Reflex (mode, frame rate cap, its latency) and DLSS-G (on/off, multiplier, its state; it holds
Reflex at low latency at least). Latewarp is not in the public Streamline 2.12.0 (no `sl.latewarp.dll` or
`sl_latewarp.h`), so it is not included (no switch; the startup log lists its status only); NIS is not included
either.

The parity with the original sample was measured offline, against its frames dumped by a locally patched build
(same checkout), on both APIs: ray traced, deferred and TAA within 0.27% of pixels over 8/255, DLSS-SR 0.25%
(D3D12) / 0.62% (Vulkan), DLSS-RR 0.28% / 0.42%, DeepDVC 0.23% / 0.29%. `-test` (`streamline_demo.*` in CTest) is
headless: it checks that the features ran (DLSS-SR, DLSS-RR and DeepDVC evaluated every frame, Reflex's options
taken and its sleep every frame) plus the frame's statistics (lit, the robot, saturated colors), saving the frame
as `streamline_demo_<mode>_<api>.png`. DLSS Frame Generation acts only on a presented swap chain:
`streamline_demo.hidden_dlssg.*` runs it on a hidden window's swap chain and checks only that it is on and its
state ok; it was checked by hand in a visible window (Vulkan: 2x, status ok, Reflex about 7 ms). On Vulkan the Khronos validation layer's handle wrapping is turned off for Streamline's
devices (`VK_LAYER_UNIQUE_HANDLES=false`: Reflex talks to the driver around the loader), and Donut re-creates the
window surface after the device so that DLSS-G finds the window. Known: under `-debug` the DeepDVC and DLSS-G
plugins leave a few NGX buffers alive at `vkDestroyDevice`, as in the sample. This software contains source code
provided by NVIDIA Corporation.

| Ray traced lighting, no upscaling | DLSS Super Resolution (`-dlss 3`, 1280x720 to 1920x1080) |
| --- | --- |
| ![streamline_demo: Sponza-plus with ray traced lighting](docs/screenshots/streamline_demo.jpg) | ![streamline_demo: the same frame upscaled by DLSS Super Resolution](docs/screenshots/streamline_demo_dlss.jpg) |
| **DLSS Ray Reconstruction (`-dlssRR 3`, 1280x720 to 1920x1080)** | **Deferred lighting (`-noRT`)** |
| ![streamline_demo: the same frame denoised and upscaled by DLSS Ray Reconstruction](docs/screenshots/streamline_demo_dlssrr.jpg) | ![streamline_demo: the same frame with deferred lighting](docs/screenshots/streamline_demo_deferred.jpg) |

Frame 120 of the `-test` runs above, D3D12, from a Debug build (`build-streamline`), saved at 1920x1080 and scaled
down to 1280x720 for this page:

```
build-streamline/bin/streamline_demo.exe -dx12 -debug -test -width 1920 -height 1080 --scene E:/Gits/Streamline_Sample/media/sponza-plus.scene.json -dlss 3 -testOutput streamline_demo_dlss_dx12.png
```

Without those checkouts, `tools/fetch_media.py` gets just the files the build reads (see
[Media without the sample checkouts](#media-without-the-sample-checkouts)).

## Repository layout

```
native_ts_graphics/
├── CMakeLists.txt        # the TSLANG language, Donut, and one add_tslang_example() per example
├── CMakePresets.json     # default, release, dlss, android-x86_64, android-arm64, android-arm32
├── cmake/                # CMake language support for .ts (CMakeDetermineTSLANGCompiler.cmake, ...)
├── core/                 # donut.ts (TypeScript classes) over donut_interop.cpp (flat C API over Donut);
│                         # nvrhi.ts: NVRHI's interfaces, called directly
├── examples/             # one .ts file per example
├── shaders/              # HLSL shaders and ShaderMake configs, compiled to DXIL, DXBC and SPIR-V
├── media/                # small assets shipped with the repository
├── patches/              # local patches to Donut, NVRHI and GLFW
├── tools/                # Android build/test script, smoke test, screenshot capture, asset tools
└── external/
    ├── Donut             # NVIDIA Donut (submodule)
    └── ...               # opt-in submodules: sample repositories, RTX SDKs (see External assets)
```

## How the TypeScript build works

The project registers a CMake *language* (`TSLANG`) that:

- owns its own source extension (`.ts`),
- is built with **tslang --emit=obj**,
- produces `.obj` files that CMake links automatically alongside regular C++.

CMake then handles dependency tracking and incremental builds for `.ts` sources the same way it
does for `.cpp`.

- `enable_language(TSLANG)` runs `CMakeDetermineTSLANGCompiler.cmake`, which finds `tslang`, then
  loads `CMakeTSLANGInformation.cmake`, which registers the compile rule
  (`CMAKE_TSLANG_COMPILE_OBJECT` — *tslang --emit=obj*).
- Because `CMAKE_TSLANG_SOURCE_FILE_EXTENSIONS` contains `ts`, any `.ts` source is routed to
  tslang and compiled to a `.obj`.
- That `.obj` is added to the target and linked with the C++ objects using the C++ linker
  (`CMAKE_TSLANG_LINK_EXECUTABLE`).
- Change one example's `.ts` and only it recompiles.
- tslang can't write a depfile, so the files a `.ts` imports or references aren't tracked for it:
  list them as its `OBJECT_DEPENDS`, as `CMakeLists.txt` does for `core/`.

The examples can also run under tslang's JIT, against the shared build of the interop layer
(`run_jit.bat examples/<name>.ts [-- args]` does this from the repo root):

```
tslang --emit=jit --shared-libs=build/bin/donut_interop_shared.dll examples/basic_triangle.ts -- -dx12
```

- Program arguments go after `--`.
- The JIT caches each compiled module in a `__jit` folder next to its source (ignored by git). A
  module is compiled again when it, a file it imports, its options or tslang change. Needs
  pre-alpha94 or later: pre-alpha93's cache crashed a run that compiled two or more modules
  ([TypeScriptCompiler#548](https://github.com/ASDAlexander77/TypeScriptCompiler/pull/548)).
- The shared library also holds the C++ modules some examples link (`core/sdkmesh.cpp`,
  `core/meshlet_model.cpp`, `examples/memory_management/paged_images.cpp`, ...), and applies the D3D12 Agility SDK
  runtime from `bin/D3D12` (the executables that need it opt in through their exports, which
  `tslang.exe` doesn't have).

### Passing flags

```cmake
set(CMAKE_TSLANG_FLAGS "--opt_level=3")                       # global
set_source_files_properties(mycode.ts PROPERTIES
    COMPILE_OPTIONS "--define;TSLANG=1")                      # per-file
```

### Using it without a first-class language

If you don't need a first-class language, either:

- Mark a file as an already-built object and just link it:
  `set_source_files_properties(mycode.obj PROPERTIES EXTERNAL_OBJECT TRUE GENERATED TRUE)`
  and add it to `add_executable`, producing it with `add_custom_command`; or
- Compile a differently-named file *as C++*:
  `set_source_files_properties(mycode.tslang PROPERTIES LANGUAGE CXX)`.

Use the `TSLANG` language setup when `.ts` is a source type you compile often and want CMake to
treat as first-class.

## Calling NVRHI directly

The examples reach Donut and NVRHI through `core/donut_interop.cpp`, a flat C API. `core/nvrhi.ts`
skips it for NVRHI's interfaces: `nvrhi.IDevice`, `ICommandList`, `IBuffer`, `ITexture` and every
other `nvrhi::I*` class are tslang `@cpp` classes, laid over the C++ objects. A method call goes
through the C++ object's own vtable. Donut's handles are the same objects' pointers, so the two mix:
`<nvrhi.IBuffer><Opaque>bufferHandle` and back.

The vtables and some struct layouts depend on the C++ ABI, so the `nvrhi` namespace is four
modules, as tslang's default library is `lib.ts` and `lib.<os>.ts`:

| Module | Holds |
| --- | --- |
| `core/nvrhi_types.ts` | the constants, and the records methods return, the same for every ABI |
| `core/nvrhi_classes.win32.ts`, `.linux.ts` | the classes and the structs they take for each ABI, generated by `tools/gen_nvrhi_classes.py` |
| `core/nvrhi_abi.win32.ts` | debug names: `std::string`s made as MSVC x64's release CRT lays them out |
| `core/nvrhi_abi.linux.ts` | the same for libc++ (Android's clang, x86-64 and AArch64) |
| `core/nvrhi.ts` | the functions; it imports `./nvrhi_abi` (which imports `./nvrhi_classes`), which tslang resolves to the target's files |

An example imports `../core/nvrhi` and lists `${NVRHI_TS_SOURCES}` in its `add_tslang_example`
sources. This needs a tslang newer than pre-alpha99, whose tsbindgen lays out `std::string` and
`static_vector` fields.

```ts
import { nvrhi } from "../core/nvrhi";

const device = <nvrhi.IDevice>app.getNvrhiDevice();
const commandList = nvrhi.createCommandList(device, nvrhi.commandListParameters());
if (commandList) {
    commandList.open();
    nvrhi.setComputeState(commandList, nvrhi.computeState(pipeline, bindingSet));
    commandList.dispatch(1, 1, 1);
    commandList.close();
    nvrhi.executeCommandList(device, commandList);
    commandList.Release();
}
```

- **Generated classes.** `python tools/gen_nvrhi_classes.py` writes `core/nvrhi_classes.<os>.ts`
  with tsbindgen (shipped with tslang), which takes each method's `@slot` from clang's vtable layout
  for the ABI: MSVC x64, and Android's clang (it generates x86-64 and AArch64 and checks they
  agree but for plain `char`'s sign; needs the Android NDK). Run it after updating NVRHI or tslang,
  and commit the output; don't edit it. tsbindgen also lays out every struct the classes take, in
  the ABI's layout: `BufferDesc`'s `debugName` is the C++ library's `std::string`
  (`basic_string_char`), `ComputeState`'s `bindings` a `static_vector8<IBindingSet | null>` (its
  elements, then `current_size`), `ComputePipelineDesc`'s `CS` a `RefCountPtr<IShader>`. The
  script writes a template's specializations, which tsbindgen lays out one by one, as one generic
  tuple: `vector<T>` (each C++ library's `std::vector`), `static_vector8<T>` and
  `static_vector16<T>` (tslang has no type of N elements), `RefCountPtr<T>`. Those are nested
  tuples, so a literal nests too (`nvrhi.computeState()`). A `std::vector` field
  (`BindingLayoutDesc`'s and `BindingSetDesc`'s items) points at a tslang array's elements, for
  the call only: `nvrhi.stdVector()` makes it, as `nvrhi.createBindingLayout()` and
  `createBindingSet()` do. It needs tsbindgen pre-alpha102 or newer, which binds the methods
  taking a struct by value too.
- **Signatures.** An object returned by value is a tuple with its layout: `RefCountPtr<T>`
  (`@cppnontrivial`, as it has a destructor) and `nvrhi::Object`. tslang passes the hidden pointer
  each ABI returns it through; `nvrhi.createBuffer()` and the other functions unwrap it. A struct
  passed by reference is a `Ref` to a tuple with the C++ layout (`BufferDesc`, `TextureDesc`,
  `ComputePipelineDesc`, `ComputeState`, ...). That layout depends on the C++ build (`std::string`'s
  on the CRT's debug or release build), so `nvrhi.layoutMatches()` compares the tuples' sizes with the C++ ones. A
  struct passed by value is its tuple, which tslang passes as each ABI does: MSVC a struct of 8
  bytes in a register and a bigger one by a pointer to a copy, the Itanium ABI one of up to 16
  bytes in registers (the `TextureSubresourceSet` of `clearTextureFloat`,
  `clearDepthStencilTexture`, `clearTextureUInt`, `beginTrackingTextureState`, `setTextureState`
  and `getNativeView`, the `nvrhi::Object` of `createHandleForNativeTexture`,
  `createHandleForNativeBuffer` and `createSamplerFeedbackForNativeTexture`); and so is a small
  struct returned in registers (`queryCoopVecMatMulFormatSupport`'s three `bool`s).
- **Callbacks.** `nvrhi.IMessageCallback` goes the other way: a `@cpp` class extending it
  whose `message()` has a body is an object NVRHI calls, through the vtable tslang makes for it.
  Pass it to `Donut_SetNvrhiMessageCallback` before creating the app, and keep it in a global
  while the device lives. `Donut_LogNvrhiMessage` passes a message on to Donut's logging.
  `nvrhi_direct` does this.
- **Platform.** `nvrhi.supported()` says whether the build has one of the two ABIs (MSVC x64,
  Android's clang on x86-64 or AArch64) and their layouts: code that also runs elsewhere keeps
  another path.

`headless` calls NVRHI directly where `nvrhi.supported()`, as the C++ sample does, and through
Donut's wrappers elsewhere or with `-donut`. CTest runs both: `headless.<api>` and
`headless.donut.<api>`.

`nvrhi_direct` is a headless test of every bound method, not a sample; on Android it runs through
`adb shell`, as `headless` does. One command list:
1. uploads numbers into a buffer and clears another;
2. runs a compute shader over the uploaded numbers, its shader (from the bytecode ShaderMake
   compiled), binding layout, binding set and pipeline made directly;
3. copies the three into a readback buffer, the last copy with hand-made barriers;
4. clears a texture, then draws a triangle into its left half with a graphics pipeline made
   directly (a framebuffer over the texture, vertex and pixel shaders, the render state with no
   depth test and no culling, a viewport and its scissor rectangle);
5. draws an indexed quad into its top right quarter from a vertex buffer (an input layout of
   position and texture coordinates), sampling a 2 x 2 texture uploaded with `writeTexture` through
   a point sampler, scaled by a constant buffer: one texel a pixel. Its bottom right quarter is as
   cleared;
6. copies the texture into another, and that into a staging texture (two of `copyTexture`'s
   overloads), which it maps to read the pixels back, row by row (`mapStagingTexture`'s row pitch).

A second command list tests the depth test: a framebuffer of a color and a D32 depth texture, the
depth cleared to 1 (`clearDepthStencilTexture`), and the default render state (Less, depth writes).
One draw of a near quad over the left half, then a far triangle over the whole texture: the left half
keeps the near one's color. A third tests the blend state: a half transparent color drawn over a
cleared texture, alpha blended (SrcAlpha, InvSrcAlpha) into one half and added (One, One) into the
other under a write mask of red and blue. A fourth sets push constants (a binding layout and set
of 16 bytes for the pixel shader) before each of two draws, a color for each half. A fifth draws
indirectly (`drawIndirect`), from arguments the command list writes into a buffer: from offset
16 into one half, and from offset 0, no instance, into the other, which stays as cleared. A sixth
dispatches the compute pipeline indirectly (`dispatchIndirect`) the same way: from offset 12 into
one output buffer, and from offset 0, no group, into another, which stays as cleared. A seventh
uploads a texture through a staging texture the CPU writes (`mapStagingTexture` for writing,
`copyTexture`'s third overload) and reads it back, pixel for pixel. An eighth draws into two
render targets at once (a framebuffer of two color textures, `SV_Target0` and `SV_Target1`). A
ninth draws a triangle into a texture of 4 samples a pixel, its edge through the centers of the
diagonal's pixels, and resolves it (`resolveTexture`): the diagonal half covered, as 2 of the
standard sample positions are. A tenth times its work with a timer query (`beginTimerQuery`,
`endTimerQuery`, `getTimerQueryTime`) and waits for it with an event query (`setEventQuery`,
`waitEventQuery`) instead of `waitForIdle`. An eleventh tests the stencil test: a D32S8 texture's
stencil cleared to 0 (`clearDepthStencilTexture`), set to 1 over one half by a draw writing no
color, then a draw over everything where the stencil is 1, which colors that half only. A
twelfth draws two instances of a quad in one draw, their offsets and colors instance attributes
(`isInstanced`) from a vertex buffer: one in each half. A thirteenth has a compute shader write
every pixel of a texture through a UAV (`isUAV`, a `Texture_UAV` binding) and reads it back. A
fourteenth has one read a structured buffer (`structStride`) into a raw buffer (`canHaveRawViews`).
A fifteenth fills each mip level of each array slice of a texture array with `writeTexture`, reads
each back through a staging texture mapped a subresource at a time, and copies one mip level of one
array slice into a region of another texture.

Then one test for each of these, each with a command list of its own but the format query:
- `clearTextureUInt`: an R32_UINT texture with UAVs cleared whole, then its second mip level alone,
  and read back exactly;
- a texture's states tracked by hand, with automatic barriers off: a texture with no initial state,
  `beginTrackingTextureState`, `setTextureState` and `commitBarriers` around a clear,
  `setPermanentTextureState`, and `getTextureSubresourceState` after each;
- the same for a buffer: `beginTrackingBufferState`, `setBufferState` around a write and a copy,
  `setPermanentBufferState`, `getBufferState`;
- resources placed in heaps: a virtual buffer and texture (`isVirtual`), their memory requirements
  (a `MemoryRequirements` returned by value), `createHeap` and `IHeap::getDesc`,
  `bindBufferMemory` at an offset and `bindTextureMemory`;
- indexed indirect draws (`drawIndexedIndirect`), as the indirect draws above, through an index
  buffer;
- `queryFormatSupport` of a color, a depth and an integer format;
- two command lists in one `executeCommandLists`, run in order;
- a command list lifetime tracker (`createCommandListLifetimeTracker`,
  `CommandListParameters::lifetimeTracker`, `runGarbageCollection`);
- shader specialization (`createShaderSpecialization`, Vulkan only, as `queryFeatureSupport`
  says): a compute shader's constant set to another value;
- a bindless descriptor table: `createBindlessLayout`, `createDescriptorTable`,
  `resizeDescriptorTable`, `writeDescriptorTable`, `getBindlessDesc`,
  `getFirstDescriptorIndexInHeap`, and a compute pipeline of a binding layout and the bindless
  layout reading the table's buffers by index;
- native views (`getNativeView`: a view per subresource set, kept);
- handles of API objects (`createHandleForNativeTexture`, `createHandleForNativeBuffer`), written
  through and read back through the original handles;
- `queryMemoryRequirements` of a buffer (NVRHI reports buffers', not textures');
- queries reset (`resetEventQuery`, `resetTimerQuery`) and used again;
- the compute queue (it asks Donut for one, and does without where the device has none): a
  dispatch there, the graphics queue waiting for it (`queueWaitForCommandList`);
- UAV barriers turned off (`setEnableUavBarriersForBuffer`, `setEnableUavBarriersForTexture`);
- a binding set's resources put in their states at once (`setResourceStatesForBindingSet`);
- indexed indirect draws with a count from a buffer (`drawIndexedIndirectCount`, where the device
  counts them: D3D12, Vulkan's `drawIndirectCount`);
- mesh shaders, where the device has them: both of `createMeshletPipeline`'s overloads,
  `setMeshletState`, `dispatchMesh`, `dispatchMeshIndirect` and `dispatchMeshIndirectCount`, a
  quarter each;
- a tiled texture, where the device has them: `getTextureTiling`, one tile mapped by
  `updateTextureTileMappings`, cleared and read back;
- sampler feedback, where the device has it (D3D12): `createSamplerFeedbackTexture` and
  `createSamplerFeedbackForNativeTexture`, `clearSamplerFeedbackTexture`,
  `setSamplerFeedbackTextureState`, a pixel shader writing feedback of two mip levels, and
  `decodeSamplerFeedbackTexture` into a buffer read back;
- ray tracing, where the device has it: a bottom level acceleration structure of a triangle
  (`createAccelStruct`, `buildBottomLevelAccelStruct`, `compactBottomLevelAccelStructs`,
  `getDeviceAddress`); three top level ones, built from an `InstanceDesc`
  (`buildTopLevelAccelStruct`), copied (`copyRaytracingAccelerationStructure`), and placed in a heap
  (`queryTopLevelAccelStructPrebuildInfo`, `getAccelStructMemoryRequirements`,
  `bindAccelStructMemory`) and built from a buffer of instances
  (`buildTopLevelAccelStructFromBuffer`); a shader library (`createShaderLibrary`, `getShader`), a
  ray tracing pipeline and shader tables with a ray generation, miss, hit group and callable
  entry (and their `clear*` methods); `setRayTracingState` and `dispatchRays` through each top
  level structure;
- opacity micromaps, where the device has them: an array of two (`createOpacityMicromap`,
  `buildOpacityMicromap`), one transparent and one opaque, in a bottom level structure of two
  triangles traced through: the transparent one's rays miss;
- cooperative vectors: the queries (`queryCoopVecFeatures`, `queryCoopVecMatMulFormatSupport`,
  `queryCoopVecTrainingFormatSupport`, `getCoopVecMatrixSize`), and where the device has them a
  matrix converted to the inferencing-optimal layout and back (`convertCoopVecMatrices`);
- ray tracing clusters, where the device has them (Vulkan's `VK_NV_cluster_acceleration_structure`;
  D3D12's need NVAPI): `getClusterOperationSizeInfo` and `executeMultiIndirectClusterOperation`
  getting a cluster acceleration structure's size from indirect arguments.

The tests of what a device may not have say "not tested" when it doesn't. Headless devices are
made with the core features windowed ones are (Vulkan's `drawIndirectCount` and sparse residency
among them), and with Vulkan's cooperative vectors, and opacity micromaps with ray tracing.

`isAftermathEnabled` and `getAftermathCrashDumpHelper` are checked with the device.

It checks what it reads. On the way it also checks:
- the graphics API, the native objects and queues;
- reference counting, the descs NVRHI keeps and the struct layouts, and debug and entry point
  names, which it reads from NVRHI's `std::string`s byte by byte (`nvrhi.stdStringIs`);
- NVRHI's messages, which go through an `IMessageCallback` implemented in tslang. With `-debug`,
  it provokes a validation error and checks that NVRHI called the callback.

## Memory model

The default library is compiled separately for each memory model, and a program has to link
the build matching the model it was compiled with. One variable drives both:

```
cmake --preset default -DTSLANG_MEMORY_MODEL=rc
```

It selects `defaultlib/lib/<target>/<debug|release>/<model>` (on Windows
`defaultlib/lib/x86_64/pc/windows/msvc/release/gc`, as `tslang --print-default-lib-dir=lib` names
it) as the link directory and adds `-mm=<model>` to the compile flags, so the two cannot disagree.
Valid values are `gc` (default), `rc`, `own` and `none`; only `gc` links Boehm. `own` is the
single-owner model: each value has one owner and ownership mistakes are compile errors. Every
example builds and passes its tests under it (the `default-own` preset, `build-own`), and CI builds
it on each pull request so a change that breaks it fails there.

## Android

The `android-x86_64` (emulator), `android-arm64` (devices) and `android-arm32` (32-bit devices,
`armeabi-v7a`) presets cross-compile with the Android NDK for API 29, Vulkan only. `tools/android.py` builds them, starts an emulator, and runs
and tests the examples on it; what it does by hand is under *Without the script*.

### What to install

- the Android NDK (r30 is the one tested), in `ANDROID_NDK_HOME`;
- the Android SDK, in `ANDROID_HOME` (or next to the NDK): platform-tools, build-tools,
  platform 29, and for an emulator the emulator, an x86_64 system image and a virtual device:

  ```
  sdkmanager "platform-tools" "build-tools;35.0.0" "platforms;android-29" "emulator" "system-images;android-34;google_apis;x86_64"
  avdmanager create avd -n api34_x86_64 -k "system-images;android-34;google_apis;x86_64"
  ```

  The API 34 Google APIs image also runs arm64 apps, translated (simple ones: `feature_demo`
  crashes the emulator);
- a JDK (17 or later) for signing, in `JAVA_HOME` (or in `jdk/` next to the SDK);
- Python 3, and the Vulkan SDK (`VULKAN_SDK`) for DXC;
- tslang with its Android libraries, `<tslang>/android/<abi>/lib`.

Shaders are compiled at build time by ShaderMake, which has to run on this machine, so the
Android build takes the desktop build's `build-release/bin/ShaderMake.exe` (or
`DONUT_HOST_SHADERMAKE`). The script builds it if it isn't there, in the Visual Studio
environment.

### Build and test

```
python tools/android.py build
python tools/android.py emulator
python tools/android.py test
```

- `build` configures `build-android-x86_64` if it isn't, and builds the headless tests
  (`headless`, `nvrhi_direct`) and every example's APK, `bin/<example>.apk`; name examples to build only theirs
  (`build basic_triangle vertex_buffer`), and `--abi arm64` builds for devices.
- `emulator` starts the newest virtual device (`--avd <name>` picks one, `--no-window` hides
  it) unless a device is connected, and waits for it to boot. `adb emu kill` stops it.
- `test` runs the headless tests, then installs and starts each example: it has to be running after 20 s
  (`--seconds`), and to close without a crash on Back. Screenshots and logs go to
  `build-android-x86_64/android-test`. With no examples named, it tests the ones that run on the
  emulator: 65 of them (`EMULATOR_EXAMPLES` in `tools/android.py`). Its Vulkan is the host GPU's, through
  the emulator's graphics passthrough, which exposes fewer extensions than the GPU has, so the
  others, which need ray tracing, mesh shaders, variable rate shading, conditional
  rendering, push descriptors, descriptor buffers, sparse or reserved resources and the like, stop
  at once with a message saying what the device lacks (`test` reports them as failures; they
  are for devices).
- `ctest` runs CTest's Vulkan tests on the device: the headless tests, then each example's
  `-test` (with its CTest arguments, passed in the activity's `args` extra), PASSED when it
  prints "Test PASSED" and exits with 0, SKIPPED when it exits with 77 (the device lacks a
  feature it needs, see `unsupported` in `core/test_check.ts`). Name regular expressions to run
  only those (`ctest bokeh "^simple_"`); `--timeout` is each test's limit (300 s). Logs go to
  `build-android-x86_64/android-ctest`. On the emulator started without its window, Vulkan is
  llvmpipe (Mesa's software renderer): it divides exactly where GPUs approximate, which a few
  checks allow for (`simple_compute`).
- `run <example>` installs and starts one and follows its log (Ctrl+C stops following);
  `--screenshot shot.png` takes a screenshot instead. `headless` runs the headless tests alone (`headless`, `nvrhi_direct`, through `adb shell`).

`test`, `run` and `headless` start an emulator themselves if no device is connected; with more
than one, pass `--serial`. On a phone: enable USB debugging, `build --abi arm64`, and
`test --abi arm64 <examples>`.

`--abi arm32` builds `armeabi-v7a`. It needs a tslang release carrying the armeabi-v7a collector,
async runtime and default library (`android/armeabi-v7a/lib`, `defaultlib/lib/arm`). It has no
`headless` or `nvrhi_direct`: tslang cannot call C++ vtables that return structs on 32-bit ARM, so
`core/nvrhi.ts` is not built there (the other examples go through Donut's wrappers). Donut needs
Vulkan 1.3, which many 32-bit-only devices lack (a Galaxy Tab A 10.1 reports 1.1: the app starts,
creates its Vulkan instance and stops there). So far it has only been built and started on that
device: no frame has been rendered on 32-bit ARM, and only `basic_triangle` has been built.

### How the examples run

Each example is an app, `<example>_apk` (not built by default): `bin/<example>.apk`, a
NativeActivity running `lib<example>.so` (the example with `core/android_main.cpp`), with its
shaders and the media its `add_tslang_example(<example> MEDIA ...)` lists (the files and folders
of `media/` it reads), signed with a debug key made in the build folder (an app installed from
another build folder has to be uninstalled first; the script does that). Packaging
(`tools/package_apk.py`) needs the SDK's build tools and platform 29 (`ANDROID_HOME`, or the SDK
next to the NDK, or `ANDROID_SDK_DIR`), a JDK (`JAVA_HOME`, or `ANDROID_JAVA_HOME`) and Python.
`rt_reflections` has no APK that builds: it is D3D12-only.

The window is the activity's, through GLFW's Android platform
(`patches/glfw-android-platform.patch`): one finger drives the mouse cursor and left button
(look around, orbit), Back is Escape, and the display density is the content scale. Two fingers
navigate a 3D view through the input the cameras already read: their centre is the cursor with the
middle button down (pan), spreading or pinching scrolls (zoom) and, past a dead zone, holds W/S
(forward/back); moving their centre holds D/A (right/left) and E/Q (up/down) until they come back
or are lifted. What the examples print goes to logcat
under their name. An example runs once per process: Back, or the activity leaving the screen,
closes it and the process exits. Their shaders and media are extracted into the app's storage on
the first start after an install.

The default library comes from tslang's tree for the Android triple; the collector and the async
runtime from `<tslang>/android/<abi>/lib` (`TSLANG_ANDROID_LIB_DIR`).

### Without the script

With `ANDROID_NDK_HOME` set, and `adb` and `emulator` (the SDK's `platform-tools` and `emulator`)
on the `PATH`:

```
cmake --preset android-x86_64
cmake --build --preset android-x86_64 --target headless basic_triangle_apk

emulator -avd api34_x86_64 -no-audio -no-boot-anim
adb wait-for-device

adb install -r build-android-x86_64/bin/basic_triangle.apk
adb shell am start -n org.native_ts_graphics.basic_triangle/android.app.NativeActivity
adb logcat -s basic_triangle DEBUG
adb exec-out screencap -p > shot.png
adb shell am force-stop org.native_ts_graphics.basic_triangle
```

`headless` needs no window and runs as a plain executable, next to its shaders as in `bin/`:

```
adb shell mkdir -p /data/local/tmp/native_ts_graphics/shaders
adb push build-android-x86_64/bin/headless /data/local/tmp/native_ts_graphics/
adb push build-android-x86_64/bin/shaders/framework build-android-x86_64/bin/shaders/headless /data/local/tmp/native_ts_graphics/shaders/
adb shell "cd /data/local/tmp/native_ts_graphics && chmod +x headless && ./headless"
```

It prints `Test PASSED`. A native crash shows in logcat under `DEBUG`; the APKs hold a stripped
library, and the build folder's `android/<example>/lib<example>.so` keeps the symbols for
`ndk-stack -sym build-android-x86_64/android/<example>`.

## Tests

Examples with a test mode run headless under CTest, on D3D12 and Vulkan with the debug layers:

```
ctest --test-dir build
ctest --test-dir build -R meshlet_render -L vk --output-on-failure
```

`<example> -test` creates the device without a window, renders a fixed number of frames at a fixed
time step into offscreen back buffers, reads the last one back and checks it (the clear color where
nothing is drawn, where the geometry lands, what it is shaded with), printing `Test PASSED` or
`Test FAILED: <why>`; `-testOutput <file.png>` also saves that frame. A test fails on a non-zero
exit code or an error line from Donut, NVRHI or the API's validation layer. `headless` (and
`headless.donut`, its Donut path) and `nvrhi_direct` are tests too. The checks share
`core/test_check.ts` (`TestCheck`: the frame and GPU buffers read back, corners, color counts); some
read the example's own results too, as `compute_nbody_collisions.head_on` does: two heavy centers
meeting head on, whose bounce keeps the momentum only if the compute passes are separated by UAV
barriers (`patches/nvrhi-uav-barriers-same-binding-set.patch`). An example that needs a feature
the device lacks (ray tracing, mesh shaders, sparse resources...) prints `Test SKIPPED: <why>` and
exits with 77, which CTest reports as skipped (`unsupported` in `core/test_check.ts`).

### Software rendering

The tests also run without a GPU, much more slowly, and software renderers are stricter than GPU
drivers about what the spec leaves undefined (lavapipe found bokeh's viewport index past the
pipeline's viewport count, `patches/nvrhi-vulkan-viewport-count.patch`):

- D3D11 and D3D12: set `DONUT_SOFTWARE_ADAPTER=1` and the device is created on DXGI's software
  adapter, WARP (Microsoft Basic Render Driver), DXR included.
- Vulkan: point the loader at Mesa's lavapipe (for instance from
  [mesa-dist-win](https://github.com/pal1000/mesa-dist-win)) with
  `VK_DRIVER_FILES=<mesa>\x64\lvp_icd.x86_64.json`.

```
$env:DONUT_SOFTWARE_ADAPTER = "1"; ctest --test-dir build -L dx12
```

What a software renderer can't do is reported as skipped; where it rounds or divides otherwise than
GPUs, a few checks allow for it (`simple_compute`).

### Media without the sample checkouts

`tools/fetch_media.py <folder>` fetches just the files the build reads from the external sample
repositories ([External assets](#external-assets)) as sparse clones at the commits in
`tools/media.json`, Git LFS objects included, and prints the `-D` options pointing CMake at them;
`tools/media_manifest.py [build folder]` regenerates `media.json` from a configured build after
what the build copies changes. Donut-Samples' media (`DONUT_SAMPLES_MEDIA_DIR`) isn't in it.

### Smoke tests and screenshots

Two scripts open real windows instead:

```
pwsh -File tools/smoke_examples.ps1 [-Examples basic_triangle,compute_nbody] [-Apis dx12,vk]
pwsh -File tools/capture_screenshots.ps1 [-Examples basic_triangle,compute_nbody] [-Api dx12]
```

`smoke_examples.ps1` starts each built example on each API with the debug layers and reports
crashes and validation errors. `capture_screenshots.ps1` regenerates the gallery images in
`docs/screenshots`. Both open real windows: leave the desktop alone while they run, as an example
renders only while its window has focus.

## Releases

Pushing a `v*` tag runs `.github/workflows/release.yml`: every example is built in Release on Windows
x64 and Linux x64 (Ubuntu 24.04, GCC 14), under each memory model (`gc`, `rc`, `own`), once as the
`base` build and once per NVIDIA SDK family, and the archives
(`native_ts_graphics-<tag>-<os>-x64-<variant>-<mm>.zip` / `.tar.gz`, made by `tools/package_release.py`
from `bin/`) are published as the tag's GitHub release. Running the workflow by hand, or a pull request
that edits it, builds the same archives as workflow artifacts only.

| Variant | Adds | Platforms |
| --- | --- | --- |
| `base` | every example, no NVIDIA SDK code (`WITH_OMM_SDK=OFF`) | Windows, Linux |
| `omm` | `opacity_micromaps -bake` (Opacity Micro-Map SDK) | Windows |
| `dlss` | DLSS in `feature_demo` (and DLSS 5 / DLSS-NR on Windows) | Windows, Linux |
| `streamline` | `streamline_demo` | Windows |
| `rtxcr`, `rtxdi`, `rtxmg` | that RTX SDK's example(s), checked out from `external/` without assets | Windows, Linux |
| `rtxpt` | `rtxpt` (its sources are Windows-only) | Windows |

Every archive but `base` contains software under the NVIDIA RTX SDKs License (or the SDK's own
license): it carries `NOTICE.txt` (`tools/release/NVIDIA_NOTICE.txt`) and the license files of every
SDK and library the build fetched under `licenses/`. Under `own`, the SDK variants build with
`TSLANG_OWN_MEMORY_MODEL_FALLBACK=count`. The Linux executables need the system's Vulkan loader and
libcurl (`libvulkan1`, `libcurl4`), and `rtxmg_demo` TBB (`libtbb12`).

## Credits

- [NVIDIA Donut](https://github.com/NVIDIA-RTX/Donut), [NVRHI](https://github.com/NVIDIA-RTX/NVRHI)
  and [Donut-Samples](https://github.com/NVIDIA-RTX/Donut-Samples)
- [Khronos Vulkan-Samples](https://github.com/KhronosGroup/Vulkan-Samples) and [LunarG VulkanSamples](https://github.com/LunarG/VulkanSamples)
- [Microsoft DirectX-Graphics-Samples](https://github.com/microsoft/DirectX-Graphics-Samples)
  and [Xbox-ATG-Samples](https://github.com/microsoft/Xbox-ATG-Samples)
- [NVIDIA DXR Tutorials](https://github.com/NVIDIAGameWorks/DxrTutorials)
- [NVIDIA RTX Path Tracing](https://github.com/NVIDIA-RTX/RTXPT) and its [NVIDIA Real-time Denoisers (NRD)](https://github.com/NVIDIA-RTX/NRD), both under the NVIDIA RTX SDKs License
- [NVIDIA RTXDI](https://github.com/NVIDIA-RTX/RTXDI) (its Minimal Sample), under the NVIDIA RTX SDKs License
- [NVIDIA RTX Character Rendering](https://github.com/NVIDIA-RTX/RTXCR) and [NVIDIA RTX Mega Geometry](https://github.com/NVIDIA-RTX/RTXMG), under the NVIDIA RTX SDKs License
- [NVIDIA Streamline Sample](https://github.com/NVIDIA-RTX/Streamline_Sample) (NVIDIA RTX SDKs License) and the [Streamline SDK](https://github.com/NVIDIA-RTX/Streamline) (MIT)
- [tslang, the TypeScript native compiler](https://github.com/ASDAlexander77/TypeScriptCompiler)

Each port keeps the original sample's algorithm and look; see the comment above its
`add_tslang_example` in `CMakeLists.txt` for what differs.
