[← README](../README.md)

# Tests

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

## Software rendering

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

## Media without the sample checkouts

`tools/fetch_media.py <folder>` fetches just the files the build reads from the external sample
repositories ([External assets](external_assets.md)) as sparse clones at the commits in
`tools/media.json`, Git LFS objects included, and prints the `-D` options pointing CMake at them;
`tools/media_manifest.py [build folder]` regenerates `media.json` from a configured build after
what the build copies changes. Donut-Samples' media (`DONUT_SAMPLES_MEDIA_DIR`) isn't in it.

## Smoke tests and screenshots

Two scripts open real windows instead:

```
pwsh -File tools/smoke_examples.ps1 [-Examples basic_triangle,compute_nbody] [-Apis dx12,vk]
pwsh -File tools/capture_screenshots.ps1 [-Examples basic_triangle,compute_nbody] [-Api dx12]
```

`smoke_examples.ps1` starts each built example on each API with the debug layers and reports
crashes and validation errors. `capture_screenshots.ps1` regenerates the gallery images in
`docs/screenshots`. Both open real windows: leave the desktop alone while they run, as an example
renders only while its window has focus.
