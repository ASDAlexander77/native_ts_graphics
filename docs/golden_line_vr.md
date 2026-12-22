[← README](../README.md)

# The Golden Line in VR (`golden_line_nri_vr`)

`golden_line_nri_vr` is a copy of `golden_line_nri`, the NRI port of the Golden Line, on its way to a
standalone VR app for the Meta Quest 3. Stage 1 renders the scene for two eyes in one multiview pass,
checked on the desktop with `-vrSim`. Stage 2 puts it in a headset through OpenXR: `-vr`, the head tracked,
and an APK for the Quest 3. Stage 3 adds the controllers: a button goes between the window seat, the driver's
cab and the lineside, and a stick turns the view. The window seat has run on a PC headset through SteamVR
(2026-12-22). The controllers have only been tested on a scripted runtime so far, and the APK has not run on a
Quest yet: see the [headset checklist](#headset-checklist). The designs are in
[2026-12-19-golden-line-nri-vr-design.md](superpowers/specs/2026-12-19-golden-line-nri-vr-design.md) and, for
SteamVR, the controllers and the places,
[2026-12-22-golden-line-steamvr-design.md](superpowers/specs/2026-12-22-golden-line-steamvr-design.md).

- [Build and run](#build-and-run)
- [Switches](#switches)
- [How it works](#how-it-works)
- [In a headset (`-vr`)](#in-a-headset--vr)
- [Tests](#tests)
- [Headset checklist](#headset-checklist)
- [What's next](#whats-next)

## Build and run

```powershell
cmake --build build-release-rtx --target golden_line_nri_vr
build-release-rtx\bin\golden_line_nri_vr.exe -vk -vrSim
```

In a PC headset, with SteamVR (or another OpenXR runtime) running and the headset connected:

```powershell
build-release-rtx\bin\golden_line_nri_vr.exe -vk -vr -desktop -scale 1
```

Without `-vrSim` or `-vr` it is the same ride as `golden_line_nri`, on D3D12 and Vulkan. The Quest 3 APK:

```powershell
python tools/android.py build --abi arm64 golden_line_nri_vr
adb install -r build-android-arm64/bin/golden_line_nri_vr.apk
```

On Android the app starts in `-vr`; `-novr` gives the flat ride on a phone or the headset's panel.

## Switches

| Switch | What it does |
| --- | --- |
| `-vrSim` | both eyes, side by side in the window: the left eye in the left half, the right eye in the right half. Vulkan only, and the device must have layer-based multiview; otherwise `-test` prints `Test SKIPPED` and exits 77. |
| `-ipd <metres>` | the distance between the eyes (default 0.063). `-ipd 0` puts both eyes in one place, and the halves come out identical. |
| `-vrSimForceUnsupported` | takes the unsupported path on purpose, to test the skip |
| `-vrSimFov <8 angles>` | each eye's own frustum, in degrees: left, right, up, down for the left eye, then the right eye (left and down negative, as OpenXR gives them) |
| `-vrSimHead <yaw> <pitch>` | the head turned (degrees; yaw positive to the left, pitch positive up) |
| `-vrSimSeat` | the eyes carried by the window seat's anchor in the coach (with `-shot seat`) |
| `-vrPoseDump` | prints a `POSE` line a frame: the coach's matrix and the centre camera (for `tools/vr_pose_check.py`) |
| `-vr` | in an OpenXR headset (Vulkan only): see [below](#in-a-headset--vr). The default on Android. |
| `-shot seat`, `cab`, `trackside` | with `-vr`, the place to start in (the window seat by default) |
| `-vrFade <0..1>` | with `-vr`, the view held at that much of its brightness; at 0, `-test` checks that every pixel is black |
| `-novr` | the flat ride, on Android too |

`-vrSim` and `-vr` draw at 1 sample a pixel (`-msaa` is ignored) and without the ImGui panel.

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

## In a headset (`-vr`)

The controls:

| Controller | Keyboard | What it does |
| --- | --- | --- |
| right A button | | the next place: window seat, driver's cab, lineside, and round again |
| | 4, C, 2 | the window seat, the driver's cab, the lineside |
| right thumbstick, left or right | | turns the view 30 degrees a push |
| | W, S | the train faster, slower |
| | M | the sound off and on |

A is for the Quest's and the Valve Index's controllers. A Vive wand has the right menu button and trackpad, and
the simplest controllers only a button. SteamVR can bind them otherwise.

- **The places.** `-vr` holds the player in one place: no director, no cuts. The window seat (side 1, bay 2) and
  the driver's cab are carried by their vehicle in a roll-free frame (`PlaceAnchor`, in
  `golden_line_nri_vr_anchor.ts`): position, heading and gradient follow it, its roll doesn't, so the horizon
  stays steady while it rocks. At the lineside the player stands beside the track, eyes 1.65 m up, facing the
  train as it comes.
- **Changing place.** The view fades to black in a quarter of a second, the place changes, and the view fades back
  (`PlaceFade`, in `golden_line_nri_vr_places.ts`). If the ride has to go somewhere else for it, the view stays
  black until that country has streamed in, 10 seconds at most. Once the train has gone by at the lineside, the player is set down
  ahead of it again in the same way. A press during a change is ignored, and so
  is anything still held down when the focus comes back.
- **Turning.** A push of the stick turns the view about the head, which stays where it is (`SnapTurn`,
  `Recentre.turn`). Changing place, or recentring by the system, faces the place's own way again.
- **The head.** The headset's views come in its LOCAL space. On the first frame, and
  whenever the place changes, they are recentred: the point between the eyes and the head's heading are mapped
  onto the place's eye. After that the head moves
  and turns freely from there (`composeView`, `Recentre` in `golden_line_nri_vr_eyes.ts`).
- **The headset's own projection.** Each eye has its own asymmetric frustum (OpenXR's angles), written into
  that eye's Globals (`setEyeView`). The cull, the cascades, the steam's field and the lake's mirror use one
  symmetric frustum holding both eyes, from the head.
- **The frame.** OpenXR's instance is made before the device, which then gets the Vulkan extensions the
  runtime asks for (`XR_KHR_vulkan_enable`). The session runs on NRI's graphics queue. One swapchain has two
  layers, layer 0 for the left eye. Each frame: wait, begin, locate the views, acquire an image, render both
  eyes, tone-map eye k into layer k, release, and end the frame with one projection layer. A frame the
  runtime doesn't want drawn is ended empty.
- **Size and settings.** The scene is drawn at `-scale` (0.6 by default) of the runtime's recommended size,
  at the swapchain's size (no upscale), with `-mobile`'s settings unless `-desktop` is given.
- **Paused when the headset is off.** While the session isn't focused (the headset taken off, the system
  menu open), the ride's clock and the sound hold.
- **The controllers.** One action set with a button and an axis, read once a frame while the session has the
  focus. Without controllers, or on a runtime that refuses them, it says `OpenXR: no controller input` and the
  ride goes on.
- **Errors.** Without a runtime, a headset or Vulkan, it prints a line starting `OpenXR:` and stops (exit 77
  under `-test`, else 1).
- **The interop.** `core/nri/nri_openxr.cpp` holds all of OpenXR: the Khronos loader (OpenXR-SDK
  `release-1.1.65`, built beside `nri_interop`) is loaded at run time, so the other examples need nothing of
  it. `examples/nri/openxr_nri.ts` is the smallest test: the left eye red, the right green.
- **The APK.** The `OPENXR` flag on `add_tslang_nri_example` packages `libopenxr_loader.so` and adds
  `tools/android/openxr_manifest.xml` to the manifest: head tracking, OpenXR's permissions and the queries the
  loader makes to find the runtime, `com.oculus.supportedDevices` (`quest3|quest3s`), landscape, and the
  immersive launcher categories. The other apps' manifests are unchanged.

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
| `golden_line_nri_vr.vrsim_fov.vk` | an asymmetric frustum (`-vrSimFov`, both eyes the same) against the matching crop of one plain render: at most 0.1% of the pixels differ |
| `golden_line_nri_vr.vrsim_fov_train.vk` | the same beside the train, at most 3% (the steam's field is made for the symmetric frustum) |
| `golden_line_nri_vr.vrsim_fov_mirrored.vk` | the eyes' frusta mirrored, as a headset's are, at most 0.5% (the shadows' noise is keyed on the pixel) |
| `golden_line_nri_vr.vrsim_head.vk` | the head turned 30° left and 10° down (`-vrSimHead`), against the plain render turned the same way |
| `golden_line_nri_vr.vrsim_seat.vk` | the window seat's anchor over 300 frames (`tools/vr_pose_check.py`): the head moves under 1 mm in the coach's roll-free frame, the view doesn't roll or turn, and the coach travels |
| `golden_line_nri_vr.vr_no_runtime.vk` | `-vr` with no OpenXR runtime: `OpenXR: no runtime` |
| `openxr_nri.no_runtime.vk` | the same for the smallest OpenXR example |
| `openxr_nri.stub.vk` | on the stub runtime (below), READY half a second in: both layers cleared, read back |
| `openxr_nri.stub_exit.vk` | the stub asks the app to exit after 20 frames: it ends the session and closes |
| `openxr_nri.stub_input.vk` | a scripted press of the button and pushes of the stick reach the app |
| `openxr_nri.stub_no_input.vk` | a runtime that gives no controller input: the frames go on |
| `golden_line_nri_vr.vr_stub.vk` | `-vr -test` on the stub, READY 5 s in, after the loading: 30 frames rendered and checked |
| `golden_line_nri_vr.vr_stub_recentre.vk` | `-vr` on the stub, the head off LOCAL's origin and turned, then LOCAL recentred by the system after 60 frames: the head stays in the seat, level and facing the same way (`tools/vr_pose_check.py`) |
| `golden_line_nri_vr.vr_stub_profile.vk` | `-vr -profile` on the stub: the frame times are logged |

| `golden_line_nri_vr.vr_stub_cab.vk`, `vr_stub_lineside.vk` | the cab and the lineside held for 300 frames: the head stays put within 1 mm and level (`tools/vr_places_check.py`, as the rest) |
| `golden_line_nri_vr.vr_stub_turn.vk` | the stick pushed right twice and left once: 30 degrees each, the head unmoved |
| `golden_line_nri_vr.vr_stub_places.vk` | the button through all three places and back: each change on a black frame after a black frame |
| `golden_line_nri_vr.vr_stub_press_twice.vk` | a second press inside the fade is ignored |
| `golden_line_nri_vr.vr_stub_fade_unfocus.vk` | the focus lost inside the fade: it waits, and finishes once the focus is back |
| `golden_line_nri_vr.vr_stub_held.vk` | the button and the stick held while the focus comes back do nothing |
| `golden_line_nri_vr.vr_stub_standing.vk` | the lineside asked for with the train standing in a tunnel: the train is sent on to where one can stand |
| `golden_line_nri_vr.vr_stub_never_there.vk` | a place that never gets there (`-trainz` in a tunnel): the view comes back after 10 seconds |
| `golden_line_nri_vr.vr_stub_cab_recentre.vk` | the system recentres in the cab: the head stays in the cab |
| `golden_line_nri_vr.vr_stub_passed.vk` | the train gone by at the lineside: the player is set down ahead of it, behind black |
| `golden_line_nri_vr.vr_black.vk` | the fade at 0: every pixel of both eyes is black |

The comparison tests exit 77 (skipped) when the device has no layer-based multiview. Swapping the eyes fails `vrsim_eyes` (71% of the pixels differ). Drawing the right eye's steam with the
left eye's constants fails `vrsim_eyes_train` (15% of the right eye's pixels differ). Flipping the sign
of the frustum's offset fails `vrsim_fov` (20%); a head looking backwards fails `vrsim_head` (99.9%); an
anchor that rolls with the coach fails `vrsim_seat` (19.7 mm of drift).

The default tests never start a real OpenXR runtime: a desktop runtime such as SteamVR opens windows. They
point `XR_RUNTIME_JSON` at a file that isn't there, or at `openxr_stub.json`: `core/nri/openxr_stub.cpp`, a
scripted runtime built beside `nri_interop` on the desktop. The Khronos loader loads it like any runtime. It
plays a session out headless: READY late, the focus lost and back, LOCAL recentred, the controller's button and stick, an exit request (the
`NTG_XR_STUB` variable says when). It makes real two-layer Vulkan images and prints `OpenXR stub: misuse: ...`
for a frame begun outside the session, an image released unwaited, a view that isn't the one located, and
the like. It doesn't composite: what reaches the layers is checked by the app's own `-test` readback. To run `-vr` and `openxr_nri` on the system's runtime
as well, with a headset connected (or a simulator runtime):

```powershell
cmake --preset release-rtx -DNTG_OPENXR_RUNTIME_TESTS=ON
ctest --test-dir build-release-rtx -R "^(golden_line_nri_vr\.vr\.vk|openxr_nri\.vk)$"
```

`tools/apk_check.py` checks an APK's libraries and manifest:

```powershell
python tools/apk_check.py build-android-arm64/bin/golden_line_nri_vr.apk --has-lib libopenxr_loader.so --manifest-has com.oculus.intent.category.VR
```

## Headset checklist

**On SteamVR,** with the headset connected and the command above:

1. The right A button goes from the seat to the cab, to the lineside and back to the seat, each through black.
2. The right thumbstick turns the view 30 degrees a push, right for right, without moving you.
3. In the cab the engine rocks around you and the horizon stays level. The head is out past the side sheet.
4. At the lineside you stand at a natural height. After the train has gone by, the view goes black and you stand
   ahead of it again.
5. Open SteamVR's menu during a fade and close it: the fade finishes.
6. If a button does nothing, look at the app's bindings in SteamVR's controller settings.

**On a Quest 3,** the first run, with developer mode on and the headset connected by USB:

1. `adb install -r build-android-arm64/bin/golden_line_nri_vr.apk`, then start "golden_line_nri_vr" from the
   library (Unknown Sources). It should start immersive, in the coach's window seat, not on a flat panel.
2. The eyes aren't swapped: close one eye, then the other. Near things (the seat, the window frame) shift
   the right way, and there is no vertical disparity (no double image up and down).
3. Head tracking: look around and lean. The seat stays put and the world doesn't swim.
4. The horizon stays level while the coach rocks and climbs.
5. Take the headset off for a few seconds, then put it back on: the ride and the sound paused meanwhile.
   Open the Meta menu: the picture keeps updating behind it (the ride held), and closing it goes on with the
   ride. Quit from the menu: the app goes.
6. Sound plays (the train, the rails).
7. Frame times: start it with `-profile`, which logs the GPU's milliseconds per pass every 120 frames, and
   read them with `adb logcat -s golden_line_nri_vr` while riding. Note them for the performance stage.

   ```powershell
   adb shell am start -n org.native_ts_graphics.golden_line_nri_vr/android.app.NativeActivity --es args "-profile"
   ```

If it fails, `adb logcat` holds the `OpenXR:` line saying why.

## What's next

Later stages, each with its own plan:

1. SteamVR: desktop settings by default with `-vr`, the left eye mirrored in the window, the GPU the headset wants,
   and a script to start it.
2. Walking with the left thumbstick, kept inside the vehicle.
3. Performance on the headset: render scale, view distance, grass, tree detail, cascades. Steam, birds,
   motes, the lake mirror and sound are kept.
