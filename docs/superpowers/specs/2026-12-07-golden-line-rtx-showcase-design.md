# golden_line RTX showcase: ray-traced shadows, reflections and lighting with RTX Mega Geometry and DLSS 5

Date: 2026-12-07. Status: design for approval.

## Intent

golden_line today is a pixel-faithful port of the Golden Line three.js/WebGPU page, rasterized, on Donut (desktop)
and NRI (desktop + Android). The user wants a second face of it: an **RTX showcase** that runs live on their RTX
machine (GeForce RTX 5080, 16 GB, driver 621.14) and shows what an RTX card adds:

- ray-traced sun **shadows**,
- ray-traced **reflections** (the water, the train's paint, brass and glass),
- ray-traced **lighting** (sky visibility and one bounce of indirect light),
- the scene's heavy geometry (streamed terrain, the forest, the grass rebuilt every frame) in the ray-tracing
  acceleration structures through **RTX Mega Geometry**'s cluster acceleration structures (CLAS),
- denoised and upscaled by **DLSS Ray Reconstruction**, with **DLSS 5** (DLSS-NR, already in golden_line as
  `-dlss5`) on top.

It is meant to be run live and driven by hand (and by the director), on this machine. A later tier for the
user's second machine (asd-pc2: AMD Radeon RX 7900 XTX) is expected but **not part of this design**.

## Goals

1. `golden_line -rtx` renders the ride with the three ray-traced effects, each toggled at run time from the
   settings panel and the command line, so the showcase can compare an effect on and off live.
2. Geometry in the ray-tracing scene: the train (all vehicles, interiors), the streamed terrain chunks, the trees
   (alpha-tested leaves handled properly), the grass/wheat/reeds near the camera, the lineside structures.
3. RTX Mega Geometry where it pays: terrain chunks built from clusters as they stream in; the grass instantiated
   every frame from cluster templates at the positions the existing grass compute pass produces.
4. DLSS Ray Reconstruction as the denoiser and upscaler of the ray-traced frame; DLSS 5 after tone mapping, with
   the motion guides it already has.
5. Live and smooth (agreed with the user): 60 fps on average over the ride at 2560x1440 output on the RTX 5080
   with DLSS 5 off (DLSS-RR at a quality preset that holds it); with DLSS 5 on, whatever its own cost allows.
   Heavy moments (dense grass, the station, director cuts) may dip but must never hitch. V-sync stays on, as in
   every example; frame times are measured from elapsed time (or `-benchmark` steps).
6. Both APIs: D3D12 (DXR with the preview cluster API) and Vulkan (`VK_NV_cluster_acceleration_structure`,
   ray queries), as the rest of the examples.

## Non-goals

- Other GPU vendors (the AMD tier with NRD + TAA comes later), Android, the NRI example.
- A path tracer (approach B below), or ray-traced steam, birds, motes, clouds.
- Matching the original page in RTX mode (the raster path keeps that job).

## Anti-goals (failure even if it works)

- Any change to the raster path's output: every existing golden_line and golden_line_nri `-test` image and check
  stays as it is when `-rtx` is off.
- Silent fallbacks: `-rtx` (or any of its parts) asked for where it cannot run must throw an exception that says
  why (no ray tracing, no DLSS-RR, no cluster acceleration structures, D3D12 without Developer Mode), the rule
  `-dlss5` already follows.
- Copying RTX SDK files into the repository (RTX SDKs license, as RTXCR/RTXMG/RTXDI: fetched or referenced,
  nothing copied).
- A showcase that stutters: building acceleration structures must not cause frame hitches when chunks stream
  in or the director cuts.

## Constraints

- Hardware: an RTX GPU. D3D12 cluster operations need the preview Agility SDK 1.722.1 (pinned in PR #381), SM 6.10
  for cluster intrinsics, and Windows Developer Mode; Vulkan needs `VK_NV_cluster_acceleration_structure`.
- Build: DLSS (`DONUT_WITH_DLSS`), DLSS-NR (`DONUT_WITH_DLSS_NR`) and `NVRHI_D3D12_WITH_DXRCLUSTER` in one build:
  a new preset (`release-rtx`, plus a debug twin) combining today's `release-dlss-nr` and `release-rtxmg`
  settings (`RTXMG_DIR` is not needed: see "RTX Mega Geometry here").
- 16 GB of video memory, shared with the raster resources the RTX mode still uses (sky, steam, birds, HUD).
- tslang: new tslang gaps are recorded in `I:\TypeScriptCompiler\TSLANG_ISSUES.md`, as always.

## Approaches considered

- **A. Hybrid: golden_line's own look plus ray-traced effects (chosen).** The existing materials and shading stay;
  shadows, reflections and lighting come from rays; DLSS-RR denoises; each effect toggles. Incremental, ships in
  stages, keeps what makes golden_line golden_line.
- **B. Full path tracer (RTXPT-style).** Most "RTX" look, but a different renderer: every material, the sky,
  steam, grass alpha and leaves redone for path tracing. Rejected as far more work for a result that is no
  longer golden_line.
- **C. Ray tracing only around the train.** Small, but leaves out the lighting the user asked for and undersells
  RTX Mega Geometry. Rejected.

The user chose **A**, RTX GPUs only for now.

## Decisions (with who made them)

- Approach A; RTX only; DLSS 5 included; live on the RTX 5080 (the user).
- **DLSS 5 on both APIs** (the user: reuse the working approach): the RTX mode runs DLSS 5 through golden_line's
  existing `Dlss5` (`examples/golden_line/golden_line_dlss5.ts`, `Donut_CreateDlssNeuralRendering`), which works
  on D3D12 and Vulkan today (the `golden_line.dlss5` CTests pass on both). The comment in
  `core/interop/dlss.d.ts` that still says "on Vulkan" is stale and gets corrected in stage 1.
- **Where it lives** (my call): the Donut example `examples/golden_line` behind `-rtx`, because Donut already
  has DLSS/NGX, DLSS-RR (`Donut_CreateDlssRayReconstruction`, used by rtxpt), DLSS-NR and the cluster operations
  (the `clustered_geometry` example's glue, `examples/clustered_geometry/clas.cpp`). New TypeScript in its own
  files under `examples/golden_line/` (e.g. `golden_line_rtx*.ts`), shaders in `shaders/golden_line_rtx*.hlsl*`.
- **How rays are cast** (my call): inline ray queries (`RayQuery`), from the existing forward material shaders
  (an `RTX` permutation of each) and from compute passes, not ray-generation pipelines and shader tables. Each
  material keeps its own shading code; ray queries replace the shadow-cascade lookup, the planar mirror and the
  ambient terms. Hits are shaded with a simplified "hit material" (albedo, normal, roughness from per-geometry
  data reached bindlessly, lit by the sun with its own shadow ray and the sky).
- **Frame shape in RTX mode** (my call): no MSAA (Ray Reconstruction antialiases); the scene renders at DLSS-RR's
  render resolution with a jittered projection, and the forward pass writes the noisy lit HDR colour plus the
  guides DLSS-RR needs (diffuse albedo, specular albedo, normal + roughness, depth, motion vectors including the
  train's own motion, which `golden_line_dlss5.ts` and the train's motion pass already produce). DLSS-RR outputs
  the denoised image at display resolution; the steam, birds and motes are drawn over it at display resolution
  (depth-tested against the render-resolution depth), then bloom, tone mapping, DLSS 5, the HUD, as today.
- **Raster vs RTX comparison** (my call): `-rtx` picks the mode at start-up; inside RTX mode each effect toggles
  live (shadows, reflections, lighting), with "off" falling back to the raster technique for that effect where it
  exists (cascades, planar mirror, the raster ambient), so the comparison is one click.

## RTX Mega Geometry here

The RTXMG SDK's two showcases are cluster tessellation of subdivision surfaces and cluster LOD hierarchies.
golden_line has no subdivision surfaces and its geometry is generated, not baked, so the RTXMG library itself
(`RTXMG_DIR`) is **not** used. What golden_line uses is the layer underneath, the cluster acceleration structure
API (NVRHI's cluster operations, as `clustered_geometry` drives them):

- **Terrain**: each chunk's mesh (a regular grid, `golden_line_world.ts`'s `buildChunk`) is cut into clusters
  (grid tiles of at most 256 triangles); their CLASes and the chunk's cluster BLAS are built by GPU operations
  when the chunk streams in, spread over frames so streaming never hitches.
- **Grass, wheat, reeds**: the clump meshes become cluster templates once; every frame the instances the grass
  compute pass already culls near the camera (within a ray-traced radius, e.g. 60-100 m: the builder tunes it)
  are instantiated from those templates into CLASes, grouped into cluster BLASes per tile, and put in the TLAS.
  This is the per-frame, GPU-driven geometry RTX Mega Geometry exists for. The wind sway should match the
  raster blades closely enough that ray-traced self-shadowing does not visibly disagree with them.
- **Trees**: one BLAS per tree mesh variant (cluster BLAS or plain, the builder's choice after measuring), with
  opacity micromaps for the leaves' alpha (the OMM SDK path the `opacity_micromaps` example's `-bake` uses), and
  the trees as TLAS instances. Distant trees, drawn as impostors in raster, enter the ray-tracing scene as a
  low-detail mesh.
- **Train and structures**: ordinary BLASes built once per mesh; per-frame TLAS transforms for the vehicles
  (and moving parts as their own instances).

## The effects

- **Shadows**: one ray per pixel toward the sun, jittered over the sun's disc for soft penumbrae; alpha-tested
  geometry resolved by the OMMs (and an alpha test for the "unknown" micro-triangles). Replaces the cascades in
  RTX mode. The steam's own ground shadow stays as it is (the plume is not in the ray-tracing scene).
- **Reflections**: the water surface (replacing the planar mirror, roughness from its normal map), the train's
  paint, brass, glass and the wet/polished parts the materials already mark as specular; one ray per pixel,
  importance-sampled by roughness, hit shaded with the hit material.
- **Lighting**: sky visibility (cosine-distributed rays occluding the sky term) and one bounce of diffuse light
  (the hit material lit by the sun with a shadow ray), replacing the raster ambient/fill terms. At dusk the
  headlight's light may later join (not required for this design).

## Command line, UI, errors, tests

- `-rtx`: the RTX mode. Also `-rtxShadows 0|1`, `-rtxReflections 0|1`, `-rtxLighting 0|1` (default on), and the
  DLSS-RR quality (`-rtxQuality`); `-dlss5` works on top as today.
- The settings panel: the three effect toggles, the DLSS-RR preset, DLSS 5 as today.
- Errors: `-rtx` throws where ray queries, DLSS-RR, or cluster operations are unavailable, naming which (and on
  D3D12, that Developer Mode is needed for the cluster API).
- Tests: `golden_line.rtx.dx12` / `.vk` CTests (registered only in builds with DLSS and the cluster API, like the
  `-dlss5` test), `-test` checks: the frame is lit, DLSS-RR evaluated every frame, the TLAS holds terrain,
  trees, grass and train instances, and (per effect) a pixel region known to be in a ray-traced shadow is darker
  than with the effect off. Raster tests unchanged.

## Stages (each its own PR; the builder may reorder within reason)

1. `release-rtx` preset, `-rtx` flag and errors, TLAS with train + terrain (plain BLASes), ray-traced sun shadows
   in the forward shaders, no denoiser yet.
2. RTX frame shape: no MSAA, jitter, guides, DLSS-RR; steam/birds/motes over the result; tests.
3. Trees with OMMs; foliage shadows.
4. RTX Mega Geometry: terrain chunks as cluster BLASes on stream-in; grass from cluster templates every frame.
5. Reflections (water, train).
6. Lighting (sky visibility, one bounce).
7. DLSS 5 on top, performance pass to the target, README section with screenshots.

## Left to the builder

- Cluster sizes, the grass ray-tracing radius, tree LODs for rays, how CLAS builds are spread across frames.
- The hit material's exact data layout and bindless scheme.
- Ray counts per effect and DLSS-RR preset per resolution, within the 60 fps target.
- Whether trees use cluster BLASes or plain BLASes (measure first).
- How the steam/birds composite over the DLSS-RR output (depth handling at display resolution).
