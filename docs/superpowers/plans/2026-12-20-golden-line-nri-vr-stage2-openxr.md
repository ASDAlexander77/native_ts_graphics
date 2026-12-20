# golden_line_nri_vr stage 2: OpenXR on the Quest 3, seated, head-tracked — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** golden_line_nri_vr with `-vr` runs as an immersive OpenXR app (desktop runtime or the Quest 3 APK): both eyes rendered by stage 1's multiview pass into the headset's swapchain, from the headset's own per-eye poses and angles, the player seated in the coach (window seat) with the view carried in the coach's frame without its roll — everything up to the headset checked on the desktop.

**Architecture:** An OpenXR layer inside `nri_interop` (`core/nri/nri_openxr.cpp`) that loads the Khronos loader at run time, creates the instance before NRI's device (passing OpenXR's Vulkan extensions through NRI's `vkExtensions`), binds the session to NRI's Vulkan handles, wraps the 2-layer swapchain images with `CreateTextureVK`, and drives wait/begin/locate/end. The example converts each OpenXR view (pose + four angles) into its eye's Globals through one function that `-vrSim` also uses, so the desktop tests cover the conversion the headset runs. A roll-free coach frame plus the window seat's base pose anchors the head.

**Tech Stack:** tslang TypeScript, NRI (Vulkan), OpenXR 1.0 core + `XR_KHR_vulkan_enable` (Khronos OpenXR-SDK `release-1.1.65`, Apache-2.0), CMake/CTest, Python (tests, packaging), Android NDK NativeActivity APK.

**Spec:** docs/superpowers/specs/2026-12-19-golden-line-nri-vr-design.md. This plan is the spec's "OpenXR bring-up" stage; stage 1 (multiview, `-vrSim`) is PR #407. Places, controller input and the fade are stage 3; foveation, the depth layer and the `-vr` preset's numbers are stage 4 (headset measurements).

## Global Constraints

- golden_line and golden_line_nri must not change: their CTest tests pass; existing shader binaries byte-identical (`tools/shader_bytecheck.py` against a baseline taken before the task). Shared TS (`examples/golden_line/*`) may only gain exports and new functions nothing existing calls.
- No Meta SDK code or samples. The OpenXR loader and headers are Khronos OpenXR-SDK `release-1.1.65`, fetched at configure (FetchContent). Manifest entries are written from the public Android/OpenXR documentation.
- Tests stay headless and never start a real OpenXR runtime unasked: this PC's active runtime is SteamVR, which opens its own window. Every default test that reaches OpenXR runs with `XR_RUNTIME_JSON` set to a file that does not exist. Real-runtime tests are registered only with `-DNTG_OPENXR_RUNTIME_TESTS=ON`.
- `-vr` is Vulkan only. It uses `XR_KHR_vulkan_enable` (version 1). Without a loader, a runtime, a headset, the extension, or layer multiview, it exits with `unsupported()`: 77 under `-test`, 1 otherwise. The message starts with `OpenXR:`.
- Every `xrBeginFrame` is matched by an `xrEndFrame`; a frame that isn't rendered ends with zero layers. Swapchain images are released in `ColorAttachment` state (VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL).
- OpenXR view 0 is the left eye: swapchain layer 0, Globals at +0. View 1 is the right eye: layer 1, Globals at +512.
- `-vr` and `-vrSim` turn an eye view into Globals through one function, `setEyeView` (task 1).
- Seat only in this stage: the window seat (`side 1, variant 0, bay 2`). There are no cuts and no director. The ride's own look and sway are not applied; the coach's roll is not applied.
- Every example keeps building with `-mm` gc, rc and own.
- Work on a new branch `golden-line-nri-vr-openxr`, cut from `golden-line-nri-vr`. Its PR is stacked on #407 and retargeted to main once #407 merges.

## Review Focus

1. **Session lifecycle with no headset at hand.** Covers READY → begin, STOPPING → end, EXITING, LOSS_PENDING, and taking the headset off and on again. A frame must not be begun outside a running session. The ride and the sound must hold while the session isn't FOCUSED. No test runs a runtime by default, so read `Nri_XrPollEvents` against the OpenXR spec's session state diagram.
2. **Pose conventions.** The OpenXR quaternion is (x, y, z, w), -Z is forward and angles are in radians with left/down negative. An error here mirrors or tilts the world in the headset. `vrsim_head` and `vrsim_fov` exercise the same `setEyeView` that `-vr` calls; check that `-vr` really calls it, with view k mapped to eye k.
3. **Recentring.** Eye height must not be counted twice, and yaw must not drift. The recentre must use the head (the midpoint of the two views), not one eye. It happens once, on the first views of a running session.
4. **Vulkan objects shared with the runtime.** `xrGetVulkanGraphicsDeviceKHR` must match NRI's physical device. The queue family and index must be the graphics queue NRI made. Image layouts must be correct at release. The wrapped `NriTexture`s must be destroyed before `xrDestroySwapchain`.
5. **The loader on Android.** `xrInitializeLoaderKHR` must get the activity's `JavaVM` and `jobject` before `xrCreateInstance`, and `XrInstanceCreateInfoAndroidKHR` must be chained. `libopenxr_loader.so` must be in the APK. Without these the app fails only on the Quest; `tools/apk_check.py` pins what can be checked off the headset.

---

### Task 1: Eye views — asymmetric angles and head pose, through `setEyeView`

**Files:**
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr.ts`
- Create: `examples/golden_line_nri_vr/golden_line_nri_vr_eyes.ts`
- Modify: `tools/vr_eye_compare.py`
- Modify: `CMakeLists.txt` (tests)

**Interfaces:**
- Produces, in `golden_line_nri_vr_eyes.ts`:
  - `class EyeView { position: number[3]; orientation: number[4] /* x y z w */; angleLeft; angleRight; angleUp; angleDown /* radians */ }`. This is OpenXR's `XrView` as plain numbers.
  - `eyeBasis(view): { right: number[3]; up: number[3]; forward: number[3] }`, with forward = q·(0,0,-1), right = q·(1,0,0) and up = q·(0,1,0).
  - `composeView(anchorPos: number[3], anchorYaw: number, anchorPitch: number, head: EyeView, recentre: Recentre | null): EyeView`. It returns the world view.
- Produces, on the app: `setEyeView(c: f32[], view: EyeView)`.
  - It writes the view matrix and an asymmetric projection, using the example's existing clip conventions.
  - `cameraRight` = right·(tan aR − tan aL)/2 and `cameraUp` = up·(tan aU − tan aD)/2.
  - `cloudShift.zw` = −(centre/half) per axis, with centre = (tan aR + tan aL)/2. golden_line.hlsl:104 subtracts `cloudShift.zw` from the sky's ndc.
  - The ridge shifts as `setCamera` writes them.
  - `setCamera(c, eye, target)` stays, for the mono path. `-vrSim` builds its two `EyeView`s and calls `setEyeView` for each.
- Consumes: stage 1's `updateEyeConstants`, `cullConstants` and `cullEye`. The cull frustum becomes the union of the two eyes' angles.

- [ ] **Step 1: Write the failing tests.** First extend `vr_eye_compare.py`:
  - `--fov L R U D` (degrees, for the left eye; mirrored for the right): renders `-vrSim -ipd 0 -vrSimFov L R U D` and compares each half with a crop of one plain render whose symmetric frustum covers both eyes.
  - `--head YAW PITCH` (degrees): the plain render's target turned by yaw about the anchor's up, then by pitch about the turned right.
  - `--tolerance` and `--max-bad` work as now.
  
  Then add these tests:
  - `golden_line_nri_vr.vrsim_fov.vk`: `--ipd 0 --fov -45 26.565051177 45 -45 --tolerance 2 --max-bad 0.001` at the tunnel view, run `-- -clock 0 -msaa 1`.
    - Each eye is 540×720 (window 1080×720). The plain render is 720×720 at `-fov 90`.
    - The left eye is plain columns 0–539 and the right eye is columns 180–719. tan 26.565051177° = 0.5, so the crops are whole pixels.
    - The eyes' union is the plain frustum, so culling matches.
  - `golden_line_nri_vr.vrsim_fov_train.vk`: the same at the train view, `-trainz 1120`, with the steam up.
  - `golden_line_nri_vr.vrsim_head.vk`: `--ipd 0 --head 30 -10 --tolerance 2 --max-bad 0.001` at the tunnel view.
- [ ] **Step 2: Run** `ctest -R "^golden_line_nri_vr\.vrsim_(fov|head)"`. Expected: FAIL, because the app rejects `-vrSimFov` and `-vrSimHead` as unknown options.
- [ ] **Step 3: Implement** `golden_line_nri_vr_eyes.ts` and `setEyeView`.
  - Add the `-vrSimFov L R U D` and `-vrSimHead YAW PITCH` options.
  - The default `-vrSim` eyes become `EyeView`s with symmetric angles taken from the example's fov at the half window's aspect, so the stage-1 tests still describe the same views.
  - Culling and the shadow fit use the union frustum, with `cullEye` moved back by the wider half-angle.
- [ ] **Step 4: Run** `ctest -R "^golden_line_nri_vr\."`. Expected: all PASS, including stage 1's `vrsim_exact_train`, which proves the default eyes are unchanged.
  - Mutation 1: flip the sign of `cloudShift.zw`. `vrsim_fov` must FAIL in the sky.
  - Mutation 2: take forward as q·(0,0,+1). `vrsim_head` must FAIL.
  - Restore both, and touch the file after restoring (ninja keys on mtime).
- [ ] **Step 5: Commit** "golden_line_nri_vr: eye views (pose, asymmetric angles) through setEyeView".

### Task 2: The seat anchor — roll-free coach frame, recentred head

**Files:**
- Modify: `examples/golden_line/golden_line_shots.ts` (export `SH_CAMERA_COACH` and `SH_COACH_FLOOR_Y`; new `shInteriorBasePose(side, variant, bay, out: ShotPose)`, which is `InteriorRig.update` at t = 0 with no breathing)
- Create: `examples/golden_line_nri_vr/golden_line_nri_vr_anchor.ts`
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr.ts`
- Create: `tools/vr_pose_check.py`
- Modify: `CMakeLists.txt` (test)

**Interfaces:**
- Produces `class SeatAnchor`:
  - `update(train)`: the frame's origin is the coach's `vehicleMatrix` position column, and z is `vehicleForward` (the gradient's pitch included). Then x = normalize(cross(Y, z)) and y = cross(z, x).
  - `position(): number[3]`, `yaw(): number`, `pitch(): number`. The seat eye comes from `shInteriorBasePose(1, 0, 2)`. The seat's yaw is that of target − eye in the coach frame, flattened, so the head provides the look.
  - `class Recentre { set(headCentre: number[3], headYaw: number) }`. `composeView` (task 1) subtracts it: world = anchor ∘ Ry(−headYaw0) ∘ T(−headCentre0) ∘ view.
- Produces the options `-vrSimSeat` (with `-vrSim`: the ride on `-shot seat`, the anchor from the coach, a fixed head) and `-vrPoseDump <file>`. Each line of the dump holds the frame index, the coach's 12 matrix floats, the head-centre world position and the view's right/up/forward.

- [ ] **Step 1: Write the failing test.** `tools/vr_pose_check.py <dump>` asserts three things over all frames:
  - the head centre, in the coach's roll-free frame, is constant within 1e-3 m;
  - |right·(0,1,0)| < 1e-4 (no roll);
  - the coach moves more than 10 m in total.
  
  The CTest `golden_line_nri_vr.vrsim_seat.vk` runs the exe with `-vk -vrSim -vrSimSeat -hiddenWindow 300 -vrPoseDump <tmp>`, then the check.
- [ ] **Step 2: Run it.** Expected: FAIL (unknown option).
- [ ] **Step 3: Implement** `golden_line_nri_vr_anchor.ts`, the shots exports and `shInteriorBasePose`, and the options.
- [ ] **Step 4: Run** `ctest -R "^golden_line_nri_vr\."` and `ctest -R "^golden_line(_nri)?\."` (150 tests). Expected: all PASS.
  - Mutation: build the anchor from `rideVehiclePoint`/`rideVehicleUp`, which include the roll. `vrsim_seat` must FAIL on the roll check. Restore and touch.
- [ ] **Step 5: Commit** "golden_line_nri_vr: the window seat's anchor (roll-free coach frame, recentred head)".

### Task 3: The OpenXR layer in nri_interop, proven by `openxr_nri`

**Files:**
- Modify: `CMakeLists.txt` (FetchContent OpenXR-SDK `release-1.1.65`: headers for nri_interop, the loader as a shared library copied to `bin/`; the `openxr_nri` example and its tests; option `NTG_OPENXR_RUNTIME_TESTS`, OFF by default)
- Create: `core/nri/nri_openxr.cpp` (compiled into nri_interop)
- Modify: `core/nri/nri_interop.cpp` (`Nri_CreateDevice` adds OpenXR's extensions through `desc.vkExtensions` once `Nri_XrCreateInstance` has succeeded)
- Modify: `core/nri/nri_interop.d.ts`; regenerate `core/nri.ts` with `python tools/gen_nri_classes.py` (never hand-edit it)
- Create: `examples/nri/openxr_nri.ts`

**Interfaces:**
- Produces these functions (C, declared in the .d.ts):
  - `Nri_XrCreateInstance(appName): int`. 0 ok, 1 no loader, 2 no runtime, 3 no headset (`XR_ERROR_FORM_FACTOR_UNAVAILABLE`), 4 no `XR_KHR_vulkan_enable`.
  - `Nri_XrGetError(): string`, which starts with `OpenXR: `. Code 2 gives `OpenXR: no runtime`.
  - `Nri_XrCreateSession(device, queue): bool`. It checks the physical device, calls `xrGetVulkanGraphicsRequirementsKHR`, and creates a LOCAL space.
  - `Nri_XrRecommendedWidth/Height(): int`.
  - `Nri_XrCreateSwapchain(w, h): int`, which returns the image count. It creates 2 layers in the first offered of `RGBA8_SRGB` or `BGRA8_SRGB`.
  - `Nri_XrSwapchainFormat(): NriFormat` and `Nri_XrSwapchainTexture(i): NriTexture`.
  - `Nri_XrPollEvents(): int`, which returns the session state and begins or ends the session itself.
  - `Nri_XrBeginFrame(): bool`, which returns shouldRender. It calls wait, begin and locate.
  - `Nri_XrViews(out: f32[20])`: per view, the position (3), the orientation (4) and the angles L R U D.
  - `Nri_XrAcquireImage(): int`, `Nri_XrReleaseImage()`, `Nri_XrEndFrame(rendered: bool)` and `Nri_XrDestroy()`.
- Implementation notes:
  - The loader is loaded at run time: `LoadLibrary("openxr_loader.dll")` or `dlopen("libopenxr_loader.so")`, then `xrGetInstanceProcAddr`. Examples without OpenXR keep no dependency on it.
  - On Android, `xrInitializeLoaderKHR` takes the `android_app` from `Nri_SetAndroidApp`.
- Produces `openxr_nri`:
  - Under `-vk`, it creates the instance, device, session and swapchain, clears layer 0 red and layer 1 green, and ends each frame.
  - `-test` renders 30 frames and reads both layers back (layer 0 pixel 255,0,0; layer 1 pixel 0,255,0).
  - A failed `Nri_XrCreateInstance` takes the `unsupported()` path.

- [ ] **Step 1: Write the failing tests.**
  - `openxr_nri.no_runtime.vk`: `-vk -test` with `ENVIRONMENT XR_RUNTIME_JSON=${CMAKE_BINARY_DIR}/no_such_runtime.json` and `PASS_REGULAR_EXPRESSION "OpenXR: no runtime"`.
  - Only when `NTG_OPENXR_RUNTIME_TESTS` is on: `openxr_nri.vk` with the system runtime and `SKIP_RETURN_CODE 77`.
- [ ] **Step 2: Run it.** Expected: FAIL (the example is missing).
- [ ] **Step 3: Implement** the fetch, `nri_openxr.cpp`, the device-extension hook, the .d.ts and the regeneration, and `openxr_nri.ts`.
- [ ] **Step 4: Run** `ctest -R "^(openxr_nri|multiview_nri|basic_triangle_nri)\."`. Expected: PASS.
  - Also run `openxr_nri.exe -vk -test` with `XR_RUNTIME_JSON` unset and the runtime's error forced (e.g. `XR_RUNTIME_JSON` pointing at an empty JSON file). Expected: an `OpenXR:` message and exit 77, never a crash.
  - Ask the user before any run that would start SteamVR.
- [ ] **Step 5: Commit** "NRI interop: OpenXR (loader at run time, Vulkan binding, 2-layer swapchain), openxr_nri".

### Task 4: `-vr` in golden_line_nri_vr — the seat in the headset

**Files:**
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr.ts`
- Modify: `CMakeLists.txt` (tests)

**Interfaces:**
- Consumes: tasks 1–3.
- Produces the `-vr` option:
  - Vulkan only, with stage 1's multiview path, MSAA forced to 1 and the UI off. It applies the `-mobile` preset unless `-desktop` is given.
  - `-scale` defaults to 0.6 of the recommended per-eye size, and the swapchain is that size.
  - `initialize` calls `Nri_XrCreateInstance` before `Nri_CreateDevice`. Any failure sets `unsupportedReason` to `Nri_XrGetError()`.
  - Each frame:
    1. `latencySleep` waits on the queued frame as now.
    2. `renderFrame` calls `Nri_XrPollEvents`. When the session isn't running it records nothing. When it isn't FOCUSED, the ride clock and the sound hold, as the active callback does.
    3. `Nri_XrBeginFrame`, then `Nri_XrViews`. Each view goes through `composeView(SeatAnchor…, recentre)` and then `setEyeView`. The recentre is set once, from the first views.
    4. The scene and the per-eye passes run as in `-vrSim`. Eye k is tone-mapped into the XR image's layer k (one-layer colour attachment views, added to the interop if missing).
    5. The image goes back to ColorAttachment, then `Nri_XrReleaseImage` and `Nri_XrEndFrame`.
  - The window's swap chain is never acquired or presented under `-vr`.
  - `-test` with a runtime renders 30 frames and reads both layers back side by side into `-testOutput`, checked with `checkVrFrame`.

- [ ] **Step 1: Write the failing tests.**
  - `golden_line_nri_vr.vr_no_runtime.vk`: `-vk -vr -test` with the missing `XR_RUNTIME_JSON` and `PASS_REGULAR_EXPRESSION "OpenXR: no runtime"`.
  - Opt-in only: `golden_line_nri_vr.vr.vk` (system runtime, `SKIP_RETURN_CODE 77`).
- [ ] **Step 2: Run it.** Expected: FAIL (unknown `-vr`).
- [ ] **Step 3: Implement** `-vr`.
- [ ] **Step 4: Run** `ctest -R "^(golden_line_nri_vr|golden_line_nri|openxr_nri)\."`. Expected: PASS. The mono and `-vrSim` tests are unchanged.
- [ ] **Step 5: Commit** "golden_line_nri_vr: -vr, the window seat in an OpenXR headset".

### Task 5: The Quest 3 APK

**Files:**
- Modify: `CMakeLists.txt`
  - The loader built for Android from the same FetchContent. If the SDK's Android loader build doesn't configure under this NDK setup, fall back to the Maven Central AAR `org.khronos.openxr:openxr_loader_for_android:1.1.65` and take its prefab `libopenxr_loader.so`; record a Ruling.
  - An `OPENXR` flag on `add_tslang_nri_example`/`add_tslang_android_app`: `--extra-lib libopenxr_loader.so` and `--manifest-extra tools/android/openxr_manifest.xml`.
  - `golden_line_nri_vr` and `openxr_nri` get `OPENXR`.
- Modify: `tools/package_apk.py`, `tools/android/AndroidManifest.xml.in`: a `--manifest-extra <xml>` file whose `<top>`, `<application>`, `<activity-attributes>` and `<intent-filter>` children are inserted at new placeholders. Without the flag, the output is unchanged.
- Create: `tools/android/openxr_manifest.xml` with:
  - `uses-feature android.hardware.vr.headtracking` (required, version 1);
  - the permissions `org.khronos.openxr.permission.OPENXR` and `OPENXR_SYSTEM`;
  - `<queries>` for the runtime broker providers (`org.khronos.openxr.runtime_broker;org.khronos.openxr.system_runtime_broker`) and the `OpenXRRuntimeService`/`OpenXRApiLayerService` intents;
  - `meta-data com.oculus.supportedDevices = quest3|quest3s`;
  - `android:screenOrientation="landscape"`;
  - the intent categories `com.oculus.intent.category.VR` and `org.khronos.openxr.intent.category.IMMERSIVE_HMD`.
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr.ts`: on Android, `-vr` is on unless `-novr` is given.
- Create: `tools/apk_check.py <apk> [--has-lib NAME]... [--manifest-has TEXT]... [--manifest-lacks TEXT]...`. It reads the zip listing and `aapt2 dump xmltree --file AndroidManifest.xml` from the SDK's build tools.

- [ ] **Step 1: Write the check.** Run `python tools/apk_check.py build-android-arm64/bin/golden_line_nri_vr.apk --has-lib libopenxr_loader.so --manifest-has com.oculus.intent.category.VR --manifest-has android.hardware.vr.headtracking --manifest-has quest3`. Expected: FAIL.
- [ ] **Step 2: Implement** the above. Then run `python tools/android.py build --abi arm64 golden_line_nri_vr` and `python tools/android.py build --abi arm64 basic_triangle_nri`.
- [ ] **Step 3: Run** the check. Expected: PASS for golden_line_nri_vr. Then run `apk_check.py …/basic_triangle_nri.apk --manifest-lacks com.oculus` and `--manifest-lacks openxr`. Expected: PASS (other apps are unchanged).
- [ ] **Step 4: Build** `build-release-rtx-own` and run `ctest -R "^(golden_line_nri_vr|openxr_nri)\."` there. Expected: PASS.
- [ ] **Step 5: Commit** "golden_line_nri_vr: the Quest 3 APK (OpenXR loader, immersive manifest)".

### Task 6: Docs, the headset checklist, PR

**Files:**
- Modify: `docs/golden_line_vr.md`: a `-vr` section; the opt-in runtime tests (`-DNTG_OPENXR_RUNTIME_TESTS=ON`, SteamVR or another desktop runtime); the stage's Rulings.
  - It also gets a **Headset checklist** for the user: `adb install -r build-android-arm64/bin/golden_line_nri_vr.apk`, then check that the app starts immersive in the window seat, the eyes are not swapped and show no vertical disparity, head tracking works, the horizon stays steady while the coach rocks, taking the headset off pauses the ride and the sound, sound plays, and the `adb logcat` frame times are noted for stage 4.

- [ ] **Step 1: Write the docs. Commit** "docs: golden_line_nri_vr -vr and the headset checklist".
- [ ] **Step 2: Push** `golden-line-nri-vr-openxr` and open a PR with base `golden-line-nri-vr` (stacked on #407). The description says what is in it, which tests ran, that no headset or real runtime run has happened yet, and links the checklist.
