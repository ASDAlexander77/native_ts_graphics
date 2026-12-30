# erg stage 4: the creature. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The boxes become a creature: 400 m long, armoured in cracked, stone-like plates, with a wedge-shaped head that pushes a boiling mound of sand and leaves a V of dust behind it.

**Architecture:** The body is rigid parts (plates, hide, paddles, head shield), each a mesh generated in TypeScript and drawn many times, placed on the CPU along the ridden path as the boxes are now. Its material is computed in the shader from the place on the plate. The mound is a change to the sand's press; the dust is a second kind of puff beside the spray.

**Tech Stack:** tslang TypeScript, HLSL (shader model 6.1), NRI (D3D12, Vulkan), CMake/CTest, Python 3.

**Spec:** `docs/superpowers/specs/2026-12-29-erg-design.md`, "The creature", "Riding and comfort" and stage 3. Not here, each for a later plan: getting off and the dive (the rest of the spec's stage 3), the wind-blown crests, sound, a moving time of day, anything for the Quest.

**Settled here, for the user to overrule:**
- **400 m long and 20 m wide** (90 and 14 now), still 8 m tall with 4 m over the sand. The user named the length. Worked out over 2500 places of the dunes at 20 m wide: the belly's edge never comes out of the sand (at most 5.9 of its 8 m), and the back is always at least 1.7 m over it. Those are places along straight paths; Task 1's test covers the ride itself.
- **The tightest turn is 70 m, not 40.** In a 40 m circle a 400 m creature meets itself; at 70 m the head passes 39 m from the tail. The tightest turn then runs at 9.7 m/s instead of 7.4, turning by 8 degrees/s instead of 10.5: wider, and gentler for the rider.
- **An armoured wedge for a head, no round mouth,** as the design says. Two deep-set eyes, no teeth.
- **The dunes stay as they are.** Crescents would change the ground ridden on; they wait for the headset ride.

## Global Constraints

- Nobody opens the website the spec names, or anything of it. No Dune names or terms anywhere. The user's pictures guide the mood and aren't added to the repository. All geometry and textures are generated in code.
- The deck stays level and every comfort limit in the spec's table holds, except the radius above. The legs stay within their travel.
- Nothing but the deck's own parts and the player's view enters the deck's space: 4 x 3 m, from its floor to 3 m over it.
- Both eyes see the same creature and dust: nothing depends on the eye but the projection.
- At most 9 ms of GPU time a frame at 2698 x 2698 an eye, 4 samples (1.5 now). This work may use 2.5 ms: 1.0 for the body with its shadows, 0.3 for the sand, 1.2 for the dust.
- Works in the gc, rc and own builds, on D3D12 and Vulkan. Tests are headless and never start SteamVR.
- `SV_VertexID` and `SV_InstanceID` include a draw's first vertex and instance on Vulkan and not on D3D12: every draw starts at 0, and its offsets come in constants.

## Review Focus

1. **Looking back along the body in the tightest turn.** Expected: plates overlap, no gap shows the sky or sand through the body. Pinned in Task 2 (`parts`, `erg.body_gaps`).
2. **Riding straight from a turn, uphill, or 400 km out.** Expected: no plate jumps from one frame to the next. Pinned in Task 2 (`parts_steady`).
3. **Stopping with the wind from behind.** Expected: the dust never rolls over the rider. Pinned in Task 5 (`dust`).
4. **Cracks and sand grains at a distance, in a headset.** Expected: they fade out before they shimmer. Pinned in Task 3 (`erg.creature_look`).
5. **Tail beyond the fine sand window (128 m from the head).** Expected: the body still lies in its trench, with no step where the fine window ends. Pinned in Task 1 (`erg.sand_long`).

## Files

- Create `examples/erg/erg_shapes.ts` (the meshes), `examples/erg/erg_creature.ts` (where each part is), `shaders/erg_creature.hlsl`, `examples/erg/erg_dust.ts`, `tools/erg_creature_look.py`.
- Modify `examples/erg/{erg.ts,erg_sand_check.ts,erg_ride.ts,erg_tread.ts,erg_sand.ts,erg_light.ts,erg_boxes.ts,erg_ride_test.ts,erg_sand_test.ts}`, `shaders/{erg_sand,erg_spray,erg_ground,erg_common}`, `shaders/erg.cfg`, `CMakeLists.txt`, `docs/erg.md`, `README.md`, the spec.
- `erg_boxes.ts` keeps the deck and the tiller only.

---

### Task 1: 400 metres

**Interfaces, produced** (`erg_ride.ts`): `BODY_LENGTH = 400.0`, `BODY_WIDTH = 20.0`, `SEGMENTS = 64` (6.25 m each); `widthAt(back: number): number`, the body's width `back` metres behind the front (12 m at the front, 20 from 16 m on, narrowing over the last 60 m to 3); `segmentWidth(i)` from it; `Ride.poseAt(back: number, out: SegmentPose)`, the place `back` metres behind the front along the slope, as shown now.

- `MAX_CURVATURE = 1.0 / 70.2`; `SAMPLES = 2048` (512 m of path). `uturn` steers for as long as half a turn takes at the new radius.
- `ErgSand` gives each window only the footprints that reach into it, so the cost stays near today's. The body's shadow map covers all 400 m: one of 2048 x 2048 over 215 m each way (21 cm texels), and one of 2048 x 2048 over 52 m each way around the front (5 cm); the deck keeps its own.
- The sand's ridges, bulge and trench widths follow the footprint; constants in metres stay.

- [ ] **Step 1: Write the failing tests.** `erg_ride_test size`: widths 12 at the front, 20 at 16 m and at 340 m, 3 at the tail. `clear` (new): `circle` for 120 s from eight headings: no two segments more than 60 m apart along the body come nearer than 25 m between their middles; on every script the back stays 1 to 7 m over the ground at its middle, and at most 7.5 m at its edges. `erg.sand_long.dx12/.vk` (new, `-sandCheck long`): after 60 s straight, the sand under the body's middle is pressed at 50, 120, 136, 250 and 380 m behind the front, and heights at 120 and 136 m differ by at most 0.5 m more than the dune's own do. `RADIUS_LIMIT` in `erg_ride_test.ts` becomes 70.
- [ ] **Step 2: Run** `ctest --test-dir build-release -R "^erg"`. Expected: `size`, `clear` and `sand_long` fail; the comfort scripts fail on the radius.
- [ ] **Step 3: Implement** the interfaces above, and put 400 m, 20 m and 70 m into the spec with the reason.
- [ ] **Step 4: Run** the same. Expected: all pass. Existing checks that name the old size (the head's 8.68 m, the trench's and the shadow's place) change to the new one; no tolerance is loosened.
- [ ] **Step 5: Commit** "erg: a creature of 400 metres".

### Task 2: Its shape

**Interfaces, consumed:** `Ride.poseAt`, `widthAt`. **Produced:** `erg_shapes.ts`: `enum Shape { Plate, SidePlate, Hide, Paddle, Shield, Saddle, Tail }` and `buildShapes(): Shapes` with `vertices: f32[]` (place, normal, how deep in a seam it is, 0 to 1), `first: int[]` and `count: int[]` by shape. `erg_creature.ts`: `ErgCreature.fill(ride, x, y, z)`, `data: f32[]` (rows as a box's, then width, seed, distance behind the front), `first` and `count` by shape.

- **Plates:** a ring every 5 m: one broad plate over the back, one each side, 7.5 m long, so that each lies 2.5 m over the next one behind. Raised at their rear edge, irregular in outline, five variants. Under them a dark hide that closes every gap.
- **Head:** three shield pieces, none longer than 7.5 m, so that they follow the path within 0.2 m on the sharpest crest; a wedge from above and from the side, its front edge under the mound. A ridge along its middle, an eye deep under a brow at each side.
- **Saddle:** the plate under the deck, centred 12 m behind the front, flat to 0.05 m where the four legs stand. The legs meet it.
- **Paddles:** a pair every 10 m from 25 m to 340 m behind the front, at the sand's level.
- **Motion:** paddles row and plates lift by at most 0.15 m, both by the distance travelled, in a wave from the head to the tail; none within 6 m of the deck. At rest nothing moves.

- [ ] **Step 1: Write the failing tests.** `erg_ride_test` cases: `shapes`: every mesh closed or open only downwards, normals of length 1 pointing outwards, all inside its stated size. `parts`: on `circle` and `slalom`, each plate covers the front of the next one behind by at least 1 m at its middle and 0.2 m at its edges; nothing but the deck in the deck's space; the legs' feet within 0.1 m of the saddle. `parts_steady`: from one 90 Hz frame to the next no part moves by more than the ride did plus 2 cm, also 400 km out; at rest, by nothing. `erg.body_gaps.dx12/.vk`: with the hide drawn in one loud colour, seen from the deck looking back in a tight turn, that colour covers under 0.5% of the picture, and no sky shows within the body's outline.
- [ ] **Step 2: Run** them. Expected: fail, the modules are missing.
- [ ] **Step 3: Implement,** the parts drawn by shape in the scene and in all three shadow maps, in flat colours.
- [ ] **Step 4: Run** `ctest --test-dir build-release -R "^erg"`. Expected: all pass, the eye comparisons and `erg.shadow_look` included.
- [ ] **Step 5: Commit** "erg: the creature's shape".

### Task 3: Stone, sand in the seams, and the user's word

- Stone from noise in the plate's own metres with its own seed: large worn faces, cracks in two sizes, darker seams. Sand lies where the surface looks up and in the seams, more towards the rear, and takes the ground's colour. Rough: no glint but a faint sheen at grazing angles.
- Every detail fades to its average before it is two pixels wide.

- [ ] **Step 1: Write the failing test** `tools/erg_creature_look.py` (`erg.creature_look.dx12/.vk`), from beside the head and from the deck: lit plates vary in brightness by at least 15% (no flat colour) and stay between a third and all of the lit sand's; at 200 m, moving the camera by a tenth of a pixel changes no pixel inside the body's outline by more than 12 of 255.
- [ ] **Step 2: Run** it. Expected: fails on flat colours. **Step 3: Implement.** **Step 4: Run** `ctest -R "^erg"`. **Step 5: Commit** "erg: the creature's stone".
- [ ] **Step 6: Show the user** stills: from the deck ahead and back, beside the head, the whole body from a crest, from above. **Stop here** until they approve or ask for changes; change and show again.

### Task 4: The boiling mound

**Interfaces:** the footprint of the head gains the mound; `Footprint` is unchanged.

- Before and beside the head: up to 2.5 m high (1.2 now) and 12 m long, in lumps of 1.5 to 4 m that rise and sink as the head moves on, by the distance travelled and in the world's place. It leaves ridges with lumps that slide smooth within some seconds. At rest it stands still.
- It stays 0.5 m under the back, as the sand does now, so it never hides the way ahead from the deck.

- [ ] **Step 1: Write the failing tests** in `erg_sand_test`, both APIs: `mound`: the highest sand within 12 m of the front is 1.5 to 2.5 m on level ground and varies by at least 0.4 m along an arc before the head; unchanged to 1 mm after 2 s at rest; never over the back less 0.5 m. `mound_far`: 400 km out, the same to 1 cm.
- [ ] **Step 2: Run,** fail. **Step 3: Implement** in `sand_press_cs` and `sand_show_cs` through the one function `pressed`. **Step 4: Run** `ctest -R "^erg"`. **Step 5: Commit** "erg: the sand boils before the head".

### Task 5: Dust

**Interfaces, produced:** `ErgDust` with the methods of `ErgSpray` (`step`, `place`, `fill`, `count`, `data`), `MAX_DUST = 1024`.

- Large soft puffs, 2 m wide when born and 14 when gone, 6 to 10 s old at most, rising slowly and carried by the wind. Born along both ridges from 20 to 120 m behind the front, more with speed, none at rest, so that a widening V trails behind the rider.
- Lit from behind it glows: brighter towards the sun. In a dune's or the creature's shadow it is dark. It fades within 1.5 m of the ground instead of cutting it, and from 10 m to 4 m from the eyes.
- Sorted from far to near once a frame, in the camera's place between the eyes.
- `-noDust` for tests; `-noSpray` leaves it on.

- [ ] **Step 1: Write the failing tests.** `erg_ride_test dust`: on every script, and on a stop with the wind from behind, no puff that is still seen comes into the deck's space; none born at rest; the same dust at 60, 90 and 144 frames per second. `erg.dust_look.dx12/.vk` in `erg_creature_look.py`: from a crest beside the trail, with against without `-noDust`: the V widens with the distance behind the head, no straight edge where dust meets the ground, brighter with the sun behind it than beside it.
- [ ] **Step 2: Run,** fail. **Step 3: Implement.** **Step 4: Run** `ctest -R "^erg"`. **Step 5: Commit** "erg: dust behind the creature".

### Task 6: Measurement, documentation, all builds

- [ ] **Step 1: Measure** as `docs/erg.md` says, by pass, on `circle`, and looking back through the dust. If a part costs more than its share above, say which and stop; don't lower quality silently.
- [ ] **Step 2: Write** the creature, its switches and the numbers into `docs/erg.md`; new pictures there and in the README's gallery, and an entry in `docs/gallery.md`. Headset checklist: is 400 m too much to steer, are 70 m turns too wide, does the back hide too much of the view, does the mound or the dust disturb you, do the cracks shimmer?
- [ ] **Step 3: Build and test** in all three trees, then the full suite in `build-release`.
- [ ] **Step 4: Commit** "erg: the creature documented and measured", then one independent review of the whole branch. Push only when the user asks.
