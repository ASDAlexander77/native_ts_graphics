# golden_line_nri_vr on SteamVR

Status: approved 2026-12-22. Builds on
[the Quest 3 design](2026-12-19-golden-line-nri-vr-design.md), whose "No PC VR (Link / SteamVR)" non-goal this lifts.

## Intent

The user has the Golden Line in VR for the Quest 3 and wants the same ride on SteamVR: the window seat in a PC
headset, the head tracked, at a quality fit for a desktop GPU. After riding in the headset, the user asked for the
controllers too: without them the view can't be changed from the window seat.

## What exists

`golden_line_nri_vr -vk -vr` on Windows already renders through the system's OpenXR runtime, which SteamVR is. It has
now run once on a real headset (2026-12-22, by the user: SteamVR over Steam Link, on the RTX 5080). SteamVR's log shows
the session focused for 75 s, frames of 2576 x 2696 an eye accepted, and the GPU matching. It also blames slow GPU
rendering for some late frames (up to 100 in 15 s) and the network for others. The log doesn't show which settings the
run used beyond its full size.

There is no controller input in the OpenXR layer, and `-vr` always places the head at the window seat (`SeatAnchor`),
whatever shot is chosen.

## Goals

- `-vr` on Windows runs in SteamVR with desktop quality by default.
- The desktop window shows what the headset's left eye sees.
- The device is made on the GPU the runtime asks for.
- A controller button changes the place: window seat, driver's cab, lineside. A thumbstick turns the view.
- One script starts it.

## Non-goals

- Walking with the thumbstick, controller models, hand tracking: later.
- D3D12 or the RTX paths in VR; MSAA in the stereo pass (it stays at 1 sample; `-scale` above 1 supersamples).
- A HUD or panel in the headset. Linux.

## Anti-goals

- The Quest build changing in its graphics settings. (The controllers and places are shared, so it gets them too.)
- The view cutting or the train jumping in sight of the player: every change of place happens behind black.
- The mirror window slowing the headset's frames.
- golden_line_nri or golden_line changing.

## Approaches

1. **Extend `golden_line_nri_vr`'s `-vr`** (picked by the user): one code path for both headsets, one place to fix.
2. A separate `golden_line_nri_steamvr` example: its own name and defaults, but about 8,800 duplicated lines.
3. Valve's OpenVR API: a second VR backend beside OpenXR, with no gain here.

## Design

- **Settings.** On the desktop, `-vr` takes the full settings at `-scale 1` of the runtime's recommended size.
  `-mobile` gives the Quest's settings (scale 0.6). On Android nothing changes. `-desktop` keeps its meaning.
- **Controllers.** `nri_openxr.cpp` gets one action set with two actions: change place (a button) and turn (a stick's
  left-right axis), read once a frame while the session is focused. Suggested bindings: Quest Touch and Valve Index use
  the right A button and right thumbstick; Vive wands use the right menu button and trackpad; the simple controller
  has only the button, on its select. SteamVR's own binding screen can remap them.
- **Places.** The button goes seat, cab, lineside, seat. The view fades to black in about 0.25 s, the place changes,
  the head is recentred there, and the view fades in.
  - *Seat*: as now.
  - *Cab*: the cab shot's eye and heading, carried by the engine without its roll, without the shot's own shake.
  - *Lineside*: standing at the trackside shot's spot, level, facing the oncoming train. Once the train is well past,
    the spot moves ahead of it, behind black. If no spot nearby suits, the train is sent on as the shot does today, and
    the view stays black until that place has streamed in.
  - The sound, exposure and grass clearing follow the place, as they follow the shot now.
- **Turning.** The right stick snap-turns 30 degrees a push, about the head. It must return to the centre before the next.
- **Keyboard.** In `-vr`, 4, C and 2 choose the seat, the cab and the lineside. The other camera keys and director mode do
  nothing. `-shot seat|cab|trackside` chooses the starting place.
- **Mirror.** On the desktop, after the left eye's tone mapping, the same image is tone-mapped once more into the
  window's back buffer, filling the window and cropped to its shape. The window's swapchain is made without v-sync in
  `-vr`, so presenting never waits for the monitor. A minimised or resized window must not stop the headset's frames.
  `-nomirror` turns it off. Android has no mirror.
- **GPU.** Before the device is made, a short-lived Vulkan instance with the runtime's extensions asks
  `xrGetVulkanGraphicsDeviceKHR` which GPU it wants. That GPU's LUID (or UUID) picks NRI's adapter. If the question
  fails, the adapter is chosen as now. The check after the device is made stays, and its message names both GPUs.
- **Starting it.** `run_golden_line_steamvr.bat` runs the built example with `-vk -vr` and passes further arguments on.
  It uses the system's active OpenXR runtime and changes no setting of it.
- **Docs.** `docs/golden_line_vr.md` gets a SteamVR section: starting it, the switches, a headset checklist, and which
  runtime is active when both SteamVR and Meta's are installed.

## Testing

- All automated runs are headless, on the stub runtime; none starts SteamVR.
- The existing `-vr` stub tests run with the new desktop defaults, and one more runs with `-mobile`.
- New: the mirror on the stub, its back buffer read back and compared with the left eye's layer.
- New: the stub asks for a chosen GPU, and the example uses it. On a PC with one GPU this test is skipped.
- New: the stub plays scripted button presses and stick pushes. The pose dump checks the head's place in all three
  places, the 30-degree turns, one turn a push, and that the place changes only on a black frame.
- `-profile` on the stub records the GPU time at desktop settings.
- The example is built in the gc, rc and own memory models.
- **By the user:** the headset checklist on SteamVR. It covers the controllers and all three places.

## Risks

- SteamVR may treat the controller bindings differently from the stub. Only the headset run can show it.
- Desktop settings may be too slow at the headset's full size; the log above already shows slow GPU frames.
  `-scale` and `-mobile` are the levers; the default can change once it is measured.

## Left to the builder

The second tone-mapping pipeline if the window's format differs from the headset's, the stub's new script keys, and the
split into commits. Two PRs: the controllers and places first, as what the user is missing now, then the desktop side
(settings, mirror, GPU, script).
