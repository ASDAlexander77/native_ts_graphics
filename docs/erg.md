# erg: a ride over the dunes

`erg` is an original example: you stand on a level deck on the back of a giant burrower and steer it over endless
dunes, in a window or in a PC headset. It is **in progress**. What is here is stage 1, the ride itself, with a creature
made of plain boxes: it answers whether the ride is comfortable in a headset before anything else is built on it
([the design](superpowers/specs/2026-12-29-erg-design.md)).

It renders with NRI: Direct3D 12 and Vulkan in a window, Vulkan with a headset.

## Build and run

```
cmake --preset release
cmake --build --preset release --target erg
build-release/bin/erg.exe -vk
```

In a headset: start SteamVR, connect the headset and see that SteamVR shows it as ready, then `run_erg_steamvr.bat`.
Arguments go to the example. The script uses SteamVR for that run even if another OpenXR runtime (Meta's, say) is the
system's active one; `erg.exe -vk -vr` by itself uses the active one. If it stops, the window stays open with the reason.

## Controls

| | Window | Headset |
|---|---|---|
| Steer | A, D | left stick (or A, D) |
| Faster, slower | W, S | left stick forward, back (or W, S) |
| Look about | drag with the left button | your head; right stick: 30 degree turns |
| Back over the deck's middle | | right button (A), or the space bar |
| Leave | Escape | the headset's menu |

In the headset, with no controller and no key for 5 seconds, the ride steers itself until you do. With the headset off or
its menu open, the ride stops; it starts from rest when you are back.

You begin over the middle of the deck, looking ahead, from wherever you stand when the headset is first on. The right
button, the space bar and the headset menu's own recentring put you back there.

A stick held hard to one side also slows the ride, to between 5 and 8 m/s: the tightest turns would push you sideways at
full speed. It speeds up again once the turn has straightened.

## Switches

| Switch | |
|---|---|
| `-vr` | in the headset (Vulkan) |
| `-scale <f>` | the size of an eye's image, by the headset's own (1) |
| `-nomirror` | with `-vr`, nothing in the window |
| `-vignette <0..1>` | how much the sides of the view darken while speeding up, slowing down or turning (1 in the headset, 0 in a window) |
| `-msaa <1, 2, 4 or 8>` | samples a pixel (4) |
| `-script <name>` | ridden by a script: `cruise`, `straight`, `slalom`, `wander`, `circle`, `stop` or `auto` |
| `-start <x> <z> <heading>` | where the ride begins: metres, and degrees to the right of -z |
| `-eye <x> <y> <z>`, `-target <x> <y> <z>`, `-fov <degrees>` | a still camera, and its view's height |
| `-vrSim`, `-ipd <m>`, `-vrSimFov <8 angles>` | both eyes side by side in a window, without a headset |
| `-profile` | the GPU's time a pass, logged |
| `-poseDump`, `-vignetteHold <0..1>`, `-frames <n>`, `-refill` | for the tests |

## The ride

- **The deck stays level.** It turns with the path and rises with the ground, but never rolls or pitches. Its four legs
  take up the difference to the creature's back.
- **Limits.** The deck keeps to 15 m/s, 1.5 m/s² forward, sideways and up, and 5 degrees/s² of turning. The ride holds
  itself to a little less (`examples/erg/erg_ride.ts`). It looks 120 m ahead along its path and slows down before a
  crest or a turn that would exceed them. No turn is tighter than 40 m in radius.
- **The surface ridden** (`erg_surface.ts`) is smoother than the ground (`erg_dunes.ts`).
- **Fixed steps** of 1/90 s, shown between the last two. In a headset the ride moves by the time between the frames'
  predicted displays, not by how long they took to render.
- **The vignette** (`erg_vignette.ts`) darkens the view from 30 to 50 degrees off its middle, over 0.3 s. It never covers
  the deck, which stays as a fixed frame around you.

## The ground

Three rings of 320 x 320 cells, 1, 4 and 16 m wide, move with the camera (`erg_ground.ts`, `shaders/erg.hlsl`). Their
heights come in tiles of 64 x 64, built on the CPU ahead of the camera in about 2 ms a frame at most, and blend into
the next ring's near the edge. Everything is drawn relative to the camera, so a ride 400 km out looks the same.

## Tests

`ctest --test-dir build-release -R "^erg"`: all headless, those with `-vr` on the scripted stub runtime.

- `erg_ride_test.*`: the limits, on every script, at different frame rates and far out.
- `erg.*`: images on both APIs, with a check for gaps in the ground; each eye against a plain render from its place
  (`tools/vr_eye_compare.py`); ground built on the way against ground built afresh (`tools/erg_stream_check.py`); the mirror; the ride as the headset shows it (`tools/erg_pose_check.py`).

## Speed

GPU time a frame for both eyes, `-vr -profile -script circle` on the stub runtime, GeForce RTX 5080, 2698 x 2698 an eye
(`-scale 5.27`, `max_size=4096`), 4 samples: **0.65 ms** (scene 0.47, output 0.18). The budget at 90 Hz is 9 ms.

## The headset ride

Not done yet. Stand where you'll ride, look straight ahead and press the right button once. Ride for ten minutes, then
answer:

1. Did you feel sick or uneasy at any point? When: turning, crests, speeding up, stopping?
2. Do turns feel late, at full speed and when slow?
3. Is the vignette helping, or in the way? Compare `-vignette 0`.
4. Is the view's height right, and does the deck feel steady underfoot?
5. Are 15 m/s and the wide turns too slow, right, or too fast?
6. Does the frame rate hold? Look at SteamVR's performance graph.
