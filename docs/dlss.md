[← README](../README.md)

# DLSS and DLSS 5

## `feature_demo` and `golden_line`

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
- `humanoit_viewer -dlss5` runs it over the [Humanoit viewer](humanoit_viewer.md)'s finished image, before its window. The
  character is drawn once more for the depth and motion vectors, with the last frame's bones, expressions, cloth and hair
  next to this one's, so they hold for everything that moves, the fine hair strands included.
- The DLSS-NR SDK is fetched from RTX Remix's package remote at configure time (`DONUT_WITH_DLSS_NR`, ~370 MB;
  both DLSS options need `DONUT_WITH_DLSS=ON`, which the presets set). Its NVIDIA RTX SDKs license doesn't allow
  committing the headers or DLL.

## DLSS 5 off and on

`feature_demo` and, with `RTXCR_DIR` (see [RTX SDK samples](rtx_samples.md)), `rtxcr_pathtracer` and `rtxcr_raster` take `-dlss`
and `-dlss5` (so does `rtxpt`, with `RTXPT_DIR`), in a build with `DONUT_WITH_DLSS_NR`. DLSS 5 runs over the tone-mapped image of either renderer, from the
depth and motion vectors of its G-buffer, so the claire scene shows it on skin, glasses and hair, and Sponza Plus on stone and cloth. The pictures
are the same frame with DLSS on, DLSS 5 off (left) and on (right), Model A at its defaults, DirectX 12, cropped (the face, the
robot in Sponza, or the kitchen's stove):

| | DLSS 5 off | DLSS 5 on |
|---|---|---|
| `rtxcr_pathtracer`, 1 sample per pixel, NRD denoiser, DLSS instead of accumulating | ![rtxcr_pathtracer with DLSS 5 off](screenshots/rtxcr_pathtracer_dlss5_off.jpg) | ![rtxcr_pathtracer with DLSS 5 on](screenshots/rtxcr_pathtracer_dlss5_on.jpg) |
| `rtxcr_raster`, forward shading, DLSS as the anti-aliasing | ![rtxcr_raster with DLSS 5 off](screenshots/rtxcr_raster_dlss5_off.jpg) | ![rtxcr_raster with DLSS 5 on](screenshots/rtxcr_raster_dlss5_on.jpg) |
| `rtxpt`, kitchen, real-time mode (1 path per pixel, NRD ReBLUR), DLSS as the anti-aliasing | ![rtxpt with DLSS 5 off](screenshots/rtxpt_dlss5_off.jpg) | ![rtxpt with DLSS 5 on](screenshots/rtxpt_dlss5_on.jpg) |
| `feature_demo`, Sponza Plus, DLSS as the anti-aliasing | ![feature_demo with DLSS 5 off](screenshots/feature_demo_dlss5_off.jpg) | ![feature_demo with DLSS 5 on](screenshots/feature_demo_dlss5_on.jpg) |

```
build-release-dlss-nr/bin/feature_demo.exe -dx12 -dlss -dlss5
build-release-rtxcr/bin/rtxcr_pathtracer.exe -dx12 -denoiser 1 -dlss -dlss5 --scene E:/RTXCR/assets/claire.scene.json
build-release-rtxcr/bin/rtxcr_raster.exe -dx12 -dlss -dlss5 --scene E:/RTXCR/assets/claire.scene.json
build-release-rtxpt/bin/rtxpt.exe -dx12 -overrideToRealtimeMode -overrideAutoexposureOff -dlss -overrideDLSSMode 6 -dlss5 --scene E:/RTXPT/Assets/kitchen.scene.json
```

The path tracer's pictures use the NRD denoiser (`-denoiser 1`), which gives DLSS 5 a clean image to work from. Drop `-dlss5` (or untick "DLSS 5 (Neural Rendering)" in the window) for the left column. The images come from
`-test -testOutput <file>`, which renders without a window.
