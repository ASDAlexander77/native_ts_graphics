# erg: riding a giant burrower across a sand sea, in a window and in VR

Date: 2026-12-29. Status: design for approval. "erg" (a sea of sand) is a working name.

## Intent

An original example for this repository: the player steers a giant burrowing creature across dunes, standing on a
deck on its back, and the sand rises, parts and slowly fills in around it. It runs in a normal window and in a VR
headset.

The idea came up while evaluating https://fremenrider.pages.dev/, whose author forbids copying, extracting or
rebuilding its code, models and sounds. So this is our own work, not a port: see "Originality".

The user has not said more about why they want it. What they chose: an original example, runnable in VR, about
**riding and steering** the creature with comfort as the main constraint, with the sand as a **moving height map
with spray**.

## Goals

1. Ride and steer the creature across endless dunes, for as long as you like, comfortably, in a PC headset.
2. The sand visibly reacts: a bulge ahead, ridges along the sides, a trench behind that slowly fills in.
3. One executable: a window by default (D3D12 and Vulkan), the headset with `-vr` (Vulkan).
4. In the headset on the user's RTX 5080: 90 frames per second at the runtime's recommended size, so at most
   11.1 ms a frame. The design budget is 9 ms of GPU time.
5. Every stage is testable headless, without a headset.

## Non-goals

- A game: no score, enemies, objectives, saving or menus beyond the settings panel.
- Simulated grains, overhanging or pouring sand, ray tracing, DLSS or FSR, multiplayer.
- A human figure. In VR the player sees the deck, no body or hands.
- VR on D3D12: the repository's OpenXR layer is Vulkan only.
- Walking about, on the deck or on the sand, beyond the head's own movement.

## Anti-goals (failure even if it works)

- A ride that makes people sick. If stage 1 isn't comfortable for the user, stop and rework it before any artwork.
- Anything taken from, or closely imitating, the site above or the Dune books and films.
- VR as a separate copy of the example, as `golden_line_nri_vr` is of `golden_line_nri`.
- Any change to the output of an existing example.
- Silent fallbacks: `-vr` or `-vrSim` where it can't run stops and says why, as `golden_line_nri_vr` does.

## Originality

- Nobody working on this opens the site's `app.js`, models, sounds or shaders, or plays it for reference.
- No Dune names, logo, lettering, characters or terms in code, assets, docs or screenshots.
- The creature is a broad, low, armoured burrower: a brow with two eyes, overlapping back plates covered in rough scales,
  and side paddles that row through the sand. Since 2026-12-30, by the user's choice, its head is a wide mouth with
  rows of teeth, half under the sand, and it is rust brown (before: a wedge-shaped shield and no mouth). Its shapes are
  still our own, made in code; pictures the user showed guide the mood only.
- The player steers with a stick or keys from an open deck. There are no hooks, ropes or reins.
- All geometry, textures and sounds are generated in code, with no downloaded assets.
- Modules this repository already has may be reused, including those ported from StarKnightt's golden-line and
  three.js (both MIT): puffs, bloom and shadow cascades. Their notices stay in the files.

## Approaches considered (the user chose A)

- **A. A moving height map with spray (chosen).** Computed once a frame for both eyes, lowest expected cost, the
  best chance on a Quest. Sand can't overhang, and spray must hide where the body meets it.
- **B. Simulated grains near the creature.** The most convincing pouring sand, but heavy at VR rates, hard to blend
  into the dunes and unlikely on a Quest. A small patch could be added to A later, on PC only.
- **C. Sand and creature as one ray-marched surface.** Seamless contact, but the cost grows with the headset's
  resolution, twice, and little here could be reused.

## What exists, and what must change

| Need | Today | Work |
| --- | --- | --- |
| Renderer | `core/nri.ts`, frame ring, swap chain, GPU profiler | reuse |
| Both eyes in one pass | view mask `0b11` and `SV_ViewID`, as `golden_line_nri_vr` | reuse the technique in our shaders |
| Eye and recentring maths | `golden_line_nri_vr_eyes.ts` (imports nothing) | move to `core/`, golden_line imports it from there |
| Snap turn, fade to black | `golden_line_nri_vr_places.ts` | move to `core/` in the same way |
| Window mirror of the left eye | `golden_line_nri_vr_mirror.ts` | generalise into `core/` if it takes little; else write our own |
| Controllers | OpenXR layer gives **one button and one horizontal axis** | add the left stick's two axes to `core/nri/nri_openxr.cpp`, `nri_interop.d.ts`, `nri.ts` and the stub's script |
| 4x MSAA for both eyes | **none**: `golden_line_nri_vr` draws at one sample, and the interop has no texture that is both layered and multisampled | add layered multisampled colour and depth targets to `core/nri/nri_interop.cpp`, and a resolve of both layers |
| Shadow cascades | `golden_line_shadowfit.ts` (MIT port) | reuse, or move to `core/` |
| Puff textures, bloom | `golden_line_puffs.ts`, `golden_line_bloomcore.ts` (MIT ports) | reuse; first split `Rng` and `skExp`, which they import from the railway's modules, into `core/` |
| Sky, terrain, sound | tied to the railway's world | write our own |
| Sound output | `core/sound_synth.ts` (one-shot sounds) | extend or add a module for continuous sound |

Logic is written in TypeScript. C++ is only for the two thin interop additions above: the stick axes and the layered
multisampled targets.

Code goes in `examples/erg/`, shaders in `shaders/erg*.hlsl`, registered with `add_tslang_nri_example(erg SOURCE
examples/erg/erg.ts ... OPENXR)`. Moving modules to `core/` must leave every `golden_line*` test passing.

## Design

All numbers below are starting values, kept together as named constants and meant to be tuned in the headset.

### World and dunes

- Units are metres, y up. The dunes are endless and deterministic from a fixed seed, with a floating origin.
- The base height is generated **on the CPU**, in tiles, time-sliced so that no frame hitches, and uploaded as
  textures. The ride and the shaders read the same tiles, so the creature and the drawn sand can't disagree.
- Dune shape (since 2026-12-30, by the user's choice, after a photograph of large dunes they showed for the mood; before: 200 to 400 m apart, up to
  12 m high, slip faces of at most 6 m): two sets of dunes that cross, 380 and 460 m from crest to crest and up to about 70 m
  high, over a slower large-scale swell. Where they meet the higher one is the ground, so crests wind and run into each other with
  hollows between. The windward side is gentle; the lee side is a slip face from the crest nearly to the ground, 25 to 32 degrees. Fine ripples are in the shading only.
- The mesh is a set of nested grid rings around the head, snapped to their own spacing, with the height read in the
  vertex shader. It is one draw set for both eyes. No tessellation or mesh shaders, for the Quest.

### Moving sand

- Two 1024 x 1024 windows centred on the creature's head store the height difference from the base dunes and how fresh
  the disturbance is. The fine one has 0.25 m a texel (256 x 256 m), for the sand near the body. The coarse one has 2 m a
  texel (2048 x 2048 m), for the long trail: it reaches about 600 m behind the tail, 40 seconds at full speed. Drawing
  blends from one to the other. Both scroll by wrapping, so nothing is copied as they move.
- A compute pass at a fixed 30 Hz: press each body segment's shape in (trench under it, bulge ahead, ridges at the
  sides), let slopes steeper than about 34 degrees slide, then let wind fade everything back over about 60 seconds.
  Drawing blends the last two steps, so the sand doesn't step at 90 frames per second. That leaves it up to 0.5 m behind
  the body, so the drawn frame's body shape is also pressed in as the height is read, and the contact always matches.
- The difference fades to nothing at the coarse window's edge, so there is no visible border.
- It is drawing only: the ride never reads it back from the GPU.

### The creature

- 400 m long and 20 m wide (90 and 14 m until 2026-12-30: the user named the length). The head follows a path set by the steering; 64 body segments follow that same
  path behind it, each at its own arc length. This is all on the CPU, at a fixed 90 Hz step with the drawn pose
  interpolated.
- About 8 m tall: on level sand 4 m is buried and the back is 4 m above it.
- While ridden **it rises and falls with the dunes**, smoothing them instead of cutting flat through. The path of the back
  may be up to 3 m lower than its usual height above the sand at a crest, and up to 3 m higher at the foot of a slope. So the back
  is always at least 1 m above the undisturbed sand, and the belly never leaves it.
- The path is planned at least 100 m ahead. Its slope stays within 31 degrees (15 before the dunes grew). Where the limits below can't be met at the
  current speed, the creature slows first: a gentle dune is crossed at 15 m/s, a sharp crest at about 6 m/s
  (slowing from 15 to 6 m/s takes 79 m).
- Paddles and plates move from the distance travelled, so they never slide. Undulation is added to the body, never
  to the deck, and is at most 0.15 m under the deck. The body's roll there is at most 10 degrees.
- Stage 1 uses plain boxes on the segments. The final body is generated geometry with procedural materials.

### Riding and comfort

- The deck's centre is about 12 m behind the front of the head: an open platform, 4 m long and 3 m wide.
  Since 2026-12-30, by the user's choice, it has no railing and no tiller, which stood before the view. Its floor is 2 m above the back (1.5 m before the dunes grew), so the eye is about 7.5 m above level sand and about 4.5 m above a cut crest.
  The virtual eye is 1.6 m above the floor, for sitting and standing players alike, recentred as in `golden_line_nri_vr`.
- **The deck stays level**: it takes position and heading from the creature, but no roll and no pitch. Visible legs
  take up the difference, and the creature's own path is limited so that they always can (each leg moves up to 1.5 m either way
  from its middle).
- Limits on the deck's motion, enforced by the simulation and checked by tests:

  | Motion | Limit |
  | --- | --- |
  | speed | 0 to 15 m/s |
  | forward acceleration | 1.5 m/s² |
  | vertical acceleration | 1.5 m/s² |
  | sideways acceleration | 1.5 m/s² |
  | turning radius | at least 70 m, so that the creature can't meet its own tail (40 m while it was 90 m long) |
  | turning acceleration | 5 degrees a second² |

  The turning rate follows from these: at most 8 degrees a second, at about 10 m/s; 5.7 at 15 m/s (a 150 m radius); 2.5
  at 3 m/s; none when stopped. Steering harder than the speed allows slows the creature down to tighten the turn.

- The deck follows the head's path, so a turn reaches the rider about 1 second late at full speed and 4 seconds late at 3
  m/s. The head answers at once, so the player sees the turn coming. Stage 1 checks whether that feels right.
- An edge darkening fades in with turning and acceleration. It is on by default in VR, off in the window, and has a
  switch (`-vignette 0..1`). The deck stays visible through it as the steady reference.
- Nothing moves the head except the deck's motion, the player's head and snap turns: no shake, bob or cuts.
- Spray never flies through the deck.

### Controls

| | Headset | Window |
| --- | --- | --- |
| steer | left stick, left and right | A, D |
| faster, slower | left stick, up and down | W, S |
| look | the head; right stick snap-turns 30 degrees | mouse drag |
| get off, get back on | right A button | F |
| sound off and on | | M |

- The stick sets how the speed changes. Let go, and the creature keeps its speed and straightens out.
- Without controllers the ride goes on, steering gently by itself. The keyboard also works in `-vr`.
- **Getting off** (stage 3): the view fades to black and the player stands on a crest while the creature circles, dives
  and surfaces nearby. The button fades back to the deck. This is the only time it dives.
- Taking the headset off, or opening the system menu, pauses the ride and the sound.

### Picture and sound

- Late, low sun with long shadows; a slow time of day from morning to dusk, with a switch to hold it. Haze grows with
  distance. Sand shading: ripples along the wind, a grazing-angle sheen, fine glitter that is stable in both eyes.
- Spray and dust are GPU particles drawn in stereo, thrown from the head, the paddles and wind-blown crests.
  They hide where the body meets the sand.
- 4x MSAA in the window and on a PC headset, as in `golden_line_nri`'s window. In the headset
  this is new here (see the table above) and part of stage 1, so that its cost is measured from the start. No temporal
  anti-aliasing.
- Sound: wind, the deep rumble and hiss of moving sand following the speed, creaks of the deck, all synthesised.
  Stereo placement relative to the head's direction. No music.

### Switches

`-vk`, `-vr`, `-vrSim`, `-ipd`, `-scale`, `-nomirror`, `-profile`, `-test`, `-testOutput`, `-nosound` and `-time 0..1` mean
what they do in `golden_line_nri_vr`. `-msaa` also works in the headset. New: `-vignette 0..1`, and `-script <name>`, a built-in steering script that
replaces the player for tests.

## Stages, each its own plan and PR

1. **Ride test.** Dunes with simple shading, box creature, deck, steering, comfort limits, vignette, `-vrSim`, `-vr`,
   the OpenXR stick axes, 4x MSAA for both eyes. The back's height is as in the final design. **Gate:** the user rides for ten minutes on SteamVR and finds it comfortable.
2. **Moving sand.** The height window, sliding and wind, basic spray where the body meets the sand.
3. **The creature.** Its look first: rendered stills from several sides for the user to approve, then plates,
   paddles, materials, getting off and the dive.
4. **Atmosphere.** Full sand shading, sky and time of day, dust, sound, tuning to the 9 ms budget, README and gallery.
5. **Quest 3.** An APK, reduced settings and the first run on the device, aiming at 72 frames per second. If it can't
   be reached with acceptable quality, the PC version stands and the findings are written down.

## Testing

- `-test` on D3D12 and Vulkan, and `-vrSim` on Vulkan, without validation errors, in the gc, rc and own builds.
- `-ipd 0`: both halves identical. Each eye against the plain render from its place, with `tools/vr_eye_compare.py`.
- A pose dump from scripted rides (straight, hard turns, full stop, over the highest dunes): the deck level to 0.01
  degrees, every comfort limit held, legs within their travel, no jump across an origin shift or a tile edge.
- The ride gives the same path at 60, 90 and 144 frames per second for the same script.
- `-vr` on the stub runtime: stick axes, snap turns, focus lost and back, no controllers, exit.
- From stage 2: the trench is where the body went, and fades with time (the height window read back).
- All automated runs are headless and never start SteamVR. The user does the headset checks from a checklist.

## Risks

- **Comfort** can only be judged by a person, which is why stage 1 comes first. Levers: speed, turning rate, vignette,
  flatter dunes, the deck nearer the
  head, a lower sideways limit.
- **The contact between body and sand** may look cut out. Spray, ridges and darkening at the contact are the levers.
- **Glitter and thin crests** can shimmer in a headset. Filter by distance, and drop the glitter if it still does.
- **Cost at headset size** is unknown until measured. Measure from stage 1 with `-profile`; `-scale` is the last lever.
- **Quest 3**: no example's APK here has a recorded run on the device.
- tslang gaps are fixed or reported as GitHub issues, as usual.

## Calls made here, for the user to overrule

The name; the creature's look; an open deck; no goals or score; getting off as part of stage 3; PC headset
before Quest; NRI instead of Donut; the vignette on by default in VR; all assets generated; reusing this repository's
MIT ports. Made after a review of this design: the ride rises over the dunes rather than cutting flat through them, and
slows for steep ones and tight turns; sideways acceleration held to the same limit as the others; a trail about a
kilometre long that fades in a minute.

## Left to the builder

File split inside `examples/erg/`, tile sizes and formats, ring counts, the particle budget, exact noise functions,
smoothing filters, module names in `core/`, and how the stub scripts the new axes.
