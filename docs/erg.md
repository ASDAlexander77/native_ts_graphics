# erg: a ride over the dunes

`erg` is an original example: you stand on a level deck on the back of a giant burrower and steer it over endless
dunes, in a window or in a PC headset. It is **in progress**. What is here are the ride itself, the creature, the sand that
gives way to it and the light; nobody has ridden it in a headset yet
([the design](superpowers/specs/2026-12-29-erg-design.md)).

![The creature, 400 m long, with sand heaped before its head and dust behind it](screenshots/erg.jpg)

![The dunes, their crests winding and running into each other](screenshots/erg_dunes.jpg)

![Its mouth: three rows of teeth, half under the sand that slides into it](screenshots/erg_mouth.jpg)

![From the deck back along the creature into the low sun, dust on both sides](screenshots/erg_deck.jpg)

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
| `-script <name>` | ridden by a script: `cruise`, `straight`, `slalom`, `wander`, `circle`, `stop`, `uturn` or `auto` |
| `-start <x> <z> <heading>` | where the ride begins: metres, and degrees to the right of -z |
| `-dunes <0..1>` | how high the dunes are (1): lower ones for a gentler ride, 0 for level sand |
| `-eye <x> <y> <z>`, `-target <x> <y> <z>`, `-fov <degrees>` | a still camera, and its view's height |
| `-vrSim`, `-ipd <m>`, `-vrSimFov <8 angles>` | both eyes side by side in a window, without a headset |
| `-sun <up> <heading>` | where the sun is: degrees over the horizon (5 to 85; 11), and to the right of -z (233) |
| `-profile` | the GPU's time a pass, logged |
| `-poseDump`, `-vignetteHold <0..1>`, `-frames <n>`, `-refill`, `-noSpray`, `-noDust`, `-look <turn> <tip>`, `-from <right> <up> <ahead>`, `-showHide`, `-showBody`, `-showBuried`, `-noShadow`, `-lightCheck <dunes, steady, still or trench>`, `-rideSteps <n>`, `-sandCheck <straight, uturn or held>` | for the tests |

## The ride

- **The deck stays level.** It is a bare floor on four legs, with nothing before the view. It turns with the path and rises with the ground, but never rolls or pitches. Its four legs
  take up the difference to the creature's back.
- **Limits.** The deck keeps to 15 m/s, 1.5 m/s² forward, sideways and up, and 5 degrees/s² of turning. The ride holds
  itself to a little less (`examples/erg/erg_ride.ts`). It looks 120 m ahead along its path and slows down before a
  crest or a turn that would exceed them, to about 6 m/s over a sharp crest. On a slope, braking lifts or drops the deck too: the ride
  counts both together, begins to brake early, and eases every change of speed in and out. No turn is tighter than 70 m in radius, or the creature would
  meet its own tail.
- **The dunes** (`erg_dunes.ts`) are two sets that cross, up to about 70 m high, their crests winding and running into each other
  with hollows between. Their steep sides lie at 25 to 32 degrees, as loose sand does; the creature goes straight up and down them.
- **The surface ridden** (`erg_surface.ts`) is smoother than the ground, and within 3 m of it.
- **Fixed steps** of 1/90 s, shown between the last two. In a headset the ride moves by the time between the frames'
  predicted displays, not by how long they took to render.
- **The vignette** (`erg_vignette.ts`) darkens the view from 30 to 50 degrees off its middle, over 0.3 s. It never covers
  the deck, whose floor stays as something steady to look down at.

## The ground

Four rings of 320 x 320 cells, 0.25, 1, 4 and 16 m wide, move with the camera (`erg_ground.ts`, `shaders/erg.hlsl`). The
finest lies between the heights of the second. Their heights come in tiles of 64 x 64, built on the CPU ahead of the camera in about 2 ms a frame at most, and blend into
the next ring's near the edge. Everything is drawn relative to the camera, so a ride 400 km out looks the same.

## The sand

The body presses a trench up to 2.5 m deep into the sand, with ridges up to 1 m high at its sides. Before the mouth it slides in, and
at both sides of the head it boils: lumps up to 2.5 m high that rise and sink as it moves on, and stand still when it does. What stands too steep slides down, and the wind levels it all within about a minute.

- **Two windows** of 1024 x 1024 texels around the head, of 0.25 m (256 m wide) and 2 m (2 km wide), hold how far the sand
  is from the dune's height, and how fresh it is (`erg_sand.ts`, `shaders/erg_sand.hlsl`). They wrap around as the
  creature moves; sand that comes back into the fine one is taken from the coarse one. Beyond them nothing has moved.
- **30 steps a second**, whatever the frame rate, on the GPU: the body pressed in, then one pass of sliding. The body's
  footprint, a segment each, comes from the ride (`erg_tread.ts`). Sand slides by the slope of what was moved, not of the
  dune under it. While the ride is held, so is the sand.
- **Each frame** shows it between the last two steps, with the body where it is drawn, as a texture of heights, slopes
  and freshness. The ground's vertices take the heights, its pixels the slopes.
- **Spray** (`erg_spray.ts`, `shaders/erg_spray.hlsl`): puffs thrown up beside the first 30 m of the body, more the faster it
  goes, none at rest. They never enter the deck's space, and fade within 3 m of the eyes.
- **Dust** (`erg_dust.ts`, `shaders/erg_dust.hlsl`): puffs that grow to 14 m wide in 6 to 10 s, six a metre ridden, from 20 to
  120 m behind the front. The wind carries them along x. They glow against the sun, are dark in a shadow, fade towards
  the ground, and are gone before they are 4 m from the eyes.

## The creature

400 m long and 20 m wide, all of it made in code when the program starts.

- **Its shape** (`erg_shapes.ts`): sixteen meshes, among them three plates for the back, two for each side, the mouth,
  its 46 teeth in three rows, the brow over it, the eye and the paddles. The head stays low: from the deck the sand is seen
  from some 30 m ahead on.
- **Its parts** (`erg_creature.ts`): rings of plates every 5 m along the path, each over the front of the one behind it, so
  that they slide over one another in a turn and never gape. Waves lift them a little and row the paddles, by the way
  ridden: at rest nothing moves.
- **Its stone** (`shaders/erg_creature.hlsl`): rough scales of about 1.7 m, each lying over the next, with pits, a few
  cracks and drifted sand, from noise in the plate's own metres; rust brown, with a dull metal's shine. The teeth are horn,
  and let some of the light through. Each fades out before it is finer than a pixel.

## The light

A late afternoon: the sun 11 degrees up in a warm sky, and what is far melts into the sky behind it.

- **The dunes' shadows** (`erg_light.ts`, `shaders/erg_shadow.hlsl`): each frame, a walk over the ground's heights towards the
  sun says how high the shadow stands at each place: under one height nothing of the sun is seen, over another all of it, so
  edges are soft. Each of the two follows its own rim of the sun. Three textures of 512 x 512, with texels of 0.5, 2 and 8 m, out to 2 km; the trench throws shadows too. The
  texels keep their places on the ground, so shadows don't swim.
- **The creature's shadow**: its parts as the sun sees them, in three maps: 2048 x 2048 texels of 21 cm for all of it, as many
  of 5 cm for its front 100 m, and 1024 x 1024 of 8 mm around the deck, whose legs are 16 cm wide and would flicker in the others as the deck turns.
- **Distant dunes** are drawn up to 1.4 times as high as they are, growing from 700 to 2000 m away, or the horizon would be a
  line. They sink to their own height as you come nearer; the ground you ride on is never changed.
- **Ripples** 0.12, 0.4 and 3 m long, on the slopes to the wind, only as far as pixels can show them.
- The image is dithered by half a step of 8 bits, the same for both eyes, so that the sky shows no bands.

## Tests

`ctest --test-dir build-release -R "^erg"`: all headless, those with `-vr` on the scripted stub runtime.

- `erg_ride_test.*`: the limits, on every script, at different frame rates and far out.
- `erg.*`: images on both APIs, with a check for gaps in the ground; each eye against a plain render from its place
  (`tools/vr_eye_compare.py`); ground built on the way against ground built afresh, but for a few pixels by 1 of 255 (`tools/erg_stream_check.py`); the mirror; the ride as the headset shows it (`tools/erg_pose_check.py`); the trail, the spray and the dust from a still camera
  (`tools/erg_sand_look.py`, `tools/erg_spray_look.py`, `tools/erg_dust_look.py`); the creature's stone, near and from 200 m
  (`tools/erg_creature_look.py`); `erg.body_gaps`: a tight turn without a gap between its plates; the creature's shadow, the shade and the sky (`tools/erg_light_look.py`), the shadows in the picture (`tools/erg_shadow_look.py`), the horizon (`tools/erg_horizon.py`); `erg.light*`: the
  dunes' shadows against a walk over the dunes in 64-bit numbers; `erg.sand_*`: the sand a ride leaves.
- `erg_sand_test.*`: the sand alone, on both APIs: pressed, slid, faded, come to rest, met again, far out, heaped before the head, and as shown.

## Speed

GPU time a frame for both eyes, `-vr -profile -script circle` on the stub runtime, GeForce RTX 5080, 2698 x 2698 an eye
(`-scale 5.27`, `max_size=4096`), 4 samples: **2.6 ms** (scene 1.15, shadows 1.09, output 0.26, sand 0.11).
Looking back through the dust costs 3.0 ms more, 5.2 in all (`-vrSim -look 180 -12 -windowSize 5396 2698`, with and without `-noDust`). The budget at 90 Hz is 9 ms.

## The headset ride

Not done yet. Stand where you'll ride, look straight ahead and press the right button once. Ride for ten minutes, then
answer:

1. Did you feel sick or uneasy at any point? When: turning, crests, speeding up, stopping?
2. Do turns feel late, at full speed and when slow?
3. Is the vignette helping, or in the way? Compare `-vignette 0`.
4. Is the view's height right, and does the deck, which has no railing, feel steady and safe underfoot?
5. Are the long ways down the dunes' steep sides comfortable? Compare `-dunes 0.5`. Are 15 m/s and the wide turns too slow, right, or too fast?
6. Does the frame rate hold? Look at SteamVR's performance graph.
7. Does the sand look solid at the body's sides, and does the trail behind look right when you turn around?
8. Does the spray disturb you?
9. Is the creature's back, 20 m wide, in the way of the view?
10. Is the sun in your eyes while you steer?
11. Do shadows or ripples swim or flicker, on the ground or on the deck?
12. Do you see the distant dunes sink as you ride towards them?
13. Are 400 m of creature too much to steer, or its turns, 70 m in radius, too wide?
14. Does the sand heaped before the head, or the dust, disturb you? Look back, and stop once with the wind behind you.
15. Do the scales, the cracks or the plates' edges shimmer, near or far down the body?
