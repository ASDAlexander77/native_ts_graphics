# Migrating the examples to NRI and NRIFramework

Each migration adds `examples/nri/<name>_nri.ts` (registered with `add_tslang_nri_example`
and `add_tslang_example_test`) alongside the Donut example, using the same compiled shaders. The
Donut version stays. The order comes from what `core/nri/nri_interop` must gain for each example:
an example comes earlier when it needs few new `Nri_*` functions, and each tier adds one reusable
group of them.

Ranking: every example was scored by the Donut/NVRHI features it uses (scene loading, ImGui,
textures from files, ray tracing, mesh shaders, compute, binding sets, vertex/index/constant
buffers, cameras, render targets, multiple queues, native C++ helpers), and then checked against
NRI's headers. Examples using something NRI lacks are excluded.

## Done

| Example | Interop added |
|---|---|
| basic_triangle_nri (#174) | device, swap chain, frames, empty pipeline layout, VS+PS pipeline, draw, test readback |
| mesh_shading_nri (#177) | `Nri_IsFeatureSupported` (`NriFeature.MeshShader`), `Nri_CreateMeshPipeline`, `Nri_CmdDrawMeshTasks` |
| meshlets_nri (#178) | `Nri_CreateTaskMeshPipeline` (task shader), `Nri_GetSrgbFormat` (sRGB color attachment views of the UNORM swap chain, as Donut's sRGB back buffers: pixels match the Donut examples) |
| depth_bounds_test_nri (#180) | pipeline descs (`Nri_CreatePipelineDesc`, shaders, vertex attributes, color write mask, depth test and bounds), `Nri_CreateUploadedBuffer` (vertex buffer), `Nri_CreateDepthTexture` (moved to its layout once, at creation), `Nri_CmdBeginRenderingWithDepth`, `Nri_CmdClearDepth`, `Nri_CmdSetVertexBuffer`, `Nri_CmdSetDepthBounds`, `NriFeature.DepthBoundsTest`, the `NriFormat` / `NriCompareOp` enums |
| small_resources_nri (#181) | pipeline layout descs (descriptor set ranges), descriptor pools and sets, samplers, texture views, committed and placed textures (`Nri_GetPlacedTextureSize`, `Nri_AllocateTextureMemory`), `Nri_UploadTexture`, triangle strips, vertex buffer offsets, `Nri_IsKeyToggled`, `Nri_SetWindowTitle`, `Nri_GetDeviceMemoryUsage`, the example's own options (`Nri_AddExampleOption`, `Nri_GetArg`), extra module sources in `add_tslang_nri_example`; Vulkan binding offsets set to Donut's register shifts |
| descriptor_indexing_nri (#182) | root constants and root (immutable) samplers, descriptor range flags (bindless variable-sized arrays updated after binding), set register spaces, update-after-set pools, variable-sized set allocation, index buffers and indexed draws, `Nri_StoreInt32`, `Nri_GetFrameTime`, `std::default_random_engine` numbers (`Nri_CreateRandomEngine`) |
| dynamic_uniform_buffers_nri (#183) | host-visible constant buffers (`Nri_CreateHostBuffer`, `Nri_WriteBuffer`), constant buffer views, root descriptors bound per draw with an offset (the sample's dynamic uniform buffer offsets), mouse input (`Nri_IsButtonPressed`, `Nri_GetMouseDeltaX/Y`, `Nri_GetMouseWheel`), normal-distributed random numbers |
| bundles_nri (#184) | the scene only (NRI has no bundles: the draws are recorded every frame); files (`Nri_LoadFile`, buffers and textures uploaded from file regions), BC1 textures, `Nri_IsKeyPressed` (SimpleCamera, with Donut's Key values: declarations only) |
| dynamic_indexing_nri (#185) | nothing new: root constants (the draw's matrix and material index) and a descriptor set with a 120-texture array, from the interop the earlier examples added |
| vertex_buffer_nri (#186) | image textures (`Nri_LoadImageTexture`: stb_image through NRIFramework, sRGB as Donut's), vertex attributes from more than one stream (`Nri_PipelineDescAddVertexAttributeFromStream`), cull modes, anisotropic samplers |
| async_compute_nri (#187) | compute queue, compute pipelines, storage textures and views, `Nri_QueueWait`, a C++ worker thread's async compute loop (`Nri_CreateAsyncComputeLoop`, as Donut's); layouts' stages from what they bind |
| timeline_semaphore_nri (#188) | `Nri_CmdDispatch` and the compute bind point's layout, sets and root constants on the render thread; `Nri_QueueSubmitWithFences` (a submission waiting for one fence's value and signaling another's: NRI's fences are timeline semaphores); textures read by compute and pixel shaders (`NriTextureState.AllShaderResource`) |
| compute_nbody_nri (#189) | storage buffers (`Nri_CreateStorageBuffer`, structured views) bound as root descriptors, buffer barriers and copies, additive blending; shaders from ShaderMake permutation blobs (a .cfg line with -D); Donut's ThirdPersonCamera view matrix in float32 |
| execute_indirect_nri (#190) | indexed indirect draws with a count buffer (`Nri_CmdDrawIndexedIndirect`, `NriFeature.DrawIndirectCount`), raw (byte address) buffers as stride-4 structured views, `Nri_CmdZeroBuffer`, host-written structured buffers, per-instance vertex streams |
| buffer_device_address_nri (#191) | buffers' device addresses (`Nri_GetBufferDeviceAddress`: vkGetBufferDeviceAddress through NRI's Vulkan wrapper, as NRI has no call for it) in push constants, primitive restart; Vulkan only |
| texture_loading_nri (#192) | NRIFramework's ImGui (`Nri_UseImgui`, `Nri_InitImgui`, the frame calls and widgets), textures with all their mips (`Nri_LoadTexture`, detex), the device's widest anisotropy; `-testOutput` for every NRI example |
| separate_image_sampler_nri (#192) | samplers with their own mip filter, the sampler in a set of its own (space 1: the shader and the Donut example changed with it) |
| compute_shader_derivatives_nri (#192) | `NriFeature.ComputeShaderDerivatives` |
| shader_quad_control_nri (#193) | a permutation picked from a ShaderMake blob of several (`Nri_PipelineDescAddShaderPermutation`), `NriFeature.ShaderQuadControl` (NRI patched to enable VK_KHR_shader_quad_control, queried with vkGetPhysicalDeviceFeatures2 through NRI's Vulkan wrapper) |
| color_write_enable_nri (#193) | render target textures (`Nri_CreateRenderTargetTexture`), three color attachments (`Nri_CmdBeginRenderingWithThreeColors`, `Nri_PipelineDescAddColor`) cleared one by one (`Nri_CmdClearColorAttachment`), `Nri_ImguiColorPicker3`, options with values (`Nri_AddExampleOptionWithValues`); a pipeline per write-mask combination (NRI has no dynamic color write enable) |
| 16bit_arithmetic_nri (#193) | `NriFeature.Native16Bit` and `Native16BitConstants`, compute permutations (`Nri_CreateComputePipelinePermutation`), structured buffers in descriptor sets (`Nri_CreateDescriptorPoolWithBuffers`), RGBA16F storage textures; no GPU time (no timer queries) |
| mesh_shader_culling_nri (#193) | nothing new: a task shader's constant buffer as a root descriptor; no pipeline statistics (no queries) |
| n_body_gravity_nri (#193) | geometry shaders, point lists, blend factors (`Nri_PipelineDescSetBlend`), buffers read by vertex and compute shaders (`NriBufferState.VertexAndComputeShaderResource`); the steps on the graphics queue (the Donut example's path without a compute queue) |
| meshlet_render_nri (#194) | uploaded structured buffers (`Nri_CreateUploadedStructuredBuffer`, from ints, files and native pointers), a loaded file's bytes (`Nri_GetFileData`, `Nri_GetFileSize`) for core/meshlet_model.cpp's loader |
| meshlet_instancing_nri (#194) | nothing new: host-written instances (rewritten after the device is idle when they change) |
| dynamic_lod_nri (#194) | nothing new: buffer arrays in a descriptor set, a constant buffer array |
| meshlet_cull_nri (#194) | the cursor's position (`Nri_GetMouseX/Y`), line lists from mesh shaders |
| simple_compute_nri (#194) | the async compute loop's own root constants, pause and run count (`Nri_SetAsyncComputeConstants`, `Nri_SetAsyncComputePaused`, `Nri_GetAsyncComputeRunCount`), textures the compute queue reads (`Nri_CreateUploadedComputeTexture`), ImGui text drawn anywhere (`Nri_ImguiDrawText`, `Nri_ImguiDrawRect`); the fractal drawn with 16bit_arithmetic's visualization shaders; on D3D11 with the HUD, no async compute (the HUD's command buffer emulation breaks the compute queue) |
| collision_nri (#194) | line lists, CPU-written vertex buffers (`Nri_CreateHostBuffer` with `NriBufferUsage.VertexBuffer`), a captured cursor (`Nri_SetCursorDisabled`) |
| simple_bezier_nri (#194) | hull and domain shaders, patch lists (`Nri_PipelineDescSetPatchControlPoints`), wireframe (`Nri_PipelineDescSetWireframe`); NRI patched for D3D12's patch-list topology |
| terrain_tessellation_nri (#194) | DDS texture arrays with their mips (`Nri_LoadDdsTexture`, `Nri_CreateTextureArrayView`), Donut's own blit shaders into the sRGB swap chain, Donut's FirstPersonCamera in float32 |
| dynamic_blending_nri (#194) | all blend factors and ops, blend constants (`Nri_CmdSetBlendConstants`), more ImGui widgets (`Nri_ImguiColorEdit4`, `Nri_ImguiButton`, `Nri_ImguiRadioButton`, `Nri_ImguiPushID`, `Nri_ImguiSameLine`); no advanced blend operations (NRI has none) |
| atom_orbitals_nri (#194) | front-face winding (`Nri_PipelineDescSetFrontCounterClockwise`), three root descriptors in one layout, `Nri_ImguiSetNextWindowPosPivot`, `Nri_ImguiDragFloat` |
| dynamic_rendering_nri (#195) | glTF meshes as Donut loads them (`Nri_LoadGltfMesh`: core/vulkan_samples_gltf.h, shared with Donut's interop), DDS cubemaps and cube views (`Nri_CreateTextureCubeView`) |
| vertex_dynamic_state_nri (#195) | nothing new: a pipeline per vertex layout (NRI has no dynamic vertex input) |
| dynamic_primitive_clipping_nri (#195) | depth clipping on or off (`Nri_PipelineDescSetDepthClip`, which sets NRI's depthClamp for the API) |
| fragment_shader_barycentric_nri (#195) | `NriFeature.Barycentrics`; no D3D11 (shader model 6.1) |
| push_descriptors_nri (#195) | root descriptors as Vulkan push descriptors (`Nri_GetRootDescriptorMaxNum`); its own shaders (shaders/push_descriptors_nri.hlsl): NRI has no combined image samplers, so the texture and sampler are in a descriptor set; Vulkan only |
| patch_control_points_nri (#196) | nothing new: tessellation with root constants |
| instancing_nri (#196) | 32-bit signed integer vertex attributes (`NriFormat.R32_SINT`), Donut's ThirdPersonCamera in float32 |
| logic_op_dynamic_state_nri (#196) | logic operations (`Nri_PipelineDescSetLogicOp`, `NriFeature.LogicOp`; a pipeline per operation, NRI having no dynamic one), RGBA8_UINT views of a UNORM texture on D3D; NRI patched for logic operations on D3D11 and D3D12 |
| oit_linked_lists_nri (#196) | storage buffers and textures in pixel shaders (`NriBufferState.PixelStorage`, `NriTextureState.PixelStorage`), storage textures with data (`Nri_CreateStorageTextureWithData`), buffers without data (`Nri_CreateUninitializedStorageBuffer`: NRI patched for uploads without data); no D3D11 (see the notes) |
| oit_depth_peeling_nri (#196) | depth textures shaders read (`Nri_CreateSampledDepthTexture`), moved between depth attachment and shader resource each pass |
| hdr_nri (#197) | two color attachments with depth (`Nri_CmdBeginRenderingWithTwoColorsAndDepth`), RGBA32F render targets, `Nri_ImguiInputFloat` |
| timestamp_queries_nri (#197) | timestamp queries (`Nri_CreateTimestampQueryPool`, `Nri_CmdResetQueries`, `Nri_CmdWriteTimestamp`, `Nri_CmdCopyQueries`, `Nri_ReadTimestampIntervalMs`) |
| fragment_shading_rate_nri (#197) | variable rate shading (`NriFeature.VariableRateShading`, `Nri_PipelineDescSetShadingRate`, `Nri_CmdSetShadingRate`, `Nri_CmdBeginRenderingWithShadingRate`), shading rate attachments (`Nri_CreateShadingRateTexture`, `NriTextureState.ShadingRateAttachment`), the device's rates (`Nri_GetFragmentShadingRates`, `Nri_GetShadingRateTileSize`); no D3D11 (shader model 6.4) |
| fragment_shading_rate_dynamic_nri (#197) | shading rates a compute shader writes (storage and shading rate attachment in one texture), render targets compute shaders read (`Nri_CreateRenderTargetStorageTexture`), rect clears (`Nri_CmdClearColorAttachmentRect`, `Nri_CmdClearDepthRect`); no D3D11 |
| mobile_nerf_nri (#197) | a file's bytes for parsers in TypeScript (`Nri_CopyFileBytes`): core/mobile_nerf_common.ts no longer depends on Donut and is shared with the Donut ports |
| gshader_to_mshader_nri (#198) | glTF models as Donut loads them (`Nri_LoadGltfModel` and its accessors: core/vulkan_samples_gltf.h's GltfModel, shared with Donut's interop) |
| multi_draw_indirect_nri (#198) | `Nri_ReadBufferInts`, `Nri_GetDrawIndirectMaxNum`, a 225-texture array (`NriRangeFlags.Array`), Donut's FirstPersonCamera as a shared module (core/donut_first_person_camera.ts, terrain_tessellation_nri's too); no D3D11 |
| dynamic_rendering_local_read_nri (#198) | three color attachments with depth (`Nri_CmdBeginRenderingWithThreeColorsAndDepth`) |
| extended_dynamic_state2_nri (#198) | depth bias (`Nri_PipelineDescSetDepthBias`); rasterizer discard by skipping the draw, as Donut does |
| dynamic_multisample_rasterization_nri (#198) | multisampled targets (`Nri_PipelineDescSetSampleCount`, `Nri_CreateMultisampledRenderTarget`, `Nri_CreateMultisampledDepthTexture`, `Nri_GetSupportedSampleCounts`), resolved by a shader (shaders/nri_msaa_resolve.hlsl) |
| msaa_nri | depth resolves by shaders too (shaders/nri_msaa_resolve.hlsl's min, max and average), Vulkan's depth resolve modes (`Nri_GetDepthResolveModes`), sampled multisampled depth |
| async_compute_bloom_nri | the bloom on the compute queue with fences both ways, `NriTextureState.ComputeShaderResource`, comparison samplers, depth-only passes, D16; NRI patched for D3D12 committed textures' alignment and D3D11's render targets left bound after rendering |
| render_octomap_nri | nothing new; the octomap reader shared with the Donut example (core/octomap_common.ts) |
| rasterization_order_attachment_access_nri | `NriFeature.RasterizerOrderedViews` (D3D's ROVs, Vulkan's fragment shader interlock) |
| texture_mipmap_generation_nri | mip chains drawn level by level (`Nri_LoadDdsTextureWithMipChain`, `Nri_CreateColorAttachmentMipView`, `Nri_CreateTextureMipView`, `Nri_CmdTextureMipBarrier`), samplers with an LOD range |
| deferred_shading_nri (#200) | Donut's framework shaders with constants filled by Donut's math (core/nri/nri_donut_constants.cpp; see tier 4) |
| bindless_rendering_nri (#201) | Donut scenes (core/nri/nri_donut_scene.cpp), mip chains blitted as Donut's TextureCache makes them |
| threaded_rendering_nri (#202) | full Donut materials, draw passes replayed on C++ worker threads |
| environment_map_nri (#203) | planar shadow maps, sun and sky constants, tone mapping, BC7 DDS, typed buffer views |
| rt_triangle_nri (#204) | ray tracing (see tier 5) |
| dxr_refit_nri (#205) | general BLAS, ray tracing pipeline, shader table and TLAS interop (see tier 5) |
| rt_shadows_nri (#206) | a Donut scene's acceleration structures (`Nri_BuildDonutSceneAccelStructs`), null hit records |
| raytracing_simple_lighting_nri | nothing new: structured and raw (stride-4 structured) buffers that closest hit shaders read |
| ray_tracing_reflection_nri | nothing new: instances without face culling (`TopLevelInstanceBits::TRIANGLE_CULL_DISABLE`) |
| ray_queries_nri | inline ray tracing (`NriFeature.RayQuery`): a TLAS in a pixel shader's descriptor set |
| mobile_nerf_rayquery_nri | nothing new beyond `NriFeature.RayQuery` |
| rt_reflections_nri | its own shader (shaders/rt_reflections_nri.hlsl) in place of local root signatures; scene acceleration structures with a hit group stride (`Nri_BuildDonutSceneAccelStructsWithHitGroupStride`), `Nri_GetDonutSceneGeometryCount`, the scene's buffers for typed views, RGBA8_SNORM typed views, pools with acceleration structures and typed buffers |
| procedural_geometry_nri | AABB geometries (`Nri_BlasDescAddAabbs`) and intersection shaders in hit groups |
| wave_intrinsics_nri | the device's wave lane counts (`Nri_GetWaveLaneCountMin`, `Nri_GetWaveLaneCountMax`) |
| conservative_rasterization_nri | conservative rasterization (`NriFeature.ConservativeRasterization`, `Nri_PipelineDescSetConservativeRaster`, `Nri_GetConservativeRasterTier`, `Nri_GetVulkanConservativeRasterizationProperties`) with Vulkan's extra overestimation (`Nri_PipelineDescSetConservativeRasterExtraOverestimation`; NRI patched for it) |
| gravity_light_bending_nri | Donut's ThirdPersonCamera as a shared module (core/donut_third_person_camera.ts) |
| compute_nbody_collisions_nri | nothing new (the ThirdPersonCamera module) |
| simple_hdr_nri | 10-bit and HDR10 swap chains (`Nri_CreateSwapChainWithFormat`, `Nri_IsDisplayHdr`), 10-bit back buffers read back (`Nri_ReadBufferRGBA8`), ImGui fonts (`Nri_ImguiCreateFont`, `Nri_ImguiPushFont`) and text drawn without NRI's linear conversion (`Nri_CmdDrawImguiUnconverted`) |
| simple_pbr_nri | the SDKMESH reader (core/sdkmesh.cpp) compiled into nri_interop, legacy FourCC DDS files (DXT1, BC5U) with BC1 and BC5 |
| bokeh_nri | several viewports with scissors (`Nri_CmdSetViewportsAndScissors`), a border sampler with a mip filter, `NriTextureState.GeometryShaderResource`, R16F DDS files |
| mouse_cursor_nri | the cursor's position and the window's focus (`Nri_SetCursorPosition`, `Nri_IsWindowFocused`) |
| hdr_display_nri | 16-bit float (scRGB) swap chains, their `-testOutput` (`Nri_WriteTestOutputRGBA16F`) |
| raytracing_ao_nri | BLAS triangles from interleaved vertices (`Nri_BlasDescAddTrianglesFromPointer`), storage texture arrays; its shaders' storage textures get Vulkan formats (`VK_IMAGE_FORMAT`) |
| ray_tracing_extended_nri | updatable BLASes over the example's buffers (`Nri_CreateUpdatableTriangleBlas`, `Nri_CmdUpdateUpdatableBlas`; NRI's validation layer patched to pass `HAS_BUFFER` through), host buffers that builds read (`NriBufferUsage.AccelerationStructureInput`) |
| ray_tracing_position_fetch_nri | `NriFeature.RayTracingPositionFetch`, `NriAccelerationStructureFlags.AllowDataAccess`, per-geometry BLAS transforms (`Nri_BlasDescSetTransform`) |
| rt_particles_nri | a dynamic mesh in a Donut scene (`Nri_AddDonutSceneDynamicMesh`), BLASes rebuilt every frame from host buffers (`Nri_CreateDynamicTriangleBlas`), a scene's per-instance BLASes and transforms for the example's own TLAS, TLAS barriers for ray queries in compute and pixel shaders, more ImGui widgets |
| rt_bindless_nri | animated Donut scenes (`Nri_LoadDonutAnimatedScene`: scene files, glTF skins and animations sampled as Donut's engine does, Donut's skinning shader, a BLAS per skinned instance rebuilt as it moves: `Nri_CreateBufferBlas`), non-opaque BLAS geometries, ray tracing pipelines from permutation blobs |
| variable_shading_nri | Donut's temporal anti-aliasing constants (`Nri_FillDonutTaaMotionVectorConstants`, `Nri_FillDonutTaaResolveConstants`), depth and stencil clears, the stencil view format (`NriFormat.X24_G8_UINT`) |
| multithreading_nri | draw passes without a color attachment or clears, with a vertex buffer (`Nri_DrawPassSetVertexBuffer`, `Nri_DrawPassSetClearEnabled`) |
| texture_compression_basisu_nri | Basis Universal's transcoder (core/basis_transcoder.cpp and its library) compiled into nri_interop, textures from CPU-side levels (`Nri_CreateTextureLevels`, `Nri_CreateTextureFromLevels`) |
| texture_compression_comparison_nri | format support (`Nri_GetFormatSupport`) |
| shader_debugprintf_nri | shader printf through the Vulkan validation layer, also without `-debug` (`Nri_UseShaderPrintf`, `Nri_UpdateShaderPrintfOutput`, `Nri_GetShaderPrintfLine`; NRI already asks the layer for printf) |
| calibrated_timestamps_nri | calibrated timestamps (`Nri_CreateCalibratedTimestamps` and family: Vulkan's VK_EXT_calibrated_timestamps, which NRI is patched to enable; D3D12's GetClockCalibration), `Nri_GetTimestampPeriod` |
| dynamic_line_rasterization_nri | line rasterization modes, width and stipple (`Nri_PipelineDescSetLineRasterization`, `Nri_GetLineRasterizationModes`, `Nri_GetMaxLineWidth`; NRI patched for them) |

## Tier 1: constant buffers and more descriptor types

Descriptor sets, samplers, textures (from image files too), root constants, bindless arrays and
constant buffers are in (vertex_buffer_nri). Still to add: structured buffers, offscreen color
targets and a blit or copy to the swap chain; tier 1's examples are done.

## Tier 2: compute and queues

Compute pipelines, storage textures, the compute queue and cross-queue waits are in
(async_compute_nri), dispatches from the render thread and fenced submissions
(timeline_semaphore_nri), storage buffers (compute_nbody_nri), indirect draws
(execute_indirect_nri), device addresses (buffer_device_address_nri). Done; none of these
examples needed a copy queue.

## Tier 3: ImGui (NRIImgui.h)

NRIFramework's ImGui is in, ported in batches: texture_loading_nri, separate_image_sampler_nri and
compute_shader_derivatives_nri; then shader_quad_control_nri, color_write_enable_nri,
16bit_arithmetic_nri, mesh_shader_culling_nri and n_body_gravity_nri (which has no UI); then the
ten examples that need neither a scene nor ray tracing: meshlet_render_nri, meshlet_instancing_nri,
dynamic_lod_nri, meshlet_cull_nri, simple_compute_nri, collision_nri, simple_bezier_nri,
terrain_tessellation_nri, dynamic_blending_nri and atom_orbitals_nri. Text overlays use ImGui's
default font, as the UI isn't compared.

Left out of tier 3 (multithreading and texture_compression_basisu ported in batch 10, dynamic_line_rasterization in batch 11): dynamic_line_rasterization (NRI's rasterization desc has line smoothing only:
no line width, rasterization mode or stipple), texture_compression_basisu (the Basis Universal
transcoder is C++ in Donut's interop) and multithreading (Donut's draw batches are recorded on C++
threads; recorded serially, the port would lose its point).

## Tier 4: scenes (NRIFramework utils::Scene, cgltf)

This tier covers the Vulkan-Samples ports that load glTF, then deferred_shading,
threaded_rendering, environment_map and bindless_rendering. The meshes come from Donut's own glTF
reader (core/vulkan_samples_gltf.h, through `Nri_LoadGltfMesh`), not NRIFramework's utils::Scene,
whose vertex layout and transforms differ: the frames then match Donut's pixel for pixel.

First batch: dynamic_rendering_nri, vertex_dynamic_state_nri, dynamic_primitive_clipping_nri,
fragment_shader_barycentric_nri and push_descriptors_nri. deferred_shading, threaded_rendering and
environment_map draw with Donut's C++ render passes, and bindless_rendering reads Donut's scene
buffers: they come last.

Second batch: patch_control_points_nri, instancing_nri, logic_op_dynamic_state_nri,
oit_linked_lists_nri and oit_depth_peeling_nri.

Third batch: hdr_nri, timestamp_queries_nri, fragment_shading_rate_nri,
fragment_shading_rate_dynamic_nri and mobile_nerf_nri. Left for later: calibrated_timestamps (NRI
has no calibrated timestamps), rasterization_order_attachment_access, texture_mipmap_generation
(NRI has no blits), and the examples that load whole glTF models with materials
(`loadGltfModel`: extended_dynamic_state2, msaa, multi_draw_indirect and others).

Fourth batch, the first with whole glTF models (`Nri_LoadGltfModel`): gshader_to_mshader_nri,
multi_draw_indirect_nri, dynamic_rendering_local_read_nri, extended_dynamic_state2_nri and
dynamic_multisample_rasterization_nri. Still to come with models: msaa, async_compute_bloom,
render_octomap, texture_compression_comparison.

Fifth batch: msaa_nri, async_compute_bloom_nri, render_octomap_nri,
rasterization_order_attachment_access_nri and texture_mipmap_generation_nri. Left out:
texture_compression_comparison (Donut's interop transcodes its KTX2 textures in C++) and
calibrated_timestamps (NRI has no calibrated timestamps; ported in batch 11 with an NRI patch). That leaves tier 4's Donut-renderer
examples (deferred_shading, threaded_rendering, environment_map, bindless_rendering).

The Donut-renderer examples draw with Donut's own passes' shaders (shaders/framework, as Donut
compiles them), their constant structs (donut/shaders/*_cb.h) filled by
core/nri/nri_donut_constants.cpp with Donut's header-only math, as Donut's engine fills them, so
the frames match Donut's pixel for pixel. That file is a translation unit of its own:
NRIFramework's MathLib, in nri_interop.cpp, has global types named like Donut's (float4x4...).
First: deferred_shading_nri, pixel-exact on D3D11, D3D12 and Vulkan. Donut's G-buffer fill pass
puts its push constants (b1) and its instance and vertex buffers (t10, t11) in register space 1,
and NRI's root register space can't be a descriptor set's too: the buffers are root descriptors
(`Nri_PipelineLayoutDescSetRootRegisterSpace`). Its D3D11 shader reads the instances as a
ByteAddressBuffer (stride 4), the others as structures. The deferred lighting shader declares
inputs the example doesn't give it, bound as Donut binds them, CommonRenderPasses' fallbacks
(`Nri_CreateSolidTexture`): a depth texture array for the shadow maps (Vulkan validates the depth
comparison's format) and a cubemap array (`Nri_CreateTextureCubeArrayView`, which counts the
layers: NRI's D3D11 makes 0 cubes of REMAINING). Still to come: threaded_rendering,
environment_map and bindless_rendering, which load whole Donut scenes.

Second: bindless_rendering_nri, pixel-exact on D3D12 and Vulkan (D3D11 refused, as by the Donut
example). core/nri/nri_donut_scene.cpp loads a glTF scene as Donut's engine does (GltfImporter's
TRS nodes composed in doubles, SceneGraph's float transforms, Scene's InstanceData and GeometryData,
Material::FillConstantBuffer's MaterialConstants), for what scene shaders read: positions, texture
coordinates, indices, base color textures. The textures get the mip chain Donut's TextureCache
gives images it loads (1 + floor(log2(min(width, height))) levels, `Nri_LoadImageTextureWithMipChain`),
each level blitted from the one above with Donut's blit shaders through sRGB views, in the first
frame. Texture numbers differ from Donut's (its loader threads number them as they finish); the
shaders only follow them. The shader's bindless arrays are set 1, bindings 0 and 1, on Vulkan
(vk::binding) but spaces 1 and 2 on D3D12: the layout differs per API. Still to come:
threaded_rendering and environment_map (Donut's forward shading pass, with shadows and tone mapping
for environment_map).

Third: threaded_rendering_nri, pixel-exact on D3D12 and Vulkan with threads and without (Space
toggles, -noThreads starts without; D3D11 refused, as by the Donut example). Donut's forward shading
pass's shaders draw Sponza into the six faces of a cube map (CubemapView's face views and reverse
infinite projection, `Nri_FillDonutCubemapFaceViewConstants`), each face into its own command buffer,
recorded by nri_interop's draw passes: a draw list made once in TypeScript, replayed in C++ on a
worker thread per face (TypeScript can't run there). The scene import grew to Donut's full
materials: every texture slot with its sRGB mode, snorm8 normals, tangents generated as
GltfImporter generates the missing ones. Donut's cameras have a mirrored basis (right is dir x up):
PlanarView::IsMirrored is true and ForwardShadingPass draws with counterclockwise front faces, which
the forward shader's back-face normal flip makes visible everywhere. Donut sorts the draws by the
materials' addresses (so its order varies run to run); the port draws by material number. NRI's D3D12
UploadData crashes (in D3D12Core) moving a depth texture array's layout with the depth plane alone:
all planes work. Still to come: environment_map.

Fourth: environment_map_nri, on D3D11, D3D12 and Vulkan, its frames each Donut run's but for two
pixels that differ between Donut's own runs (its draw order follows the materials' addresses).
Donut's shadow depth pass renders a PlanarShadowMap fitted to the scene's bounds as Donut's
SetupWholeSceneDirectionalLightView fits it (with this repository's depth-range patch;
`Nri_SetupDonutPlanarShadowMap`, `Nri_GetDonutSceneBounds`), once; the forward pass shades Sponza
with the shadowed sun (`Nri_FillDonutForwardSunLightConstants`: a planar shadow map isn't lit out of
its bounds); Donut's EnvironmentMapPass draws the lat-long BC7 environment map behind it (the DDS
loader reads BC7 now); Donut's ToneMappingPass (histogram and exposure compute shaders on typed
R32_UINT buffers, `Nri_CreateTypedBufferView`, then its pixel shader) tone maps with the fixed
exposure; the blit shows it. The Donut example's -ktx2 (its Zstandard-supercompressed KTX 2 loader)
isn't ported. Donut's tonemapping_cb.h has depth_cb.h's include guard: nri_donut_constants.cpp
undefines it between them. On Vulkan, a typed buffer read (Buffer<T>) is a descriptor type of its
own: the exposure shader's t0 needs a layout apart from the histogram shader's texture t0. That
completes tier 4; tier 5 (ray tracing) is next.

## Tier 5: ray tracing (NRIRayTracing.h)

The order was rt_triangle, dxr_refit, rt_shadows, rt_reflections, raytracing_simple_lighting, and
ray_queries; all are done (rt_reflections with its own shader, see below), with
ray_tracing_reflection and mobile_nerf_rayquery. After that come the scene-heavy ray-traced examples.

First: rt_triangle_nri, on D3D12 and Vulkan (D3D11 has no ray tracing: skipped), its frames the Donut
example's pixel for pixel. The interop gets NRI's ray tracing interface (`NriFeature.RayTracing`):
`Nri_BuildTriangleBLAS` and `Nri_BuildSingleInstanceTLAS` build an acceleration structure each on
the graphics queue and wait (as Donut's examples build theirs before the first frame; the TLAS's
instance is Donut's: mask 1, counterclockwise front faces), `Nri_CreateRayTracingPipeline` makes the
ray generation, miss and closest hit groups of one library blob (a .cfg's `-T lib`),
`Nri_CreateShaderTable` writes their identifiers into a device shader table and
`Nri_CmdDispatchRays` launches them; a layout with a ray tracing stage is a ray tracing layout
(`Nri_CmdSetRayTracingPipelineLayout`), with acceleration structure ranges
(`Nri_CreateDescriptorPoolWithAccelerationStructures`). The rays write an RGBA8 storage texture
(`NriTextureState.RayTracingStorage`) that Donut's blit (`core/nri_donut_blit.ts`) draws into the
sRGB swap chain view. NRI's D3D12 backend makes a DXIL library subobject of every shader exporting
all of the blob's entry points, so three shaders of one blob export each name three times and
CreateStateObject fails: `patches/NRI-d3d12-library-exports.patch` exports each shader's entry point
alone. rt_triangle.hlsl's output now says it's rgba8 on Vulkan (`VK_IMAGE_FORMAT`): float4 made it
Rgba32f, which the validation layer flags against the RGBA8 view (it didn't for the Donut example).

Second: dxr_refit_nri, on D3D12 and Vulkan, its frames the Donut example's pixel for pixel, refitting
the TLAS or (-rebuild) building it anew every frame. The interop grows into the general forms the
later ports need: `Nri_CreateBlasDesc` / `Nri_BlasDescAddTriangles` / `Nri_BuildBlasFromDesc` (a BLAS
of several geometries; `Nri_BuildTriangleBLAS` is it for one); `Nri_CreateRayTracingPipelineDesc`
with shaders and groups added by index (`Nri_CreateRayTracingPipelineFromDesc`, with the recursion
depth); `Nri_CreateShaderTableFromGroups`, whose records name groups (several miss shaders, hit
entries per instance and ray type); and `Nri_CreateTopLevelAS`, Donut's TLAS with its instance list
(transforms, instance IDs, masks, hit group offsets), written to an instance buffer per frame in
flight and built, or refitted in place, in the frame's command buffer by `Nri_CmdBuildTopLevelAS`
between acceleration structure barriers (none before the first build: D3D12 keeps the buffer in its
acceleration structure state). The rays write the back buffer's own (UNORM) format, copied into it
(`Nri_CmdCopyTexture`, `NriTextureState.CopyDestination`) as the tutorial's CopyResource.
dxr_refit.hlsl's output has no format on Vulkan (`VK_IMAGE_FORMAT_UNKNOWN`): Donut's Vulkan swap
chain is BGRA8, NRI's RGBA8.

Third: rt_shadows_nri, on D3D12 and Vulkan. Its D3D12 frame is the Donut example's pixel for pixel,
and its Vulkan frame equals a Donut run's: Donut's own Vulkan runs differ from each other at one or
two pixels, since its draw order follows the materials' addresses. Sponza is drawn into a G-buffer by
Donut's GBufferFillPass shaders (environment_map_nri's scene loading and draw list,
deferred_shading_nri's G-buffer, with reverse depth and the fill pass's pipeline keys: alpha-tested
pipelines cull nothing, double-sided materials cull nothing, a mirrored view has counterclockwise
front faces). `Nri_BuildDonutSceneAccelStructs` builds the scene's acceleration structures as
Donut_BuildSceneAccelStructs does: a BLAS per mesh of its geometries' opaque triangles, and a TLAS of
the mesh instances (Donut's transforms, mask 1), built once with `Nri_BuildTopLevelASOnQueue`. The
example's hit group has no shaders: `Nri_CreateShaderTableFromGroups` takes -1 for a null hit record,
which D3D12 and Vulkan both run no shader for. The G-buffer goes to the rays as
`NriTextureState.RayTracingShaderResource` (the ray tracing stages, for Vulkan's synchronization).
rt_shadows.hlsl's output says it's rgba16f on Vulkan, as the G-buffer targets' shaded color is in
both examples.

rt_reflections_nri has a shader of its own. The Donut example's reflection hit group reads each
geometry's buffers and textures through a local binding set (a D3D12 local root signature, which is
why the Donut example is D3D12 only), and NRI's shader tables hold shader identifiers alone.
shaders/rt_reflections_nri.hlsl is rt_reflections.hlsl with the closest-hit shader finding those
resources itself: the TLAS's instance IDs are their meshes' first global geometry index
(`Nri_BuildDonutSceneAccelStructsWithHitGroupStride`, which also sets Donut's hit group offsets), so
InstanceID() + GeometryIndex() picks the geometry's GeometryData, whose offsets index typed views of
the whole index and vertex buffers (the formats of the Donut example's per-geometry views; the
texture coordinates as pairs of R32 floats, since their stream follows the positions and isn't always
8-byte aligned) and whose material's MaterialConstants give its textures' numbers in the scene's
texture array (space 1). Its D3D12 frame equals a Donut run's: Donut's runs differ from each other at
one or two pixels (its draw order follows the materials' addresses). It also runs on Vulkan, where
there's no Donut frame to compare with: it differs from the D3D12 frame along texture detail by about
as much as Donut's rt_shadows differs between the two APIs, scaled by this example's brighter
ambient. The Donut example's forward pass of the transparent meshes is left out: Sponza has none.
Typed views need buffers without a structure stride: NRI's Vulkan buffers with one get no texel
buffer usage (`Nri_CreateDonutSceneBuffer` 7 and 8), which only Vulkan's validation (`-debug`, as
CTest runs) reports, while the views read wrong values.

Fourth batch, four examples, each pixel for pixel the Donut example's on D3D12 and Vulkan:
raytracing_simple_lighting_nri and ray_tracing_reflection_nri (ray tracing pipelines whose closest
hit shaders read the scene's vertices and indices from structured buffers in the set: the BLASes get
their own tightly packed copies, as `Nri_BlasDescAddTriangles` takes them), and ray_queries_nri and
mobile_nerf_rayquery_nri (rasterized, their pixel shaders tracing inline ray queries against a TLAS
in the draw's descriptor set: `NriFeature.RayQuery`, NRI's ray tracing tier 2, which NRI's Vulkan
device enables with ray tracing). mobile_nerf_rayquery_nri's BLAS positions have each model's
translation added, as NRI's BLAS geometry has no transform. raytracing_simple_lighting.hlsl and
ray_tracing_reflection.hlsl's outputs have no format on Vulkan now (`VK_IMAGE_FORMAT_UNKNOWN`), as
dxr_refit.hlsl's. Creating a D3D12 constant buffer view whose size isn't a multiple of 256 bytes
removes the device (no debug layer message says why): the MLPs' view is rounded up.

## Examples the roadmap didn't list

Examples added to the repository after this roadmap was written, ported as they fit the tiers:
procedural_geometry_nri (tier 5: an AABB BLAS of ten boxes, an intersection shader per primitive type
in hit groups with the AABB closest-hit shader), wave_intrinsics_nri, conservative_rasterization_nri,
gravity_light_bending_nri and compute_nbody_collisions_nri. Each matches its Donut example outside
Donut's UI on D3D12 and Vulkan, with these exceptions:

- procedural_geometry_nri's D3D12 frame differs from Donut's at about 10k pixels on the signed
  distance primitives (the pyramid, the torus rings): D3D12's codegen for their 512-step sphere
  tracing changes with the state object, and which grazing hits flip with it; both are deterministic,
  and its Vulkan frame is Donut's pixel for pixel.
- gravity_light_bending_nri's D3D11 frame differs at 151 scattered pixels by 1 (D3D12 and Vulkan
  match exactly).
- compute_nbody_collisions_nri matches on Vulkan with merging and fragmenting on as well (-merge 2,
  -fullgravity -fragment 10 -room 50), and on D3D12 with them off. The shader used to race with them
  on: absorb_cs read its neighbors' particles while the survivors among them wrote theirs in the same
  dispatch, and fragment_cs did the same, with its free slots handed out in the order of the GPU's
  atomics (the Donut example's -fragment runs didn't repeat either). Now the survivors and the
  particles that break leave their results in u_Pending, written back by kill_cs and a new split_cs,
  and the free slots go in index order; the Donut example repeats on D3D12 and Vulkan.
  With merging or fragmenting on, the port's D3D12 runs still vary with two frames in flight: from
  about frame 100 on, a step comes out an ulp off for thousands of particles at once (mostly their
  heat). With one frame in flight (the device waited for after each frame) they repeat and equal
  Donut's frame outside its UI. Ruled out: the alive count's readback, UAV barriers at the start of
  each frame, volatile descriptor data, the driver recompiling shaders after a delay, the step on the
  CPU, and integrate_cs's exp.

Batch 7 (the Xbox ATG ports): simple_hdr_nri, simple_pbr_nri, bokeh_nri and mouse_cursor_nri.
mouse_cursor_nri and bokeh_nri match Donut's frames pixel for pixel on D3D12 and Vulkan (bokeh_nri
outside its HUD, whose GPU timings differ; all of `-slow` and `-preset` too). simple_hdr_nri's and
simple_pbr_nri's back buffers are 10-bit: their test pixels (each channel's top 8 bits, read the same
way on both sides) hash equal to Donut's on D3D12 and Vulkan; their `-testOutput` PNGs differ by 1
at some values, as the port encodes the 10-bit values to sRGB on the CPU and Donut with a GPU blit.
Donut's `-test` runs without a window, so it never sees an HDR display: the ports stay SDR under
`-test` (NRIFramework always opens a window, on what may be an HDR display). bokeh_nri skips D3D11
(NRI's D3D11 backend turns 4-byte structured buffers raw, as for oit_linked_lists_nri).

Batch 8: hdr_display_nri, raytracing_ao_nri, ray_tracing_extended_nri (all of `-mode 0` to `6`) and
ray_tracing_position_fetch_nri (Vulkan only, as the Donut example; both modes).
ray_tracing_extended_nri matches Donut pixel for pixel on D3D12 and Vulkan, and
ray_tracing_position_fetch_nri outside the ImGui window (NRIFramework's default font is larger).
raytracing_ao_nri matches on D3D12 in every variant (`-full`, `-ssao`, `-maze`); on Vulkan two pixels
of the scene differ by 1 (deterministic). hdr_display_nri's gradients and gamut triangles hash equal
to Donut's raw back buffer texels in 8, 10 and 16 bits on both APIs (the PNGs of 10-bit and 16-bit
back buffers differ by the CPU against GPU sRGB encoding, as for simple_hdr_nri); its UI text
differs at about 120 pixels by at most 3 (NRIFramework's ImGui against Donut's). Donut's hdr_display
draws its UI layer under `-noUI` too, so compare it with `--ui-less`.

Batch 9: rt_particles_nri and rt_bindless_nri. rt_bindless_nri (Sponza with the two skinned, dancing
BrainStem robots) matches Donut pixel for pixel on D3D12, and with `-rayQuery` on Vulkan too; with
Vulkan's ray tracing pipeline about 900 pixels of Sponza differ, almost all by 1 (deterministic: both
examples repeat their frames). rt_particles_nri matches on D3D12 and Vulkan outside the settings
window, which Donut draws under `-noUI` too, but for 7 scattered pixels. Donut's rt_particles test
counts the window's colored widgets among the particles: the port passes it with its window drawn
(as CTest runs it), not under `-noUI`.

Batch 10: variable_shading_nri, multithreading_nri, texture_compression_basisu_nri and
texture_compression_comparison_nri. multithreading_nri (threaded and `-singleThreaded`) and both
texture compression ports (every `-target`, `-image` and `-format`, outside Donut's UI window) match
Donut pixel for pixel on D3D12 and Vulkan. variable_shading_nri (and `-raw`) equals a Donut run: Donut's
own runs differ at up to about 12 pixels (its draws ordered by material pointers).

Batch 11: shader_debugprintf_nri (Vulkan only, as the Donut example), calibrated_timestamps_nri and
dynamic_line_rasterization_nri, with two NRI patches (patches/NRI-line-rasterization.patch,
patches/NRI-calibrated-timestamps.patch). All three match Donut pixel for pixel outside its UI window on
D3D12 and Vulkan (shader_debugprintf_nri with and without `-nosky`; dynamic_line_rasterization_nri in
every `-mode`, with `-width` and `-nostipple`).

ray_tracing_invocation_reorder_nri: ray_tracing_extended_nri's scene with a hit group per material
(the instances' hit group offsets) and Shader Execution Reordering of the primary rays, from the
library with hit objects where the device has them (`NriFeature.ShaderExecutionReordering`). That is
Vulkan's VK_NV_ray_tracing_invocation_reorder, which NRI doesn't enable on its own
(`patches/NRI-vk-ray-tracing-invocation-reorder.patch`), and D3D12's shader model 6.9 with DXR 1.2,
the Agility SDK runtime's (the system's here reports 6.8): nri_interop's D3D12 devices use it (see the
notes). Outside the overlay (NRIFramework's default font is larger) its frames are Donut's pixel for
pixel on D3D12 and Vulkan, with SER and with `-noser`.

conservative_rasterization_nri also runs on D3D11 (NRI reports a tier there; the Donut example
skips D3D11, NVRHI not reporting the feature). wave_intrinsics_nri skips D3D11 (no DXBC), as the Donut
example does.

## Resizable windows

NRI examples open at 1280 x 720 (Donut's size, so frames compare pixel for pixel; `-w`/`-h` choose
another) and NRIFramework makes the window fixed. An example opts into resizing with
`Nri_UseResizableWindow(sample)` before `Nri_RunSample`: the interop makes the window resizable (not
under `-test`, whose frames stay at the size asked for) and, before each frame, sets the output size
(`Nri_GetOutputWidth/Height`, ImGui's display size) to the window's framebuffer; while the window has
no area (minimized) it waits for it to have one again, so the frame still runs and the example's frame
fence keeps counting. The example compares that size with the one its swap chain was made at, and when
they differ waits for the device (`Nri_DeviceWaitIdle`), destroys and recreates its swap chain (views,
semaphores) and every window-size resource (targets, their views, the descriptor slots pointing at
them), resetting the tracked states of the new textures; viewports, projections and dispatch sizes
read the stored size every frame.

Converted so far (each resize-tested on D3D12 and Vulkan, D3D11 where it runs: several sizes,
minimize/restore and maximize under `-debug`): basic_triangle_nri, deferred_shading_nri,
rt_shadows_nri; then async_compute, bindless_rendering, buffer_device_address, bundles,
color_write_enable, compute_shader_derivatives, depth_bounds_test, descriptor_indexing,
dxr_refit, dynamic_indexing, dynamic_primitive_clipping, dynamic_rendering,
dynamic_uniform_buffers, execute_indirect, fragment_shader_barycentric, mesh_shader_culling,
mesh_shading, meshlet_render, meshlets, mobile_nerf, n_body_gravity, patch_control_points,
push_descriptors, rt_triangle, separate_image_sampler, shader_quad_control, small_resources,
texture_loading, timeline_semaphore, vertex_buffer, vertex_dynamic_state, wave_intrinsics;
16bit_arithmetic, compute_nbody, conservative_rasterization (its low resolution target follows the
window, which the sample's keeps at the starting size), dynamic_blending, dynamic_line_rasterization,
dynamic_lod, dynamic_rendering_local_read, extended_dynamic_state2, fragment_shading_rate,
fragment_shading_rate_dynamic, gshader_to_mshader, hdr_display, instancing, logic_op_dynamic_state,
meshlet_instancing, mobile_nerf_rayquery, multithreading, oit_depth_peeling, oit_linked_lists,
rasterization_order_attachment_access, ray_queries, ray_tracing_position_fetch,
ray_tracing_reflection, raytracing_simple_lighting, shader_debugprintf, simple_bezier,
simple_compute, terrain_tessellation, texture_compression_basisu, texture_compression_comparison,
texture_mipmap_generation, threaded_rendering;
async_compute_bloom, atom_orbitals, bokeh, calibrated_timestamps, collision,
compute_nbody_collisions, dynamic_multisample_rasterization, environment_map,
gravity_light_bending, hdr, meshlet_cull, mouse_cursor, msaa, multi_draw_indirect,
procedural_geometry, ray_tracing_extended, render_octomap, rt_bindless, rt_particles,
raytracing_ao, rt_reflections, simple_hdr, simple_pbr, timestamp_queries, variable_shading (all
`_nri`): every port. ray_tracing_invocation_reorder_nri, ported later, resizes as ray_tracing_extended_nri
does, resize-tested the same way (on Vulkan with hit objects).

NVIDIA's Vulkan driver, after raytracing_ao_nri's ray tracing pipeline has traced at a few output
sizes, frees with the pipeline's allocation callbacks a block it didn't allocate through them.
NRIFramework's debug allocator (Debug builds) read its "header" and aborted at exit (behind the CRT's
message box, so it looked like a hang): `patches/NRIFramework-debug-allocator.patch` keeps the blocks it
handed out and ignores others (saying so once in the debugger's output).

## Notes

- `-test` runs are headless, as Donut's: NRIFramework always makes a window (the swap chain needs
  one), and under `-test` it's never shown (`patches/NRIFramework-hidden-window.patch`); rendering and
  the readback don't need it on screen.
- D3D12 devices use the Agility SDK runtime in `bin/D3D12` (the main project's, as Donut's examples
  do), for shader model 6.9 and DXR 1.2: nri_interop applies it to D3D12's global state before the
  first device (`ID3D12SDKConfiguration1::CreateDeviceFactory`, `ApplyToGlobalState`), since D3D12
  would otherwise want the executable to export `D3D12SDKVersion` and `D3D12SDKPath`, which tslang's
  JIT (tslang.exe) can't. `-debug` gets that runtime's debug layer (`D3D12SDKLayers.dll`).
- NRI itself is built without its Agility SDK support, so D3D12 runs with legacy resource barriers
  here: depth access is the write bit alone, and textures are moved to their layout once at creation
  instead of from Undefined each frame.
- The examples reuse Donut's SPIR-V, compiled with register shifts t 0, s 128, b 256, u 384:
  `Nri_CreateDevice` sets NRI's `vkBindingOffsets` to those (NRIFramework's defaults differ).
- NRI's D3D12 descriptor pool gives every set its ranges' whole descriptorNum, ignoring the
  variable-sized array's length, and doesn't check the heap's bounds: size pools for whole arrays.
- A worker thread's GPU work (async compute) is C++ in nri_interop, as Donut's: tslang code can't
  run on threads its GC doesn't know about.
- NRI's D3D11 backend unbinds a UAV slot when a set binds, as an SRV, a texture an earlier set in
  the same command buffer bound to that slot as a UAV, without checking what's bound there now: a
  dispatch whose set swaps two textures' roles gets no UAV. Record such dispatches in separate
  command buffers (each resets the tracking when it ends), as timeline_semaphore_nri's setup does.
- NRI's D3D11 buffer views take neither `WHOLE_SIZE` nor the buffer's structure stride (both
  documented as defaults): nri_interop passes the buffer's size and stride.
- Shaders a .cfg compiles with -D are ShaderMake permutation blobs ("NVSP"); nri_interop's shader
  loader unpacks a blob holding one permutation.
- The UI isn't compared: NRIFramework's ImGui is a newer version, scaled by the monitor's DPI, and
  Donut's examples draw theirs even with -noUI. The scene is compared pixel for pixel against the
  Donut example's -testOutput with -noUI on the NRI side, outside Donut's UI window.
- On D3D11, an example that draws ImGui gets NRI's command buffer emulation (`Nri_UseImgui`): from
  NRI's deferred contexts the UI's geometry, which the streamer writes into a DYNAMIC buffer, is
  drawn as nothing. The emulation isn't on for the others: it breaks the compute queue examples.
- NRI's validation rejects two descriptor sets in the same register space, which D3D12 allows: a
  set of its own needs a space of its own (on Vulkan the space is the set's index anyway).
- NRI's Vulkan backend chains only the feature structs of the extensions it knows:
  `patches/NRI-shader-quad-control.patch` adds VK_KHR_shader_quad_control and
  VK_KHR_shader_maximal_reconvergence (enabled where the device has them, as Donut does). NRI
  doesn't say whether they're on; `Nri_IsFeatureSupported` asks vkGetPhysicalDeviceFeatures2
  through NRI's Vulkan wrapper, as NRI passes what it queried to vkCreateDevice.
- D3D12's legacy barriers have one state for buffers read by vertex and by compute shaders
  (NON_PIXEL_SHADER_RESOURCE): a barrier between NRI's two is "before and after states must be
  different". A buffer both read goes between `VertexAndComputeShaderResource` and `Storage`.
- NRI's D3D12 backend gets patch lists' topology wrong (TRIANGLESTRIP_ADJ plus the control points
  instead of 1_CONTROL_POINT_PATCHLIST minus one plus them: "primitive topology mismatch" at the
  draw); `patches/NRI-d3d12-patch-list-topology.patch` fixes it. D3D11's is right.
- NRI draws its default lines only, with no line rasterization mode or width. Where a Donut example
  asks for rectangular lines (D3D's quadrilateral lines; on Vulkan 1.4 pixels wide: collision) or
  Bresenham ones (Vulkan: simple_bezier's wireframe), the NRI port differs along every line, and
  only there.
- NRI expands a descriptor range without `NriRangeFlags.Array` into one Vulkan binding per
  descriptor: a shader's texture array (`Texture2D textures[225] : register(t0)`, one binding) needs
  the flag, or its bindings run into the samplers' shifted ones (s128) and the layout is rejected.
- NRI creates sRGB images as their UNORM format on Vulkan (to make views of either), so its
  CmdResolveTexture averages encoded values there; Donut's resolves (render pass resolve on Vulkan,
  ResolveSubresource on D3D) average linear ones. shaders/nri_msaa_resolve.hlsl resolves through
  sRGB views instead: within 1 of Donut's frames on Vulkan. On D3D11 and D3D12 (identical to each
  other) dynamic_multisample_rasterization_nri also differs by up to 12 along the background's edges
  seen through the translucent column, and msaa_nri by up to 19 around its translucent geometry,
  above 1x only; Donut's frames are the same on all three APIs.
- NRI's D3D12 committed textures (without the Agility SDK) kept a "small resource" alignment guessed
  from the first mip's bytes, which D3D12 rejects when its 4 KB tiles don't fit (120 x 67 RGBA16F):
  `patches/NRI-d3d12-committed-texture-alignment.patch` leaves it to D3D12MA.
- NRI's D3D11 CmdEndRendering left the render targets bound (in the emulated command buffers'
  replay too), so a compute pass reading what was just rendered got a null view
  (`patches/NRI-d3d11-end-rendering.patch`); and its binding tracker kept a slot's earlier binding
  after another was bound there, unbinding the slot when that earlier one was bound the other way
  (`patches/NRI-d3d11-binding-slots.patch`): a chain of dispatches each reading the one before's
  output lost its UAVs.
- On a D3D12 graphics command list NRI maps every shader read to PIXEL | NON_PIXEL_SHADER_RESOURCE:
  a barrier between two read states (`ShaderResource`, `ComputeShaderResource`) is rejected as
  "before and after states must be different". Reads after reads need none: skip it.
- Donut's test mode passes each frame's 1/60 second as a float: the ports step their animations by
  `Math.fround(1.0 / 60.0)`, or a state that integrates time (atom_orbitals' superposition) drifts.
- `Nri_RunSample` leaves the example's options out of NRIFramework's command line; an option with
  values (`Nri_AddExampleOptionWithValues`) has its values left out too, or NRIFramework rejects
  them.
- An animation that the original sample steps in OnUpdate counts the frame before it's drawn
  (frame number = frameIndex + 1), as Donut's test mode does.
- NRI's `depthClamp` is D3D's DepthClipEnable on D3D11 and D3D12 but Vulkan's depthClampEnable,
  the opposite: `Nri_PipelineDescSetDepthClip` sets it for the API. With depth clipping off, Donut
  on Vulkan neither clips nor clamps (VK_EXT_depth_clip_enable without depth clamp), so depths out
  of range are the driver's: dynamic_primitive_clipping's torus knot (`-object 1`) differs from
  Donut's Vulkan frame there, while the NRI port clamps on both APIs and matches Donut's D3D12 frame.
- NRI's D3D11 and D3D12 backends set IndependentBlendEnable with logic operations, which both
  reject, and its D3D12 backend sets the logic operation only with blending, which D3D12 doesn't
  allow with it (so it was never used): `patches/NRI-logic-op.patch`.
- NRI's upload helper maps an upload buffer it never created when no buffer upload has data (only
  the state transitions): `patches/NRI-upload-buffers-without-data.patch`.
- NRI's D3D11 backend makes every buffer of 4-byte structures a raw buffer (to allow raw views of
  it), so a shader's `RWStructuredBuffer<uint>` can't be bound there: oit_linked_lists_nri skips
  D3D11.
- D3D12 rejects reading a render target or depth texture (NRI creates them not zeroed) before a
  clear, discard or copy initializes it: a port that binds them before rendering into them clears
  them once first (oit_depth_peeling_nri).
- NRI's D3D11 barriers don't unbind shader resources: rendering into a texture the previous pass
  read gets the runtime's "still bound on input" warnings (it unbinds it itself), as in
  terrain_tessellation_nri and color_write_enable_nri.
- instancing_nri on D3D11 differs from Donut's D3D11 frame in about 170 faint stars: the star field
  hashes interpolated coordinates scaled by about 440 (frac), so the last bit of D3D11's attribute
  interpolation decides some stars. Both are deterministic; D3D12 and Vulkan match exactly.
- NRI's Vulkan swap chain needn't hand out its textures in order (D3D12's flip model does): an
  example that reads what "the frame before" rendered into a per-texture target tracks the texture
  it last rendered into instead of taking the one before the current
  (fragment_shading_rate_dynamic_nri's frequency content).
- A test that passes isn't a frame that matches: fragment_shading_rate_dynamic_nri passed with its
  compute shader writing nothing (its parameters were written before the shading rate image's size
  was known), and logic_op_dynamic_state_nri with D3D12 ignoring the logic operation. Compare every
  option against Donut.
- NRIFramework's ImGui pipeline has no depth attachment: draw the UI in a pass of its own, not in one
  with depth (Vulkan validation: "pDepthAttachment ... must match ... VK_FORMAT_UNDEFINED").
- D3D12 checks every texture of a descriptor set when it's bound: don't bind a set holding the
  texture the pass renders into, even if the pass's shaders don't sample it.
- A float parameter of an interop function is declared `float` in nri_interop.d.ts: declared
  `number`, tslang passes a double, whose low 32 bits the C function reads as its float (0.75 arrives
  as 0).
- NRIFramework's ImGui draw (`Nri_CmdDrawImgui`) binds its own descriptor pool: a pass after it
  binds the example's pool again before its sets, or D3D12 rejects the descriptor tables ("different
  from currently set descriptor heap"). Likewise for a set from a pool of its own.

## Excluded

These need something NRI does not provide:

- **generic_programs**: D3D12 generic programs / AddToStateObject.
- **shader_specializations**: NRI has no specialization constants.
- **predication_queries**, **conditional_rendering**: NRI has no predication.
- **reserved_resources**, **sparse_image**: NRI has no sparse/tiled resources.
- **work_graphs**, **host_image_copy**, **shader_object**, **graphics_pipeline_library**,
  **descriptor_buffer_basic**, **memory_budget**: NRI does not expose these API features.
- **nvrhi_direct**, **headless**: these examples are about NVRHI itself.
- **memory_management**: reserved textures whose mip levels are backed by heaps of their own,
  made resident and evicted by priority under the DXGI budget (D3D12's MakeResident / Evict, through
  `examples/memory_management/paged_images.cpp`): NRI has neither sparse resources (as for **reserved_resources**) nor
  residency control.
- **raytracing_library_subobjects**: it's about the state object's subobjects (root signatures, their
  associations, hit groups, shader and pipeline configs) defined in the DXIL library itself, and its
  local root signature; NRI builds the state object from its own description and has no local root
  arguments (its shader table records are identifiers alone, as on Vulkan).
- **sakura_forest_ser**: like raytracing_library_subobjects, its state object comes from the DXIL
  library's subobjects, with a local root signature and a hit record (its local arguments) per
  instance. (Its shader model 6.9 hit objects alone would run: nri_interop's D3D12 devices use the
  Agility SDK runtime.)
- **rtxcr_***, **rtxpt**, **feature_demo**, **opacity_micromaps**, **fast_block_compress**,
  **video_texture**, **denoised_rtao**: they are built on C++ SDK integrations through
  Donut/NVRHI.
