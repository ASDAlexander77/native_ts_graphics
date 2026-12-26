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

![Ray traced particles rendered by a TypeScript program with DirectX 12 ray queries](docs/screenshots/rt_particles.jpg)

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

To ride [The Golden Line in VR](docs/golden_line_vr.md) on a PC headset, start SteamVR (or another OpenXR
runtime), build the `release` preset and run:

```
.\run_golden_line_steamvr.bat
```

It runs `build-release/bin/golden_line_nri_vr.exe -vk -vr`, with any arguments you add.

More presets add [DLSS and DLSS 5](docs/dlss.md), the [RTX SDK samples](docs/rtx_samples.md) and
[Android](docs/android.md). Some examples need [external assets](docs/external_assets.md).

## Examples

<table>
<tr><td valign="top" width="33%"><a href="examples/feature_demo.ts"><img src="docs/screenshots/feature_demo.jpg" alt="Feature Demo (TypeScript, DirectX 12 / Vulkan). Donut's full renderer: deferred/forward, cascaded shadows, SSAO, TAA, bloom, tone mapping, light probes" width="270"></a><br><a href="examples/feature_demo.ts"><b>Feature Demo</b></a><br><sub>Donut's full renderer: deferred/forward, cascaded shadows, SSAO, TAA, bloom, tone mapping, light probes.</sub></td><td valign="top" width="33%"><a href="examples/rt_reflections.ts"><img src="docs/screenshots/rt_reflections.jpg" alt="Ray Traced Reflections (TypeScript, DirectX 12 / Vulkan). Ray traced shadows and reflections on Sponza (D3D12)" width="270"></a><br><a href="examples/rt_reflections.ts"><b>Ray Traced Reflections</b></a><br><sub>Ray traced shadows and reflections on Sponza (D3D12).</sub></td><td valign="top" width="33%"><a href="examples/raytracing_mini_engine/raytracing_mini_engine.ts"><img src="docs/screenshots/raytracing_mini_engine.jpg" alt="Raytracing MiniEngine (TypeScript, DirectX 12 / Vulkan). Sponza ray traced: diffuse hit shading with the sun's shadow map, sunlit floor and banners" width="270"></a><br><a href="examples/raytracing_mini_engine/raytracing_mini_engine.ts"><b>Raytracing MiniEngine</b></a><br><sub>MiniEngine's Sponza (its <code>sponza.h3d</code>) as a BLAS per mesh and the sample's seven modes on keys 1 to 7: rasterized, barycentrics of primary and reflection rays, shadow rays, diffuse hit shading with shadow maps or shadow rays, reflections. MiniEngine's frame around it too (depth prepass, shadow map, SSAO, its TAA blend and sharpening): every mode matches the sample bit for bit on D3D12; its point lights and particles left out.</sub></td></tr>
<tr><td valign="top" width="33%"><a href="examples/meshlet_render.ts"><img src="docs/screenshots/meshlet_render.jpg" alt="Meshlet Render (TypeScript, DirectX 12 / Vulkan). The Stanford dragon drawn by a mesh shader alone, each meshlet in its own color" width="270"></a><br><a href="examples/meshlet_render.ts"><b>Meshlet Render</b></a><br><sub>The Stanford dragon drawn by a mesh shader alone, each meshlet in its own color.</sub></td><td valign="top" width="33%"><a href="examples/atom_orbitals.ts"><img src="docs/screenshots/atom_orbitals.jpg" alt="Atom Orbitals (TypeScript, DirectX 12 / Vulkan). Hydrogen's electron as a Bohmian flow: particles drawn from |psi|^2 move with the guidance velocity, colored by the phase of psi" width="270"></a><br><a href="examples/atom_orbitals.ts"><b>Atom Orbitals</b></a><br><sub>Hydrogen's electron as a Bohmian flow: particles drawn from |psi|^2 move with the guidance velocity, colored by the phase of psi.</sub></td><td valign="top" width="33%"><a href="examples/gravity_light_bending.ts"><img src="docs/screenshots/gravity_light_bending.jpg" alt="Gravity Light Bending (TypeScript, DirectX 12 / Vulkan). Light rays bent by the gravity of orbiting bodies, and the sky lensed behind them" width="270"></a><br><a href="examples/gravity_light_bending.ts"><b>Gravity Light Bending</b></a><br><sub>Light rays bent by the gravity of orbiting bodies, and the sky lensed behind them.</sub></td></tr>
</table>

**[See the full gallery](docs/gallery.md)**, with a screenshot and the source of each example:
[Donut-Samples ports](docs/gallery.md#donut-samples-ports), [Vulkan-Samples ports](docs/gallery.md#vulkan-samples-ports), [DirectX-Graphics-Samples ports](docs/gallery.md#directx-graphics-samples-ports), [Xbox ATG Samples ports](docs/gallery.md#xbox-atg-samples-ports), [NVIDIA DXR Tutorials port](docs/gallery.md#nvidia-dxr-tutorials-port), [Original examples](docs/gallery.md#original-examples).

## Running `humanoit_viewer`

[`humanoit_viewer`](examples/humanoit_viewer/humanoit_viewer.ts) shows characters exported as GLB files from
[Humanoit](https://github.com/azakhary/humanoit), a character editor for the browser (Export > Rigged model,
Animation rig or Game-ready GLB). The exports hold Epic Games' character data, under Epic's terms, so none comes with
this repository; without `--scene` the viewer shows glTF-Sample-Assets' BrainStem. Build the `release` preset and run:

```
build-release/bin/humanoit_viewer.exe --scene C:/path/to/character.glb
build-release/bin/humanoit_viewer.exe --scene C:/path/to/character.glb -view anime -face
build-release/bin/humanoit_viewer.exe --scene C:/path/to/character.glb -motions "C:/path/to/movements.zip"
build-release/bin/humanoit_viewer.exe --scene C:/path/to/character.glb -makeup evening -mood softbox -expression Smile
```

Drag with the left mouse button to turn the camera, with another button to move it, and use the wheel to zoom.
`B` frames the body, `F` the face, `T` turns the camera around the character, `Space` pauses. The settings window has
most of the options below too. Options a character can't take, such as `-makeup` without Humanoit's eyes, end the
program with a message.

**General**

| Option | What it does |
| --- | --- |
| `--scene <file>` | the character, a `.glb` or `.gltf`: an absolute path, or one relative to the executable's folder |
| `-dx12`, `-vk` | the graphics API (DirectX 12 by default) |
| `-debug` | the debug and validation layers |
| `-noui` | no settings window |

**Look and camera**

| Option | What it does |
| --- | --- |
| `-view full\|clay\|normals\|anime` | the realistic look (default), plain clay, the normals, or the anime look |
| `-ownHead` | the anime look with the character's own head, not the drawn one |
| `-lightHeight <degrees>` | the anime look's light above the horizon (15) |
| `-face` | starts at the face |
| `-closeUp <height,size>` | starts at a part of the character: its middle's height and its size, in the character's heights |
| `-yaw <degrees>`, `-pitch <degrees>` | turns the camera around the character, from the front |
| `-lens <15 to 300>` | the lens' focal length in millimetres, on Super 35 film |

**Movement and expression**

| Option | What it does |
| --- | --- |
| `-motions <file.fbx\|folder\|archive.zip>` | movements for the character, such as Mixamo's |
| `-clip <name>` | the movement, or the character's own clip, to start with |
| `-time <seconds>` | stops the clip at this time |
| `-pose <name>` | `T`, `Relaxed`, `Stride`, `Squat`, `Contrapposto`, `Reach` or `Sitting`, for a character without clips |
| `-routine free\|standard\|quiet\|expressive` | the idle motion: free (default) or one of Humanoit's loops |
| `-still` | the file's pose, without the idle motion |
| `-expression <preset>` | `Neutral`, `Smile`, `Laugh`, `Surprise`, `Sad`, `Angry`, `Kiss` or `Wink`, written with the capital |
| `-expression <name=weight,...>` | the character's own expressions by name, such as `jawOpen=0.5,browInnerUp=1` |
| `-eyes still\|glance\|cursor` | the eyes keep still, glance around (default) or follow the cursor |
| `-cursor <x,y>` | where the cursor is until it moves: 0 to 1 across and down the window |
| `-breeze <strength>` | the breeze the hair moves in: 0 for none, 1 as usual |
| `-skinnedSkirt` | skirts go with the bones, not as cloth |
| `-warmUp <seconds>` | the first frame shows the character after it has moved this long |

**Skin, makeup and eyes**

| Option | What it does |
| --- | --- |
| `-skin <finish>` | `natural` (default), `matte`, `dewy`, `oily`, `exercise`, `freckled` or `weathered` |
| `-skinTone <1 to 16>` | from the lightest to the darkest; 0 for the export's |
| `-skinDetail <0 to 2>` | the skin's pores and grain and the lips' folds (1) |
| `-skinGlow <0 to 2>` | the light that comes through thin skin, as of ears, and catches on its down (1) |
| `-foldDetail <0 to 2>` | how much an expression folds and flushes the skin (1) |
| `-scattering <scale>` | how far light scatters under the skin (1), 0 for none |
| `-rtxcrSkin` | that scattering by NVIDIA RTXCR's profile ([needs RTXCR](#rtxcr-options)) |
| `-makeup off\|natural\|evening\|cat\|mod` | makeup on the character's own face (off) |
| `-eyeColor <1 to 12>` | one of Humanoit's eyes; 0 for the export's |

**Hair, brows and lashes**

A color is 1 to 8 (black, dark brown, brown, chestnut, copper, dark blond, light blond, silver), six hexadecimal
digits (`RRGGBB`, without a `#`), or, for the hair, brows and lashes, 0 for the export's.

| Option | What it does |
| --- | --- |
| `-hairColor <color>`, `-browColor <color>` | the hair's and the brows' color |
| `-rootLength <0 to 120>` | how many millimetres of another color have grown out at the scalp (0); needs `-hairColor` |
| `-rootColor <color>`, `-rootBlend <1 to 80>` | that color (`302522`), and the millimetres it blends over (14) |
| `-accentShare <0 to 1>`, `-accentColor <color>` | the share of the locks that have another color (0), and that color (`bc6746`) |
| `-lashColor <color>` | the lashes' dye |
| `-lashPigment <0 to 1>`, `-lashRedness <0 to 1>` | the lashes' own pigment under the dye and how red it is; need `-lashColor` (`ffffff` for no dye) |
| `-hairCards` | the export's hair cards as they are, not as fine strands or the anime look's solid locks |
| `-rtxcrHair` | the fine strands lit by NVIDIA RTXCR's formula ([needs RTXCR](#rtxcr-options)) |

**Clothes**

| Option | What it does |
| --- | --- |
| `-plainCloth` | the garments as their maps are, without yarns, leather, metal and the shade of their folds |

**Lights**

These are for the realistic look, but for `-lightAngle`, which turns the anime look's light too.

| Option | What it does |
| --- | --- |
| `-mood nocturne\|daylight\|sienna\|carbon\|softbox` | the light rig and its backdrop (nocturne) |
| `-lightAngle <degrees>` | turns the lights around the character; 180 puts the key light behind it |
| `-lamps <key,fill,rim,ambient>` | how strong the rig's lights are, 1 as it has them: `-lamps 1,0.5,2,1` |
| `-portraitLights` | Humanoit's lights for portraits, in place of the rig's |
| `-keyColor`, `-fillColor`, `-ambientColor`, `-backdrop <RRGGBB>` | other colors than the rig's |
| `-keyWarmth <-1 to 1>` | the key light cooler or warmer (0) |
| `-keyHeight <-30 to 80>` | the key light's degrees above the horizon |
| `-rim <angle,height,power>` | a rim light that stays there when the others turn |
| `-rimColor <RRGGBB>` | that rim light's color; needs `-rim` |

<a id="rtxcr-options"></a>
`-rtxcrHair` and `-rtxcrSkin` need a build configured with `-DHUMANOIT_RTXCR_DIR=<folder>`, a checkout of
[RTXCR](https://github.com/NVIDIA-RTX/RTXCR); `RTXCR_DIR` is used if that isn't set.

**Tests**

| Option | What it does |
| --- | --- |
| `-test` | renders 30 frames without a window and checks the last one |
| `-testOutput <file>` | saves that frame as an image |
| `-ui` | draws the settings window under `-test` too |
| `-hiddenWindow <frames>` | runs with a window that is never shown, for this many frames |
| `-resizeAt <frame>` | resizes the picture before this frame |
| `-litMin`, `-litMax <percent>` | how much of the frame the character may cover (4 to 60) |
| `-shorts <0 or 1>` | whether the viewer should have added shorts under the skirt |
| `-swingMin`, `-swingMax <millimetres>` | how far the hair or skirt may swing |
| `-paintMin`, `-paintMax <percent>` | how much of the frame red makeup on dark skin may cover |
| `-reliefMin`, `-reliefMax <percent>` | how much of the frame fine relief may cover |

## Documentation

| Guide | What it covers |
| --- | --- |
| [Example gallery](docs/gallery.md) | every example, by the sample collection it comes from |
| [External assets](docs/external_assets.md) | the sample repositories' media, and the opt-in submodules |
| [DLSS and DLSS 5](docs/dlss.md) | building with them, their switches, pictures with DLSS 5 off and on |
| [RTX SDK samples](docs/rtx_samples.md) | `rtxcr_pathtracer`, `rtxcr_raster`, `rtxpt`, `rtxmg_demo`, `rtxdi_minimal`, `streamline_demo` |
| [The Golden Line's RTX showcase](docs/golden_line_rtx.md) | `golden_line -rtx`: switches, how it works, its cost, the portable path for AMD |
| [The Golden Line in VR](docs/golden_line_vr.md) | `golden_line_nri_vr`: both eyes in one multiview pass, in a PC headset through SteamVR, the controls, `-vrSim` on the desktop, the road to the Quest 3 |
| [How the TypeScript build works](docs/build_system.md) | the CMake `TSLANG` language, the JIT, compiler flags, memory models |
| [Calling NVRHI directly](docs/nvrhi_direct.md) | `core/nvrhi.ts`: NVRHI's C++ interfaces called from TypeScript |
| [Android](docs/android.md) | what to install, building, testing and running on a device or emulator |
| [Tests](docs/testing.md) | CTest, software rendering, fetching media, smoke tests and screenshots |
| [Releases](docs/releases.md) | the release archives and their variants |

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
├── docs/                 # guides, screenshots, design documents
├── patches/              # local patches to Donut, NVRHI and GLFW
├── tools/                # Android build/test script, smoke test, screenshot capture, asset tools
└── external/
    ├── Donut             # NVIDIA Donut (submodule)
    └── ...               # opt-in submodules: sample repositories, RTX SDKs (docs/external_assets.md)
```

## About tslang

This project was built using [**tslang**](https://github.com/ASDAlexander77/TypeScriptCompiler), a native compiler for TypeScript. Instead of
running TypeScript on a JavaScript engine, tslang compiles it through MLIR and LLVM to machine code,
so a program becomes an ordinary native executable (or object file) with no JavaScript runtime. It
adds what native graphics code needs on top of the language: typed numerics (`int`, `f32`, ...),
`Ref<T>` pointers, and declarations for calling C and C++ functions. It can also run a `.ts` file
directly under its JIT, without a separate build step.

Here every example, the shared wrappers in `core/` and the build's CMake language support rely on it:
the examples are TypeScript compiled by tslang and linked against the C++ Donut and NVRHI libraries.
The project also serves as a large real-world test of the compiler.

TypeScript is a trademark of Microsoft; this project is not affiliated with or endorsed by
Microsoft.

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
