[← README](../README.md)

# The Golden Line's RTX showcase (`golden_line -rtx`)

`golden_line -rtx` is an RTX showcase for the Golden Line: ray-traced shadows, reflections and lighting over
RTX Mega Geometry's cluster acceleration structures, denoised by DLSS Ray Reconstruction, with DLSS 5 on top
(not part of the original page; the design is in
[docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md](superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md)).

- [Build and run](#build-and-run)
- [Switches](#switches)
- [How it works](#how-it-works)
- [Cost](#cost)
- [Tests](#tests)
- [Without NVIDIA: the portable path (AMD)](#without-nvidia-the-portable-path-amd)

| | Raster | `-rtx` |
|---|---|---|
| The opening take | ![The opening take, rasterized](screenshots/golden_line_raster_opening.jpg) | ![The opening take with -rtx](screenshots/golden_line_rtx_opening.jpg) |
| The river under the viaduct (`-preset bridge`) | ![The river under the viaduct, rasterized](screenshots/golden_line_raster_bridge.jpg) | ![The river under the viaduct with -rtx](screenshots/golden_line_rtx_bridge.jpg) |

| | `-rtx` | `-rtx -dlss5` |
|---|---|---|
| The opening take | ![The opening take with -rtx](screenshots/golden_line_rtx_opening.jpg) | ![The opening take with -rtx and DLSS 5](screenshots/golden_line_rtx_dlss5.jpg) |

The pictures are D3D12 frames rendered at 2560x1440 and scaled to half, by `pwsh -File tools/capture_golden_line_rtx.ps1`.

## Build and run

```
cmake --preset release-rtx
cmake --build --preset release-rtx
build-release-rtx/bin/golden_line.exe -vk -rtx
```

- `release-rtx` (and the debug `default-rtx`) builds with DLSS, DLSS-NR and the D3D12 cluster API (the preview
  Agility SDK); `-rtx` on D3D12 needs Windows Developer Mode.

`-rtx` needs ray queries and DLSS-RR (an RTX GPU on D3D12 or Vulkan, `nvngx_dlssd.dll` beside the executable),
opacity micromaps (a `WITH_OMM_SDK` build; D3D12 raytracing tier 1.2 through the Agility SDK runtime, or
Vulkan's `VK_EXT_opacity_micromap`) and cluster acceleration structures (D3D12's raytracing preview, which
`-rtx` enables before the device and which needs Windows' Developer Mode, or Vulkan's
`VK_NV_cluster_acceleration_structure`), and throws elsewhere, D3D11 included.

## Switches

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

## How it works

### Acceleration structures and shadows

The streamed terrain chunks, the train's solid parts, the trees and the grass near the camera are in a
top-level acceleration structure rebuilt every frame (examples/golden_line/golden_line_rtx.ts), and the lit
shaders trace the sun's shadows from them with inline ray queries (`GL_RTX` in
shaders/golden_line_shadow.hlsli), one ray per pixel over the sun's disc; the structures still cast into the
shadow cascades.

### Terrain

The terrain is RTX Mega Geometry's (examples/golden_line/golden_line_rtxterrain.ts): each streamed chunk is
cut on the CPU into clusters of at most 256 triangles and vertices, whose cluster acceleration structures and
the chunk's cluster BLAS the GPU builds (core/clas.cpp, the cluster operations clustered_geometry uses), at
once for the chunks within 400 m of the camera and one more a frame ahead.

### Trees

The trees (examples/golden_line/golden_line_rtxtrees.ts) are written into the TLAS's instance buffer each
frame by a compute pass, placed as the draws place them: within 190 m as their full mesh, their leaves cut out
by opacity micromaps baked at start-up from the foliage's alpha by the Opacity Micro-Map SDK's GPU baker (the
micro-triangles they leave unknown alpha-tested by the rays), out to 960 m as their solid far caster; past
that, out to the raster's own 2900 m and thinned as its impostors are, the far casters again for the
reflection and lighting rays (their own instance mask: the shadows don't change).

### Grass

The grass, wheat, flowers and reeds within 52 m of the camera are RTX Mega Geometry's too
(examples/golden_line/golden_line_rtxgrass.ts): the clump meshes are cut once into cluster templates, and
every frame compute passes (`GRASS_RTX` in shaders/golden_line_grass.hlsl) bin the clumps the placement put in
view into 8 m tiles and write their vertices, swayed as the raster sways them and turned to the sun; the GPU
instantiates their clusters from the templates and builds a cluster BLAS per tile, and the rays cut the blades
out by the atlas' alpha.

### The frame: DLSS Ray Reconstruction

The frame is DLSS Ray Reconstruction's (examples/golden_line/golden_line_rtxframe.ts): no MSAA, the scene
drawn at DLSS-RR's render size with a jittered projection into the HDR target and two guides (albedo and
metalness, normal and roughness, written by the lit materials, shaders/golden_line_guides.hlsli), with the
depth and motion guides DLSS 5 uses (examples/golden_line/golden_line_guides.ts); DLSS-RR denoises,
anti-aliases and upscales it to the window's size, and the steam, the birds and the dust motes are drawn over
its output against the scene's depth brought up to that size, then the bloom, the tone mapping, DLSS 5
(`-dlss5`) and the HUD as before.

### Reflections

The water and the train's paint, brass, glass and lamps reflect by rays (GGX-sampled from their roughness, the
paint's up to 0.6), which hit the terrain, the train, the trees and the structures placed alone (the viaducts,
the bridges, the towns' buildings, in the TLAS for the reflections only) but not the grass, as the planar
mirror never showed it; the mirror pass is skipped while they're on.

### Ambient light

The ambient light comes from rays too: one cosine-distributed ray a pixel from the ground, the structures, the
train's paint and the trees (leaves and bark) keeps the raster's ambient where it reaches the sky and takes it
away where it hits something, whose own light (lit by the sun through its shadow ray) comes back as one
bounce, and none from a surface hit from behind. The grass (its crop depth already shades it), the coach
interiors (the glass is solid to the rays), the water, the glass and lamps, and the far trees' impostors keep
the raster's ambient.

## Cost

### Per effect

On an RTX 5080 at 2560x1440 the grass' passes and cluster operations take 0.36 ms (D3D12) to 0.5 ms (Vulkan)
of GPU time a frame and the TLAS build 0.23-0.25 ms; tracing the shadow rays through the grass adds about 2.9
ms to the frame (5.9 ms with `-rtxGrassRadius 0`, 8.7 ms without, D3D12, the opening take). The reflections
cost less than the mirror pass they replace: the frame is 0.26 ms (D3D12) to 0.34 ms (Vulkan) shorter with
them over the river under the viaduct (`-preset bridge`), 0.08-0.12 ms in the opening take. The lighting rays
add 0.78 ms (D3D12) to 0.88 ms (Vulkan) to the frame in the opening take, 1.3-1.5 ms over the river.

### Over the director's ride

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

## Tests

The `golden_line.rtx*` tests check that every chunk, the train and the trees in reach are in the TLAS, the
chunks as cluster BLASes with none near the camera left unbuilt (and that too many trees for its room fail the
test, `rtx_tree_overflow`), that the grass within the radius is there (and that too many clumps for its
cluster room fail the test, `rtx_grass_overflow`), that the train's and a poplar's shadows fall on the ballast
in the opening take, a near crown isn't darkened by its own leaves, and the wheat shades itself by rays
without the blades turning solid, that the trees leave the cascades while the rays cast (and come back with
`-rtxShadows 0`, `rtx_off`), that DLSS-RR ran every frame at a render size below the window's, that the lake's
mirror and the guides draw cleanly (`rtx_lake`, `rtx_guides`), that the river under the viaduct writes its own
guides (`rtx_water_guides`) and reflects its bank and the viaduct by rays without the mirror pass
(`rtx_river`, `rtx_river_q3`), by the mirror with them off or turned off while running (`rtx_river_off`,
`rtx_river_toggle`), that the train's windows and paint reflect the scene (the opening take), that the blue
hour's frame with the reflections stays lit, with no frame-wide black from a bad sample (`rtx_blue`), that
`-rtxReflections` without `-rtx` is an error (`rtx_reflections_raster`), that the lighting rays see the sky
over open ballast and not beside the engine's wheels, and less of it in a crown and on the tender's lower side
(`rtx_sky_visibility`), that turning them off while running stops them (`rtx_lighting_toggle`), that they
darken the ballast in the train's shadow and bounce the sunlit ground's light onto the coach's shaded side
(the opening take, `rtx`), that `-rtxLighting` without `-rtx` is an error (`rtx_lighting_raster`), that the
coach's interior stays lit (`rtx_seat`), that DLSS-RR's output keeps the scene's edges (`rtx_sharp`, which
catches a wrong jitter), that a quality change while running works (`rtx_quality_switch`), that a minute of
the director's ride frees streamed-out chunks and resets DLSS-RR's history at the cuts (`rtx_director`), that
DLSS 5 runs every frame over the RTX frame with the train's motion in both guide sets (`rtx_dlss5`), through a
quality change (`rtx_dlss5_quality_switch`), and not under a guide view (`rtx_dlss5_view`), and that 2400
frames of the director's ride with DLSS 5 keeps the GPU's frame within the 60 fps budget at 1280x720 on the
RTX 5080 and resets DLSS 5 at a cut (`rtx_profile`); `golden_line.rtx_dx11` checks the error on D3D11.

## Without NVIDIA: the portable path (AMD)

On a GPU that isn't NVIDIA's (the target is an AMD Radeon RX 7900 XTX), `-rtx` takes a portable path
([design](superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md)): the same three effects from the same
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
| The opening take | ![The opening take on the portable path](screenshots/golden_line_rtxp_opening.jpg) |
| The river under the viaduct (`-preset bridge`) | ![The river under the viaduct on the portable path](screenshots/golden_line_rtxp_bridge.jpg) |

### The FSR and NRD SDKs

The FSR SDK (v2.4.0, `WITH_FSR_SDK`, on in the `release-rtx` and `release-rtx-portable` presets, off otherwise) is
fetched at configure time; its signed loader and
upscaler DLLs (`amd_fidelityfx_*.dll`, with its license) are copied beside the executables, never committed. The
loader offers the upscalers the GPU can run: FSR 4's ML upscaler on AMD's RDNA GPUs, FSR 3.1 anywhere (on an RTX GPU
it offers 3.1.6 and 2.3.4); the newest is used. NRD (v4.18.0, `WITH_NRD_SDK`, on in the same two presets) is fetched
the same way and linked statically; its shaders (`shaders/nrd`) are compiled beside the example's, never committed.

### Portable path switches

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

### Performance levers

The Performance plan's levers, each a switch at the default the images were made with (the defaults for the RX
7900 XTX wait for its own measurements). Their cost on the RTX 5080 (the portable path, D3D12, the director's ride at
2560x1440; the default 9.0-9.2 ms a GPU frame, about 0.2 ms apart run to run):

| Switch | What it trades | GPU frame |
|---|---|---|
| `-rtxQuality 1` | FSR Balanced (1.7x) in place of Quality (1.5x) | 7.9 ms |
| `-rtxTreeBand <n>` | fewer far trees in the TLAS (16384 of 65536: the scene pass 6.9 -> 5.5 ms) | 7.9 ms |
| `-rtxNrdPrepass 0` | ReBLUR without its pre-pass blur | 8.4 ms |
| `-rtxLightReach <m>` | the lighting rays' reach (120 m; 60 here) | 8.9 ms |
| `-rtxReflectRoughness <0..1>` | the roughest paint the reflection rays reflect from (0.6; 0.3 here) | 8.9 ms |
| `-rtxReblurFrames <5..63>` | ReBLUR's history (30; 20 here): steadier or quicker, at no cost | 8.9-9.2 ms |

`-rtxLightReach` and `-rtxReflectRoughness` work on either `-rtx` path; ReBLUR's two need ReBLUR. A value out of
range throws, naming the range.

### Packaging for another machine

`tools/package_golden_line_rtx_amd.ps1 -BuildDir build-release-rtx-portable` makes a zip that runs the example
on another machine (only the GPU driver and the Vulkan runtime needed there: the Visual C++ runtime the FSR
DLLs need goes in app-local), with a README.txt of the commands to run. It refuses a build with the preview
Agility runtime.

### Portable path tests

The `golden_line.rtxp*` tests run the portable path on the RTX 5080: the opening take's checks of the RTX path
(the chunks as triangle BLASes the probe's rays hit, the trees in the TLAS, no grass, the shadows, the crowns,
the train's reflections, the bounce), without micromaps (`rtxp_no_omm`), the river (`rtxp_river`), the
lighting rays' sky visibility (`rtxp_sky_visibility`), FSR's quality change, sharpness and FSR 3
(`rtxp_quality_switch`, `rtxp_sharp`, `rtxp_fsr3`), the errors (`rtxp_dlss5`, `rtxp_fsr_unknown`), a minute of
the director's ride freeing chunks and resetting FSR and SIGMA at the cuts (`rtxp_director`), the ride's
profile line (`rtxp_profile`), NRD made (`rtxp_nrd`), the sun split from the rest (`rtxp_split`), SIGMA's
shadow less speckled than the rays' raw one (`rtxp_sigma_noise`, `rtxp_sigma_noise_off`), the lighting and
reflections taken out and shown apart (`rtxp_lighting_off`, `rtxp_reflections_off`, `rtxp_indirect_view`),
ReBLUR's light less speckled than the raw light (`rtxp_reblur_noise`, `rtxp_reblur_noise_off`), the levers'
ranges and effects (`rtxp_lever_range_*`, `rtxp_lever_nrd_*`, `rtxp_light_reach`, `rtxp_reflect_roughness`,
`rtxp_reblur_frames`, `rtxp_nrd_prepass`, `rtxp_lever_director`) and its history kept on the moving train
(`rtxp_reblur_history`).
