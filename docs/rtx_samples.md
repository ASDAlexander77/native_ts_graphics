[← README](../README.md)

# RTX SDK samples

Examples that use NVIDIA's RTX SDKs. All but the first build from your own checkout of the SDK, or from its
[opt-in submodule](external_assets.md#opt-in-submodules); nothing of the SDKs is in this repository.

| Example | Ported from | CMake variable | Presets |
| --- | --- | --- | --- |
| [`opacity_micromaps -bake`](#opacity_micromaps--bake) | Opacity Micro-Map SDK (the baker) | none: fetched at configure time | any |
| [`rtxcr_pathtracer`](#rtxcr_pathtracer), [`rtxcr_raster`](#rtxcr_raster) | RTX Character Rendering | `RTXCR_DIR` | `default-rtxcr`, `release-rtxcr` |
| [`rtxpt`](#rtxpt) | RTX Path Tracing | `RTXPT_DIR` | `default-rtxpt`, `release-rtxpt` |
| [`rtxmg_demo`](#rtxmg_demo) | RTX Mega Geometry | `RTXMG_DIR` | `default-rtxmg`, `release-rtxmg` |
| [`rtxdi_minimal`](#rtxdi_minimal) | RTXDI's Minimal Sample | `RTXDI_DIR` | `default-rtxdi`, `release-rtxdi` |
| [`streamline_demo`](#streamline_demo) | Streamline Sample | `STREAMLINE_SAMPLE_DIR` | `streamline`, `release-streamline` |

## `opacity_micromaps -bake`

`opacity_micromaps -bake` bakes the tree's opacity micromaps at run time instead of loading the sample's
files, with the GPU baker of NVIDIA's [Opacity Micro-Map SDK](https://github.com/NVIDIAGameWorks/Opacity-MicroMap-SDK)
(`examples/opacity_micromaps/omm_bake.cpp`, D3D12 and Vulkan). The SDK is under the NVIDIA RTX SDKs License, so it is fetched at configure
time into the build folder rather than committed (`WITH_OMM_SDK`, on by default; Windows). `-subd <1-12>` and `-2state`
pick the set to start with, `-bakeScale <s>` sets the SDK's dynamic subdivision scale (2 by default, which reproduces
the files' subdivision levels), and `-noAhs` / `-showAhs` turn the any-hit shader off or show where it ran.

## `rtxcr_pathtracer`

`rtxcr_pathtracer` builds from a checkout of its own, and nothing of it is copied into this repository. It is
a port of NVIDIA's [RTX Character Rendering](https://github.com/NVIDIA-RTX/RTXCR)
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
[DLSS and DLSS 5](dlss.md)) NVIDIA DLSS integrates the frames over time, 1:1, instead of
accumulating them (over the denoised frames with `-denoiser 1`), and `-dlss5` adds DLSS 5 (DLSS-NR, needs
`DONUT_WITH_DLSS_NR`) over the tone-mapped image, both from the G-buffer's depth and motion vectors (the window's
"DLSS" section). The sample's DLSS ray reconstruction, the other upscalers and frame generation are not ported. With `RTXCR_DIR`, the
build uses that checkout's NVAPI (and NVAPI's opacity micromaps, not DXR 1.2's) for the D3D12 swept
spheres. This software contains source code provided by NVIDIA Corporation.

## `rtxcr_raster`

`rtxcr_raster` renders the same scene without ray tracing, with the same `RTXCR_DIR` and `--scene`: Donut's
forward shading pass over the scene, the hair curves tessellated into polytubes or DOTS (`-hairTessellationType 0|1`)
by `core/rtxcr.cpp`, and a pixel shader of its own (`shaders/rtxcr_raster_ps.hlsl`, Donut's forward shader with
RTXCR's far-field hair BCSDF for the hair materials). The sun casts a shadow map and the environment map is
the background, with a flat sky as ambient light (not the path tracer's environment lighting); there is no
subsurface scattering for the skin. With `--scene .../claire.animation.scene.json -enableAnimation 1` (or the
window's "Animate") the hair moves as in the path tracer (the sample's morph target pass, its shader compiled in
place from `shaders/rtxcr_morph.cfg`); the motion vectors are the camera's only, so with `-taa` and
`-dlss` the moving strands may trail. The strands are sub-pixel, so the forward pass is
multisampled (`-msaa`, 8 by default), or anti-aliased over time with `-taa`, `-dlss` (DLSS instead of TAA) and `-dlss5`
(DLSS 5 over the tone-mapped image, on top of `-dlss`, or `-taa`): those render one jittered sample per pixel with
motion vectors.

## `rtxpt`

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
aren't available it falls back from DLSS-RR to DLSS to TAA. `-taaJitter` picks the camera's jitter (`0` MSAA's
pattern, `1` Halton, the default, `2` R2, `3` white noise). The sample runs them through Streamline;
`core/donut_interop.cpp` drives DLSS-RR's NGX feature with the same inputs (the path tracer's albedos, normals and
roughness, specular motion vectors and the view's matrices). `-dlss5` adds DLSS 5 (DLSS-NR, with
`DONUT_WITH_DLSS_NR`) over the tone-mapped image in either mode, as in `rtxcr_pathtracer`. Lights are sampled by
the sample's NEE-AT (`-NEEType 0` uniform, `1` power, `2` NEE-AT). SHaRC, ReSTIR DI/GI, sub-sampling and opacity
micromaps are not ported.

### Open Image Denoise

`-oidn` (or "Denoise" in the window) denoises the reference mode's image with Intel's
[Open Image Denoise](https://github.com/RenderKit/oidn), which the sample doesn't have: for a clean still image from
few samples. It takes the accumulated linear image before bloom and tone mapping, with the albedo and normals the
sample gives DLSS Ray Reconstruction (through mirrors and glass) as guides, averaged over the first 64 frames. The
denoised image is renewed each time the samples have doubled and at the target (`-referenceSamplesPerPixel`);
the accumulation goes on under it, and unticking "Denoise" shows it. With auto exposure, the exposure is measured on
the denoised image, and the firefly filter's threshold follows it, so later samples may be clipped slightly differently.

```
build-release-rtxpt/bin/rtxpt.exe -overrideToReferenceMode -referenceSamplesPerPixel 256 -oidn --scene E:/RTXPT/Assets/kitchen.scene.json
```

The difference (root mean square, of 255) to 16,384 samples, at 960x540 on DirectX 12:

| Scene | Samples | Not denoised | Denoised |
| --- | --- | --- | --- |
| `kitchen` | 8 / 32 / 256 | 34.9 / 28.1 / 16.8 | 8.3 / 6.8 / 5.0 |
| `transparent-machines` | 8 / 32 / 256 | 27.9 / 15.6 / 6.4 | 11.0 / 8.2 / 4.8 |
| `programmer-art` | 8 / 32 / 256 | 25.3 / 11.0 / 4.9 | 8.2 / 5.5 / 3.4 |

It is a guess where there are few samples, so compare renderers on the image without it. It is for still images:
every image is denoised on its own, so in motion they would flicker (the real-time mode has NRD and DLSS-RR). It runs
on the GPU through CUDA (NVIDIA), HIP (AMD) or SYCL (Intel), else on the CPU, not through D3D12 or Vulkan, so the
images are copied through the CPU's memory; the log names the device. The configure step fetches its release (Apache
2.0, ~53 MB, Windows; `-DWITH_OIDN=OFF` leaves it out) and copies its DLLs to `bin/oidn/`. Where it isn't available,
`-oidn` is an error.

### SampleGame

The sample's game (SampleGame, `core/rtxpt_game.ts`) runs in scenes with game settings, such as
`bistro-programmer-art.scene.json`: it reads the props in the checkout's `Assets/SampleGame/<scene file name>`
folder at run time, places their models and moves them along their keyframe animations, and drives their lights
(blinking lights, the police ship's lights). `-propCameraAttach <prop>` rides the camera on a prop (or "Attach" in
the window's "Interactive elements"), and `-propShowTags <tags>` shows the props tagged so. The sample's
developer-only game settings (camera recording, saving props, moving them with the numpad) and its mouse picking
of props are not ported. This software contains source code provided by NVIDIA Corporation.

![rtxpt's SampleGame in the Bistro: the camera rides the police ship, real-time path tracing with DLSS-RR](screenshots/rtxpt_samplegame_dlss_rr.jpg)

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

## `rtxmg_demo`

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
| ![rtxmg_demo: the kitchen set's subdivision surfaces, tessellated into clusters and path traced](screenshots/rtxmg_demo.jpg) | ![rtxmg_demo: the kitchen set's base colors from primary rays](screenshots/rtxmg_demo_primary.jpg) |

The kitchen set at 1280x720, DirectX 12 with native DXR clusters, a Release build (the few white specks are the
fireflies the demo doesn't clamp either):

```
build-release-rtxmg/bin/rtxmg_demo.exe -dx12 -test -frames 4096 -testOutput rtxmg_demo.png -width 1280 -height 720 --media E:/Gits/RTXMG/assets --scene subdivision/amy_kitchenset.scene.json
build-release-rtxmg/bin/rtxmg_demo.exe -dx12 -test -frames 64 -mode primary -testOutput rtxmg_demo_primary.png -width 1280 -height 720 --media E:/Gits/RTXMG/assets --scene subdivision/amy_kitchenset.scene.json
```

## `rtxdi_minimal`

`rtxdi_minimal` is a port of the Minimal Sample of NVIDIA's [RTXDI](https://github.com/NVIDIA-RTX/RTXDI) SDK (3.0.0;
D3D12 and Vulkan): the Arcade scene lit only by its emissive triangles, with ReSTIR DI fused into one compute pass
(primary rays, initial light sampling, spatio-temporal resampling, shading, with ray traced visibility). RTXDI is under
the NVIDIA RTX SDKs License, so (as with RTXPT) nothing of it is copied here: `-DRTXDI_DIR=<checkout>` (with its assets
pulled) builds the RTXDI runtime library from the checkout (`rtxdi_runtime`), compiles the sample's shaders in place
(`shaders/rtxdi_minimal.cfg` names them), `examples/rtxdi_minimal/rtxdi.cpp` drives the library, `examples/rtxdi_minimal/rtxdi_minimal.cpp` lays out the
constants the sample's shaders read, and `examples/rtxdi_minimal/rtxdi_di.ts` and `examples/rtxdi_minimal/rtxdi_minimal.ts` are the sample's host (the buffers, the
light preparation, the render pass, the settings window), written in this repository with the sample's values and
behaviour. The scene loads from the checkout's `Assets` (linked next to `bin/`) before the first frame, where the
sample loads it asynchronously behind a splash screen. A build directory takes either `RTXDI_DIR` or `RTXPT_DIR`, not
both (RTXPT bundles its own RTXDI library). The `default-rtxdi` and `release-rtxdi` presets build into `build-rtxdi`
and `build-release-rtxdi`:

```
cmake --preset release-rtxdi -DRTXDI_DIR=E:/Gits/RTXDI
cmake --build build-release-rtxdi --target rtxdi_minimal
build-release-rtxdi/bin/rtxdi_minimal.exe -dx12
```

### Switches and comparison with the original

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

![rtxdi_minimal: the Arcade lit by its emissive triangles through ReSTIR DI](screenshots/rtxdi_minimal.jpg)

The Arcade at 1280x720, frame index 60, D3D12, from a Debug build (`build-rtxdi`). The dump is converted to the JPG by
clamping the HDR color to [0,1] and sRGB encoding it, as the blit to the sample's 8-bit sRGB swapchain shows it:

```
build-rtxdi/bin/rtxdi_minimal.exe -dx12 -test -width 1280 -height 720 -dumpFrame 60 -dumpPath rtxdi_minimal_hdr.bin
```

## `streamline_demo`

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

### Switches

`-noRT` (deferred lighting), `-aa none|taa`, `-pauseAnimation`, `-dlss <mode>` (DLSS-SR, the sample's
`-DLSS_mode` numbers), `-dlssRR <mode>` (DLSS-RR; anti-aliasing stays off under it), `-deepdvc`, `-reflex 0..2`
and `-reflexFpsCap <n>`, `-dlssg 2..4` (frame generation multiplier; it forces Reflex on), `-slDisable` (no
Streamline: every feature reports unsupported), `-slLog` (Streamline's log) and `-width`/`-height` (1920x1080
default). The UI has the lighting and anti-aliasing settings, the DLSS-SR and DLSS-RR modes, DeepDVC (intensity,
saturation boost), Reflex (mode, frame rate cap, its latency) and DLSS-G (on/off, multiplier, its state; it holds
Reflex at low latency at least). Latewarp is not in the public Streamline 2.12.0 (no `sl.latewarp.dll` or
`sl_latewarp.h`), so it is not included (no switch; the startup log lists its status only); NIS is not included
either.

### Parity and tests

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
| ![streamline_demo: Sponza-plus with ray traced lighting](screenshots/streamline_demo.jpg) | ![streamline_demo: the same frame upscaled by DLSS Super Resolution](screenshots/streamline_demo_dlss.jpg) |
| **DLSS Ray Reconstruction (`-dlssRR 3`, 1280x720 to 1920x1080)** | **Deferred lighting (`-noRT`)** |
| ![streamline_demo: the same frame denoised and upscaled by DLSS Ray Reconstruction](screenshots/streamline_demo_dlssrr.jpg) | ![streamline_demo: the same frame with deferred lighting](screenshots/streamline_demo_deferred.jpg) |

Frame 120 of the `-test` runs above, D3D12, from a Debug build (`build-streamline`), saved at 1920x1080 and scaled
down to 1280x720 for this page:

```
build-streamline/bin/streamline_demo.exe -dx12 -debug -test -width 1920 -height 1080 --scene E:/Gits/Streamline_Sample/media/sponza-plus.scene.json -dlss 3 -testOutput streamline_demo_dlss_dx12.png
```
