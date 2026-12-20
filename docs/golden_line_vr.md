[← README](../README.md)

# The Golden Line in VR (`golden_line_nri_vr`)

`golden_line_nri_vr` is a copy of `golden_line_nri`, the NRI port of the Golden Line, on its way to a
standalone VR app for the Meta Quest 3. Stage 1 is done: the scene renders for two eyes in one multiview
pass, checked on the desktop with `-vrSim`. The design is in
[docs/superpowers/specs/2026-12-19-golden-line-nri-vr-design.md](superpowers/specs/2026-12-19-golden-line-nri-vr-design.md).

- [Build and run](#build-and-run)
- [Switches](#switches)
- [How it works](#how-it-works)
- [Tests](#tests)
- [What's next](#whats-next)

## Build and run

```powershell
cmake --build build-release-rtx --target golden_line_nri_vr
build-release-rtx\bin\golden_line_nri_vr.exe -vk -vrSim
```

Without `-vrSim` it is the same ride as `golden_line_nri`, on D3D12, Vulkan and Android. The APK builds
with `python tools/android.py build --abi arm64 golden_line_nri_vr`, but it has no OpenXR yet.

## Switches

| Switch | What it does |
| --- | --- |
| `-vrSim` | both eyes, side by side in the window: the left eye in the left half, the right eye in the right half. Vulkan only, and the device must have layer-based multiview; otherwise `-test` prints `Test SKIPPED` and exits 77. |
| `-ipd <metres>` | the distance between the eyes (default 0.063). `-ipd 0` puts both eyes in one place, and the halves come out identical. |
| `-vrSimForceUnsupported` | takes the unsupported path on purpose, to test the skip |

`-vrSim` draws at 1 sample a pixel (`-msaa` is ignored) and without the ImGui panel.

## How it works

- **One pass, two eyes.** The scene's colour and depth targets have two layers. Their pipelines are the
  shaders' `GL_MULTIVIEW` permutations (the `_mv` blobs in `shaders/golden_line.cfg`), built with view mask
  `0b11`, and the pass begins with the same mask, so each draw lands in both layers. A shader picks its
  eye's Globals by `SV_ViewID` (`GL_VIEW_PARAM` / `GL_VIEW_BEGIN` in `golden_line_common.hlsli`). The
  one-eye shaders are unchanged, byte for byte.
- **Two eyes' constants.** Each copy of the Globals holds the left eye's 512 bytes, then the right eye's.
  The eyes are the camera moved by half the IPD to either side, with the example's own field of view at
  the half window's aspect.
- **One cull for both eyes.** Trees, grass and the shadow cascades use one frustum that holds both eyes',
  from a point behind them (`cullEye`).
- **The lake's mirror is drawn once,** from the camera between the eyes, and each eye samples it at its own
  pixels. That costs the reflection its own depth in stereo, a simplification allowed for the mirror; a
  mirror per eye is for the headset stage if it shows.
- **Per eye after the scene.** Each eye's layer is copied into the one-eye HDR image. The plume's shadow,
  the steam and the motes are drawn over it with that eye's Globals and depth layer. Then come the glow
  and the tone mapping into the eye's half of the window. The plume itself is prepared once, from
  between the eyes.
- **Interop.** `core/nri/nri_interop.cpp` adds pipeline and rendering view masks, layered depth, per-layer
  copies and views, and a layer readback. `examples/nri/multiview_nri.ts` is the smallest test of these.

## Tests

| Test | What it checks |
| --- | --- |
| `multiview_nri.dx12` / `.vk` | one draw fills both layers, red in view 0 and green in view 1 |
| `golden_line_nri_vr.vrsim.vk` | the ride with `-vrSim`, without validation errors |
| `golden_line_nri_vr.vrsim_ipd0.vk` | the lake view with `-ipd 0`: the halves are identical |
| `golden_line_nri_vr.vrsim_train.vk` | the train with its steam, `-ipd 0`: the halves are identical |
| `golden_line_nri_vr.vrsim_eyes.vk` | each eye at the tunnel, against the plain render from that eye's place (`tools/vr_eye_compare.py`). At most 3% of the pixels may differ by more than 8/255, because the grass is placed once for both eyes. |
| `golden_line_nri_vr.vrsim_eyes_train.vk` | the same beside the train, at most 5%, because the steam is also prepared once |
| `golden_line_nri_vr.vrsim_exact_train.vk` | `-ipd 0` beside the train: each eye is the same bytes as the plain render |

The comparison tests exit 77 (skipped) when the device has no layer-based multiview. Swapping the eyes fails `vrsim_eyes` (71% of the pixels differ). Drawing the right eye's steam with the
left eye's constants fails `vrsim_eyes_train` (15% of the right eye's pixels differ).

## What's next

None of this has run on a headset yet. Later stages, each with its own plan:

1. OpenXR on the Quest 3: the swapchain's two-layer images as the scene's targets, the headset's own
   projection per eye, and frame timing.
2. The places: a seat in the coach, the cab and the lineside, changed with the right A button. Walking with
   the left thumbstick, kept inside the vehicle, and snap turns with the right thumbstick.
3. Performance on the headset: render scale, view distance, grass, tree detail, cascades. Steam, birds,
   motes, the lake mirror and sound are kept.
