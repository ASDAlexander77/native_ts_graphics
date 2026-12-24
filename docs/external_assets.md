[← README](../README.md)

# External assets

Some examples render scenes too large for this repository. Point CMake at a checkout of the
original samples' assets and they are copied (or converted to DDS) next to the executables at
build time:

| CMake variable | What it is | Examples that need it |
| --- | --- | --- |
| `DONUT_SAMPLES_MEDIA_DIR` | Donut-Samples `media` folder (glTF-Sample-Assets, fonts) | Sponza scenes, `feature_demo`, the ATG ports' text |
| `VULKAN_SAMPLES_ASSETS_DIR` | Khronos Vulkan-Samples `assets` folder | most Vulkan-Samples ports |
| `XBOX_ATG_SAMPLES_DIR` | Xbox-ATG-Samples checkout | `fast_block_compress`, `bokeh`, `raytracing_ao`, `simple_pbr`, `mouse_cursor`, `video_texture` |
| `DIRECTX_GRAPHICS_SAMPLES_DIR` | DirectX-Graphics-Samples checkout | `opacity_micromaps`, `meshlet_render`, `meshlet_cull`, `meshlet_instancing`, `dynamic_lod`, `dynamic_indexing`, `denoised_rtao`, `multithreading`, `bundles`, `sakura_forest_ser` (a checkout from August 2025 or later), `memory_management` (its TileGrid.dds; without it, only the generated images) |
| `HUMANOIT_RTXCR_DIR` | [RTXCR](https://github.com/NVIDIA-RTX/RTXCR) checkout, for its shader headers alone (NVIDIA RTX SDKs License: used in place, not copied); `RTXCR_DIR` if empty | `humanoit_viewer`'s `-rtxcrHair`, the fine strands lit by RTXCR's hair BCSDF, and its `rtxcr_hair` test |
| `HUMANOIT_CHARACTER` | A character `.glb` exported from [Humanoit](https://github.com/azakhary/humanoit) (holds Epic Games' data under Epic's terms: keep it out of the repository) | `humanoit_viewer`'s `character` test; the viewer opens any with `--scene <file.glb>` and shows BrainStem without |

```
cmake --preset default -DVULKAN_SAMPLES_ASSETS_DIR=E:/Vulkan-Samples/assets
```

## Opt-in submodules

The sample repositories, and the RTX SDK checkouts, are also submodules under `external/`, pinned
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
submodules and assets. RTXPT and RTXMG also need one configure with their own CMake, as described in
[RTX SDK samples](rtx_samples.md).
A submodule stores only a commit, so nothing of the RTX SDKs is in this repository. An explicit
`-D<VAR>=<path>` to an existing folder always wins over the submodule. On Windows, set
`git config --global core.longpaths true` first: some paths in RTXDI's FullSample go past 260
characters in a checkout below a deep folder (a worktree, for example).

## Without the checkouts

Without those checkouts, `tools/fetch_media.py` gets just the files the build reads (see
[Media without the sample checkouts](testing.md#media-without-the-sample-checkouts)).

`humanoit_viewer`'s skin: Uses Separable SSS. Copyright (C) 2012 by Jorge Jimenez and Diego Gutierrez.
