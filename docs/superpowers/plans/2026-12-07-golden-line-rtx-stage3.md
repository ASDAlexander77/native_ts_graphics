# golden_line RTX showcase, stage 3: trees with opacity micromaps, foliage shadows

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Under `golden_line -rtx`, the trees join the ray-tracing scene and cast the sun's shadows by rays, replacing their cascade casters:
- near trees as their full mesh, with the leaves' alpha in opacity micromaps;
- distant trees as a low-detail solid mesh.

The TLAS also holds its BLASes alive itself, at interop level.

**Architecture:**
- `SceneAccelStructs` (core/donut_interop.cpp) keeps the BLASes of its last 8 builds, so `RtxScene` frees a streamed-out chunk at once.
- The TLAS is built from a GPU instance buffer:
  - the CPU instances (chunks, train) are written at its start;
  - a compute pass in `golden_line_trees.hlsl` appends one instance per tree in reach, placed as the raster draws it;
  - the unused tail is cleared to inactive instances.
- A new `RtxTrees` (golden_line_rtxtrees.ts) owns:
  - per prototype, a near BLAS (wood opaque, leaves non-opaque with OMMs baked at start-up by the OMM SDK's GPU baker on the foliage atlas) and a far BLAS (its `casterFar` mesh, opaque);
  - the instance pass;
  - the counters' readback.
- The shadow ray query lets the OMMs resolve the leaves and alpha-tests the "unknown" micro-triangles in its `Proceed()` loop.

**Tech Stack:** tslang, Donut/NVRHI (`SceneAccelStructs`, `TriangleBlas.setGeometryOpacityMicromap`, `App.createOpacityMicromap`, NVRHI `buildTopLevelAccelStructFromBuffer`, `IAccelStruct::getDeviceAddress`), the Opacity Micro-Map SDK baker (`examples/opacity_micromaps/omm_bake.{ts,cpp}`), HLSL via ShaderMake (SM 6.9 for the `GL_RTX` pixel shaders on DXIL), CTest.

**Spec:** `docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md` (stage 3 of 7). Stages 1 and 2 are merged (PR #385, #386).

## Global Constraints

- **Missing features throw.** `-rtx` throws, naming what is missing, with no silent fallback:
  - without OMM support: "-rtx: opacity micromaps aren't available here (D3D12 raytracing tier 1.2, Vulkan VK_EXT_opacity_micromap)";
  - without the baker: "-rtx: the trees' opacity micromaps need the Opacity Micro-Map SDK (a WITH_OMM_SDK build)".
- **Raster path unchanged.**
  - Without `-rtx`, every golden_line and golden_line_nri CTest passes.
  - The raster `-test` stills stay byte-identical (default, seat, tunnel; dx12 and vk).
  - `golden_line_nri` reads the plain `.bin` files raw: new tree code goes in new entries (`-D TREES_RTX=1`) or in shared functions whose plain entries compile to the same behaviour.
- **Both APIs:** D3D12 and Vulkan.
  - Build and test in `build-release-rtx` (vcvars64; targets `golden_line golden_line_nri golden_line_shaders copy_media donut_interop_shared`).
  - Run the golden_line set in `build-release-dlss-nr` too.
  - `-debug` runs are validation-clean (the `rtx_director` CTests run `-debug`).
- **`own` memory model** (CI `build-own`):
  - Never return a class's array field: hand out lengths and a writer method (the train's `rtxWrite` pattern).
  - Never store one array's element into another.
  - Build `golden_line` in `build-release-own` before the PR.
- **D3D12 OMMs** need DXR 1.2: link `core/d3d12_agility_sdk.cpp` into golden_line, and compile the `GL_RTX` pixel shaders with `-m 6_9` (inline OMMs need `RAYQUERY_FLAG_ALLOW_OPACITY_MICROMAPS`, which is SM 6.9).
  - Spiked with DXC v1.10.2611: ps_6_9 compiles, and ps_6_8 rejects `AllocateRayQuery2`.
  - SPIR-V takes the single-flag `RayQuery` (Vulkan ray queries use the BLAS's micromaps without a shader flag).
- **The baker** runs its own command lists and waits for the GPU. Bake only after the command list that uploads the foliage atlas has executed. Destroy the baker before the app.
- **tslang gaps** go to `I:\TypeScriptCompiler\TSLANG_ISSUES.md`. Edit CRLF files with Python (`newline=''`), not Git Bash `sed -i`. `core/donut.ts` is generated: change `core/interop/raytracing.d.ts` and rerun `tools/generate_donut_wrappers.py`.

## Review Focus

1. **Rays from tree pixels against a tree the raster draws differently.** The raster sways the trees, collapses near/mid cards at the hand-over, and draws impostors beyond ~190 m. A reasonable viewer expects sunlit crowns to stay sunlit, and distant forest not to turn black.
   - The rule (Task 3): impostor pixels trace without the trees' mask; leaf and bark pixels trace trees from `RTX_TREE_TMIN` = 0.35 m (the crown top's sway).
   - Test (Task 3): `checkRtxCrown`, the sunlit crown box at least 0.8 of its cascade-lit mean.
2. **More trees in reach than the instance buffer holds** (a dense forest shot, a wide drone view). Expected: a `-test` failure naming the overflow, never silently missing shadows. Test (Task 2): the overflow counter must be 0 in every `-rtx -test` run, and `-rtxTreeCap 64` must fail with the overflow message (`golden_line.rtx_tree_overflow`).
3. **The live shadow toggle** (`-rtxShadows 0`, the settings checkbox): the trees must come back into the cascades. Test (Task 4): `rtx_off` checks that the trees drew their caster batches.
4. **Streaming and the floating origin** (long rides, `-trainz 1020`): slots are recycled while frames are in flight, and the origin steps.
   - The tree BLASes never change, and each frame's instance buffer is consumed in that frame's command list.
   - Tests: `rtx_trainz`, and `rtx_director.{dx12,vk}` (3600 frames, `-debug`) with the hold and no `RELEASE_DELAY`.
5. **A quality switch or resize** (`releaseTargets`, `clearBindingCache`) must not drop the trees' bindings in the space-1 set: that set is made once in `ShadowMaps.init`, from persistent buffers. Test: `rtx_quality_switch` still passes with trees in the mask.

---

### Task 1: The TLAS holds its BLASes (interop)

**Files:**
- Modify: `core/donut_interop.cpp` (`SceneAccelStructs`, `Donut_BuildTopLevelAS`, `Donut_UpdateTopLevelAS`)
- Modify: `examples/golden_line/golden_line_rtx.ts` (drop `RELEASE_DELAY`, `dropped`, `droppedAt`, `builds`)
- Test: `golden_line.rtx_director.dx12`, `golden_line.rtx_director.vk` (existing)

**Interfaces:**
- Produces:
  - `SceneAccelStructs` holds `std::deque<std::vector<nvrhi::rt::AccelStructHandle>> held` with `kHeldBuilds = 8`.
  - Every build or refit pushes the BLASes of the instances it consumed and pops beyond 8. A TS `releaseObject` of a BLAS used in the last 8 builds is therefore safe.
  - `RtxScene.removeChunk(index)` frees the chunk's BLAS and input buffers at once (`releasedChunks` still counts them).

- [ ] **Step 1: Red.** In `RtxScene`, free a removed chunk at once (as Step 3 will), with no native hold yet. Run `ctest -R "golden_line.rtx_director" --timeout 900`. Expected: FAIL on at least one API (device removed on dx12, or a throw or validation error on vk), as stage 1 saw with a one-build delay. If both pass, keep the red evidence of stage 1's notes in the ledger as a ruling and go on.
- [ ] **Step 2: Implement the hold** in `core/donut_interop.cpp`: a static helper `HoldBuild(SceneAccelStructs&, const std::vector<nvrhi::rt::InstanceDesc>&)`, called by both build functions before `pendingInstances.clear()`.
- [ ] **Step 3: Simplify `RtxScene`.** `removeChunk` releases at once, and `build()` loses its compaction loop. Keep the comment on why the release is safe, now pointing at the interop's hold.
- [ ] **Step 4: Run** `ctest -R golden_line.rtx --timeout 900` (dx12 and vk). Expected: all PASS, and `RTX: N chunk BLASes released` with N > 0 in the director logs.
- [ ] **Step 5: Commit** "golden_line -rtx: the TLAS holds its BLASes for 8 builds (interop), chunks freed at once".

### Task 2: Trees in the TLAS from a GPU instance buffer

**Files:**
- Modify: `core/interop/raytracing.d.ts`, `core/donut_interop.cpp`, regenerated `core/donut.ts`
- Create: `examples/golden_line/golden_line_rtxtrees.ts`
- Modify:
  - `shaders/golden_line_trees.hlsl` (factor `treeInstance(idx)` out of `readInstance`; new `#ifdef TREES_RTX` block)
  - `shaders/golden_line.cfg` (one line `golden_line_trees.hlsl -T cs -E rtx_trees_cs -D TREES_RTX=1`)
  - `examples/golden_line/golden_line_treecore.ts` / `golden_line_vegetation.ts` (an rtx writer: `rtxVertexCount()`, `rtxIndexCount()`, `rtxRange(kind: int, proto: int, out: int[])`, `rtxWrite(cl, positions, texCoords, indices)`; kind 0 wood, 1 leaf, 2 casterFar)
  - `examples/golden_line/golden_line_rtx.ts`, `examples/golden_line/golden_line.ts`, `CMakeLists.txt`

**Interfaces:**
- Consumes: Task 1's hold, which covers the CPU instances of a buffer build.
- Produces:
  - interop and TS:
    - `App.createInstanceBuffer(maxInstances: int, name: string): BufferHandle`: 64 B per instance, AS build input, UAV and raw views.
    - `CommandList.writeAccelStructAddress(buffer: BufferHandle, byteOffset: int, accelStruct: AccelStructHandle)`: the 8-byte `getDeviceAddress()`.
    - `Frame.buildTopLevelASFromBuffer(tlas: SceneAccelStructs, instanceBuffer: BufferHandle, gpuInstances: int)`: the pending CPU instances, converted to `blasDeviceAddress`, written at the buffer's start; then `buildTopLevelAccelStructFromBuffer` over pending + `gpuInstances`; then the hold.
  - `RtxTrees` (golden_line_rtxtrees.ts):
    - `init(cl, trees: TreeRenderer)`: input buffers, BLASes, the address table, the pipeline.
    - `record(cl, base: int)`: clears the tree region, dispatches `rtx_trees_cs` with the first tree instance at `base`.
    - `nearCount`, `farCount`, `overflow` (read back, 3 frames late).
    - `indexBuffer()`, `texCoordBuffer()`, `leafFirst(proto): int` for Task 3.
  - Constants:
    - `RTX_MASK_TREES = 4`;
    - instance ID = `proto | far << 4`;
    - `RTX_TREE_NEAR = 190` m (the raster's last real geometry, `MID_SWITCH1`);
    - `RTX_TREE_FAR = 960` m (the cascades' caster reach);
    - `RTX_TREE_CAP`, set from Step 1's measurement; the TLAS holds `RTX_MAX_INSTANCES + RTX_TREE_CAP`.
  - Arg `-rtxTreeCap <n>` (`-test` only): overrides the cap.

- [ ] **Step 1: Measure.** Log, from the CPU side, the planted trees within 190 m and within 960 m of the camera on the drone opening, `-shot seat`, `-shot tunnel` and `-preset lake` (a throwaway log, not committed). Set `RTX_TREE_CAP` to the next power of two at or above twice the largest total. Record the numbers in the ledger.
- [ ] **Step 2: Write the failing checks** in golden_line.ts's `-rtx` test block:
  - fail `"-rtx: the TLAS holds no trees (${near} near, ${far} far)"` unless `nearCount + farCount > 0`;
  - fail `"-rtx: ${overflow} trees didn't fit the TLAS's ${cap}"` when `overflow > 0`.

  Register `golden_line.rtx_tree_overflow.{dx12,vk}` as plain `add_test`s (like `rtx_ultra_quality`), running `-rtx -rtxTreeCap 64 -test`, with PASS regex `trees didn't fit the TLAS`.
- [ ] **Step 3: Run** `ctest -R golden_line.rtx`. Expected: FAIL ("holds no trees"; overflow test FAIL, as the arg is unknown).
- [ ] **Step 4: Implement the interop functions** and regenerate `core/donut.ts`.
- [ ] **Step 5: Implement `RtxTrees`.**
  - BLASes: near = wood (`GEOMETRY_FLAG_OPAQUE`) + leaf (opaque in this task; Task 3 makes it OMM); far = `casterFar`.
  - The shader's `rtx_trees_cs`, over every tree id as `cull_cs` is:
    - `treeInstance(id)` gives base, yaw, scale and widthJitter;
    - the transform's 3x4 rows are rotation(yaw) × scale (`scale·widthJitter`, `scale`, `scale·widthJitter`) + base, in render space;
    - near or far by the distance from `tg.camLod.xyz`;
    - an `InterlockedAdd` on `u_rtxCounters[0|1]`; past the cap, `u_rtxCounters[2]++`;
    - the instance written as mask `RTX_MASK_TREES`, flags 0, address from `t_rtxBlas[proto + far * PROTOS]`.

    Wind is not applied (static trees for rays: Task 3's tMin covers the sway).
  - `RtxScene.build` calls `trees.record(cl, this.instances)` after the CPU instances are counted, then `frame.buildTopLevelASFromBuffer`.
  - The shadow rays keep their mask (terrain | train) in this task.
- [ ] **Step 6: Run** `ctest -R golden_line --timeout 900` (rtx build, both APIs, the `-debug` director runs included). Also check the raster stills (default, seat, tunnel) are byte-identical against the base commit's. Expected: all PASS, and the stills identical. Log the counts from the drone opening in the ledger.
- [ ] **Step 7: Commit** "golden_line -rtx: the trees in the TLAS (GPU-written instances, near and far BLASes)".

### Task 3: Opacity micromaps and foliage shadows

**Files:**
- Modify:
  - `examples/golden_line/golden_line_rtxtrees.ts` (bake, micromaps, leaf geometry non-opaque)
  - `shaders/golden_line_shadow.hlsli` (mask, alpha-test loop, per-pixel mask and tMin)
  - `shaders/golden_line_trees.hlsl` (leaf, bark and impostor `_rtx` entries pass their mask and tMin)
  - `shaders/golden_line.cfg` (`-m 6_9` on every `-D GL_RTX=1` line)
  - `examples/golden_line/golden_line_shadows.ts` (space 1 gains `t5` tree indices (raw), `t6` tree texcoords (raw), `t7` foliage, `s1` its sampler; `RtxShadowConstants` gains `uint4 leafFirst[3]`)
  - `examples/golden_line/golden_line.ts` (init order: `RtxTrees` before `ShadowMaps.init`; the box checks)
  - `CMakeLists.txt`: golden_line gains `examples/opacity_micromaps/omm_bake.ts`, `examples/opacity_micromaps/omm_bake.cpp`, `core/d3d12_agility_sdk.cpp` (when `NVRHI_WITH_DX12`) and `${OMM_SDK_LIBRARIES}`; plus a `rtx_tree_shadow` test.

**Interfaces:**
- Consumes: from Task 2, `RtxTrees.indexBuffer()`, `texCoordBuffer()`, `leafFirst(p)`, `RTX_MASK_TREES`.
- Produces:
  - `rtxSunVisibility(world, pixel, mask, tMin)`. Lit surfaces pass terrain | train | trees and `rsh.rtx.z`. Leaf and bark pass the same mask with `max(rsh.rtx.z, RTX_TREE_TMIN)`. Impostors pass terrain | train.
  - `RtxTrees.bake()`, on the first frame before the first build. It logs `RTX: tree micromaps baked (N unknown of M micro-triangles)`.

- [ ] **Step 1: Find the boxes.** On a shot with a tree's shadow on open ground (try the drone opening, `-shot seat`, `-preset lake`), take stills with `-rtx -rtxShadows 0` (the cascades), and note in 1280x720 coordinates:
  - `RTX_TREE_SHADOW_BOX`, ground in a crown's shadow;
  - `RTX_TREE_LIT_BOX`, ground in the sun;
  - `RTX_CROWN_BOX`, the sunlit side of a near crown.

  Record the cascade means there, and set `RTX_CROWN_MIN` = 0.8 × the crown box's cascade mean (comment both numbers).
- [ ] **Step 2: Write the failing checks:**
  - `checkRtxTreeShadow`: shade ≤ 0.75 × lit, else `"-rtx: the trees' shadows aren't cast (${shade} against ${lit})"`;
  - `checkRtxCrown`: crown mean ≥ `RTX_CROWN_MIN`, else `"-rtx: the sunlit crowns are shadowed (${crown}, at least ${min})"`.

  Both run on that shot under `-rtx -test` with rays on, registered as `golden_line.rtx_tree_shadow.{dx12,vk}`. Also add the two throw checks: `RtxTrees.init` throws the Global Constraints' messages, the support check through `Feature.RayTracingOpacityMicromap`.
- [ ] **Step 3: Run** `ctest -R golden_line.rtx_tree_shadow`. Expected: FAIL on the tree shadow (the rays don't hit trees yet).
- [ ] **Step 4: Bake and build.**
  - Per prototype: `baker.bake(foliage, 3, 0.45, texCoords, indices, leafFirst(p), leafCount(p), 9, true, 2.0)`. Then `createOpacityMicromap` from the bake's array, descs and histogram, and the leaf geometry with `GEOMETRY_FLAG_NONE` plus `setGeometryOpacityMicromap` (as `opacity_micromaps.ts` does).
  - Destroy the baker in the pass's teardown, before the app.
- [ ] **Step 5: The ray query.**
  - D3D12: `RayQuery<RAY_FLAG_ACCEPT_FIRST_HIT_AND_END_SEARCH | RAY_FLAG_SKIP_PROCEDURAL_PRIMITIVES, RAYQUERY_FLAG_ALLOW_OPACITY_MICROMAPS>`; under `SPIRV`, the one-flag form.
  - In the `while (q.Proceed())` loop, on `CANDIDATE_NON_OPAQUE_TRIANGLE`:
    - prototype = `CandidateInstanceID() & 15`;
    - the three indices at `leafFirst[proto] + CandidatePrimitiveIndex() * 3`;
    - interpolate their texcoords by `CandidateTriangleBarycentrics()`;
    - commit when `t_rtxFoliage.SampleLevel(s_rtxFoliage, uv, 0).a >= 0.45` (`leaf_ps`'s cut).
  - The mask and tMin as in Interfaces.
- [ ] **Step 6: Run** `ctest -R golden_line --timeout 900` (both APIs) and the raster still check. Expected:
  - all PASS, `rtx_tree_shadow` included;
  - `rtx_quality_switch` and `rtx_director` pass;
  - raster stills identical;
  - the bake's log line shows unknown micro-triangles under 25% of the total (if higher, ledger a ruling on the subdivision level).

  Look at a still of the drone opening at `-rtx` for the dappled leaf shadows, and keep it for the PR.
- [ ] **Step 7: Commit** "golden_line -rtx: the trees' leaves as opacity micromaps, their shadows ray traced".

### Task 4: The cascades without the trees under rays

**Files:**
- Modify: `examples/golden_line/golden_line_vegetation.ts` (skip the caster draws when told), `examples/golden_line/golden_line.ts`, `CMakeLists.txt`, `README.md` (RTX section: stage 3)

**Interfaces:**
- Consumes: `pass.rtxShadows`, the setting the checkbox and `-rtxShadows` already drive.
- Produces:
  - `TreeRenderer.castersByRays: boolean`, set per frame to `rtxOn && rtxShadows && !noShadows`;
  - `TreeRenderer.casterBatches: int`, the caster draws issued in the last frame.

- [ ] **Step 1: Write the failing check.**
  - With rays on, fail `"-rtx: the trees drew ${n} caster batches into the cascades"` when `casterBatches > 0`.
  - In `rtx_off` (`-rtxShadows 0`), fail `"-rtxShadows 0: the trees cast no cascade shadows"` when it is 0.
- [ ] **Step 2: Run** `ctest -R "golden_line.rtx(\.|_off)"`. Expected: FAIL on the first message.
- [ ] **Step 3: Implement.** The shadow pass skips the tree caster draws (all four cascades, near and far casters) while `castersByRays` is set. Culling is unchanged.
- [ ] **Step 4: Run** the full golden_line set in `build-release-rtx` and `build-release-dlss-nr`, and build `golden_line` in `build-release-own`. Expected: all PASS, and own builds.
- [ ] **Step 5: README** (stage 3: trees, OMMs, the new args `-rtxTreeCap`) **and commit** "golden_line -rtx: trees leave the cascades when the shadows are ray traced".
