# golden_line_nri_vr: the Golden Line ride on a standalone Meta Quest 3

## Intent

The user wants to ride the Golden Line in VR, standalone on a Meta Quest 3 (no PC, no Link): sit in a coach,
stand in the cab, stand by the track as the train passes, look around and move about inside the coach and the
cab. `examples/golden_line_nri_vr/` is a copy of golden_line_nri made for this (PR #407); the VR work happens
there, and golden_line_nri and Donut's golden_line must not change in behaviour.

## Goals

- An APK (`golden_line_nri_vr`, arm64) that starts as an immersive OpenXR app on the Quest 3, rendering both eyes
  to the headset with head tracking (6DoF), at the headset's frame rate (72 Hz) without dropping frames in the
  ride's steady state.
- Three places, chosen by the player:
  - **seat**: in the coach (the ride's `interior` shot, `-shot seat`);
  - **cab**: in the driver's cab (the `cab` shot);
  - **lineside**: standing beside the track, the train coming towards you and passing (the `trackside` shot).
- In the seat and the cab: look around (head), lean/stand/step (room-scale tracking), walk with the left
  thumbstick along the coach aisle / about the cab floor, confined to the vehicle and carried with the train;
  the right thumbstick snap-turns 30°.
- At lineside: head tracking and real steps only (no thumbstick walking).
- One controller button (right A) cycles seat → cab → lineside → seat; every change fades through black (~0.25 s).
  The ride starts in the seat.
- The train runs the line continuously; the hour cycles as now; the soundtrack plays (the existing Sound, Android
  AAudio path).

## Non-goals

- No drone, bridge or tunnel shots; no director, no automatic cuts, no director jumps along the line.
- No HUD and no settings panel in the headset (a VR panel is later work, if ever).
- No Quest 2 tuning now (it may run with a later lower-detail setting; not targeted).
- No PC VR (Link / SteamVR), no D3D, no RTX paths.
- No hand tracking, no controller models drawn.

## Anti-goals (failure even if it "works")

- Dropped or uneven frames in the headset, or the camera moving/cutting without the player asking: sickness.
- golden_line_nri or Donut's golden_line changing output: their shaders are shared (`golden_line_shaders`), so
  every existing shader permutation must stay byte-identical; VR adds permutations only.
- Copying Meta SDK code or samples into the repo: the Khronos OpenXR loader and headers only (Apache-2.0),
  fetched at configure, like the other SDKs.

## Constraints

- Quest 3: Adreno 740 (XR2 Gen 2), Vulkan 1.3, Horizon OS (Android), OpenXR runtime via the Khronos loader.
  Per-eye recommended size 2064x2208, 72/90/120 Hz; 72 Hz = 13.9 ms.
- Measured reference: on a Galaxy S23 Ultra (same GPU family, higher clocks) golden_line_nri's `-mobile` preset
  (half resolution, one view, 1024 shadow maps, 1x MSAA) takes 50–60 ms a frame, mostly geometry
  (terrain/trees/grass/train 3–7 ms each, shadows ~11 ms). So the VR build needs multiview, fixed foveation,
  and a 2–4x geometry cut; numbers decided by measuring on the headset (`-profile`), not guessed.
- The app is a NativeActivity APK packed by `tools/package_apk.py` (no Gradle) running NRIFramework's sample loop
  on GLFW's Android platform (`core/android_main.cpp`, `core/nri/nri_interop.cpp`).
- tslang (`-mm` gc/rc/own) is the language; the examples must keep building in the three memory models the
  release workflow builds.

## Approaches considered

1. **OpenXR through a small C++ layer, both eyes in one multiview pass** — chosen by the user. NRI creates the
   Vulkan device with the extensions OpenXR asks for; OpenXR gets NRI's native handles; the headset's swapchain
   images are wrapped as NRI textures; the scene renders once into 2-layer targets with NRI's layer-based
   multiview, shaders picking the eye by `SV_ViewID`. Costs a VR permutation of the scene shaders. The only
   option likely to reach 72 Hz.
2. Same OpenXR layer, each eye in its own pass: no shader changes, but every draw and all CPU recording twice —
   rejected, the frame budget can't afford it.
3. Meta's VrApi (Mobile SDK): deprecated by Meta in favour of OpenXR — rejected.

## Design (decided)

### OpenXR layer (C++)

- New `core/openxr.cpp` (+ `core/openxr.d.ts`), linked into examples that ask for it (CMake option on
  `add_tslang_nri_example`, e.g. `OPENXR`), Android-only for now. The Khronos OpenXR-SDK (loader + headers) is
  fetched at configure (FetchContent / ExternalProject, pinned release) and `libopenxr_loader.so` goes into the
  APK.
- Device: `XR_KHR_vulkan_enable` (v1) gives the instance/device extension strings; `Nri_CreateDevice` gains a way
  to pass extra extensions (NRI's `DeviceCreationDesc::vkExtensions`) and the app checks
  `xrGetVulkanGraphicsDeviceKHR` equals NRI's physical device (`GetPhysicalDeviceVK`; the Quest has one GPU).
  The session binding takes NRI's `GetInstanceVK`, `GetPhysicalDeviceVK`, `GetDeviceNativeObject`,
  `GetQueueFamilyIndexVK` and the graphics queue.
- Session/loop: `xrWaitFrame` / `xrBeginFrame` / `xrLocateViews` / `xrEndFrame` drive the frame; the GLFW window
  stays (NRIFramework needs it) but is never presented to in VR mode. Session state events (focus lost,
  stopping) pause the ride and the sound (as `Nri_SetActiveCallback` does now).
- Swapchain: one 2-layer colour swapchain (sRGB, recommended size × render scale) and, if useful, depth
  (`XR_KHR_composition_layer_depth`); images wrapped with `CreateTextureVK`. One projection layer, two views.
- Fixed foveated rendering via `XR_FB_foveation` / `XR_FB_swapchain_update_state` if the runtime offers it
  (level chosen by measurement).
- Input: an action set — right A (cycle place), left thumbstick (walk), right thumbstick (snap turn); the pose
  comes from `xrLocateViews` in a STAGE (fallback LOCAL) reference space.
- Manifest: the immersive-HMD intent categories, `com.oculus.supportedDevices` = quest3, head-tracking
  `uses-feature`, the OpenXR runtime-broker queries/permission; `package_apk.py` gets a per-example manifest
  addition hook.

### Rendering

- Scene targets (colour/MSAA, depth, the guides the passes read) become 2-layer arrays; the scene pass renders
  with `viewMask = 0b11`, `Multiview::LAYER_BASED`.
- Shaders: a `GL_MULTIVIEW` permutation of every pass that draws in eye space: `c_Globals` gains the second eye's
  `worldToClip` (and eye position, for specular/fog/anything view-dependent); the vertex stage picks by
  `SV_ViewID`. Existing permutations unchanged (byte-check against the current build's binaries, as the NRI port
  did).
- Full-screen/post passes (bloom, tone map, steam fields, motes) run per layer; the steam and anything with a
  screen-space grid use each eye's projection.
- Shadows: one cascade set fitted to the union of both eyes' frusta; computed once per frame.
- The lake mirror: one mirror view from the centre eye (small parallax error accepted unless it shows).
- Floating origin, streaming and chunk selection use the centre eye.

### The ride in VR

- RideCore's cameraman restricted to three shots (seat = interior, cab, lineside = trackside); the director, the
  automatic cuts and jumps are off; the place changes only on the button, with the fade.
- Camera = the shot's base pose (in the vehicle's frame for seat and cab, the world for lineside) × the
  player's offset (thumbstick walk + snap-turn yaw, kept in the vehicle frame) × the tracked head pose. The shot's
  own look/sway animation is not applied in VR (the head is the look).
- Walking: clamped to a floor rectangle per vehicle (coach aisle and seat rows; cab floor); offset resets on a
  place change.
- Lineside: the trackside shot's spot ahead of the train, re-placed when the button picks lineside or when the
  train is well past (with the fade).

### Comfort and alignment (my calls, from the builder check)

- Reference space LOCAL (fallback STAGE ignored for now): on every place change the head pose is recentred so
  the tracked head maps onto the shot's eye (position and yaw); real movement afterwards adds to it. Seated or
  standing both work; eye height is never counted twice.
- The view is carried in the vehicle's frame for position, heading and the gradient's pitch, but the vehicle's
  roll/sway (golden_line_traincore.ts, 2–7 Hz) is not applied to the view: the horizon stays steady and the
  interior rocks around the player.

### Shared ride code (my call)

- VR adds opt-in paths to `examples/golden_line/golden_line_shots.ts` / `golden_line_ride.ts` (shot restriction,
  no director/cuts/jumps, base pose without the shot's own look/sway, lineside re-placement) instead of
  forking them; golden_line and golden_line_nri must behave identically, checked with their existing tests and a
  ride-pose dump compare (as the NRI port's ride stage did).

### Performance

- Agreed with the user: render scale, view distance, grass density, tree detail, shadow cascades and MSAA may
  be lowered freely; steam, birds, motes, the lake mirror and sound stay, simplified if needed but not removed.
  Application SpaceWarp only as a later fallback, not in this design.
- Start from `-mobile`; add a `-vr` preset tuned on the headset with `-profile` (GPU per pass to logcat): render
  scale, foveation level, view distance (AHEAD/BEHIND), grass density, tree LOD distances, shadow map size and
  cascade count, MSAA 1x/2x/4x (Adreno resolves MSAA cheaply on tile; 4x may be affordable).
- Target: steady 72 Hz in the ride with headroom; 90 Hz not required.

### Testing

- Desktop: a `-vrSim` mode (Vulkan, no OpenXR) rendering the multiview path into 2-layer targets with a fixed
  IPD and showing both eyes side by side; `-test` on it in CTest (`golden_line_nri_vr.vrsim`) so the multiview
  shaders and passes are exercised without a headset. The non-VR `-test` stays.
- Existing golden_line / golden_line_nri tests unchanged; shader binaries of existing permutations byte-identical.
- Headset access: not available to the builder yet (the user will set up developer mode/adb later). Until then
  everything up to the APK is built and checked on desktop (`-vrSim`) and the user runs the headset checks;
  tuning the `-vr` preset waits for headset access.
- Quest 3: installed over adb (developer mode); checks: starts immersive, both eyes correct (no swapped eyes, no
  vertical disparity), head tracking, the three places and the fade, walk clamp, snap turn, pause on removing the
  headset, sound; `-profile` frame times logged.

## Left to the builder

- Exact OpenXR-SDK version, how the loader is built/fetched, and the manifest details.
- How `TsSample`'s loop yields to OpenXR's frame timing (inside NRIFramework's loop or a VR loop beside it).
- Which passes need per-eye data beyond `worldToClip`/eye position.
- Floor rectangles per vehicle (from the train geometry in examples/golden_line).
- The `-vr` preset's numbers (from measurement).
- Staging into PRs (suggested: OpenXR bring-up clearing to a colour → multiview scene → places/input → performance).
