# golden_line RTX showcase, stage 4: RTX Mega Geometry (terrain cluster BLASes, grass from cluster templates)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Under `golden_line -rtx`, the ray-tracing scene's terrain and grass come from the cluster acceleration structure API:
- each streamed terrain chunk is cut into clusters whose CLASes and cluster BLAS are built by GPU operations, spread over frames;
- the grass, wheat and reeds near the camera are instantiated every frame from cluster templates, swayed as the raster sways them, and cast the sun's shadows by rays (today they cast none).

**Architecture:**
- `core/clas.{ts,cpp}` (moved from examples/clustered_geometry, now shared) runs the operations. On D3D12 it needs the raytracing preview, enabled before the device.
- `SceneAccelStructs` gains instances whose BLAS address the GPU wrote into a buffer: the interop copies the 8 address bytes into the instance after writing the CPU instances, and holds the address and storage buffers for 8 builds, as it holds BLASes.
- `RtxTerrain` (new, golden_line_rtxterrain.ts) clusters each chunk on the CPU at stream-in and queues its builds; one chunk's operations per frame.
- `RtxGrass` (new, golden_line_rtxgrass.ts):
  - cluster templates of the clump meshes, built once;
  - per frame, a compute pipeline in `golden_line_grass.hlsl` (`GRASS_RTX`) bins the placed clumps within `RTX_GRASS_RADIUS` into tiles, writes their swayed vertices and the instantiate arguments;
  - the CLASes are instantiated, one cluster BLAS per tile is built, and a TLAS instance per non-empty tile is written by the GPU.
- Alpha-tested grass (heads, cards) is resolved in the shadow ray's `Proceed()` loop. Each template cluster carries its own geometry index, and `CandidateGeometryIndex()` plus `CandidatePrimitiveIndex()` find the triangle's UVs, so no shader model 6.10 `ClusterID()` is needed.

**Tech Stack:** tslang, Donut/NVRHI, the preview cluster API (D3D12 Agility 1.722.1-preview `ID3D12DeviceRaytracing2`, Vulkan `VK_NV_cluster_acceleration_structure`) through `core/clas.cpp`, HLSL via ShaderMake, CTest.

**Spec:** `docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md` (stage 4 of 7). Stages 1-3 are merged (PR #385, #386, #387).

**Split (the user's call, 2026-12-08):** stage 4a is Tasks 1-3 (the cluster API, terrain cluster BLASes, instance ID kinds), one PR; stage 4b is Tasks 4-6 (grass from cluster templates, grass shadow rays, costs and README), a later PR.

## Feasibility (spiked 2026-12-08, before this plan)

- **Inline ray queries hit cluster BLASes without a flag.** A throwaway compute `RayQuery` against clustered_geometry's TLAS counted 1018 of 4096 hits:
  - in cluster mode and in traditional mode;
  - on dx12 and on vk;
  - under `-debug`, validation-clean.

  The preview DXC also exposes `CandidateClusterID` / `CommittedClusterID` on `RayQuery`. No pipeline flag exists or is needed for ray queries.
- **The golden_line suites still pass with the D3D12 raytracing preview enabled** before the device: `Donut_EnableD3D12RaytracingPreview()` returned 1 under `-rtx` on dx12, and `ctest -R golden_line` in build-release-rtx passed 54/54 (the `-debug` directors included). DLSS-RR, DLSS 5, the OMM bake and the SM 6.9 shaders all run under the experimental features. Not yet run in build-release-dlss-nr: Task 1 Step 3 does.

## Global Constraints

- **Missing features throw.** `-rtx` throws, naming what is missing, with no fallback to plain BLASes:
  - D3D12 preview unavailable: "-rtx: the D3D12 cluster API needs the preview Agility SDK runtime and Windows' Developer Mode";
  - no cluster operations: "-rtx: cluster acceleration structures aren't available here (D3D12 preview ClustersAndPTLASSupported, Vulkan VK_NV_cluster_acceleration_structure)".
- **Raster path unchanged.**
  - Without `-rtx`, every golden_line and golden_line_nri CTest passes.
  - The raster `-test` stills stay byte-identical (default, seat, tunnel; dx12 and vk; scratchpad `plm/stills.py`).
  - New grass code goes in `GRASS_RTX` entries or shared functions whose plain entries compile to the same code; golden_line_nri reads the plain `.bin` files raw.
- **The preview runtime** is enabled only under `-rtx` on D3D12. Plain `-dx12` runs keep today's device creation.
- **Builds unchanged elsewhere.** `core/clas.cpp` and `core/ptlas.cpp` compile everywhere golden_line builds; the preview define applies only where `D3D12_PREVIEW_SDK_VERSION` is set (as clustered_geometry's today). The Linux, `own` and hosted-CI builds must still build.
- **Operation sizes:**
  - Every scratch and storage size comes from `Clas.getOperationSizes` at the operation's maximum counts, queried on the CPU before any GPU run. Undersized scratch faulted the GPU in the PTLAS work.
  - Log the sizes once at init.
- **Both APIs:** D3D12 and Vulkan.
  - Build and test in `build-release-rtx` (scratchpad `plm/rtx_b.bat` with targets `golden_line golden_line_nri golden_line_shaders copy_media donut_interop_shared clustered_geometry`).
  - Run the golden_line set in `build-release-dlss-nr` too, and `clustered_geometry`'s tests after the move.
  - `-debug` runs are validation-clean.
- **`own` memory model** (CI `build-own`): no returned array fields, no element-to-element stores, pass objects per call, capture `args` fields before `args` moves. Build golden_line in `build-release-own` before the PR.
- **tslang gaps** go to `I:\TypeScriptCompiler\TSLANG_ISSUES.md`. Edit CRLF files with Python (`newline=''`). `core/donut.ts` and `core/clas.ts` are generated: change `core/interop/*.d.ts` and rerun `tools/generate_donut_wrappers.py`.

## Review Focus

1. **Streaming while frames are in flight.** A chunk's cluster storage is freed at stream-out while up to 8 earlier TLASes reference it by address.
   - Expected: no device removal, no faults on long rides.
   - Test (Task 2): `rtx_director.{dx12,vk}` (3600 frames, `-debug`) with the buffer hold, red first without it.
2. **A chunk queued but not built yet** when the camera reaches it (a fast train, a cut to a far shot).
   - Expected: its ground is missing from the rays for at most the frames the queue needs, never a crash or a hitch.
   - The queue builds the nearest chunk first.
   - Test (Task 2): `-test` fails if any chunk within 400 m of the camera is still queued at the checked frame. The logged queue maximum must be ≤ `RTX_TERRAIN_QUEUE_MAX`.
3. **More grass in reach than the buffers hold** (a wheat field at the opening, a low drone). Expected: a `-test` failure naming the overflow, never silently missing shadows. Test (Task 4): overflow counter 0 in every `-rtx -test` run; `-rtxGrassCap 64` fails with the overflow message.
4. **Grass self-shadowing against blades drawn camera-facing.** The ray blades face the sun, the raster blades face the camera.
   - Expected: sunlit grass doesn't turn dark or speckled.
   - Test (Task 5): a sunlit grass box's mean with grass rays stays ≥ 0.8 of its mean with `-rtxGrassRadius 0`.
5. **The live shadow toggle and quality switch** (`-rtxShadows 0`, `rtx_quality_switch`): the grass pass must not run with the rays off, and its binding sets must survive `clearBindingCache`. Test: `rtx_off` and `rtx_quality_switch` pass, and `rtx_off` logs 0 grass instances.

---

### Task 1: The cluster API in golden_line (preview, Clas, errors)

**Files:**
- Move: `examples/clustered_geometry/clas.cpp` → `core/clas.cpp` (`git mv`). Regenerate `core/clas.ts` with the generator's `MODULES["Clas"] = ("clas", "core/clas.cpp")`, and delete `examples/clustered_geometry/clas.ts`.
- Modify:
  - `examples/clustered_geometry/clustered_geometry.ts` (import `../../core/clas`);
  - `CMakeLists.txt`: clustered_geometry's sources; the preview source properties for `core/clas.cpp`; golden_line links `core/clas.ts core/clas.cpp core/ptlas.cpp`, plus `core/ptlas.ts` if the declaration needs it.
- Modify: `examples/golden_line/golden_line.ts` (`main`), `examples/golden_line/golden_line_rtx.ts` (`init` takes the device's `Clas`).

**Interfaces:**
- Produces:
  - `RtxScene.init(clas: Clas)`. It throws the "cluster acceleration structures" message when `clas.isNull()`; the ray-query check comes first, so `rtx_dx11` keeps its message.
  - `RtxScene.clas(): ClasHandle`, for the other `Rtx*` classes. Under own they take the `Clas` per call.
  - `main`: under `-rtx` on D3D12, `Donut_EnableD3D12RaytracingPreview()` runs before `App.createWithOptions`; a 0 result throws the preview message.
  - `Clas.destroy()` runs before the app.

- [ ] **Step 1: Red.** Make `RtxScene.init` require a `Clas`. Build: the golden_line compile fails until the moved module and links exist.
- [ ] **Step 2: Move and regenerate.** Build `clustered_geometry golden_line`, then run `ctest -R "clustered_geometry|golden_line.rtx_dx11"`. Expected: PASS.
- [ ] **Step 3: Enable the preview and create the `Clas`.** Run `ctest -R golden_line --timeout 900` in build-release-rtx (dx12 + vk) and build-release-dlss-nr. Expected: 54/54 and 26/26.
- [ ] **Step 4: Check the throw.** Temporarily stub `Clas.create`'s result to null in `main` and run `golden_line -dx12 -rtx -test` and `-vk`. Expected: the cluster message, exit non-zero. Revert the stub; ledger it, since no CTest can make this machine lack the API.
- [ ] **Step 5: Commit** "golden_line -rtx: the cluster API (core/clas shared with clustered_geometry, the D3D12 raytracing preview under -rtx)".

### Task 2: Terrain chunks as cluster BLASes

**Files:**
- Modify: `core/interop/raytracing.d.ts`, `core/donut_interop.cpp` (`SceneAccelStructs`, `HoldBuild`, `Donut_BuildTopLevelASFromBuffer`), regenerated `core/donut.ts`.
- Create: `examples/golden_line/golden_line_rtxterrain.ts` (`RtxTerrain`).
- Modify:
  - `examples/golden_line/golden_line_rtx.ts`: chunks go through `RtxTerrain`; `RtxChunk` and the plain chunk BLASes are removed. The instance buffer always exists: the trees' and grass' GPU instances follow the CPU ones.
  - `examples/golden_line/golden_line.ts`: chunk stream-in calls `rtx.addChunk` as today; checks; log lines.
  - `CMakeLists.txt`: the golden_line source list, the rtx regex, and `rtx_director`'s PASS regex now says `chunk cluster BLASes released`.

**Interfaces:**
- Consumes: Task 1's `Clas`.
- Produces:
  - Interop: `SceneAccelStructs.addInstanceFromAddress(storage: BufferHandle, addresses: BufferHandle, addressOffset: int, mask: int, instanceID: int, flags: int, transform: Ref<f32>)`:
    - a pending instance whose BLAS address is the 8 bytes at `addresses + addressOffset` when the build runs; `Donut_BuildTopLevelASFromBuffer` copies them (`copyBuffer(instanceBuffer, i * 64 + 56, addresses, addressOffset, 8)`) after writing the CPU instances, then a UAV barrier before the build;
    - `storage` and `addresses` are held for the next 8 builds beside the BLASes (`HoldBuild`'s entries get a buffer list);
    - the non-buffer `Donut_BuildTopLevelAS` throws on pending address instances.
  - `RtxTerrain.addChunk(cl, index, z0, positions: f32[], indices: int[])`:
    - On the CPU, bins the triangles by centroid into `RTX_TERRAIN_TILE` = 16 m squares (x by chunk-local z).
    - Splits each bin greedily, in index order, into clusters of ≤ 256 triangles and ≤ 256 unique vertices, with 8-bit local indices and the cluster's own vertex list.
    - Uploads one vertex and one index buffer per chunk plus the argument records, and queues the chunk.
  - `RtxTerrain.update(cl, cameraZ)`, once per frame:
    - takes the queued chunk nearest the camera;
    - records its CLAS-from-triangles operation (implicit destinations, addresses into the chunk's address buffer);
    - records its cluster-BLAS-from-CLASes operation (one BLAS, its address at slot 0 of a second address buffer);
    - marks the chunk built.
  - `RtxTerrain.removeChunk(index)` releases the chunk's buffers at once (held by the TLAS).
  - `RtxTerrain.addInstances(tlas, originZ)` adds `addInstanceFromAddress` for each built chunk: mask `RTX_MASK_TERRAIN`, transform translate z.
  - Counters: `built`, `queued`, `queueMax`, `released`, `clusters`.
  - Constants: `RTX_TERRAIN_TILE = 16.0`; `RTX_CLUSTER_TRIANGLES = 256`, `RTX_CLUSTER_VERTICES = 256` (the API's limits). `RTX_TERRAIN_QUEUE_MAX` is set from Step 1's measurement.
  - Operation params: `FLOAT32_3`, flags fast trace. Sizes from `getOperationSizes` at the largest chunk's counts (Step 1), the same storage size for every chunk.

- [ ] **Step 1: Measure.** Log, on the drone opening and a 3600-frame director run, each chunk's triangles, vertices and resulting clusters, the queue length per frame, and the storage and scratch sizes `getOperationSizes` gives for the largest chunk (throwaway log). Set:
  - `RTX_TERRAIN_MAX_CLUSTERS` to the largest count × 1.5, rounded up to 64;
  - `RTX_TERRAIN_QUEUE_MAX` to the observed maximum + 2.

  Ledger the numbers.
- [ ] **Step 2: Write the failing checks** in golden_line.ts's `-rtx` block:
  - fail `"-rtx: ${n} chunks within 400 m are still queued"` when any queued chunk's z is within 400 m of the camera;
  - fail `"-rtx: the cluster build queue reached ${max} (budget ${RTX_TERRAIN_QUEUE_MAX})"`;
  - fail `"-rtx: no chunk is a cluster BLAS"` when `built == 0`;
  - log `RTX: terrain ${built} chunks as cluster BLASes, ${clusters} clusters` before the tree line.

  Extend the rtx PASS regex with that line.
- [ ] **Step 3: Run** `ctest -R golden_line.rtx`. Expected: FAIL ("no chunk is a cluster BLAS").
- [ ] **Step 4: Implement `RtxTerrain`**, and switch `RtxScene` to it. Under the instance-buffer build, CPU instances come first, then terrain address instances; the GPU instances' `base` follows them.
- [ ] **Step 5: Red for the hold.** Temporarily pass a dummy buffer instead of `storage` to `addInstanceFromAddress`, so the storage isn't held. Run `ctest -R golden_line.rtx_director`. Expected: FAIL on at least one API (device removed, a fault, or a validation error). If both pass, ledger a ruling as in stage 3. Revert.
- [ ] **Step 6: Run** `ctest -R golden_line --timeout 900` (build-release-rtx, both APIs) and build-release-dlss-nr. Expected: all PASS, including the shadow boxes: the train's shadow and the poplar's on the ballast, now on cluster ground. Check the raster stills.
- [ ] **Step 7: Commit** in two commits: the interop ("interop: TLAS instances from GPU-written BLAS addresses, their buffers held 8 builds"), then "golden_line -rtx: terrain chunks as cluster BLASes built over frames (RTX Mega Geometry)".

### Task 3: Instance ID kinds (the tree bit)

**Files:** `examples/golden_line/golden_line_rtx.ts`, `golden_line_rtxtrees.ts`, `shaders/golden_line_trees.hlsl`, `shaders/golden_line_shadow.hlsli`.

**Interfaces:**
- Produces:
  - `RTX_ID_KIND_SHIFT = 20`; kind 0 solid (terrain, train), 1 tree, 2 grass; instance ID = `kind << 20 | payload`.
  - The tree pass writes `1 << 20 | proto | far << 4`.
  - `rtxLeafSolid` branches on `CandidateInstanceID() >> 20`: 1 runs the tree leaf test, 2 the grass test (Task 5), anything else commits as opaque.

- [ ] **Step 1: Red.** Make `rtxLeafSolid` commit only candidates of kind 1. Run `ctest -R "golden_line.rtx\.|golden_line.rtx_off"`. Expected: FAIL on the poplar shadow box (the tree pass still writes kind 0).
- [ ] **Step 2: Implement** the tree pass's kind bit. Rerun. Expected: PASS.
- [ ] **Step 3: Commit** "golden_line -rtx: instance IDs carry their kind (trees: 1)".

### Task 4: Grass from cluster templates every frame

**Files:**
- Create: `examples/golden_line/golden_line_rtxgrass.ts` (`RtxGrass`).
- Modify:
  - `shaders/golden_line_grass.hlsl`: factor the instance-to-world blade transform out of `grass_vs`/`reed_vs` into `grassBladeWorld(...)` with a facing direction (the camera for the raster, the sun for rays), and the minimum-pixel widening only when the facing is the camera. Add a `#ifdef GRASS_RTX` block with `rtx_grass_bin_cs`, `rtx_grass_scan_cs`, `rtx_grass_write_cs`.
  - `shaders/golden_line.cfg`: those three entries with `-D GRASS_RTX=1`.
  - `examples/golden_line/golden_line_grasscore.ts`: the clump mesh ranges for the writer.
  - `examples/golden_line/golden_line_grass.ts`: `rtxGrass` created in init under `rtx`, `record(cl, base)` after placement.
  - `golden_line_rtx.ts`, `golden_line.ts`, `CMakeLists.txt`.

**Interfaces:**
- Consumes: Task 1's `Clas`, Task 3's kinds.
- Produces:
  - `RtxGrass.init(cl, clas, meshes: GrassMeshes, records, counters, reeds)`:
    - cuts every near clump and mid clump, and the reed clump, into template clusters (≤ 256 triangles and vertices);
    - each cluster's geometry index is its global template-cluster number, `geometryIndexOffset` 0;
    - triangles opaque where the clump's draw is opaque (`GRASS_DRAW_ALPHA` 0), non-opaque otherwise;
    - builds the templates (operation type 3) once;
    - uploads a per-template-cluster table of the triangles' UVs and atlas cells (for Task 5).
  - `RtxGrass.record(cl, base)`, every frame with the rays on:
    1. `bin_cs` counts the placed clumps of draws 0-7, and the reeds, within `RTX_GRASS_RADIUS` of the camera, into `RTX_GRASS_TILES` (a square grid of `RTX_GRASS_TILE` = 8 m tiles around the snapped camera);
    2. `scan_cs` makes offsets;
    3. `write_cs` writes each clump's template clusters' swayed vertices (`grassBladeWorld` facing the sun) and their instantiate arguments in tile order, the per-tile cluster-BLAS arguments, and per non-empty tile a TLAS instance at `base + tile` (kind 2, mask `RTX_MASK_GRASS = 8`, flags no-cull) whose address the GPU copies from the BLAS address array;
    4. then instantiate (type 4) and build the cluster BLASes (type 1), with implicit destinations;
    5. the empty tiles' instances are written inactive (mask 0).
  - Counters (read back as trees): `instances`, `clusters`, `tiles`, `overflow` (cumulative).
  - Constants:
    - `RTX_GRASS_RADIUS` default 52 m (the mid ring's outer fade);
    - `RTX_GRASS_TILE = 8.0`; `RTX_GRASS_TILES = (2 * ceil(52 / 8) + 1)^2 = 225`;
    - `RTX_GRASS_CAP` (clumps) and `RTX_GRASS_CLUSTER_CAP`, from Step 1's measurement × 2, rounded to powers of two;
    - the TLAS holds `RTX_MAX_INSTANCES + RTX_GRASS_TILES + RTX_TREE_CAP`.
  - Args (`-test` and tuning): `-rtxGrassRadius <m>` (0 turns the grass rays off), `-rtxGrassCap <n>`.

- [ ] **Step 1: Measure.** Log, from a throwaway readback of the placement counters on the opening, `-shot seat`, `-preset lake` and a low drone view: the placed clumps of each draw within 52 m, and their template clusters and triangles. Then set the caps; ledger the numbers.
- [ ] **Step 2: Write the failing checks:**
  - fail `"-rtx: the TLAS holds no grass"` when `instances == 0` on a fields shot (the default opening);
  - fail `"-rtx: ${overflow} grass clumps didn't fit the ${cap}"`;
  - log `RTX: grass ${instances} clumps, ${clusters} clusters in ${tiles} tiles`.

  Add `golden_line.rtx_grass_overflow.{dx12,vk}` (`-rtxGrassCap 64`, PASS regex `grass clumps didn't fit`), and extend the rtx regex.
- [ ] **Step 3: Run.** Expected: FAIL ("holds no grass"; the overflow tests fail on the unknown arg).
- [ ] **Step 4: Implement.** Check the stills: the plain `grass_vs`/`reed_vs` must stay byte-identical after the factoring, so run `plm/stills.py` right after it, before any RTX code.
- [ ] **Step 5: Run** `ctest -R golden_line --timeout 900`, both builds. Expected: PASS; `rtx_off` logs 0 grass clumps.
- [ ] **Step 6: Commit** "golden_line -rtx: grass, wheat and reeds instantiated from cluster templates every frame (RTX Mega Geometry)".

### Task 5: Grass shadow rays

**Files:** `shaders/golden_line_shadow.hlsli`, `shaders/golden_line_grass.hlsl`, `examples/golden_line/golden_line_shadows.ts` (bind the UV table and atlas in space 1), `golden_line.ts`, `CMakeLists.txt`.

**Interfaces:**
- Consumes: Task 4's UV table, Task 3's kinds.
- Produces:
  - The shadow ray's mask includes `RTX_MASK_GRASS` for every receiver except the impostor trees.
  - `rtxLeafSolid` kind 2: the geometry index finds the template cluster, the primitive index finds the triangle's UVs; the atlas alpha is sampled at the barycentric UV, and the candidate commits when it reaches the raster's cutoff.
  - Grass pixels trace with `tMin = RTX_GRASS_TMIN = 0.08` m (a blade's sway between the two facings).

- [ ] **Step 1: Write the failing checks:**
  - `checkRtxGrassShadow`: on the default opening, a ground box beside grass (chosen in Step 2 from a `-testOutput` still) is darker with grass rays than with `-rtxGrassRadius 0` — mean ratio ≤ 0.9, the bound calibrated from the logged numbers as in stage 3;
  - `checkRtxGrassLit`: a sunlit grass box keeps ≥ 0.8 of its `-rtxGrassRadius 0` mean.

  Log both lines; extend the rtx regex.
- [ ] **Step 2: Pick the boxes.** Render `-rtx -test -testOutput` with grass rays on and off (literal Windows paths), and pick a ground box and a grass box. Ledger the coordinates and means.
- [ ] **Step 3: Run.** Expected: FAIL on `checkRtxGrassShadow`: the mask doesn't include grass yet.
- [ ] **Step 4: Implement.** Rerun. Expected: PASS.
- [ ] **Step 5: Commit** "golden_line -rtx: the grass casts the sun's shadows by rays, its alpha from the templates' UVs".

### Task 6: Cost, README

**Files:** `examples/golden_line/golden_line.ts` (`-profile` lines), `README.md`, `docs/superpowers/specs/...` (only if the spec's radius range changes).

- [ ] **Step 1: Measure** with `-rtx -profile` on the opening at 2560×1440 (hidden window, release): the GPU time of the terrain queue's frame, the grass passes plus its operations, the TLAS build, and the frame total.
  - Budget: grass and TLAS together ≤ 3 ms on this GPU.
  - If over, lower `RTX_GRASS_RADIUS` in 8 m steps until it fits, and ledger the numbers. This is also the stage 3 TLAS-size measurement deferred minor.
- [ ] **Step 2: README.** The RTX section: the cluster API (terrain, grass), the Developer Mode requirement on D3D12 under `-rtx`, the new args and tests.
- [ ] **Step 3: Run** the full golden_line set in both builds; build `golden_line` in build-release-own. Expected: all PASS, own builds.
- [ ] **Step 4: Commit** "golden_line -rtx: cluster costs measured, README".
