cmake_minimum_required(VERSION 3.21)

# Ninja is a single-config generator, so CMAKE_BUILD_TYPE must be set at configure time
# (there's no per-build --config switch like with multi-config generators).
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE "Debug" CACHE STRING "Build type" FORCE)
    set_property(CACHE CMAKE_BUILD_TYPE PROPERTY STRINGS "Debug" "Release" "RelWithDebInfo" "MinSizeRel")
endif()

# Make CMake find ts-language modules
list(APPEND CMAKE_MODULE_PATH "${CMAKE_CURRENT_SOURCE_DIR}/cmake")

# CXX is enabled for its linker only: TSLANG objects are linked by the C++ toolchain, so no
# .cpp source is needed in the target.
project(native_ts_graphics CXX TSLANG)

# The Windows build is x64 only (tslang's default library, the Agility SDK, the NVRHI bindings'
# ABI). A 32-bit developer prompt picks the x86 cl, which fails later and less clearly
# (ShaderMake's /W4 /WX on 32-bit conversions, among others).
if (WIN32 AND NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
    message(FATAL_ERROR "The C++ compiler targets 32-bit x86 (${CMAKE_CXX_COMPILER}): configure from an x64 "
        "developer prompt (vcvars64.bat, \"x64 Native Tools Command Prompt\") and delete this build folder's "
        "CMakeCache.txt first")
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS ON)

# Include folders
include_directories(${CMAKE_TSLANG_DIR}/defaultlib)

# The compiled default lib is split into per-target subfolders, then per build (debug/release),
# then per memory model (gc/rc/none); tslang names the one matching this build (below), so that
# the CRT, the allocator and the default-lib binaries all agree. A library built for one model
# cannot be linked into a program built for another. tslang tells the debug build by --di, as it
# does when it links itself.
if (CMAKE_BUILD_TYPE STREQUAL "Release")
	set(TSLANG_DEFAULTLIB_BUILD_FLAG "")
else()
	set(TSLANG_DEFAULTLIB_BUILD_FLAG "--di")
endif()

set(TSLANG_MEMORY_MODEL "gc" CACHE STRING "Memory model of compiled code: gc, rc, own or none")
set(TSLANG_OWN_MEMORY_MODEL_FALLBACK "error" CACHE STRING "where inference cannot prove a move or a borrow, report an error (error) or keep rc's count for that object, with a warning (count)")
set_property(CACHE TSLANG_MEMORY_MODEL PROPERTY STRINGS gc rc own none)

# Android (the NDK's toolchain file, see the android-* presets): the TypeScript is compiled for the
# toolchain's ABI and API level, the same triple the C++ is compiled for, and that triple also picks
# the default lib below. Objects for Android are position independent without -relocation-model.
if (ANDROID)
	if (CMAKE_ANDROID_ARCH_ABI STREQUAL "arm64-v8a")
		set(TSLANG_ANDROID_ARCH "aarch64")
		set(TSLANG_ANDROID_ENV "android")
	elseif (CMAKE_ANDROID_ARCH_ABI STREQUAL "armeabi-v7a")
		set(TSLANG_ANDROID_ARCH "armv7a")
		set(TSLANG_ANDROID_ENV "androideabi")
	elseif (CMAKE_ANDROID_ARCH_ABI STREQUAL "x86_64")
		set(TSLANG_ANDROID_ARCH "x86_64")
		set(TSLANG_ANDROID_ENV "android")
	else()
		message(FATAL_ERROR "No tslang runtime for the Android ABI '${CMAKE_ANDROID_ARCH_ABI}': use arm64-v8a, armeabi-v7a or x86_64")
	endif()
	set(TSLANG_TARGET_TRIPLE_FLAG "-mtriple=${TSLANG_ANDROID_ARCH}-linux-${TSLANG_ANDROID_ENV}${CMAKE_SYSTEM_VERSION}")
	if (CMAKE_ANDROID_ARCH_ABI STREQUAL "armeabi-v7a")
		# Vulkan's non-dispatchable handles are 64-bit integers on 32-bit targets, not pointers: Vulkan-Hpp
		# then converts its wrappers to and from the C handles implicitly, which NVRHI and Donut rely on
		# (the rest of NVRHI's 32-bit changes are patches/nvrhi-vulkan-32bit-handles.patch).
		add_compile_definitions(VULKAN_HPP_TYPESAFE_CONVERSION=1)
	endif()
else()
	set(TSLANG_TARGET_TRIPLE_FLAG "")
endif()

execute_process(COMMAND "${CMAKE_TSLANG_COMPILER}" --print-default-lib-dir=lib ${TSLANG_DEFAULTLIB_BUILD_FLAG} -mm=${TSLANG_MEMORY_MODEL} --own-fallback=${TSLANG_OWN_MEMORY_MODEL_FALLBACK} ${TSLANG_TARGET_TRIPLE_FLAG}
	OUTPUT_VARIABLE TSLANG_DEFAULTLIB_SUBDIR
	OUTPUT_STRIP_TRAILING_WHITESPACE
	COMMAND_ERROR_IS_FATAL ANY)

# Lib folders
if (ANDROID)
	# The collector and the async runtime built for Android sit in a folder per ABI, not next to
	# tslang where the host's are.
	set(TSLANG_ANDROID_LIB_DIR "${CMAKE_TSLANG_DIR}/android/${CMAKE_ANDROID_ARCH_ABI}/lib" CACHE PATH
		"libgc.a and libTypeScriptAsyncRuntime.a built for the Android ABI")
	link_directories(${CMAKE_TSLANG_DIR}/${TSLANG_DEFAULTLIB_SUBDIR} ${TSLANG_ANDROID_LIB_DIR})
else()
	link_directories(${CMAKE_TSLANG_DIR} ${CMAKE_TSLANG_DIR}/${TSLANG_DEFAULTLIB_SUBDIR})
endif()

# set options
if (CMAKE_BUILD_TYPE STREQUAL "Release")
	set(CMAKE_TSLANG_FLAGS "--opt --opt_level=3") # global
else()
	set(CMAKE_TSLANG_FLAGS "--di --opt_level=0") # global
endif()

# The same variable that picked the link directory has to reach the compiler as well, or the
# program is compiled for one model and linked against another model's default lib.
set(CMAKE_TSLANG_FLAGS "${CMAKE_TSLANG_FLAGS} -mm=${TSLANG_MEMORY_MODEL} --own-fallback=${TSLANG_OWN_MEMORY_MODEL_FALLBACK} ${TSLANG_TARGET_TRIPLE_FLAG}") # global

set(CMAKE_POSITION_INDEPENDENT_CODE ON)

# Donut
# TypeScriptDefaultLib and TypeScriptAsyncRuntime are built against the release static CRT
# (/MT) even in their debug folder; everything linked with them, Donut included, has to use
# the same CRT, or the linker reports RuntimeLibrary/_ITERATOR_DEBUG_LEVEL mismatches.
if (MSVC)
	set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded")
	# Donut adds -D_DEBUG to Debug flags, which would make the headers reference the debug CRT
	# (_malloc_dbg, libcpmtd) that /MT doesn't provide; patches/Donut-no-D_DEBUG-on-MSVC.patch
	# leaves it out on MSVC (a /U_DEBUG here instead made cl warn D9025).
endif()

# Keyed off CMAKE_BINARY_DIR (not CMAKE_SOURCE_DIR) so each config's own build folder
# (build/ for Debug, build-release/ for Release) gets its own output instead of sharing one.
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY_DEBUG "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}")
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY_MINSIZEREL "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}")
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY_RELEASE "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}")
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY_RELWITHDEBINFO "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}")
# Linux: the shared libraries next to the executables (libnri_interop.so...) are found through
# $ORIGIN, not the build folder's absolute path, so a copied bin/ (a release archive) runs too.
set(CMAKE_BUILD_RPATH_USE_ORIGIN ON)
set(DONUT_SHADERS_OUTPUT_DIR "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/framework")

# Local patches to the external/Donut submodule, applied before add_subdirectory() picks up its
# sources (same scheme as PyDonut). Idempotent and non-fatal: a patch already applied is detected
# and skipped, and one that doesn't apply only warns, so a hand-edited submodule doesn't break
# every configure.
set(DONUT_PATCHES
    # GLFW's joystick enumeration can stall startup for tens of seconds on Windows; none of the
    # examples read joysticks.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/DeviceManager-skip-joystick-init-by-default.patch"
    # Building with the Android NDK: Bionic has glob but no glob64, libc++ needs <sstream> spelled
    # out, and neither stdc++fs nor a separate pthread library exists there.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-build-for-Android.patch"
    # Android's window: Donut picks no X11 there, takes the surface's swap chain formats, alpha and
    # present modes, and stops before a frame once its window is closing.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-Android-window.patch"
    # Vulkan's compute queue (AppOptions.ComputeQueue, async_compute): Donut wants a family with
    # compute and no graphics, which most mobile GPUs don't have; take the graphics family's second
    # queue then.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-compute-queue-fallback.patch"
    # MSVC defines _DEBUG itself with /MTd; Donut's -D_DEBUG would pull in the debug CRT under /MT.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-no-D_DEBUG-on-MSVC.patch"
    # DeviceCreationParameters::swapChainColorSpace and Set/IsSwapChainColorSpaceSupported: swap
    # chains in sRGB, HDR10 (ST.2084, Rec.2020) or scRGB, through SetColorSpace1 on D3D11 and D3D12
    # and the surface's color space on Vulkan; changes go through the resize path (simple_hdr).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-swap-chain-color-space.patch"
    # PlanarShadowMap::Clear cleared its depth texture with clearTextureFloat, which NVRHI refuses
    # for depth textures; and SetupWholeSceneDirectionalLightView gave the projection the scene's
    # depth range along the light negated, right only for scenes centered on the light's node (D3D
    # clamps the rest to the near or far plane, Vulkan clips it away). environment_map uses both.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-planar-shadow-map-clear.patch"
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-planar-shadow-map-whole-scene-depth-range.patch"
    # DeviceCreationParameters::messageCallback, NVRHI's IMessageCallback, on Vulkan and D3D11 too
    # (D3D12 has it): the application's, as a tslang class implementing it (nvrhi_direct).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-message-callback-all-apis.patch"
    # Donut's chunk file structs hold pointers, and static_assert their 64-bit sizes; those asserts
    # only hold on 64-bit targets (armeabi-v7a would otherwise stop at them).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-chunk-layout-64bit-only.patch"
    # Scene::CreateMeshBuffers passes a size_t as the uint64_t& AppendBufferRange takes: 32-bit targets
    # have the two apart.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-skinned-buffer-size-uint64.patch"
    # RenderView set up the material only when it changed, and passes without the input assembler put
    # the buffers' binding set into the state there: a draw with other buffers but the same material
    # read the previous draw's vertices. Skinned meshes have buffers each, so a character whose skinned
    # meshes share a material (a Mixamo one: body, shirt, pants) drew garbage (rtxcr_raster).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-geometry-pass-rebind-input-buffers.patch"
    # A skinned mesh's bounds were its prototype's, in the model's space, though the skinning writes
    # the vertices in the mesh node's: a node under a transform (a Mixamo armature's 0.01 scale and
    # rotation) culled the character away and fitted the shadow maps to the wrong box.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-skinned-mesh-bounds.patch"
    # DLSS::Init creates its feature on a command list of its own while the frame's is open: as a second
    # immediate one, which NVRHI's validation (-debug) refuses (feature_demo's tests with DONUT_WITH_DLSS).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-dlss-non-immediate-command-list.patch"
    # DLSS::InitParameters::useAutoExposure was never turned into NGX's AutoExposure flag: rtxpt's DLSS, which
    # has no exposure texture, measures the exposure itself as the sample's (Streamline's) does.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-dlss-auto-exposure.patch"
    # Scene keeps the scene file's "models" (their import roots) protected: core/rtxpt_game.ts places them as props
    # (Donut_GetSceneModelCount, Donut_GetSceneModelRoot) in any example's scene, as RTXPT's ExtendedScene exposes them.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-scene-models-accessor.patch"
    # The forward and depth passes kept a buffer group's input binding set (without the input assembler)
    # for good: rtxcr_raster's animated hair, which the morph target pass writes into one of two vertex
    # buffers a frame, drew from the first one in every frame (in a state nothing tracked: device lost).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-input-binding-set-vertex-buffer-change.patch"
    # SetDirectoryWithExecutable: GetDirectoryWithExecutable is where code looks for files next to the
    # executable, which under tslang's JIT is tslang.exe's folder, not bin/; rtxpt's run-time shader
    # compiler (RTXPT_DIR's) finds ShaderDynamic/ there, so examples/rtxpt/rtxpt.cpp points it at bin/.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-executable-directory-override.patch"
    # DeviceCreationParameters::d3d12CreateDevice and createDxgiFactory2: D3D12's device and DXGI factory made by
    # the application's functions when set, as examples/streamline_demo/streamline.cpp has Streamline's interposer make them (it is
    # loaded at run time from bin/streamline/, so its exports can't be linked in place of d3d12.lib and dxgi.lib);
    # and swapChainRecreationRequested / swapChainRecreation: D3D12's swap chain made again at a frame's start when
    # asked, as DLSS-G needs when it's turned on or off (loaded only while it's on).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-streamline-device-hooks.patch"
    # DeviceCreationParameters::startHidden: the window never shown nor focused, its swap chain still presented
    # to (-hiddenWindow <frames>, Donut_ParseTestArgs: the windowed path run without a visible window).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-hidden-window.patch"
    # DeviceCreationParameters::recreateWindowSurfaceAfterDevice (Vulkan): the window's surface made again once the
    # device exists, as Streamline's interposer passes surface creation to its plugins (DLSS-G learns the window
    # a swap chain presents to there) only once it has a device (examples/streamline_demo/streamline.cpp).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-vulkan-surface-after-device.patch"
    # Android: the activity's window replaced by another (after the background, or the activity made
    # again for a configuration or theme change, which core/android_app_glue.c lives through): the
    # Vulkan surface and the swap chain made again for it (DeviceManager::RecreateWindowSurface).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/Donut-android-activity-relaunch.patch"
)

# The same for Donut's GLFW submodule (external/Donut/thirdparty/glfw), which is a repository of
# its own: an Android platform, a NativeActivity's window through android_native_app_glue.
set(DONUT_GLFW_PATCHES
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/glfw-android-platform.patch"
    # The activity's window gone (background, or the activity made again) no longer closes the
    # window: the event pump waits for the next one; only a finishing activity does (APP_CMD_DESTROY).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/glfw-android-activity-relaunch.patch"
)

# And for NVRHI's (external/Donut/nvrhi).
set(DONUT_NVRHI_PATCHES
    # D3D11 rebinds the binding sets when a pipeline has other shader stages than the previous one,
    # so the same sets reach a geometry shader drawn after a draw without one (gshader_to_mshader).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-d3d11-rebind-on-shader-stage-change.patch"
    # Vulkan binds a tiled texture's edge tiles up to the level's edge, not a whole tile past it,
    # for levels that aren't a whole number of tiles (sparse_image).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-sparse-edge-tiles.patch"
    # Vulkan copies between staging textures and textures from the right place when the region
    # doesn't start at column 0: its offset counted the columns in blocks, not bytes (sparse_image).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-staging-copy-offset.patch"
    # RasterState::conservativeRasterExtraOverestimation, Vulkan's extraPrimitiveOverestimationSize
    # (conservative_rasterization).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-conservative-extra-overestimation.patch"
    # BlendState::logicOpEnable and logicOp: logic operations instead of blending, on D3D11 (11.1's
    # blend state), D3D12 and Vulkan (logic_op_dynamic_state).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-logic-op.patch"
    # FramebufferDesc::colorResolveAttachments, depthResolveAttachment and depthResolveMode: Vulkan
    # render passes resolve multisampled attachments as they end, through dynamic rendering's
    # resolve attachments (msaa).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-render-pass-resolve.patch"
    # BlendState::advancedBlendOp and its premultiplication and overlap: Vulkan's advanced blend
    # operations (VK_EXT_blend_operation_advanced) instead of the blend factors (dynamic_blending).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-advanced-blend.patch"
    # SamplerDesc::minLod and maxLod: the levels of detail sampled clamped, e.g. to level 0 only, on
    # D3D11, D3D12 and Vulkan (texture_mipmap_generation).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-sampler-lod-range.patch"
    # SamplerDesc::comparisonFunc: comparison samplers comparing other than "less", on D3D11, D3D12
    # and Vulkan (raytracing_mini_engine: MiniEngine's reversed-depth shadow maps).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-sampler-comparison-func.patch"
    # rt::AccelStructBuildFlags::AllowDataAccess: Vulkan BLASes whose vertex positions hit shaders
    # read (VK_KHR_ray_tracing_position_fetch; ray_tracing_position_fetch).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-accel-struct-allow-data-access.patch"
    # RasterState::lineRasterizationMode, lineWidth and line stipple: Vulkan's line rasterization
    # modes (VK_EXT_line_rasterization), wide and stippled lines (dynamic_line_rasterization).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-line-rasterization.patch"
    # GraphicsPipelineDesc::primitiveRestartIndexFormat: strips restart at the largest index, on
    # Vulkan and D3D12 (D3D11 always restarts them; extended_dynamic_state2).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-primitive-restart.patch"
    # Opacity micromaps on Vulkan: rt::PipelineDesc::allowOpacityMicromaps makes ray tracing
    # pipelines with VK_PIPELINE_CREATE_RAY_TRACING_OPACITY_MICROMAP_BIT_EXT (D3D12 has its pipeline
    # flag already), and acceleration structure input buffers can be micromap build inputs too
    # (opacity_micromaps).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-opacity-micromaps.patch"
    # D3D12's DXR 1.2 opacity micromaps in BLASes where only some geometries have them: the others
    # stay plain triangles (their linkage dereferenced a null micromap array), and the micromapped
    # ones keep their geometry flags (opacity_micromaps).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-d3d12-omm-linkage.patch"
    # DepthStencilState::depthBoundsTestEnable and GraphicsState::depthBoundsMin, Max: pixels whose
    # depth target value is outside the bounds are discarded, on D3D12 (pipeline state streams with
    # D3D12_DEPTH_STENCIL_DESC1, OMSetDepthBounds) and Vulkan (dynamic depth bounds; depth_bounds_test).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-depth-bounds-test.patch"
    # Vulkan puts depth/stencil textures in a shader resource state into eDepthStencilReadOnlyOptimal,
    # the layout their SRV descriptors declare, also when the state isn't set through a binding set:
    # Donut's CommonRenderPasses gives its black depth textures a permanent ShaderResource state, so
    # DeferredLightingPass's default shadow map was sampled in the wrong layout (deferred_shading).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-depth-srv-layout.patch"
    # Vulkan handles on 32-bit targets (armeabi-v7a), where non-dispatchable ones are 64-bit integers, not
    # pointers: names, null defaults and the debug string in the backend take them through rawHandle().
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-32bit-handles.patch"
    # vulkan::DeviceDesc's queues are null unless given: Donut gives the compute and transfer queues
    # only when asked for them, and NVRHI took the uninitialized handles for queues it had, saying
    # it had a compute queue (queryFeatureSupport) and crashing in a command list's open() for it
    # (nvrhi_direct).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-null-queues.patch"
    # The validation layer's createSamplerFeedbackForNativeTexture called itself, not the device's,
    # until the stack overflowed (nvrhi_direct, -debug).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-validation-sampler-feedback-native.patch"
    # D3D12 buffers of acceleration structures have their resource flag also when virtual: placed
    # by bindAccelStructMemory without it, a TLAS traced through removed the device (nvrhi_direct).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-d3d12-virtual-accel-struct-flag.patch"
    # Vulkan micromaps are created with no device address: one is for capture replay, which needs
    # micromapCaptureReplay (the validation layer's VUID-vkCreateMicromapEXT-deviceAddress-07431;
    # nvrhi_direct, opacity_micromaps). After nvrhi-vulkan-opacity-micromaps.patch.
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-micromap-no-capture-address.patch"
    # Draws and dispatches that reuse the binding sets already bound get their barriers too: UAV
    # barriers after the previous one, and on D3D12 the states their resources lost to copies and
    # clears since. Only bindings that changed got any, so passes writing and reading one binding
    # set overlapped (compute_nbody_collisions).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-uav-barriers-same-binding-set.patch"
    # Vulkan pipelines take their viewport and scissor counts from each draw state (Vulkan 1.3's
    # eViewportWithCount), not 1: a geometry shader's SV_ViewportArrayIndex must be below the
    # pipeline's count, and lavapipe drops the primitives past it (bokeh's far layer, on Android's
    # emulator).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-vulkan-viewport-count.patch"
    # ResourceType::RayTracingPartitionedAccelStruct: a partitioned TLAS (Vulkan's
    # VK_NV_partitioned_acceleration_structure, D3D12's preview PTLAS) bound by the buffer it was
    # built into - a VK_DESCRIPTOR_TYPE_PARTITIONED_ACCELERATION_STRUCTURE_NV descriptor of its
    # address on Vulkan, an acceleration structure SRV on D3D12 (ptlas; its builds are core/ptlas.cpp's).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-partitioned-accel-struct-binding.patch"
    # TLASes built from an instance buffer can be refitted: the backends keep the build's instance
    # count (they emptied their instance arrays, which a refit's assert compares with), and the
    # validation layer marks them built as buildTopLevelAccelStruct does (else "Cannot perform an
    # update on TLAS ... before the same TLAS was initially built"; partitioned_tlas -tlas).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-tlas-from-buffer-refit.patch"
    # rt::PipelineDesc::allowClusters sets D3D12's preview pipeline flag ALLOW_CLUSTERED_GEOMETRY also
    # without NVRHI_D3D12_WITH_DXRCLUSTER, for cluster BLASes core/clas.cpp builds (clustered_geometry).
    "${CMAKE_CURRENT_SOURCE_DIR}/patches/nvrhi-d3d12-clustered-geometry-pipeline.patch"
)

# Applies the patches to the repository in <folder>, unless they are applied already.
function(apply_patches folder)
    foreach(PATCH_FILE ${ARGN})
        execute_process(
            COMMAND "${GIT_EXECUTABLE}" apply --check "${PATCH_FILE}"
            WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/${folder}"
            RESULT_VARIABLE PATCH_CHECK
            OUTPUT_QUIET ERROR_QUIET)
        if (PATCH_CHECK EQUAL 0)
            message(STATUS "Applying patch to ${folder}: ${PATCH_FILE}")
            execute_process(
                COMMAND "${GIT_EXECUTABLE}" apply "${PATCH_FILE}"
                WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/${folder}"
                RESULT_VARIABLE PATCH_APPLY)
            if (NOT PATCH_APPLY EQUAL 0)
                message(WARNING "Failed to apply patch: ${PATCH_FILE}")
            endif()
        else()
            # Doesn't apply forward: it's already applied if it applies in reverse. With less context
            # (-C1): a later patch touching the lines around a hunk would fail the full-context check.
            execute_process(
                COMMAND "${GIT_EXECUTABLE}" apply --check --reverse -C1 "${PATCH_FILE}"
                WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/${folder}"
                RESULT_VARIABLE PATCH_REVERSE_CHECK
                OUTPUT_QUIET ERROR_QUIET)
            if (PATCH_REVERSE_CHECK EQUAL 0)
                message(STATUS "Patch already applied to ${folder}: ${PATCH_FILE}")
            else()
                message(WARNING "Patch does not apply cleanly to ${folder} (skipped): ${PATCH_FILE}")
            endif()
        endif()
    endforeach()
endfunction()

find_package(Git QUIET)
if (GIT_EXECUTABLE)
    # A clone without --recurse-submodules leaves external/Donut empty, which would otherwise fail
    # later with a much less obvious error. A no-op when already up to date.
    execute_process(
        COMMAND "${GIT_EXECUTABLE}" submodule update --init --recursive
        WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
        RESULT_VARIABLE DONUT_SUBMODULE_UPDATE_RESULT)
    if (NOT DONUT_SUBMODULE_UPDATE_RESULT EQUAL 0)
        message(FATAL_ERROR "'git submodule update --init --recursive' failed: "
                            "cannot configure without external/Donut checked out.")
    endif()

    apply_patches(external/Donut ${DONUT_PATCHES})
    apply_patches(external/Donut/thirdparty/glfw ${DONUT_GLFW_PATCHES})
    apply_patches(external/Donut/nvrhi ${DONUT_NVRHI_PATCHES})
else()
    message(WARNING "git not found: skipping the external/Donut patches")
endif()

# NVIDIA DLSS, for feature_demo's DLSS anti-aliasing mode (needs an RTX GPU at run time):
#   cmake --preset dlss (or release-dlss), or -DDONUT_WITH_DLSS=ON
# Donut then fetches the DLSS SDK from GitHub at configure time; into the build folder here rather
# than into the external/Donut submodule (set DONUT_DLSS_FETCH_DIR to share one checkout).
option(DONUT_WITH_DLSS "Enable the NGX DLSS integration (fetches the DLSS SDK)" OFF)
set(DONUT_DLSS_FETCH_DIR "" CACHE STRING "Directory to fetch DLSS to, empty uses build directory default")
# DLSS SDK 310.9.16 (Donut pins 310.3.0): the NGX headers the DLSS-NR package below is built against.
set(DONUT_DLSS_FETCH_TAG "9981c6350dc58c0ce21f024fd65e31e851c31689" CACHE STRING "Git commit hash or tag for DLSS")
if (MSVC AND DONUT_WITH_DLSS)
    # The SDK's debug library (IMPORTED_IMPLIB_DEBUG of Donut's DLSS target) is built against the
    # debug CRT (/MTd); everything here uses the release static CRT (/MT, see above), so Debug links
    # its release library (the configuration-less IMPORTED_IMPLIB) too. This initializes the
    # imported targets Donut creates; its DLSS target isn't GLOBAL, so it can't be changed after.
    set(CMAKE_MAP_IMPORTED_CONFIG_DEBUG "Release;")
endif()

# Quiet two warnings from zstd (Donut's thirdparty/zstd) that don't affect the build:
# - it enables ASM, which CMake 4.1+ no longer lets MSVC's cl.exe stand in for (CMP0194); its one
#   assembly file is never compiled with MSVC (ZSTD_DISABLE_ASM), so keep the old behavior quietly
#   (NEW would make configure look for a real assembler). CMAKE_POLICY_DEFAULT_CMP0194 is ignored,
#   so set the policy from a file zstd's project() includes before it enables its languages;
# - it declares cmake_minimum_required(3.5), which CMake 4.x deprecates (below 3.10): take its
#   policies as of 3.10 instead (it says it was validated with 3.13's).
# Both only for the Donut subtree. The ASM check runs only when the compiler is first detected,
# so the warning showed on a fresh configure only.
if (ANDROID)
    # GLFW's Android platform (patches/glfw-android-platform.patch) gives Donut its window: the
    # NativeActivity's, through android_native_app_glue (see core/android_main.cpp).

    # ShaderMake runs at build time, so it has to be a program for this machine, not one built
    # with the NDK: take the one a desktop build of this project made. Donut then doesn't build
    # it (it checks for the target), which leaves out ShaderMakeBlob too, so that is built here.
    find_program(DONUT_HOST_SHADERMAKE ShaderMake
        HINTS "${CMAKE_CURRENT_SOURCE_DIR}/build-release/bin" "${CMAKE_CURRENT_SOURCE_DIR}/build/bin"
              # (or the top-level project's, when another one builds this repository as its subdirectory)
              "${CMAKE_SOURCE_DIR}/build-release/bin" "${CMAKE_SOURCE_DIR}/build/bin"
        DOC "ShaderMake built for the host (by a desktop build of this project)"
        NO_CMAKE_FIND_ROOT_PATH)
    if (NOT DONUT_HOST_SHADERMAKE)
        message(FATAL_ERROR "No ShaderMake for the host: build the desktop preset first "
                            "(cmake --preset release && cmake --build --preset release --target ShaderMake), "
                            "or set DONUT_HOST_SHADERMAKE")
    endif()
    add_executable(ShaderMake IMPORTED GLOBAL)
    set_target_properties(ShaderMake PROPERTIES IMPORTED_LOCATION "${DONUT_HOST_SHADERMAKE}")
    set(SHADERMAKE_PATH ShaderMake CACHE INTERNAL "")

    # Vulkan only, so SPIR-V only: DXC from the Vulkan SDK.
    find_program(SHADERMAKE_DXC_VK_PATH dxc
        HINTS "$ENV{VULKAN_SDK}/Bin" "$ENV{VULKAN_SDK}/bin"
        DOC "DXC with SPIR-V output (Vulkan SDK)"
        NO_CMAKE_FIND_ROOT_PATH)

    add_library(ShaderMakeBlob STATIC external/Donut/ShaderMake/ShaderMake/ShaderBlob.cpp)
    target_include_directories(ShaderMakeBlob PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/external/Donut/ShaderMake")
endif()

# The sample repositories and RTX SDKs below are also opt-in submodules under external/ (update = none:
# a recursive clone skips them; `git submodule update --init --checkout <path>` fetches one, see
# docs/external_assets.md). use_external_checkout() points a *_DIR at its submodule when the submodule is checked out
# and the variable doesn't name an existing folder (the presets' E:\ paths on another machine).
# WHEN_EMPTY also takes an empty variable: the asset folders do, the RTX SDKs don't, since each has a
# preset of its own and RTXPT_DIR with RTXDI_DIR is an error. SUBDIR is the folder within the checkout,
# NEEDS a path in that folder without which the checkout is left alone (a nested submodule not fetched).
function(use_external_checkout var submodule)
    cmake_parse_arguments(ARG "WHEN_EMPTY" "SUBDIR;NEEDS" "" ${ARGN})
    set(checkout "${CMAKE_CURRENT_SOURCE_DIR}/external/${submodule}")
    if ((NOT ${var} AND NOT ARG_WHEN_EMPTY) OR (${var} AND EXISTS "${${var}}") OR NOT EXISTS "${checkout}/.git")
        return()
    endif()
    if (ARG_SUBDIR)
        set(checkout "${checkout}/${ARG_SUBDIR}")
    endif()
    if (ARG_NEEDS AND NOT EXISTS "${checkout}/${ARG_NEEDS}")
        message(WARNING "external/${submodule} has no ${ARG_NEEDS}: fetch its submodules (docs/external_assets.md, Opt-in submodules)")
        return()
    endif()
    if (${var})
        message(STATUS "${var}: ${${var}} not found, using external/${submodule}")
    endif()
    set(${var} "${checkout}" PARENT_SCOPE)
endfunction()

# rtxcr_pathtracer (see the end of this file) builds only with RTXCR_DIR: a checkout of NVIDIA's
# RTXCR (github.com/NVIDIA-RTX/RTXCR) with its submodules and assets.
set(RTXCR_DIR "" CACHE PATH "RTXCR checkout (github.com/NVIDIA-RTX/RTXCR) with its submodules and assets")
use_external_checkout(RTXCR_DIR RTXCR)
# rtxpt (see the end of this file) builds only with RTXPT_DIR: a checkout of NVIDIA's RTX Path
# Tracing (github.com/NVIDIA-RTX/RTXPT) with its submodules and assets, configured once by its own
# CMake (which downloads the DXC its run-time shader compiler uses, External/dxc).
set(RTXPT_DIR "" CACHE PATH "RTXPT checkout (github.com/NVIDIA-RTX/RTXPT) with its submodules and assets")
use_external_checkout(RTXPT_DIR RTXPT)
# rtxdi_minimal (see the end of this file) builds only with RTXDI_DIR: a checkout of NVIDIA's RTXDI
# (github.com/NVIDIA-RTX/RTXDI, v3.0.0) with its assets. Not together with RTXPT_DIR: RTXPT carries its own
# (older) copy of the RTXDI library, and both would define the same Rtxdi symbols in the one JIT module.
set(RTXDI_DIR "" CACHE PATH "RTXDI checkout (github.com/NVIDIA-RTX/RTXDI) with its assets")
use_external_checkout(RTXDI_DIR RTXDI)
# rtxmg_demo (see the end of this file) builds only with RTXMG_DIR: a checkout of NVIDIA's RTX Mega
# Geometry (github.com/NVIDIA-RTX/RTXMG) with its submodules (osd_lite, the assets).
set(RTXMG_DIR "" CACHE PATH "RTXMG checkout (github.com/NVIDIA-RTX/RTXMG) with its submodules and assets")
use_external_checkout(RTXMG_DIR RTXMG)

# Opacity micromaps on D3D12 through the Agility SDK's DXR 1.2 (raytracing tier 1.2) rather than
# NVAPI (opacity_micromaps; Vulkan has them through VK_EXT_opacity_micromap).
if (RTXCR_DIR AND WIN32)
    # rtxcr_pathtracer's linear swept spheres on D3D12 come through NVAPI, which NVRHI leaves out
    # while it uses DXR 1.2's opacity micromaps: with RTXCR_DIR the micromaps are NVAPI's too, and
    # NVAPI is the RTXCR checkout's.
    set(NVRHI_D3D12_WITH_DXR12_OPACITY_MICROMAP OFF CACHE BOOL "Use D3D12 native Opacity Micromaps from DXR 1.2" FORCE)
    set(NVRHI_WITH_NVAPI ON CACHE BOOL "Include NVAPI support (requires NVAPI SDK)" FORCE)
    set(NVAPI_INCLUDE_DIR "${RTXCR_DIR}/external/nvapi" CACHE PATH "NVAPI headers" FORCE)
    set(NVAPI_LIBRARY "${RTXCR_DIR}/external/nvapi/amd64/nvapi64.lib" CACHE FILEPATH "NVAPI library" FORCE)
else()
    set(NVRHI_D3D12_WITH_DXR12_OPACITY_MICROMAP ON CACHE BOOL "Use D3D12 native Opacity Micromaps from DXR 1.2" FORCE)
endif()

# NVRHI's D3D12 DXR cluster path builds against exactly the 1.722 preview Agility SDK, and Donut
# sets NVRHI_D3D12_DXRCLUSTER_INCLUDE_DIR from the fetched SDK: fetch it before NVRHI is configured.
# Its runtime loads only with Windows' Developer Mode on.
if (NVRHI_D3D12_WITH_DXRCLUSTER)
    set(D3D12_AGILITY_SDK_URL "https://www.nuget.org/api/v2/package/Microsoft.Direct3D.D3D12/1.722.1-preview")
else()
    set(D3D12_AGILITY_SDK_URL "https://www.nuget.org/api/v2/package/Microsoft.Direct3D.D3D12/1.619.6")
endif()
if (WIN32 AND NVRHI_D3D12_WITH_DXRCLUSTER)
    set(DONUT_D3D_AGILITY_SDK_URL "${D3D12_AGILITY_SDK_URL}")
    set(DONUT_D3D_AGILITY_SDK_FETCH_DIR "" CACHE STRING "" FORCE)
    include("${CMAKE_CURRENT_SOURCE_DIR}/external/Donut/cmake/FetchAgilitySDK.cmake")
endif()

set(CMAKE_PROJECT_zstd_INCLUDE_BEFORE "${CMAKE_CURRENT_SOURCE_DIR}/cmake/zstd_policies.cmake")
set(CMAKE_POLICY_VERSION_MINIMUM 3.10)
# The DXC ShaderMake downloads for every example's shaders: DXC v1.10.2611 (shader model 6.10), newer than
# external/Donut/ShaderMake's default (forced, so that build folders configured before move too).
set(SHADERMAKE_DXC_VERSION "v1.10.2611" CACHE STRING "DXC to download from 'GitHub/DirectXShaderCompiler' releases" FORCE)
set(SHADERMAKE_DXC_DATE "2026_11_26" CACHE STRING "DXC Windows release archive date" FORCE)
set(SHADERMAKE_DXC_LINUX_DATE "2026_11_25" CACHE STRING "DXC Linux release archive date" FORCE)
add_subdirectory(external/Donut)
unset(CMAKE_POLICY_VERSION_MINIMUM)
unset(CMAKE_PROJECT_zstd_INCLUDE_BEFORE)
# Donut's float.cpp calls the F16C intrinsics on x86-64, and Donut adds -mf16c only when
# CMAKE_CXX_COMPILER_ARCHITECTURE_ID says x86_64. CMake before 4.1 leaves that empty for GCC (the Linux
# runners), so GCC refused to inline _mm_cvtps_ph. (Whether the CPU has F16C is still checked at run time.)
if (NOT MSVC AND CMAKE_SYSTEM_PROCESSOR MATCHES "^(x86_64|AMD64|amd64)$")
    target_compile_options(donut_core PRIVATE -mf16c)
endif()

# RTX Mega Geometry's library (RTXMG_DIR/rtxmg: subdivision surfaces, cluster tessellation, cluster LOD,
# HiZ, its scene), built from the checkout against this Donut (the version RTXMG pins), for examples/rtxmg_demo/rtxmg.cpp.
# Under the NVIDIA RTX SDKs License: built in place, nothing copied. Its CMake files read what RTXMG's root
# CMakeLists.txt defines (DONUT_DIR, RTXMG_SHADER*), and link what it fetches (meshoptimizer, mimalloc,
# implot); demo/envmap is added too, as rtxmg links its target.
if (RTXMG_DIR)
    include(FetchContent)
    set(MESHOPT_BUILD_DEMO OFF CACHE BOOL "" FORCE)
    set(MESHOPT_BUILD_GLTFPACK OFF CACHE BOOL "" FORCE)
    set(MESHOPT_INSTALL OFF CACHE BOOL "" FORCE)
    FetchContent_Declare(meshoptimizer GIT_REPOSITORY https://github.com/zeux/meshoptimizer.git GIT_TAG v1.1)
    set(MI_BUILD_SHARED OFF CACHE BOOL "" FORCE)
    set(MI_BUILD_OBJECT OFF CACHE BOOL "" FORCE)
    set(MI_BUILD_TESTS OFF CACHE BOOL "" FORCE)
    set(MI_OVERRIDE OFF CACHE BOOL "" FORCE)
    FetchContent_Declare(mimalloc GIT_REPOSITORY https://github.com/microsoft/mimalloc.git GIT_TAG v2.1.7)
    # NVAPI's HLSL extension headers, which the D3D12 shaders include (RTXMG's pin). Headers only: NVRHI
    # stays without NVAPI.
    FetchContent_Declare(rtxmg_nvapi GIT_REPOSITORY https://github.com/NVIDIA/nvapi.git
        GIT_TAG 87dca625e83fd89a983e19b904e5f3a580da90d2)
    FetchContent_MakeAvailable(meshoptimizer mimalloc rtxmg_nvapi)
    set_property(DIRECTORY "${mimalloc_SOURCE_DIR}" PROPERTY EXCLUDE_FROM_ALL YES)
    include("${RTXMG_DIR}/CMake/FetchImplot.cmake")

    set(DONUT_DIR "${CMAKE_CURRENT_SOURCE_DIR}/external/Donut")
    set(RTXMG_SHADERS_INCLUDE_DIR
        "${RTXMG_DIR}" "${RTXMG_DIR}/extern" "${DONUT_DIR}/include" "${RTXMG_DIR}/rtxmg/include"
        "${DONUT_DIR}/nvrhi/include" "${RTXMG_DIR}/demo" "${rtxmg_nvapi_SOURCE_DIR}")
    set(RTXMG_SHADERMAKE_OPTIONS "--embedPDB --hlsl2021")
    set(RTXMG_SHADERMAKE_OPTIONS_SPIRV "--vulkanMemoryLayout scalar --compilerOptions -Vd")
    set(RTXMG_SHADERS_SHADERMODEL "6_6")
    set(RTXMG_SHADERS_IGNORED_INCLUDES "donut/core/math/math.h" "nvrhi/nvrhi.h" "array" "assert.h" "cstddef"
        "cstdint" "cstdio" "stdio.h" "cmath" "ostream" "rtxmg/utils/buffer.h")

    # RTXMG is C++23; osd_lite builds with /WX, which newer MSVCs stop at (C5333). Both only for the
    # targets of these subdirectories: the directory's options are restored after them.
    set(CMAKE_CXX_STANDARD 23)
    get_directory_property(rtxmg_saved_compile_options COMPILE_OPTIONS)
    if (MSVC)
        add_compile_options(/wd5333 /wd26495)
    endif()
    # No D3D11 shaders (RTXMG has none: FXC rejects its options): a variable shadowing the cache's, for
    # donut_compile_shaders_all_platforms in these subdirectories.
    set(DONUT_WITH_DX11 OFF)
    add_subdirectory("${RTXMG_DIR}/extern/osd_lite" rtxmg/osd_lite EXCLUDE_FROM_ALL)
    add_subdirectory("${RTXMG_DIR}/rtxmg" rtxmg/rtxmg EXCLUDE_FROM_ALL)
    add_subdirectory("${RTXMG_DIR}/demo/envmap" rtxmg/envmap EXCLUDE_FROM_ALL)
    set(CMAKE_CXX_STANDARD 17)
    unset(DONUT_WITH_DX11)
    set_directory_properties(PROPERTIES COMPILE_OPTIONS "${rtxmg_saved_compile_options}")
    # envmap's include directory is relative to PROJECT_SOURCE_DIR, RTXMG's root there.
    target_include_directories(envmap PUBLIC "${RTXMG_DIR}/rtxmg/include")
    # GCC/Clang: osd_lite's object libraries make their warning flags PUBLIC, which would reach the
    # TypeScript sources of rtxmg_demo (tslang rejects -Wno-...): keep them to C and C++.
    foreach(osd_target osd_lite_sdc_obj osd_lite_vtr_obj osd_lite_far_obj osd_lite_bfr_obj osd_lite_tmr_obj)
        if (TARGET ${osd_target})
            get_target_property(osd_options ${osd_target} INTERFACE_COMPILE_OPTIONS)
            if (osd_options)
                set_target_properties(${osd_target} PROPERTIES
                    INTERFACE_COMPILE_OPTIONS "$<$<COMPILE_LANGUAGE:C,CXX>:${osd_options}>")
            endif()
        endif()
    endforeach()
endif()

if (NVRHI_WITH_DX12)
    if (NOT NVRHI_D3D12_WITH_DXRCLUSTER) # else fetched before Donut
        set(DONUT_D3D_AGILITY_SDK_URL "${D3D12_AGILITY_SDK_URL}")
        set(DONUT_D3D_AGILITY_SDK_FETCH_DIR "" CACHE STRING "" FORCE)
        include("${CMAKE_CURRENT_SOURCE_DIR}/external/Donut/cmake/FetchAgilitySDK.cmake")
    endif()

    file(COPY
        "${DONUT_D3D_AGILITY_SDK_PATH}/build/native/bin/x64/D3D12Core.dll"
        "${DONUT_D3D_AGILITY_SDK_PATH}/build/native/bin/x64/D3D12SDKLayers.dll"
        DESTINATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/D3D12/")
    # Linked into the examples that need the Agility SDK runtime rather than the OS's (work
    # graphs, shader model 6.9): exports its version.
    set_source_files_properties(core/d3d12_agility_sdk.cpp PROPERTIES
        COMPILE_DEFINITIONS DONUT_D3D_AGILITY_SDK_VERSION=${DONUT_D3D_AGILITY_SDK_VERSION})
endif()

# The preview Agility SDK of D3D12's partitioned TLASes (devblogs.microsoft.com/directx/clas-ptlas-preview):
# its headers for core/ptlas.cpp alone (the other D3D12 code stays on the pinned SDK's), its runtime in
# bin/D3D12Preview for the executables linking core/d3d12_preview_sdk.cpp (ptlas). Fetched from NuGet
# at configure time into the build folder. The runtime loads only with Windows' Developer Mode on.
option(WITH_D3D12_PREVIEW_SDK "Fetch the preview Agility SDK for ptlas's D3D12 path" ON)
if (WITH_D3D12_PREVIEW_SDK AND WIN32 AND NVRHI_WITH_DX12)
    set(D3D12_PREVIEW_SDK_VERSION_STRING "1.722.1-preview")
    set(D3D12_PREVIEW_SDK_DIR "${CMAKE_BINARY_DIR}/_deps/d3d12_preview_sdk-${D3D12_PREVIEW_SDK_VERSION_STRING}")
    if (NOT EXISTS "${D3D12_PREVIEW_SDK_DIR}/build/native/include/d3d12.h")
        set(package "${CMAKE_BINARY_DIR}/_deps/d3d12_preview_sdk.nupkg")
        file(DOWNLOAD "https://www.nuget.org/api/v2/package/Microsoft.Direct3D.D3D12/${D3D12_PREVIEW_SDK_VERSION_STRING}"
            "${package}" STATUS download_status)
        list(GET download_status 0 download_code)
        if (download_code EQUAL 0)
            file(ARCHIVE_EXTRACT INPUT "${package}" DESTINATION "${D3D12_PREVIEW_SDK_DIR}")
        else()
            message(WARNING "Couldn't download the preview Agility SDK (${download_status}): ptlas without D3D12")
        endif()
        file(REMOVE "${package}")
    endif()
    if (EXISTS "${D3D12_PREVIEW_SDK_DIR}/build/native/include/d3d12.h")
        file(STRINGS "${D3D12_PREVIEW_SDK_DIR}/build/native/include/d3d12.h" preview_version_line
            REGEX "#define[ 	]+D3D12_PREVIEW_SDK_VERSION[ 	]")
        string(REGEX MATCH "VERSION[ 	]+\\( *([0-9]+) *\\)" preview_version_match "${preview_version_line}")
        set(D3D12_PREVIEW_SDK_VERSION "${CMAKE_MATCH_1}")
        file(COPY
            "${D3D12_PREVIEW_SDK_DIR}/build/native/bin/x64/D3D12Core.dll"
            "${D3D12_PREVIEW_SDK_DIR}/build/native/bin/x64/d3d12SDKLayers.dll"
            DESTINATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/D3D12Preview/")
        # Included by core/ptlas.cpp before anything else can include another d3d12.h (its siblings
        # come from its folder).
        file(WRITE "${CMAKE_BINARY_DIR}/d3d12_preview/ptlas_d3d12_preview.h"
            "#pragma once
#include \"${D3D12_PREVIEW_SDK_DIR}/build/native/include/d3d12.h\"
")
        set_source_files_properties(core/ptlas.cpp PROPERTIES
            COMPILE_DEFINITIONS DONUT_PTLAS_WITH_D3D12_PREVIEW=1
            INCLUDE_DIRECTORIES "${CMAKE_BINARY_DIR}/d3d12_preview")
        set_source_files_properties(core/d3d12_preview_sdk.cpp PROPERTIES
            COMPILE_DEFINITIONS DONUT_D3D12_PREVIEW_SDK_VERSION=${D3D12_PREVIEW_SDK_VERSION})
        # The preview's clustered geometry operations (clustered_geometry).
        set_source_files_properties(core/clas.cpp PROPERTIES
            COMPILE_DEFINITIONS DONUT_CLAS_WITH_D3D12_PREVIEW=1
            INCLUDE_DIRECTORIES "${CMAKE_BINARY_DIR}/d3d12_preview")
    endif()

    # The preview DXC, whose shader model 6.10 has the cluster hit intrinsics (ClusterID(),
    # TriangleObjectPositions()) as the preview runtime takes them: for clustered_geometry's ray tracing library
    # and rtxmg_demo's _dxr variant. (DXC 1.10.2611's production shader model 6.10 compiles them too, but the
    # 1.722.1 preview runtime then fails to create the DXR pipeline.) Fetched from NuGet at configure time into the
    # build folder, like the preview SDK.
    set(DXC_PREVIEW_VERSION_STRING "1.10.2605.37-preview")
    set(DXC_PREVIEW_DIR "${CMAKE_BINARY_DIR}/_deps/dxc_preview-${DXC_PREVIEW_VERSION_STRING}")
    if (NOT EXISTS "${DXC_PREVIEW_DIR}/build/native/bin/x64/dxc.exe")
        set(package "${CMAKE_BINARY_DIR}/_deps/dxc_preview.nupkg")
        file(DOWNLOAD "https://www.nuget.org/api/v2/package/Microsoft.Direct3D.DXC/${DXC_PREVIEW_VERSION_STRING}"
            "${package}" STATUS download_status)
        list(GET download_status 0 download_code)
        if (download_code EQUAL 0)
            file(ARCHIVE_EXTRACT INPUT "${package}" DESTINATION "${DXC_PREVIEW_DIR}")
        else()
            message(WARNING "Couldn't download the preview DXC (${download_status}): no clustered_geometry")
        endif()
        file(REMOVE "${package}")
    endif()
    if (EXISTS "${DXC_PREVIEW_DIR}/build/native/bin/x64/dxc.exe")
        set(DXC_PREVIEW_PATH "${DXC_PREVIEW_DIR}/build/native/bin/x64/dxc.exe")
    endif()
endif()

# DLSS 5, NVIDIA's DLSS 3D-Guided Neural Rendering (DLSS-NR), for feature_demo (Vulkan or D3D12, RTX GPU,
# driver 616.92+). Its SDK isn't in the public DLSS one: RTX Remix's build fetches it as a packman
# package (dxvk-remix/packman-external.xml), from the public remote downloaded here, at configure
# time, into the build folder (DONUT_DLSS_NR_FETCH_DIR to share one). It's under the NVIDIA RTX SDKs
# license (LICENSE.txt in it): its headers and nvngx_dlssnr.dll must not be committed here.
option(DONUT_WITH_DLSS_NR "With DONUT_WITH_DLSS, also fetch the DLSS-NR (DLSS 5) SDK (~370 MB)" ON)
set(DONUT_DLSS_NR_FETCH_DIR "" CACHE STRING "Directory to fetch DLSS-NR to, empty uses build directory default")
if (DONUT_WITH_DLSS AND DONUT_WITH_DLSS_NR AND WIN32 AND DONUT_WITH_VULKAN)
    if (DONUT_DLSS_NR_FETCH_DIR)
        set(DLSS_NR_SOURCE_DIR_OPTION SOURCE_DIR "${DONUT_DLSS_NR_FETCH_DIR}")
    endif()
    message(STATUS "Fetching the DLSS-NR SDK (rtx-remix-ngx_sdk_dlnr 2, ~370 MB the first time)")
    include(FetchContent)
    FetchContent_Declare(dlss_nr
        URL "https://d1oqksizpb0e3d.cloudfront.net/rtx-remix-ngx_sdk_dlnr@2.7z"
        URL_HASH SHA256=4bb8651b3ac2180f23df1f39422c489810a13d445a94dc836c876c18c93ecefe
        DOWNLOAD_EXTRACT_TIMESTAMP TRUE
        ${DLSS_NR_SOURCE_DIR_OPTION})
    FetchContent_MakeAvailable(dlss_nr)
    # The DLSS SDK's headers, which the DLSS-NR ones include (Donut's DLSS target isn't GLOBAL).
    FetchContent_GetProperties(DLSS SOURCE_DIR DLSS_SDK_SOURCE_DIR)
    set(DLSS_NR_INCLUDE_DIRS "${DLSS_SDK_SOURCE_DIR}/include" "${dlss_nr_SOURCE_DIR}/include")
    set(DLSS_NR_SHARED_LIBRARY_PATH "${dlss_nr_SOURCE_DIR}/lib/Windows_x86_64/rel/nvngx_dlssnr.dll")
endif()

# DLSS Ray Reconstruction (DLSS-RR, nvngx_dlssd.dll), for rtxpt's real-time mode: core/donut_interop.cpp drives
# the NGX feature itself (Donut's DLSS has no specular motion vectors or view matrices), over the DLSS SDK's
# headers (Donut's DLSS target isn't GLOBAL, so not through it).
if (DONUT_WITH_DLSS AND WIN32)
    include(FetchContent)
    FetchContent_GetProperties(DLSS SOURCE_DIR DLSS_SDK_SOURCE_DIR)
    if (DLSS_SDK_SOURCE_DIR)
        set(DLSS_RR_INCLUDE_DIRS "${DLSS_SDK_SOURCE_DIR}/include")
    endif()
endif()

# NVIDIA Streamline 2.12.0 (github.com/NVIDIA-RTX/Streamline), for the streamline_demo example: its
# interposer and plugins (DLSS, DLSS-RR, DeepDVC, Reflex/PCL, DLSS-G) are loaded at run time from
# bin/streamline/ by examples/streamline_demo/streamline.cpp. The release zip (~232 MB, headers + signed bin/x64) is fetched
# at configure time into the build folder (STREAMLINE_FETCH_DIR to share one). The SDK is MIT-licensed, but
# the plugin and NGX DLLs in it are under NVIDIA's own licenses (license files next to them in bin/x64):
# none of it may be committed here. Latewarp isn't in the 2.12.0 release (no sl.latewarp.dll or
# sl_latewarp.h), so it isn't used.
option(WITH_STREAMLINE "Fetch the NVIDIA Streamline SDK (~232 MB) for the streamline_demo example" OFF)
set(STREAMLINE_FETCH_DIR "" CACHE STRING "Directory to fetch Streamline to, empty uses build directory default")
if (WITH_STREAMLINE AND WIN32)
    if (STREAMLINE_FETCH_DIR)
        set(STREAMLINE_SOURCE_DIR_OPTION SOURCE_DIR "${STREAMLINE_FETCH_DIR}")
    endif()
    message(STATUS "Fetching Streamline SDK 2.12.0 (~232 MB the first time)")
    include(FetchContent)
    FetchContent_Declare(streamline
        URL "https://github.com/NVIDIA-RTX/Streamline/releases/download/v2.12.0/streamline-sdk-v2.12.0.zip"
        URL_HASH SHA256=f5c0a3d870707dddc3570fb4bcd3655cf48a8a68c3a9d342910cfa21b77dcf48
        DOWNLOAD_EXTRACT_TIMESTAMP TRUE
        ${STREAMLINE_SOURCE_DIR_OPTION})
    FetchContent_MakeAvailable(streamline)
    set(STREAMLINE_INCLUDE_DIR "${streamline_SOURCE_DIR}/include")
    set(STREAMLINE_BIN_DIR "${streamline_SOURCE_DIR}/bin/x64")
    message(STATUS "Streamline Latewarp: not in the 2.12.0 release, not used")

    # The runtime DLLs next to the examples' binaries, in bin/streamline/ (the interposer loads the plugins
    # from the folder it is in), with the license files that go with them (bin/x64's *.license.txt). NIS and
    # the rest of the plugins aren't used.
    set(STREAMLINE_RUNTIME_FILES
        sl.interposer.dll sl.common.dll sl.pcl.dll sl.reflex.dll sl.dlss.dll sl.dlss_d.dll sl.deepdvc.dll
        sl.dlss_g.dll NvLowLatencyVk.dll)
    file(GLOB STREAMLINE_NGX_FILES "${STREAMLINE_BIN_DIR}/nvngx_*.dll")
    file(GLOB STREAMLINE_LICENSE_FILES "${STREAMLINE_BIN_DIR}/*.txt")
    set(STREAMLINE_COPY_COMMANDS)
    foreach(f IN LISTS STREAMLINE_RUNTIME_FILES)
        list(APPEND STREAMLINE_COPY_COMMANDS COMMAND ${CMAKE_COMMAND} -E copy_if_different
            "${STREAMLINE_BIN_DIR}/${f}" "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/streamline/${f}")
    endforeach()
    foreach(f IN LISTS STREAMLINE_NGX_FILES STREAMLINE_LICENSE_FILES)
        list(APPEND STREAMLINE_COPY_COMMANDS COMMAND ${CMAKE_COMMAND} -E copy_if_different
            "${f}" "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/streamline")
    endforeach()
    add_custom_target(copy_streamline_binaries
        COMMAND ${CMAKE_COMMAND} -E make_directory "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/streamline"
        ${STREAMLINE_COPY_COMMANDS}
        COMMENT "Copying the Streamline runtime DLLs and their licenses")
endif()
# streamline_demo (see the end of this file) builds only with STREAMLINE_SAMPLE_DIR too: a checkout of
# NVIDIA's Streamline Sample (github.com/NVIDIA-RTX/Streamline_Sample), whose ray tracing shader library
# and UI composite shader compile in place (shaders/streamline_demo.cfg names them); nothing of it is
# copied here. Its media folder has the scene the sample renders (sponza-plus.scene.json with its metal
# sphere), which the parity tests load from there.
set(STREAMLINE_SAMPLE_DIR "" CACHE PATH "Streamline Sample checkout (github.com/NVIDIA-RTX/Streamline_Sample) for streamline_demo")
use_external_checkout(STREAMLINE_SAMPLE_DIR Streamline_Sample WHEN_EMPTY)

# NVIDIA's Opacity Micro-Map SDK (github.com/NVIDIAGameWorks/Opacity-MicroMap-SDK): its GPU baker and
# the baker's NVRHI layer (omm-lib, omm-gpu-nvrhi), for opacity_micromaps -bake, which bakes the
# micromaps at run time (examples/opacity_micromaps/omm_bake.cpp). Fetched at configure time into the build folder, with
# only the submodules omm-lib builds from (ShaderMake is Donut's). It's under the NVIDIA RTX SDKs
# license (LICENSE.txt in it): nothing of it may be committed here. Its layer links nvrhi_d3d12, so
# Windows only.
option(WITH_OMM_SDK "Fetch the Opacity Micro-Map SDK for opacity_micromaps -bake" ON)
if (WITH_OMM_SDK AND WIN32 AND NVRHI_WITH_DX12)
    set(OMM_ENABLE_TESTS OFF CACHE BOOL "" FORCE)
    set(OMM_BUILD_VIEWER OFF CACHE BOOL "" FORCE)
    set(OMM_ENABLE_BENCHMARK OFF CACHE BOOL "" FORCE)
    set(OMM_INTEGRATION_LAYER_NVRHI ON CACHE BOOL "" FORCE)
    set(OMM_BUILD_OMM_GPU_NVRHI ON CACHE BOOL "" FORCE)
    # Static, as NRD: under tslang's JIT a DLL beside donut_interop_shared.dll would not be found.
    set(OMM_STATIC_LIBRARY ON CACHE BOOL "" FORCE)
    # Only the CPU baker uses OpenMP.
    set(OMM_ENABLE_OPENMP OFF CACHE BOOL "" FORCE)
    set(OMM_LIB_INSTALL OFF CACHE BOOL "" FORCE)
    set(OMM_PROJECT_FOLDER "Opacity Micro-Map SDK")
    message(STATUS "Fetching the Opacity Micro-Map SDK (v1.9.2)")
    include(FetchContent)
    FetchContent_Declare(omm_sdk
        GIT_REPOSITORY "https://github.com/NVIDIAGameWorks/Opacity-MicroMap-SDK.git"
        GIT_TAG v1.9.2
        GIT_SHALLOW TRUE
        GIT_SUBMODULES "external/glm;external/lz4;external/stb;external/xxHash")
    FetchContent_MakeAvailable(omm_sdk)
    set(OMM_SDK_LIBRARIES omm-lib omm-gpu-nvrhi)
endif()

# Intel Open Image Denoise (github.com/RenderKit/oidn, Apache 2.0), for rtxpt -oidn (examples/rtxpt/oidn.cpp, which loads
# it at run time): its release's headers and DLLs, which are copied to bin/oidn/ with their licenses. Fetched at
# configure time into the build folder (OIDN_FETCH_DIR to share one).
option(WITH_OIDN "With RTXPT_DIR, fetch Intel Open Image Denoise for rtxpt -oidn (~53 MB)" ON)
set(OIDN_FETCH_DIR "" CACHE STRING "Directory to fetch Open Image Denoise to, empty uses build directory default")
set(OIDN_FOUND FALSE)
if (WITH_OIDN AND WIN32 AND RTXPT_DIR)
    if (OIDN_FETCH_DIR)
        set(OIDN_SOURCE_DIR_OPTION SOURCE_DIR "${OIDN_FETCH_DIR}")
    endif()
    message(STATUS "Fetching Open Image Denoise (v2.5.1, ~53 MB the first time)")
    include(FetchContent)
    FetchContent_Declare(oidn
        URL "https://github.com/RenderKit/oidn/releases/download/v2.5.1/oidn-2.5.1.x64.windows.zip"
        URL_HASH SHA256=f11f91bc072a5e3a564515724cb72ab8fcfbc445c84a84c197ff9b16cc01396f
        DOWNLOAD_EXTRACT_TIMESTAMP TRUE
        ${OIDN_SOURCE_DIR_OPTION})
    FetchContent_MakeAvailable(oidn)
    if (EXISTS "${oidn_SOURCE_DIR}/bin/OpenImageDenoise.dll")
        file(GLOB OIDN_FILES "${oidn_SOURCE_DIR}/bin/*.dll" "${oidn_SOURCE_DIR}/doc/*.txt")
        file(COPY ${OIDN_FILES} DESTINATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/oidn")
        set_source_files_properties(examples/rtxpt/oidn.cpp PROPERTIES
            COMPILE_DEFINITIONS DONUT_WITH_OIDN=1
            INCLUDE_DIRECTORIES "${oidn_SOURCE_DIR}/include")
        set(OIDN_FOUND TRUE)
    else()
        message(WARNING "Open Image Denoise isn't at ${oidn_SOURCE_DIR}: rtxpt -oidn left out")
    endif()
endif()

# AMD's FSR SDK (github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK, formerly the FidelityFX SDK): the upscaler of
# golden_line -rtx's portable path (core/fsr.cpp, which loads it at run time). Its ffx-api headers, and its prebuilt,
# signed loader and upscaler DLLs, which are copied beside the executables (never committed). Fetched at configure
# time into the build folder (FSR_SDK_FETCH_DIR to share one, ~250 MB). Off by default, on in the release-rtx presets:
# the DLLs stay out of other builds and so out of the public release packages.
option(WITH_FSR_SDK "Fetch AMD's FSR SDK for golden_line -rtx's portable path" OFF)
set(FSR_SDK_FETCH_DIR "" CACHE STRING "Directory to fetch the FSR SDK to, empty uses build directory default")
set(FSR_SDK_FOUND FALSE)
if (WITH_FSR_SDK AND WIN32)
    if (FSR_SDK_FETCH_DIR)
        set(FSR_SDK_SOURCE_DIR_OPTION SOURCE_DIR "${FSR_SDK_FETCH_DIR}")
    endif()
    message(STATUS "Fetching the FSR SDK (v2.4.0, ~200 MiB the first time)")
    include(FetchContent)
    FetchContent_Declare(fsr_sdk
        URL "https://github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK/archive/refs/tags/v2.4.0.zip"
        URL_HASH SHA256=27120e3bbe0d0b30213825ad40f19077563f04f04572e252109a392d5fb522cb
        DOWNLOAD_EXTRACT_TIMESTAMP TRUE
        ${FSR_SDK_SOURCE_DIR_OPTION})
    FetchContent_MakeAvailable(fsr_sdk)
    # The signed DLLs sit in Kits/FidelityFX/signedbin. docs/license.md lets the binaries be redistributed (no reverse
    # engineering; the notice kept with them), so it is copied beside them too.
    set(FSR_SDK_BIN_DIR "${fsr_sdk_SOURCE_DIR}/Kits/FidelityFX/signedbin")
    set(FSR_SDK_INCLUDE_DIRS "${fsr_sdk_SOURCE_DIR}/Kits/FidelityFX/api/include" "${fsr_sdk_SOURCE_DIR}/Kits/FidelityFX/upscalers/include")
    set(FSR_SDK_DLLS amd_fidelityfx_loader_dx12.dll amd_fidelityfx_upscaler_dx12.dll amd_fidelityfx_loader_vk.dll
        amd_fidelityfx_upscaler_vk.dll)
    set(FSR_SDK_FOUND TRUE)
    foreach(dll IN LISTS FSR_SDK_DLLS)
        if (EXISTS "${FSR_SDK_BIN_DIR}/${dll}")
            file(COPY "${FSR_SDK_BIN_DIR}/${dll}" DESTINATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/")
        else()
            message(WARNING "The FSR SDK has no ${dll}: golden_line -rtx's portable path left out")
            set(FSR_SDK_FOUND FALSE)
        endif()
    endforeach()
    if (FSR_SDK_FOUND)
        file(COPY_FILE "${fsr_sdk_SOURCE_DIR}/docs/license.md" "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/amd_fidelityfx_license.md")
        set_source_files_properties(core/fsr.cpp core/fsr_vk.cpp PROPERTIES
            COMPILE_DEFINITIONS DONUT_WITH_FSR_SDK=1
            INCLUDE_DIRECTORIES "${FSR_SDK_INCLUDE_DIRS}")
    endif()
endif()

# NVIDIA's Real-Time Denoisers (github.com/NVIDIA-RTX/NRD), fetched on their own: golden_line -rtx's portable path
# denoises with them (core/nrd.cpp; SIGMA for the sun's shadow). Built as the RTXCR port builds its checkout's: a
# static library without its shaders embedded, the shaders compiled to bin/shaders/nrd/<dxil|spirv> with the register
# shifts NRD's Vulkan bindings are made for. NRD is under the NVIDIA RTX SDKs license: fetched at configure time,
# never committed, and off by default (on in the release-rtx presets), so it stays out of the public release packages.
# The RTXCR and RTXPT ports build their checkouts' NRD under the same target name: one NRD to a build.
option(WITH_NRD_SDK "Fetch NVIDIA's NRD for golden_line -rtx's portable path" OFF)
set(NRD_SDK_FOUND FALSE)
if (WITH_NRD_SDK AND NOT ANDROID)
    if (RTXCR_DIR OR RTXPT_DIR)
        message(FATAL_ERROR "WITH_NRD_SDK and RTXCR_DIR / RTXPT_DIR each build an NRD target: use one per build")
    endif()
    message(STATUS "Fetching NRD (v4.18.0)")
    set(NRD_NORMAL_ENCODING "2" CACHE STRING "Normal encoding variant (0-4, matches nrd::NormalEncoding)")
    set(NRD_ROUGHNESS_ENCODING "1" CACHE STRING "Roughness encoding variant (0-2, matches nrd::RoughnessEncoding)")
    set(NRD_EMBEDS_SPIRV_SHADERS OFF CACHE BOOL "NRD embeds SPIRV shaders" FORCE)
    set(NRD_EMBEDS_DXIL_SHADERS OFF CACHE BOOL "NRD embeds DXIL shaders" FORCE)
    set(NRD_EMBEDS_DXBC_SHADERS OFF CACHE BOOL "NRD embeds DXBC shaders" FORCE)
    # (quad intrinsics need VK_KHR_compute_shader_derivatives on Vulkan, which the portable path can't count on)
    set(NRD_SUPPORTS_QUAD_INTRINSICS OFF CACHE BOOL "Enable 'quad' intrinsics" FORCE)
    # A static library: under tslang's JIT donut_interop_shared.dll is loaded without its folder in the DLL search
    # path, so an NRD.dll beside it would not be found.
    set(NRD_STATIC_LIBRARY ON CACHE BOOL "Build static library" FORCE)
    include(FetchContent)
    FetchContent_Declare(nrd_sdk
        URL "https://github.com/NVIDIA-RTX/NRD/archive/refs/tags/v4.18.0.zip"
        URL_HASH SHA256=d9cb9476c11a8773bfe32d99d26e7038bac0ef3e09957f63e35c3b0fe9f29790
        DOWNLOAD_EXTRACT_TIMESTAMP TRUE)
    FetchContent_MakeAvailable(nrd_sdk)
    set(NRD_SDK_SHADERS_DIR "${nrd_sdk_SOURCE_DIR}/Shaders")
    file(GLOB_RECURSE NRD_SDK_SHADER_SOURCES CONFIGURE_DEPENDS "${NRD_SDK_SHADERS_DIR}/*.hlsl" "${NRD_SDK_SHADERS_DIR}/*.hlsli")
    get_target_property(NRD_SDK_MATHLIB_DIR MathLib SOURCE_DIR)
    set(NRD_SDK_SHADERMAKE_GENERAL "--flatten --stripReflection --WX --allResourcesBound -D NRD_INTERNAL")
    donut_compile_shaders(
        TARGET nrd_shaders
        PROJECT_NAME "NRD"
        CONFIG ${NRD_SDK_SHADERS_DIR}/Shaders.cfg
        SOURCES ${NRD_SDK_SHADER_SOURCES}
        INCLUDES ${NRD_SDK_MATHLIB_DIR} ${NRD_SDK_SHADERS_DIR}
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nrd/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nrd/spirv
        SHADERMAKE_OPTIONS_DXIL ${NRD_SDK_SHADERMAKE_GENERAL}
        SHADERMAKE_OPTIONS_SPIRV "${NRD_SDK_SHADERMAKE_GENERAL} --sRegShift 0 --bRegShift 2 --uRegShift 3 --tRegShift 20"
    )
    set_source_files_properties(core/nrd.cpp PROPERTIES
        COMPILE_DEFINITIONS DONUT_WITH_NRD_SDK=1
        INCLUDE_DIRECTORIES "${nrd_sdk_SOURCE_DIR}/Include")
    set(NRD_SDK_LIBRARIES NRD)
    set(NRD_SDK_FOUND TRUE)
endif()

# end of Donut

# Flat C API over Donut, shared by the TypeScript examples.
# C++17 is required to match Donut's own targets (Donut headers use std::filesystem); MSVC
# defaults to an older standard without it.
function(configure_donut_interop target)
    set_target_properties(${target} PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON)
    target_link_libraries(${target} PUBLIC
        donut_core
        donut_render
        donut_app
        donut_engine
    )

    if (NVRHI_WITH_DX12)
        # Forwards the CMake option as a C++ preprocessor macro so _pydonut.cpp can guard its
        # D3D12 Work Graphs interop code the same way it already guards DXC via PYDONUT_HAVE_DXC.
        target_compile_definitions(${target} PRIVATE NVRHI_WITH_DX12=1)
        # The D3D12 headers, d3dx12.h (CD3DX12_STATE_OBJECT_DESC, ...) included, are NVRHI's
        # DirectX-Headers: not the Agility SDK package's, whose d3dx12.h needs its own d3d12.h,
        # newer than the one Donut's headers include first.
    endif()

    if (DLSS_NR_INCLUDE_DIRS)
        target_include_directories(${target} PRIVATE ${DLSS_NR_INCLUDE_DIRS})
        target_compile_definitions(${target} PRIVATE DONUT_WITH_DLSS_NR=1)
    endif()
    if (DLSS_RR_INCLUDE_DIRS)
        target_include_directories(${target} PRIVATE ${DLSS_RR_INCLUDE_DIRS})
        target_compile_definitions(${target} PRIVATE DONUT_WITH_DLSS_RR=1)
    endif()
endfunction()

# Linked into every example executable.
add_library(donut_interop_static STATIC core/donut_interop.cpp)
configure_donut_interop(donut_interop_static)

# core/donut_interop.d.ts (with core/interop/*.d.ts, which it references) declares the functions
# core/*.cpp and examples/*/*.cpp define, by hand: check that each declaration matches its definition, handle types
# included, and that no handle is a void*, before building the C++.
find_package(Python3 REQUIRED COMPONENTS Interpreter)
file(GLOB INTEROP_CPP_SOURCES CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/core/*.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/examples/*/*.cpp")
file(GLOB INTEROP_DECLARATIONS CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/core/interop/*.d.ts")
add_custom_command(
    OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/check_interop_types.stamp"
    COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/check_interop_types.py" --strict
        --stamp "${CMAKE_CURRENT_BINARY_DIR}/check_interop_types.stamp"
    DEPENDS
        "${CMAKE_CURRENT_SOURCE_DIR}/tools/check_interop_types.py"
        "${CMAKE_CURRENT_SOURCE_DIR}/core/donut_interop.d.ts"
        "${CMAKE_CURRENT_SOURCE_DIR}/core/donut_handles.d.ts"
        ${INTEROP_DECLARATIONS}
        ${INTEROP_CPP_SOURCES}
    COMMENT "Checking core/donut_interop.d.ts against the C++ interop functions"
    VERBATIM)
add_custom_target(check_interop_types DEPENDS "${CMAKE_CURRENT_BINARY_DIR}/check_interop_types.stamp")
add_dependencies(donut_interop_static check_interop_types)

# miniaudio (one header, public domain or MIT-0): the playback device of core/audio_output.cpp (the
# golden_line example's sound), as core/nri's (the same tag). Its own CMake project isn't used.
include(FetchContent)
FetchContent_Declare(miniaudio
    GIT_REPOSITORY https://github.com/mackron/miniaudio.git
    GIT_TAG 0.11.21
    GIT_SHALLOW TRUE
    SOURCE_SUBDIR header-only)
FetchContent_MakeAvailable(miniaudio)
set_source_files_properties(core/audio_output.cpp PROPERTIES INCLUDE_DIRECTORIES "${miniaudio_SOURCE_DIR}")
if (NOT WIN32)
    # miniaudio loads the audio backends at run time (dlopen) and renders on a thread of its own
    find_package(Threads REQUIRED)
    set(WEB_AUDIO_LIBRARIES ${CMAKE_DL_LIBS} Threads::Threads)
endif()

# The same API as bin/donut_interop_shared.dll, for running the .ts files under tslang's JIT:
#   tslang --emit=jit --shared-libs=build/bin/donut_interop_shared.dll examples/<example>.ts
# It sits next to bin/shaders and bin/media, where it looks them up (see Donut_SetAppName).
# It exports the functions marked DONUT_API (core/donut_api.h), the Donut_* ones, and nothing else:
# tslang --jit-native links its import library, which mustn't also export the CRT inlines the DLL
# compiled (sprintf_s, ...), as TypeScriptAsyncRuntime.lib defines them too.
# There is no JIT on Android, so no shared build there either.
# Under the JIT this one library is all an example gets, so it also holds the C++ modules that only
# some examples link into their executables (their add_tslang_example sources), with what those
# need: the PBRT scene, DirectXCollision, Basis Universal's
# transcoder, the fast block compressor, the paged images, the PTLAS builds (on D3D12 the JIT gets
# the pinned Agility SDK, not the preview: Vulkan only), and (Windows) the video player.
set(JIT_MODULE_SOURCES
    examples/humanoit_viewer/gltf_file.cpp
    core/directx_collision.cpp
    core/basis_transcoder.cpp
    examples/fast_block_compress/fast_block_compress.cpp
    examples/fast_block_compress/fbc_cpu.cpp
    examples/memory_management/paging_device.cpp
    examples/opacity_micromaps/omm_bake.cpp
    core/ptlas.cpp
    core/clas.cpp
    core/fsr.cpp
    core/fsr_vk.cpp
    core/nrd.cpp
    examples/raytracing_mini_engine/msvc_fast_math.cpp
    core/audio_output.cpp)
if (WIN32)
    # denoised_rtao is Windows only (its PBRT parser includes windows.h, it decodes with WIC).
    list(APPEND JIT_MODULE_SOURCES examples/denoised_rtao/denoised_rtao.cpp examples/denoised_rtao/pbrt/PBRTParser.cpp examples/denoised_rtao/pbrt/PlyParser.cpp
        examples/video_texture/video_player.cpp)
endif()
if (OMM_SDK_LIBRARIES)
    set_source_files_properties(examples/opacity_micromaps/omm_bake.cpp PROPERTIES COMPILE_DEFINITIONS DONUT_WITH_OMM_SDK=1)
endif()
if (RTXPT_DIR)
    list(APPEND JIT_MODULE_SOURCES examples/rtxpt/rtxpt.cpp examples/rtxpt/oidn.cpp)
endif()
if (RTXDI_DIR)
    if (RTXPT_DIR)
        message(FATAL_ERROR "RTXDI_DIR and RTXPT_DIR cannot both be set: RTXPT bundles its own RTXDI library, which would clash with RTXDI_DIR's (configure one example family per build directory)")
    endif()
    # The glue to RTXDI (examples/rtxdi_minimal/rtxdi.cpp) and to the Minimal Sample's shaders (examples/rtxdi_minimal/rtxdi_minimal.cpp), linked
    # into rtxdi_minimal, and into donut_interop_shared for the JIT.
    set(RTXDI_GLUE_SOURCES examples/rtxdi_minimal/rtxdi.cpp examples/rtxdi_minimal/rtxdi_minimal.cpp)
    list(APPEND JIT_MODULE_SOURCES ${RTXDI_GLUE_SOURCES})
endif()
if (RTXMG_DIR)
    # examples/rtxmg_demo/rtxmg.cpp includes RTXMG's library and demo headers (C++23) and the demo's HiZ prepass, built in place.
    set(RTXMG_GLUE_SOURCES examples/rtxmg_demo/rtxmg.cpp "${RTXMG_DIR}/demo/zrenderer.cpp")
    list(APPEND JIT_MODULE_SOURCES ${RTXMG_GLUE_SOURCES})
    set_source_files_properties(${RTXMG_GLUE_SOURCES} PROPERTIES
        INCLUDE_DIRECTORIES "${RTXMG_DIR}/demo;${RTXMG_DIR}/rtxmg/include;${RTXMG_DIR};${RTXMG_DIR}/extern"
        COMPILE_OPTIONS "$<IF:$<CXX_COMPILER_ID:MSVC>,/std:c++latest;/wd5333,-std=c++23>")
endif()
if (STREAMLINE_INCLUDE_DIR)
    # Streamline's headers only: its interposer is loaded at run time (examples/streamline_demo/streamline.cpp).
    list(APPEND JIT_MODULE_SOURCES examples/streamline_demo/streamline.cpp)
    set_source_files_properties(examples/streamline_demo/streamline.cpp PROPERTIES INCLUDE_DIRECTORIES "${STREAMLINE_INCLUDE_DIR}")
endif()
if (RTXCR_DIR)
    list(APPEND JIT_MODULE_SOURCES core/rtxcr.cpp)
    set_source_files_properties(core/rtxcr.cpp PROPERTIES INCLUDE_DIRECTORIES "${RTXCR_DIR}/libraries;${RTXCR_DIR}/samples/pathtracer;${RTXCR_DIR}/external/RayTracingDenoiser/Include")
endif()
if (NOT ANDROID)
    add_library(donut_interop_shared SHARED core/donut_interop.cpp ${JIT_MODULE_SOURCES})
    configure_donut_interop(donut_interop_shared)
    target_compile_definitions(donut_interop_shared PRIVATE DONUT_INTEROP_SHARED)
    target_link_libraries(donut_interop_shared PRIVATE basisu_transcoder ${OMM_SDK_LIBRARIES} ${WEB_AUDIO_LIBRARIES} ${NRD_SDK_LIBRARIES})
    if (NRD_SDK_FOUND)
        add_dependencies(donut_interop_shared nrd_shaders)
    endif()
    if (RTXMG_DIR)
        target_link_libraries(donut_interop_shared PRIVATE rtxmg)
    endif()
    # On Linux a shared library goes to LIBRARY_OUTPUT_DIRECTORY, not bin/ as a DLL does: put it next
    # to bin/shaders and bin/media too.
    set_target_properties(donut_interop_shared PROPERTIES LIBRARY_OUTPUT_DIRECTORY "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}")
    # The Agility SDK runtime for the examples whose executables opt into it (see
    # UseAgilitySdkUnderJit): tslang.exe doesn't.
    if (DONUT_D3D_AGILITY_SDK_VERSION)
        target_compile_definitions(donut_interop_shared PRIVATE DONUT_JIT_AGILITY_SDK_VERSION=${DONUT_D3D_AGILITY_SDK_VERSION})
    endif()
    if (WIN32)
        # As video_texture's: mfplat.dll delay-loaded (Windows N editions lack it).
        target_link_libraries(donut_interop_shared PRIVATE delayimp)
        target_link_options(donut_interop_shared PRIVATE /DELAYLOAD:mfplat.dll)
    endif()
endif()

# With DONUT_WITH_DLSS, NGX loads nvngx_dlss.dll from the directory of the executable (of
# donut_interop_shared.dll under the JIT): bin/, where both are. Set by Donut's cmake/DLSS.cmake.
# So are DLSS-RR's nvngx_dlssd.dll and DLSS-NR's nvngx_dlssnr.dll (DONUT_WITH_DLSS_NR, above).
function(copy_dlss_library target)
    if (DLSS_SHARED_LIBRARY_PATH)
        add_custom_command(TARGET ${target} POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E copy_if_different "${DLSS_SHARED_LIBRARY_PATH}" "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/")
    endif()
    if (DLSS_RR_SHARED_LIBRARY_PATH)
        add_custom_command(TARGET ${target} POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E copy_if_different "${DLSS_RR_SHARED_LIBRARY_PATH}" "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/")
    endif()
    if (DLSS_NR_SHARED_LIBRARY_PATH)
        add_custom_command(TARGET ${target} POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E copy_if_different "${DLSS_NR_SHARED_LIBRARY_PATH}" "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/")
    endif()
endfunction()
if (TARGET donut_interop_shared)
    copy_dlss_library(donut_interop_shared)
endif()

# required libs
set(TSLANG_LINK_LIBS "TypeScriptDefaultLib" "TypeScriptAsyncRuntime")

# Boehm is only referenced by the gc default lib; the other models allocate through tslang's heap
# functions (__tslang_heap_malloc and the rest) and must not drag a collector in.
if (TSLANG_MEMORY_MODEL STREQUAL "gc")
    list(APPEND TSLANG_LINK_LIBS "gc")
endif()

# tslang's mimalloc heap (Windows, every model but gc). It must come ahead of TypeScriptAsyncRuntime,
# whose process-heap definitions of the same heap functions it replaces: the linker takes the first.
# Executables only (TSLANG_LINK_LIBS is linked by executables alone): a tslang library borrows the
# program's heap. With RTXMG_DIR, RTXMG's own fetched mimalloc is then never linked: its mi_* calls
# resolve to this one, so the whole process shares one mimalloc. TSLANG_PROCESS_HEAP keeps the
# process heap (for page heap / Application Verifier).
option(TSLANG_PROCESS_HEAP "Allocate TypeScript objects from the Windows process heap instead of mimalloc" OFF)
if (WIN32 AND NOT TSLANG_MEMORY_MODEL STREQUAL "gc" AND NOT TSLANG_PROCESS_HEAP)
    list(INSERT TSLANG_LINK_LIBS 1 "TypeScriptMimalloc")
endif()

# tslang's report of an uncaught exception (its message and stack, then exit code 1), which tslang's own
# --emit=exe link forces in (-include:__tslang_report_uncaught; Windows' TypeScriptAsyncRuntime only). Linked
# as here without it, an uncaught exception ends the process silently (0xC0000409).
if (WIN32)
    list(APPEND TSLANG_LINK_LIBS "-INCLUDE:__tslang_report_uncaught")
endif()

if(ANDROID)
    # Bionic's libc holds pthread and rt; the C++ runtime is the toolchain's ANDROID_STL.
    list(APPEND TSLANG_LINK_LIBS "m" "dl")
elseif(NOT WIN32)
    list(APPEND TSLANG_LINK_LIBS "stdc++" "m" "pthread" "dl" "rt")
endif()

# One executable per example, built from examples/<name>.ts (or examples/<name>/<name>.ts), plus any further sources given after the name.
# Its shaders, if any (the <name>_shaders target), must be compiled into
# bin/shaders/<name>/<dxbc|dxil|spirv>: donut_interop loads them from the folder named after the
# executable.
if (ANDROID)
    # On Android each example is an app as well: <name>_app builds lib<name>.so, the example with
    # core/android_main.cpp and core/android_app_glue.c (a NativeActivity), and <name>_apk
    # packages it as bin/<name>.apk with its shaders and media (tools/package_apk.py). Neither is
    # built by default:
    #   cmake --build --preset android-x86_64 --target basic_triangle_apk
    # The executables stay, for the examples that need no window (headless, run through adb shell).
    # The glue is C: the NDK's android_native_app_glue changed to keep the app's thread (the
    # example) across activities, as Android destroys and makes the activity again for some
    # changes (core/android_app_glue.c); its header is the NDK's. core/android_main.cpp's
    # ANativeActivity_onCreate runs first (it starts the collector on the activity's main thread)
    # and calls the glue's.
    enable_language(C)
    set(ANDROID_NATIVE_APP_GLUE_DIR "${ANDROID_NDK}/sources/android/native_app_glue")
    if (TSLANG_MEMORY_MODEL STREQUAL "gc")
        set_property(SOURCE core/android_main.cpp APPEND PROPERTY COMPILE_DEFINITIONS "TSLANG_MEMORY_MODEL_GC=1")
    endif()
    # An NRI example's app (add_tslang_android_app's NRI): the window goes to nri_interop
    set_property(SOURCE core/android_main.cpp APPEND PROPERTY COMPILE_DEFINITIONS
        "$<$<BOOL:$<TARGET_PROPERTY:TSLANG_ANDROID_NRI>>:TSLANG_ANDROID_NRI=1>")

    # Packaging needs the SDK's build tools and platform (not the NDK's), a JDK for apksigner and
    # keytool, and Python. The SDK is ANDROID_HOME's, or next to the NDK, or the NDK is in it.
    foreach(candidate "$ENV{ANDROID_HOME}" "$ENV{ANDROID_SDK_ROOT}" "${ANDROID_NDK}/../sdk" "${ANDROID_NDK}/../..")
        if (candidate AND IS_DIRECTORY "${candidate}/build-tools")
            cmake_path(NORMAL_PATH candidate)
            set(ANDROID_SDK_DIR_DEFAULT "${candidate}")
            break()
        endif()
    endforeach()
    set(ANDROID_SDK_DIR "${ANDROID_SDK_DIR_DEFAULT}" CACHE PATH "Android SDK (build-tools, platforms) for the *_apk targets")

    set(ANDROID_JAVA_HOME_DEFAULT "$ENV{JAVA_HOME}")
    if (NOT ANDROID_JAVA_HOME_DEFAULT AND ANDROID_SDK_DIR)
        # a JDK installed next to the SDK
        file(GLOB ANDROID_JDKS LIST_DIRECTORIES true "${ANDROID_SDK_DIR}/../jdk/*")
        foreach(jdk ${ANDROID_JDKS})
            if (EXISTS "${jdk}/bin/keytool${CMAKE_HOST_EXECUTABLE_SUFFIX}")
                cmake_path(NORMAL_PATH jdk)
                set(ANDROID_JAVA_HOME_DEFAULT "${jdk}")
                break()
            endif()
        endforeach()
    endif()
    set(ANDROID_JAVA_HOME "${ANDROID_JAVA_HOME_DEFAULT}" CACHE PATH "JDK for apksigner and keytool (the *_apk targets)")

    # Made on first use. Every build folder has its own, so an app from another one has to be
    # uninstalled first; point this at ~/.android/debug.keystore to share Android Studio's.
    set(ANDROID_DEBUG_KEYSTORE "${CMAKE_BINARY_DIR}/debug.keystore" CACHE FILEPATH "Keystore the APKs are signed with")

    # The APKs' minSdkVersion: the API level the libraries are built for (ANDROID_PLATFORM,
    # android-29). Not CMAKE_SYSTEM_VERSION: with the NDK's toolchain that can be 1, which a store
    # rejects (and which tells a device the app runs on any Android).
    if (ANDROID_PLATFORM_LEVEL)
        set(TSLANG_ANDROID_MIN_SDK ${ANDROID_PLATFORM_LEVEL})
    elseif (ANDROID_PLATFORM MATCHES "^android-([0-9]+)$")
        set(TSLANG_ANDROID_MIN_SDK ${CMAKE_MATCH_1})
    elseif (ANDROID_NATIVE_API_LEVEL)
        set(TSLANG_ANDROID_MIN_SDK ${ANDROID_NATIVE_API_LEVEL})
    else()
        set(TSLANG_ANDROID_MIN_SDK 29)
    endif()
    if (TSLANG_ANDROID_MIN_SDK LESS 29)
        set(TSLANG_ANDROID_MIN_SDK 29)
    endif()

    find_package(Python3 COMPONENTS Interpreter)
    if (NOT ANDROID_SDK_DIR OR NOT Python3_Interpreter_FOUND)
        message(STATUS "No Android SDK (set ANDROID_HOME or ANDROID_SDK_DIR) or no Python: no *_apk targets")
    endif()
endif()

# The main source of the example <name>: examples/<name>/<name>.ts when the example has modules of
# its own (they sit beside it in examples/<name>/; core/ holds what several examples share), else
# examples/<name>.ts.
function(tslang_example_main name out)
    if (EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/examples/${name}/${name}.ts")
        set(${out} examples/${name}/${name}.ts PARENT_SCOPE)
    else()
        set(${out} examples/${name}.ts PARENT_SCOPE)
    endif()
endfunction()

# lib<name>.so and bin/<name>.apk (see above), with the media files and folders listed in
# <media> (paths in the media folder) and the further sources after it. Its shaders are
# <name>_shaders', or with SHADERS <target>, that target's (shaders/<target without _shaders>).
# NRI: an example rendering with NRI (add_tslang_nri_example), whose app is the example and
# nri_interop's library (libnri_interop.so, packaged with it), not Donut's; its source is
# examples/nri/<name>.ts instead of examples/<name>.ts.
# OPENXR: an OpenXR app for a standalone headset (an NRI one): the Khronos loader packaged beside nri_interop
# (libopenxr_loader.so, built with it) and tools/android/openxr_manifest.xml's additions to the manifest
# (head tracking, OpenXR's permissions and queries, Meta Quest 3/3S, the immersive launcher categories).
function(add_tslang_android_app name media)
    cmake_parse_arguments(PARSE_ARGV 2 APP "NRI;DONUT_SHADERS;OPENXR" "SHADERS;SOURCE" "")
    tslang_example_main(${name} source)
    if (APP_SOURCE)
        set(source ${APP_SOURCE})
    elseif (APP_NRI)
        set(source examples/nri/${name}.ts)
    endif()
    if (NOT APP_SHADERS AND TARGET ${name}_shaders)
        set(APP_SHADERS ${name}_shaders)
    endif()
    string(REGEX REPLACE "_shaders$" "" shader_folder "${APP_SHADERS}")

    # (the modules compiled once for every app: tslang_module)
    set(modules ${APP_UNPARSED_ARGUMENTS})
    list(FILTER modules INCLUDE REGEX "\\.ts$")
    set(sources ${APP_UNPARSED_ARGUMENTS})
    list(FILTER sources EXCLUDE REGEX "\\.ts$")
    add_library(${name}_app SHARED EXCLUDE_FROM_ALL ${source} ${sources}
        core/android_main.cpp core/android_app_glue.c)
    set_target_properties(${name}_app PROPERTIES
        OUTPUT_NAME ${name}
        LINKER_LANGUAGE CXX
        LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/android/${name}"
        TSLANG_ANDROID_NRI ${APP_NRI})
    target_include_directories(${name}_app PRIVATE "${ANDROID_NATIVE_APP_GLUE_DIR}")
    if (APP_NRI)
        target_link_tslang_modules(${name}_app ${modules})
        target_link_libraries(${name}_app PRIVATE ${TSLANG_LINK_LIBS} nri_interop android log)
    else()
        target_link_tslang_modules(${name}_app ${modules} ${TSLANG_CORE_SOURCES})
        target_link_libraries(${name}_app PRIVATE ${TSLANG_LINK_LIBS} donut_interop_static glfw android log)
    endif()
    if (APP_SHADERS)
        add_dependencies(${name}_app ${APP_SHADERS})
    endif()

    if (NOT ANDROID_SDK_DIR OR NOT Python3_Interpreter_FOUND)
        return()
    endif()

    set(assets)
    set(extra_libs)
    if (APP_NRI)
        list(APPEND extra_libs --extra-lib "$<TARGET_FILE:nri_interop>")
        if (APP_OPENXR)
            # (the manifest's additions travel with the libraries: add_tslang_android_release packages both)
            list(APPEND extra_libs --extra-lib "${NRI_OPENXR_LOADER}"
                --manifest-extra "${CMAKE_CURRENT_SOURCE_DIR}/tools/android/openxr_manifest.xml")
        endif()
        # (an NRI app that draws with Donut's blit, say, asks for Donut's shaders: DONUT_SHADERS)
        if (APP_DONUT_SHADERS)
            list(APPEND assets --assets "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/framework=shaders/framework")
        endif()
    else()
        list(APPEND assets --assets "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/framework=shaders/framework")
    endif()
    if (APP_SHADERS)
        list(APPEND assets --assets "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/${shader_folder}=shaders/${shader_folder}")
    endif()
    foreach(path ${media})
        list(APPEND assets --assets "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/${path}=media/${path}")
    endforeach()
    add_custom_target(${name}_apk
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/package_apk.py"
            --name ${name} --lib "$<TARGET_FILE:${name}_app>" ${extra_libs} --abi ${CMAKE_ANDROID_ARCH_ABI}
            ${assets}
            --sdk "${ANDROID_SDK_DIR}" --java-home "${ANDROID_JAVA_HOME}"
            --min-sdk ${TSLANG_ANDROID_MIN_SDK} --keystore "${ANDROID_DEBUG_KEYSTORE}" --strip "${CMAKE_STRIP}"
            --work "${CMAKE_BINARY_DIR}/android/${name}/apk"
            --out "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/${name}.apk"
        COMMENT "Packaging ${name}.apk"
        VERBATIM)
    add_dependencies(${name}_apk ${name}_app)
    # (for add_tslang_android_release: the same libraries and assets)
    set_target_properties(${name}_apk PROPERTIES PACKAGE_EXTRA_LIBS "${extra_libs}" PACKAGE_ASSETS "${assets}")
    # (the media it packages: an NRI app's own folders, if it has any)
    if (media OR NOT APP_NRI)
        add_dependencies(${name}_apk copy_media)
    endif()
    if (APP_NRI)
        return()
    endif()
    if (TARGET donut_shaders)
        add_dependencies(${name}_apk donut_shaders)
    endif()
    # What the executable is made to depend on after this (the copies of the media of the samples'
    # checkouts: <name>_media and the like), the APK packages too, and `tools/android.py build`
    # builds APKs, not executables: taken at the end of the file, when all of it is known. (A
    # deferred call's arguments are evaluated when it runs, hence the EVAL.)
    cmake_language(EVAL CODE "cmake_language(DEFER CALL add_tslang_apk_dependencies [[${name}]])")
endfunction()

# <name>_release: an app's store build, made from <name>_apk's library and assets: bin/<name>-release.apk,
# bin/<name>-release.aab (an Android App Bundle, what Google Play takes) and
# bin/<name>-native-debug-symbols.zip (the libraries unstripped, for the store's crash reports).
# Not debuggable, with the given application ID (PACKAGE), name (LABEL), version (VERSION_CODE, one
# more for each upload; VERSION_NAME), resources (RES, a res/ folder) and launcher icon (ICON),
# CATEGORY (game, ...), the Vulkan version the device must have (VULKAN_VERSION, 0x403000 for 1.3)
# and TARGET_SDK (the store's required level; its SDK platform installed). Signed with the release
# keystore ANDROID_RELEASE_KEYSTORE (key ANDROID_RELEASE_KEY_ALIAS), whose passwords the build reads
# from the environment variables ANDROID_RELEASE_STORE_PASSWORD and ANDROID_RELEASE_KEY_PASSWORD.
# One release carries several ABIs: each Android build folder lists its <name>_apk libraries in
# android/<name>/release-libs.txt, and ANDROID_RELEASE_MERGE_BUILDS names the other build folders
# (build-android-x86_64 for the arm64 one) whose libraries go in too, built there first.
if (ANDROID)
    set(ANDROID_RELEASE_KEYSTORE "$ENV{ANDROID_RELEASE_KEYSTORE}" CACHE FILEPATH
        "The release keystore the <app>_release targets sign with (keep it: every update needs it)")
    set(ANDROID_RELEASE_KEY_ALIAS "upload" CACHE STRING "The release key's alias in ANDROID_RELEASE_KEYSTORE")
    set(ANDROID_RELEASE_MERGE_BUILDS "" CACHE STRING
        "Other Android build folders (other ABIs) whose <app>_apk libraries the <app>_release targets package too")
endif()

# GRADLE <module folder>: an app with Java code, packaged by that Gradle module
# (tools/package_apk.py --gradle) instead of aapt2, which also adds <name>_gradle: the same app
# debug-signed, its module's unit tests run first, as bin/<name>-gradle-debug.apk. (Not
# <name>_gradle_apk: tools/android.py takes each <x>_apk target for an example's.) RES and GRADLE
# are relative to the calling directory, or absolute.
function(add_tslang_android_release name)
    cmake_parse_arguments(PARSE_ARGV 1 RELEASE "" "PACKAGE;LABEL;VERSION_CODE;VERSION_NAME;RES;ICON;CATEGORY;VULKAN_VERSION;TARGET_SDK;GRADLE" "")
    if (NOT ANDROID OR NOT TARGET ${name}_apk)
        return()
    endif()
    get_target_property(extra_libs ${name}_apk PACKAGE_EXTRA_LIBS)
    get_target_property(assets ${name}_apk PACKAGE_ASSETS)
    set(options)
    if (RELEASE_RES)
        get_filename_component(res "${RELEASE_RES}" ABSOLUTE BASE_DIR "${CMAKE_CURRENT_SOURCE_DIR}")
        list(APPEND options --res "${res}")
    endif()
    foreach(option ICON CATEGORY VULKAN_VERSION)
        if (RELEASE_${option})
            string(TOLOWER "${option}" flag)
            string(REPLACE "_" "-" flag "${flag}")
            if (option STREQUAL "CATEGORY")
                set(flag "app-category")
            endif()
            list(APPEND options --${flag} "${RELEASE_${option}}")
        endif()
    endforeach()
    # this build's libraries, for another ABI's release to package (see ANDROID_RELEASE_MERGE_BUILDS)
    set(libs "$<TARGET_FILE:${name}_app>")
    foreach(item ${extra_libs})
        if (NOT item STREQUAL "--extra-lib")
            list(APPEND libs "${item}")
        endif()
    endforeach()
    list(JOIN libs "\n" libs)
    file(GENERATE OUTPUT "${CMAKE_BINARY_DIR}/android/${name}/release-libs.txt"
        CONTENT "${CMAKE_ANDROID_ARCH_ABI}\n${libs}\n")
    set(app_options --package ${RELEASE_PACKAGE} --label "${RELEASE_LABEL}"
        --version-code ${RELEASE_VERSION_CODE} --version-name ${RELEASE_VERSION_NAME} ${options})
    if (RELEASE_GRADLE)
        get_filename_component(module "${RELEASE_GRADLE}" ABSOLUTE BASE_DIR "${CMAKE_CURRENT_SOURCE_DIR}")
        set(gradle --gradle "${module}" --gradle-home "${CMAKE_BINARY_DIR}/android/gradle")
        add_custom_target(${name}_gradle
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/package_apk.py"
                --name ${name} --lib "$<TARGET_FILE:${name}_app>" ${extra_libs} --abi ${CMAKE_ANDROID_ARCH_ABI}
                ${assets}
                --sdk "${ANDROID_SDK_DIR}" --java-home "${ANDROID_JAVA_HOME}"
                --min-sdk ${TSLANG_ANDROID_MIN_SDK} --target-sdk ${RELEASE_TARGET_SDK} --strip "${CMAKE_STRIP}"
                ${app_options} ${gradle} --gradle-test --keystore "${ANDROID_DEBUG_KEYSTORE}"
                --work "${CMAKE_BINARY_DIR}/android/${name}/gradle-debug"
                --out "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/${name}-gradle-debug.apk"
            COMMENT "Packaging ${name}-gradle-debug.apk (Gradle)"
            VERBATIM)
        add_dependencies(${name}_gradle ${name}_apk)
    endif()
    foreach(folder ${ANDROID_RELEASE_MERGE_BUILDS})
        list(APPEND options --abi-libs "${folder}/android/${name}/release-libs.txt")
        list(APPEND app_options --abi-libs "${folder}/android/${name}/release-libs.txt")
    endforeach()
    add_custom_target(${name}_release
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/package_apk.py"
            --name ${name} --lib "$<TARGET_FILE:${name}_app>" ${extra_libs} --abi ${CMAKE_ANDROID_ARCH_ABI}
            ${assets}
            --sdk "${ANDROID_SDK_DIR}" --java-home "${ANDROID_JAVA_HOME}"
            --min-sdk ${TSLANG_ANDROID_MIN_SDK} --target-sdk ${RELEASE_TARGET_SDK} --strip "${CMAKE_STRIP}"
            ${app_options} ${gradle}
            --release --keystore "${ANDROID_RELEASE_KEYSTORE}" --key-alias "${ANDROID_RELEASE_KEY_ALIAS}"
            --store-pass-env ANDROID_RELEASE_STORE_PASSWORD --key-pass-env ANDROID_RELEASE_KEY_PASSWORD
            --bundle "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/${name}-release.aab"
            --bundletool "${CMAKE_BINARY_DIR}/android/bundletool.jar"
            --symbols "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/${name}-native-debug-symbols.zip"
            --work "${CMAKE_BINARY_DIR}/android/${name}/release"
            --out "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/${name}-release.apk"
        COMMENT "Packaging ${name}-release.apk and .aab"
        VERBATIM)
    add_dependencies(${name}_release ${name}_apk)
endfunction()

function(add_tslang_apk_dependencies name)
    get_target_property(dependencies ${name} MANUALLY_ADDED_DEPENDENCIES)
    if (dependencies)
        add_dependencies(${name}_apk ${dependencies})
    endif()
endfunction()

# What a TSLANG object has to be rebuilt after, besides its own .ts: the files it compiles in, those
# it imports (`from "./x"`) and references (/// <reference path="x.d.ts" />), directly or not. tslang
# can't write a depfile (the DEP_FILE of the rule is never made), so they are read from the sources
# when CMake configures: after adding an import to a file, run `cmake .` again, or a change to what it
# imports won't rebuild it (and, for an NRI example, the link may miss the module). Once tslang can
# write a depfile, set CMAKE_DEPFILE_FLAGS_TSLANG in cmake/CMakeTSLANGInformation.cmake and drop this.
# tslang picks <name>.<os>.ts for `import "./<name>"`.
if (WIN32)
    set(TSLANG_IMPORT_OS_SUFFIX win32)
else()
    set(TSLANG_IMPORT_OS_SUFFIX linux)
endif()

# The files a .ts or .d.ts file imports or references itself (absolute paths). Each file is read once.
function(tslang_direct_dependencies source out)
    get_property(known GLOBAL PROPERTY "TSLANG_DEPENDENCIES_${source}" SET)
    if (NOT known)
        get_filename_component(dir "${source}" DIRECTORY)
        set(found)
        file(READ "${source}" text)
        string(REGEX MATCHALL "///[ \t]*<reference path=\"[^\"\n]+\"" lines "${text}")
        foreach(line IN LISTS lines)
            string(REGEX REPLACE "^.*path=\"([^\"]+)\"$" "\\1" relative "${line}")
            get_filename_component(candidate "${dir}/${relative}" ABSOLUTE)
            if (EXISTS "${candidate}")
                list(APPEND found "${candidate}")
            endif()
        endforeach()
        # `from "./x"` anywhere outside a line comment (a module's header shows how to import it):
        # an import's names may span lines, and `export ... from` imports too
        string(REGEX REPLACE "//[^\n]*" "" text "${text}")
        string(REGEX MATCHALL "from[ \t\r\n]+\"(\\.\\.?/)+[A-Za-z0-9_/]+\"" lines "${text}")
        foreach(line IN LISTS lines)
            if (NOT line MATCHES "\"((\\.\\.?/)+[A-Za-z0-9_/]+)\"")
                continue()
            endif()
            set(relative "${CMAKE_MATCH_1}")
            foreach(candidate "${dir}/${relative}.ts" "${dir}/${relative}.${TSLANG_IMPORT_OS_SUFFIX}.ts")
                get_filename_component(candidate "${candidate}" ABSOLUTE)
                if (EXISTS "${candidate}")
                    list(APPEND found "${candidate}")
                    break()
                endif()
            endforeach()
        endforeach()
        list(REMOVE_DUPLICATES found)
        set_property(GLOBAL PROPERTY "TSLANG_DEPENDENCIES_${source}" "${found}")
    endif()
    get_property(found GLOBAL PROPERTY "TSLANG_DEPENDENCIES_${source}")
    set(${out} ${found} PARENT_SCOPE)
endfunction()

# The files a .ts file imports or references, directly or not (absolute paths).
function(tslang_dependencies source out)
    set(found)
    set(work "${source}")
    while(work)
        list(POP_FRONT work current)
        tslang_direct_dependencies("${current}" direct)
        foreach(file IN LISTS direct)
            if (NOT file IN_LIST found)
                list(APPEND found "${file}")
                list(APPEND work "${file}")
            endif()
        endforeach()
    endwhile()
    list(REMOVE_ITEM found "${source}")
    set(${out} ${found} PARENT_SCOPE)
endfunction()

# The modules among them: the .ts files it imports, directly or not.
function(tslang_module_imports source out)
    tslang_dependencies("${source}" found)
    list(FILTER found EXCLUDE REGEX "\\.d\\.ts$")
    set(${out} ${found} PARENT_SCOPE)
endfunction()

# A module's path as this file names it: relative to this repository, or for a project's module,
# outside it (NTG_PROJECT_FILES), project/<path in the project>.
function(tslang_module_name source out)
    file(RELATIVE_PATH relative "${CMAKE_CURRENT_SOURCE_DIR}" "${source}")
    if (relative MATCHES "^\\.\\./")
        file(RELATIVE_PATH relative "${CMAKE_SOURCE_DIR}" "${source}")
        set(relative "project/${relative}")
    endif()
    set(${out} "${relative}" PARENT_SCOPE)
endfunction()

# The modules: each .ts file that examples import is compiled once, whatever the number of examples
# (and Android apps) linking it, as the tslang flags are global: an OBJECT library of that one file,
# named module.<path> with dots for slashes (module.core.matrix), added when first asked for. Not one
# STATIC library of them all: every object a target lists is linked, whether it is referenced or not.
function(tslang_module source out)
    get_filename_component(source "${source}" ABSOLUTE)
    tslang_module_name("${source}" module)
    string(REGEX REPLACE "\\.ts$" "" module "${module}")
    string(REGEX REPLACE "[^A-Za-z0-9_.+-]" "." module "module.${module}")
    set(${out} ${module} PARENT_SCOPE)
    if (TARGET ${module})
        return()
    endif()
    add_library(${module} OBJECT EXCLUDE_FROM_ALL "${source}")
    tslang_compile_after("${source}")
endfunction()

# Links the modules into a target, in their order.
function(target_link_tslang_modules target)
    foreach(source IN LISTS ARGN)
        tslang_module("${source}" module)
        target_link_libraries(${target} PRIVATE ${module})
    endforeach()
endfunction()

# -mm=own: a call into another module may destroy anything unless the compiler knows that
# module's ownership facts, which tslang reads from the module's object (--own-facts). So under
# own each .ts object is compiled after the objects of the modules it imports, directly or not, and
# given them. A source's OBJECT_DEPENDS takes no generator expression, so it can't name another
# target's object: it names a copy at a known path instead, own-facts/<path>.obj.
function(tslang_own_facts_object source out)
    tslang_module_name("${source}" relative)
    set(object "${CMAKE_CURRENT_BINARY_DIR}/own-facts/${relative}.obj")
    set(${out} "${object}" PARENT_SCOPE)
    get_property(added GLOBAL PROPERTY TSLANG_OWN_FACTS_OBJECTS)
    if (object IN_LIST added)
        return()
    endif()
    set_property(GLOBAL APPEND PROPERTY TSLANG_OWN_FACTS_OBJECTS "${object}")
    tslang_module("${source}" module)
    get_filename_component(object_dir "${object}" DIRECTORY)
    add_custom_command(OUTPUT "${object}"
        COMMAND ${CMAKE_COMMAND} -E make_directory "${object_dir}"
        COMMAND ${CMAKE_COMMAND} -E copy "$<TARGET_OBJECTS:${module}>" "${object}"
        DEPENDS "$<TARGET_OBJECTS:${module}>"
        COMMENT "Copying ${relative}'s object for its -mm=own facts"
        VERBATIM)
endfunction()

# Has a .ts source compiled after what it imports and references, and under own with its imports' facts.
function(tslang_compile_after source)
    get_filename_component(source "${source}" ABSOLUTE)
    tslang_dependencies("${source}" depends)
    if (TSLANG_MEMORY_MODEL STREQUAL "own")
        tslang_module_imports("${source}" imports)
        set(objects)
        foreach(import IN LISTS imports)
            tslang_own_facts_object("${import}" object)
            list(APPEND objects "${object}")
        endforeach()
        list(APPEND depends ${objects})
        set(options ${objects})
        list(TRANSFORM options PREPEND "--own-facts=")
        set_source_files_properties("${source}" PROPERTIES COMPILE_OPTIONS "${options}")
    endif()
    set_source_files_properties("${source}" PROPERTIES OBJECT_DEPENDS "${depends}")
endfunction()

# The modules linked into every example (and Android app) rendering with Donut.
set(TSLANG_CORE_SOURCES core/input_pass.ts core/args.ts core/test_check.ts core/donut.ts)

# add_tslang_example(<name> [MEDIA <path>...] [<source>...]): its main source (tslang_example_main) and the further
# sources. MEDIA lists the files and folders of the media folder it reads (paths in it), which
# go into its APK on Android; on the desktop the whole folder is next to the executables.
function(add_tslang_example name)
    cmake_parse_arguments(PARSE_ARGV 1 EXAMPLE "" "" "MEDIA")
    tslang_example_main(${name} main)
    # The modules listed with it are linked, compiled once for every example (tslang_module).
    set(modules ${EXAMPLE_UNPARSED_ARGUMENTS})
    list(FILTER modules INCLUDE REGEX "\\.ts$")
    set(sources ${EXAMPLE_UNPARSED_ARGUMENTS})
    list(FILTER sources EXCLUDE REGEX "\\.ts$")
    # .ts files compile with the TSLANG command. Most targets have no .cpp, so link with the C++
    # rule explicitly: the C++ link flags (debug info, CRT) apply and the tslang compile flags
    # stay off the link line.
    add_executable(${name} ${main} ${sources})
    if (WIN32)
        # Its arguments and paths are UTF-8.
        target_sources(${name} PRIVATE core/utf8.manifest)
    endif()
    tslang_compile_after(${main})
    set_target_properties(${name} PROPERTIES LINKER_LANGUAGE CXX)
    target_link_tslang_modules(${name} ${modules} ${TSLANG_CORE_SOURCES})
    target_link_libraries(${name} PRIVATE ${TSLANG_LINK_LIBS} donut_interop_static)
    if (TARGET ${name}_shaders)
        add_dependencies(${name} ${name}_shaders)
    endif()
    if (ANDROID)
        add_tslang_android_app(${name} "${EXAMPLE_MEDIA}" ${EXAMPLE_UNPARSED_ARGUMENTS})
    endif()
    # For jit_runtime (the end of this file): what the example depends on, its shaders among them.
    set_property(GLOBAL APPEND PROPERTY TSLANG_EXAMPLES ${name})
endfunction()

# Headless run tests, run by ctest: add_tslang_example_test(<name> [SUFFIX <suffix>] [APIS <api>...]
# [ARGS <arg>...]) runs <name> with -test (its test mode: a headless device, a fixed number of
# frames at a fixed time step, checks of what it rendered, read back) and -debug on each API (dx12
# and vk unless APIS names others), as the tests <name>.<api> (<name>.<suffix>.<api> with SUFFIX,
# for another set of ARGS), labeled <api>. A test fails on a non-zero exit
# code, or an error line from Donut, NVRHI's validation or the API's (D3D12's, Vulkan's) layer;
# Donut logs every message of Vulkan's validation layer as a warning, so those fail it too.
enable_testing()
# This repository's own tests: on when it is the top-level project, off when another project builds
# it as a subdirectory (see NTG_PROJECT_FILES at the end), whose own tests stay.
if (PROJECT_IS_TOP_LEVEL)
    set(NTG_EXAMPLE_TESTS_DEFAULT ON)
else()
    set(NTG_EXAMPLE_TESTS_DEFAULT OFF)
endif()
option(NTG_EXAMPLE_TESTS "Add the examples' tests" ${NTG_EXAMPLE_TESTS_DEFAULT})
# NO_DEBUG: without -debug (the API's debug layer and NVRHI's validation), for what the installed
# debug layer can't handle.
function(add_tslang_example_test name)
    cmake_parse_arguments(PARSE_ARGV 1 TEST "NO_DEBUG" "SUFFIX" "APIS;ARGS")
    if (ANDROID OR (NOT NTG_EXAMPLE_TESTS AND NOT NTG_PROJECT_FILE))
        return()
    endif()
    if (NOT TEST_APIS)
        set(TEST_APIS dx12 vk)
    endif()
    set(test_name ${name})
    if (TEST_SUFFIX)
        set(test_name ${name}.${TEST_SUFFIX})
    endif()
    set(debug_arg -debug)
    if (TEST_NO_DEBUG)
        set(debug_arg)
    endif()
    foreach(api ${TEST_APIS})
        add_test(NAME ${test_name}.${api}
            COMMAND ${name} -${api} ${debug_arg} -test ${TEST_ARGS}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(${test_name}.${api} PROPERTIES
            FAIL_REGULAR_EXPRESSION "ERROR|Validation Error|D3D12 ERROR|D3D12 CORRUPTION|layerPrefix='Validation'"
            # core/test_check.ts' unsupported: the device lacks a feature the example needs
            SKIP_RETURN_CODE 77
            LABELS ${api}
            TIMEOUT 300)
    endforeach()
endfunction()

include(external/Donut/compileshaders.cmake)

# Port of Donut-Samples' basic_triangle.
donut_compile_shaders_all_platforms(
    TARGET basic_triangle_shaders
    PROJECT_NAME "Basic Triangle"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/basic_triangle.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/basic_triangle.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/basic_triangle
)
add_tslang_example(basic_triangle)
add_tslang_example_test(basic_triangle)

# NRI (NVIDIA Rendering Interface) and NRIFramework, NRISamples' framework, for the examples that
# render with them instead of Donut: core/nri/nri_interop.cpp in a shared library with both, built
# by core/nri/CMakeLists.txt as a project of its own (NRIFramework's imgui, glfw and ShaderMake
# targets would clash with Donut's), its libraries (nri_interop, NRI) put in bin/. On Android,
# built with the same NDK toolchain into libnri_interop.so, which the APKs carry (patched for it: see
# core/nri/CMakeLists.txt), and only for an <example>_apk target that needs it.
include(ExternalProject)
set(NRI_INTEROP_BINARY_DIR "${CMAKE_BINARY_DIR}/nri")
if (WIN32)
    set(NRI_INTEROP_LOCATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/nri_interop.dll")
    set(NRI_INTEROP_LINKED "${NRI_INTEROP_BINARY_DIR}/nri_interop.lib")
else()
    set(NRI_INTEROP_LOCATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/libnri_interop.so")
    set(NRI_INTEROP_LINKED "${NRI_INTEROP_LOCATION}")
endif()
if (ANDROID)
    set(NRI_INTEROP_PLATFORM_ARGS
        -DCMAKE_TOOLCHAIN_FILE=${CMAKE_TOOLCHAIN_FILE}
        -DANDROID_ABI=${ANDROID_ABI}
        -DANDROID_PLATFORM=${ANDROID_PLATFORM}
        -DANDROID_STL=${ANDROID_STL}
        -DCMAKE_MAKE_PROGRAM=${CMAKE_MAKE_PROGRAM}
        # GLFW with an Android platform (patches/glfw-android-platform.patch)
        -DNRI_GLFW_SOURCE_DIR=${CMAKE_CURRENT_SOURCE_DIR}/external/Donut/thirdparty/glfw)
    # nri_interop alone: NRIFramework's ShaderMake, a program for the build machine, doesn't link
    # with the NDK
    set(NRI_INTEROP_BUILD_COMMAND BUILD_COMMAND "${CMAKE_COMMAND}" --build "${NRI_INTEROP_BINARY_DIR}" --target nri_interop)
else()
    set(NRI_INTEROP_PLATFORM_ARGS
        -DCMAKE_C_COMPILER=${CMAKE_C_COMPILER}
        -DCMAKE_CXX_COMPILER=${CMAKE_CXX_COMPILER})
endif()
ExternalProject_Add(nri_interop_build
    SOURCE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/core/nri"
    BINARY_DIR "${NRI_INTEROP_BINARY_DIR}"
    CMAKE_GENERATOR "${CMAKE_GENERATOR}"
    CMAKE_ARGS
        -DCMAKE_BUILD_TYPE=${CMAKE_BUILD_TYPE}
        ${NRI_INTEROP_PLATFORM_ARGS}
        -DNRI_OUTPUT_DIR=${CMAKE_RUNTIME_OUTPUT_DIRECTORY}
        # Basis Universal's transcoder, which the main project fetches (FetchContent, further down: its
        # checkout is there by the time this project configures, at build time) for nri_interop to compile
        # too (texture_compression_basisu_nri, texture_compression_comparison_nri)
        -DBASIS_UNIVERSAL_SOURCE_DIR=${CMAKE_BINARY_DIR}/_deps/basis_universal-src
        # The Agility SDK runtime in bin/D3D12 (see DONUT_D3D_AGILITY_SDK_URL), which nri_interop's D3D12
        # devices use
        -DNRI_D3D_AGILITY_SDK_VERSION=${DONUT_D3D_AGILITY_SDK_VERSION}
    ${NRI_INTEROP_BUILD_COMMAND}
    # its build decides what's out of date (nri_interop.cpp edited, ...)
    BUILD_ALWAYS ON
    EXCLUDE_FROM_ALL ${ANDROID}
    INSTALL_COMMAND ""
    BUILD_BYPRODUCTS "${NRI_INTEROP_LINKED}")
# (OpenXR's loader, built with nri_interop beside it: an OPENXR app's APK packages it)
set(NRI_OPENXR_LOADER "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/${CMAKE_SHARED_LIBRARY_PREFIX}openxr_loader${CMAKE_SHARED_LIBRARY_SUFFIX}")
add_library(nri_interop SHARED IMPORTED)
set_target_properties(nri_interop PROPERTIES IMPORTED_LOCATION "${NRI_INTEROP_LOCATION}")
if (WIN32)
    set_target_properties(nri_interop PROPERTIES IMPORTED_IMPLIB "${NRI_INTEROP_LINKED}")
endif()
add_dependencies(nri_interop nri_interop_build)

# add_tslang_nri_example(<name> [SOURCE <main.ts>] [SHADERS <target>] [DONUT_SHADERS] [<source>...] [MEDIA <folder>...]):
# examples/nri/<name>.ts (or SOURCE's file), rendering with NRI through core/nri/nri_interop.d.ts, the shaders it
# loads, compiled by <target>, Donut's shaders (shaders/framework, donut_shaders: its blit, say) with
# DONUT_SHADERS, the media/ folders it reads (copied beside it, in the APK's assets), and the further sources: modules it imports that need nothing of Donut (core/random.ts; the
# modules it imports, all the way down, are added whether listed or not: core/nri.ts). It links
# nri_interop, and nothing of Donut (TSLANG_CORE_SOURCES, donut_interop_static). On Android, only the app
# (<name>_app, <name>_apk): its window is the activity's.
function(add_tslang_nri_example name)
    cmake_parse_arguments(PARSE_ARGV 1 EXAMPLE "DONUT_SHADERS;OPENXR" "SHADERS;SOURCE" "MEDIA")
    set(main examples/nri/${name}.ts)
    if (EXAMPLE_SOURCE)
        set(main ${EXAMPLE_SOURCE})
    endif()
    # The modules it imports (all the way down: core/nri.ts, which core/nri_swap_chain.ts imports,
    # say) are its sources too, listed or not.
    # (Sources may be absolute: a project's own, from outside this repository, NTG_PROJECT_FILES.
    # A module in this repository is named relative to it, one outside by its absolute path.)
    get_filename_component(main_path "${main}" ABSOLUTE)
    tslang_module_imports("${main_path}" imported)
    foreach(module IN LISTS imported)
        file(RELATIVE_PATH relative "${CMAKE_CURRENT_SOURCE_DIR}" "${module}")
        if (relative MATCHES "^\\.\\./")
            set(relative "${module}")
        endif()
        if (NOT relative IN_LIST EXAMPLE_UNPARSED_ARGUMENTS)
            list(APPEND EXAMPLE_UNPARSED_ARGUMENTS "${relative}")
        endif()
    endforeach()
    tslang_compile_after(${main})
    set(donut_shaders_option)
    if (EXAMPLE_DONUT_SHADERS)
        set(donut_shaders_option DONUT_SHADERS)
    endif()
    if (EXAMPLE_OPENXR)
        list(APPEND donut_shaders_option OPENXR)
    endif()
    if (ANDROID)
        add_tslang_android_app(${name} "${EXAMPLE_MEDIA}" SHADERS ${EXAMPLE_SHADERS} SOURCE ${main} NRI ${donut_shaders_option}
            ${EXAMPLE_UNPARSED_ARGUMENTS})
        if (EXAMPLE_DONUT_SHADERS AND TARGET donut_shaders)
            add_dependencies(${name}_app donut_shaders)
        endif()
        return()
    endif()
    # (compiled once for every example: tslang_module)
    set(modules ${EXAMPLE_UNPARSED_ARGUMENTS})
    list(FILTER modules INCLUDE REGEX "\\.ts$")
    set(sources ${EXAMPLE_UNPARSED_ARGUMENTS})
    list(FILTER sources EXCLUDE REGEX "\\.ts$")
    add_executable(${name} ${main} ${sources})
    if (WIN32)
        # Its arguments and paths are UTF-8.
        target_sources(${name} PRIVATE core/utf8.manifest)
    endif()
    set_target_properties(${name} PROPERTIES LINKER_LANGUAGE CXX)
    target_link_tslang_modules(${name} ${modules})
    target_link_libraries(${name} PRIVATE ${TSLANG_LINK_LIBS} nri_interop)
    if (EXAMPLE_SHADERS)
        add_dependencies(${name} ${EXAMPLE_SHADERS})
    endif()
    if (EXAMPLE_MEDIA)
        add_dependencies(${name} copy_media)
    endif()
    if (EXAMPLE_DONUT_SHADERS AND TARGET donut_shaders)
        add_dependencies(${name} donut_shaders)
    endif()
endfunction()

# basic_triangle with NRI and NRIFramework instead of Donut: basic_triangle's shaders.
add_tslang_nri_example(basic_triangle_nri SHADERS basic_triangle_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(basic_triangle_nri)

# Layer-based multiview with NRI: one draw into both layers of a 2-layer target (golden_line_nri_vr's
# eyes). SV_ViewID needs shader model 6.1, so no DXBC.
donut_compile_shaders(
    TARGET multiview_nri_shaders
    PROJECT_NAME "Multiview NRI"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/multiview_nri.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/multiview_nri.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/multiview_nri/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/multiview_nri/spirv
)
add_tslang_nri_example(multiview_nri SHADERS multiview_nri_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(multiview_nri)
# (the layers multisampled, each averaged into the one-sample target)
add_tslang_example_test(multiview_nri SUFFIX msaa ARGS -msaa 4)

# OpenXR with NRI (core/nri/nri_openxr.cpp): the instance, the session on NRI's Vulkan device, a 2-layer swapchain,
# each eye cleared (left red, right green) and the frames ended; -test reads both layers back. Its default test runs
# with no runtime (XR_RUNTIME_JSON naming a file that isn't there: a desktop runtime such as SteamVR would open
# windows) and passes on the clean refusal; -DNTG_OPENXR_RUNTIME_TESTS=ON adds the run on the system's runtime.
option(NTG_OPENXR_RUNTIME_TESTS "Run the OpenXR examples' tests on the system's OpenXR runtime too" OFF)
add_tslang_nri_example(openxr_nri OPENXR core/nri_frame_ring.ts)
if (NTG_EXAMPLE_TESTS AND NOT ANDROID)
    add_test(NAME openxr_nri.no_runtime.vk COMMAND $<TARGET_FILE:openxr_nri> -vk -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(openxr_nri.no_runtime.vk PROPERTIES LABELS vk TIMEOUT 120
        ENVIRONMENT "XR_RUNTIME_JSON=${CMAKE_BINARY_DIR}/no_such_openxr_runtime.json"
        PASS_REGULAR_EXPRESSION "OpenXR: no runtime")
    if (NTG_OPENXR_RUNTIME_TESTS)
        add_tslang_example_test(openxr_nri APIS vk)
    endif()
    # On the scripted stub runtime (core/nri/openxr_stub.cpp, headless): the session becomes READY half a second
    # in, and -test still renders its frames; the runtime's exit request ends the app.
    set(NTG_XR_STUB_JSON "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/openxr_stub.json")
    add_test(NAME openxr_nri.stub.vk COMMAND $<TARGET_FILE:openxr_nri> -vk -test WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(openxr_nri.stub.vk PROPERTIES LABELS vk TIMEOUT 120
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=500"
        PASS_REGULAR_EXPRESSION "Test PASSED" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse")
    add_test(NAME openxr_nri.stub_exit.vk COMMAND $<TARGET_FILE:openxr_nri> -vk -hiddenWindow 100000
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(openxr_nri.stub_exit.vk PROPERTIES LABELS vk TIMEOUT 60
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200\\;exit_frame=20"
        PASS_REGULAR_EXPRESSION "OpenXR: the runtime asked the app to exit" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse")
    # The controllers: a scripted press of the place button and two pushes of the turn stick reach the app; a
    # runtime that gives no input leaves the session working.
    add_test(NAME openxr_nri.stub_input.vk COMMAND $<TARGET_FILE:openxr_nri> -vk -hiddenWindow 100000
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(openxr_nri.stub_input.vk PROPERTIES LABELS vk TIMEOUT 60
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200\\;press=20\\;turn=40,-80\\;exit_frame=130"
        PASS_REGULAR_EXPRESSION "Input: button[^I]*Input: turn right[^I]*Input: turn left" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse")
    # (the left stick: steering, then faster and slower)
    add_test(NAME openxr_nri.stub_left_stick.vk COMMAND $<TARGET_FILE:openxr_nri> -vk -hiddenWindow 100000
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(openxr_nri.stub_left_stick.vk PROPERTIES LABELS vk TIMEOUT 60
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200\\;steer=20,-60\\;pace=100,-140\\;exit_frame=190"
        PASS_REGULAR_EXPRESSION "Input: steer right[^I]*Input: steer left[^I]*Input: faster[^I]*Input: slower" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse")
    add_test(NAME openxr_nri.stub_no_input.vk COMMAND $<TARGET_FILE:openxr_nri> -vk -test WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(openxr_nri.stub_no_input.vk PROPERTIES LABELS vk TIMEOUT 120
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200\\;no_input=1"
        PASS_REGULAR_EXPRESSION "OpenXR: no controller input.*Test PASSED" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse")
    # The headset on the second GPU (skipped where there is only one): the device is made on it; and when the runtime
    # doesn't say so before the device is made, the session says which GPU it wants.
    add_test(NAME openxr_nri.stub_gpu.vk COMMAND $<TARGET_FILE:openxr_nri> -vk -test WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(openxr_nri.stub_gpu.vk PROPERTIES LABELS vk TIMEOUT 120
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200\\;gpu=1"
        PASS_REGULAR_EXPRESSION "OpenXR: the headset is on .*Test PASSED" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse"
        SKIP_REGULAR_EXPRESSION "OpenXR stub: no GPU 1")
    add_test(NAME openxr_nri.stub_gpu_unanswered.vk COMMAND $<TARGET_FILE:openxr_nri> -vk -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(openxr_nri.stub_gpu_unanswered.vk PROPERTIES LABELS vk TIMEOUT 120
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200\\;gpu=1\\;gpu_early_fail=1"
        PASS_REGULAR_EXPRESSION "OpenXR: the headset wants .+, not the device's .+" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse"
        SKIP_REGULAR_EXPRESSION "OpenXR stub: no GPU 1")
endif()

# golden_line with NRI instead of Donut and NVRHI (a staged port; the Donut-free generators of
# examples/golden_line are shared).
# (Donut's blit, shaders/framework, fills the train's textures' mip chains as Donut's TextureCache does.)
# (the soundtrack: the Donut example's, played by core/audio_output.cpp on miniaudio, in nri_interop)
add_tslang_nri_example(golden_line_nri SOURCE examples/golden_line_nri/golden_line_nri.ts SHADERS golden_line_shaders DONUT_SHADERS
    core/nri_frame_ring.ts core/nri_swap_chain.ts core/nri_donut_blit.ts core/nri_gpu_profiler.ts core/text_format.ts
    MEDIA golden_line fonts/OpenSans)
add_tslang_example_test(golden_line_nri)
# (the lake by the opening, from above: the water and its mirror)
add_tslang_example_test(golden_line_nri SUFFIX lake ARGS -eye 200 30 1500 -target 260 -5 1800)
# (a tunnel portal in its cutting, the track into it; a town at dusk, its lamps lit)
add_tslang_example_test(golden_line_nri SUFFIX tunnel ARGS -eye -42 2.5 2850 -target -45.3 1 2901)
add_tslang_example_test(golden_line_nri SUFFIX town ARGS -time 0.8 -eye -12 8 5050 -target -72 2 5160)
# (the train beside the line by day, its engine nearest; and from behind at dusk, its windows lit)
add_tslang_example_test(golden_line_nri SUFFIX train ARGS -clock 0 -trainz 1120 -eye 24 1.5 1128 -target 12 0.5 1098)
add_tslang_example_test(golden_line_nri SUFFIX train_dusk ARGS -clock 0 -time 0.8 -trainz 1120 -eye 25 3 990 -target 18 1 1030)
add_tslang_example_test(golden_line_nri SUFFIX seat ARGS -clock 0 -shot seat)
add_tslang_example_test(golden_line_nri SUFFIX cab ARGS -clock 0 -shot cab)
# (the HUD and the settings panel, ImGui: every part of the HUD shown at once)
add_tslang_example_test(golden_line_nri SUFFIX hud ARGS -clock 0 -hud)

# The ride's sound alone, rendered offline: no window, no graphics, no sound card.
if (NOT ANDROID)
    add_tslang_nri_example(golden_line_sound_test SOURCE examples/golden_line/golden_line_sound_test.ts)
    # (its loudness second by second, every node wired by hand, and the ride played in real time on no output)
    add_test(NAME golden_line_sound_test.ride COMMAND golden_line_sound_test -test)
    add_test(NAME golden_line_sound_test.nodes COMMAND golden_line_sound_test -nodes -test)
    add_test(NAME golden_line_sound_test.realtime COMMAND golden_line_sound_test -realtime -seconds 10)
    set_tests_properties(golden_line_sound_test.ride golden_line_sound_test.nodes golden_line_sound_test.realtime PROPERTIES
        PASS_REGULAR_EXPRESSION "Test PASSED" TIMEOUT 180)
endif()

# core/sound_synth.ts's sounds: their loudness, and played in real time on no output.
if (NOT ANDROID)
    add_tslang_nri_example(sound_synth_test)
    add_test(NAME sound_synth_test.levels COMMAND sound_synth_test)
    add_test(NAME sound_synth_test.realtime COMMAND sound_synth_test -realtime)
    set_tests_properties(sound_synth_test.levels sound_synth_test.realtime PROPERTIES PASS_REGULAR_EXPRESSION "Test PASSED" TIMEOUT 60)
endif()

# erg: riding a giant burrower over dunes, in a window or a headset (docs/erg.md). Its ground and its ride, checked
# without a window or graphics:
if (NOT ANDROID)
    add_tslang_nri_example(erg_ride_test SOURCE examples/erg/erg_ride_test.ts)
    foreach(case dunes surface cruise straight slalom wander auto circle stop uturn size clear shapes parts parts_steady tread spray dust rates hitch pause far script vignette rider)
        add_test(NAME erg_ride_test.${case} COMMAND erg_ride_test ${case})
        set_tests_properties(erg_ride_test.${case} PROPERTIES PASS_REGULAR_EXPRESSION "Test PASSED" TIMEOUT 120)
    endforeach()
endif()

donut_compile_shaders(
    TARGET erg_shaders
    PROJECT_NAME "erg"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/erg.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/erg.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/erg_output.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/erg_sand.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/erg_creature.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/erg_spray.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/erg_dust.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/erg_shadow.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/erg_ground.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/erg_common.hlsli
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/erg/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/erg/spirv
)
if (NOT ANDROID)
    add_tslang_nri_example(erg SOURCE examples/erg/erg.ts SHADERS erg_shaders OPENXR core/text_format.ts)
endif()
# (its sand alone)
if (NOT ANDROID)
    add_tslang_nri_example(erg_sand_test SOURCE examples/erg/erg_sand_test.ts SHADERS erg_shaders)
endif()
foreach(case press slide fade stand reenter far mound mound_far show)
    add_tslang_example_test(erg_sand_test SUFFIX ${case} ARGS -case ${case})
endforeach()
add_tslang_example_test(erg)
add_tslang_example_test(erg SUFFIX msaa1 ARGS -msaa 1)
# (from the deck back along the body in a tight turn, what is under its plates in a loud colour: none of it is seen)
add_tslang_example_test(erg SUFFIX body_gaps ARGS -script circle -frames 500 -rideSteps 6 -look 180 -12 -showHide)
# (over a dune, from beside the trail, the dust that takes itself to be under the sand in a loud colour: none of it is seen)
add_tslang_example_test(erg SUFFIX dust_buried ARGS -script straight -frames 600 -rideSteps 6 -start 528 300 90 -from 60 40 -90 -look -90 -20 -noSpray -showBuried)
# (the sand as the ride left it: under the body and for 8 s behind it; for 50 s; and the way back beside the way out)
add_tslang_example_test(erg SUFFIX sand_straight ARGS -script straight -frames 3600 -sandCheck straight)
# (frames as long as the ride takes: six of its steps, two of the sand's)
add_tslang_example_test(erg SUFFIX sand_slow ARGS -script straight -frames 900 -rideSteps 6 -sandCheck straight)
add_tslang_example_test(erg SUFFIX sand_uturn APIS vk ARGS -script uturn -frames 1200 -rideSteps 6 -sandCheck uturn)
# (the dunes' shadows against a walk over the dunes: after a ride of 480 m, and far out; the same before and after the
# camera moved on; the trail's own)
add_tslang_example_test(erg SUFFIX light ARGS -script straight -start 0 0 90 -frames 600 -rideSteps 6 -lightCheck dunes)
add_tslang_example_test(erg SUFFIX light_far ARGS -script straight -start 400000 400000 90 -frames 30 -lightCheck dunes)
add_tslang_example_test(erg SUFFIX light_still ARGS -script straight -start 0 0 90 -frames 400 -rideSteps 6 -lightCheck still)
# (and from each frame to the next)
add_tslang_example_test(erg SUFFIX light_steady ARGS -script straight -start 0 0 90 -frames 700 -rideSteps 6 -lightCheck steady)
# (behind the tail it is shallow: a low sun from its side)
add_tslang_example_test(erg SUFFIX light_trench ARGS -script straight -start 0 0 90 -frames 700 -rideSteps 6 -sun 9 180 -dunes 0 -lightCheck trench)
add_tslang_example_test(erg SUFFIX far ARGS -start 400000 400000 0)
# (from 120 m up, over all four rings of the ground)
add_tslang_example_test(erg SUFFIX high ARGS -eye 0 120 0 -target 800 0 300 -fov 75)
add_tslang_example_test(erg SUFFIX high_back ARGS -eye 0 120 0 -target -800 0 -300 -fov 75)
# (-vrSim: both eyes in one pass)
add_tslang_example_test(erg SUFFIX vrsim APIS vk ARGS -vrSim)
# (the vignette held at its strongest: the corners black, the deck as it was)
add_tslang_example_test(erg SUFFIX vignette APIS vk ARGS -vrSim -vignette 1 -vignetteHold 1 -fov 120)
if (NTG_EXAMPLE_TESTS AND NOT ANDROID AND Python3_FOUND)
    # Each eye against the plain render from where it is: the same bytes with the eyes in one place, near enough apart,
    # and with a headset's angles.
    function(add_erg_eye_test name)
        add_test(NAME erg.${name}.vk
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_eye_compare.py" $<TARGET_FILE:erg> --api vk ${ARGN}
                -- -script cruise -vignette 0
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(erg.${name}.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 300)
    endfunction()
    # A ride long enough to see ground built on the way (150 m), against the same with all of it built afresh.
    foreach (api dx12 vk)
        add_test(NAME erg.stream.${api}
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/erg_stream_check.py" $<TARGET_FILE:erg> --api ${api}
                --frames 1500 -- -script straight -start 90 0 90
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(erg.stream.${api} PROPERTIES PROCESSORS 2 SKIP_RETURN_CODE 77 LABELS ${api} TIMEOUT 300)
    endforeach()
    # (PROCESSORS: how many programs a test runs at once)
    # A dune before the creature came and after, from a still camera over its trail.
    foreach (api dx12 vk)
        add_test(NAME erg.sand_look.${api}
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/erg_sand_look.py" $<TARGET_FILE:erg> --api ${api}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(erg.sand_look.${api} PROPERTIES PROCESSORS 4 SKIP_RETURN_CODE 77 LABELS ${api} TIMEOUT 300)
        # (with the spray and without it)
        add_test(NAME erg.spray_look.${api}
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/erg_spray_look.py" $<TARGET_FILE:erg> --api ${api}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(erg.spray_look.${api} PROPERTIES PROCESSORS 4 SKIP_RETURN_CODE 77 LABELS ${api} TIMEOUT 300)
        # (with the creature's shadow and without it)
        add_test(NAME erg.light_look.${api}
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/erg_light_look.py" $<TARGET_FILE:erg> --api ${api}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(erg.light_look.${api} PROPERTIES PROCESSORS 3 SKIP_RETURN_CODE 77 LABELS ${api} TIMEOUT 300)
        # (the shadows where the picture shows them)
        add_test(NAME erg.shadow_look.${api}
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/erg_shadow_look.py" $<TARGET_FILE:erg> --api ${api}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(erg.shadow_look.${api} PROPERTIES PROCESSORS 4 SKIP_RETURN_CODE 77 LABELS ${api} TIMEOUT 300)
        # (the creature's stone, near and far)
        add_test(NAME erg.creature_look.${api}
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/erg_creature_look.py" $<TARGET_FILE:erg> --api ${api}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(erg.creature_look.${api} PROPERTIES PROCESSORS 4 SKIP_RETURN_CODE 77 LABELS ${api} TIMEOUT 300)
        # (the dust: with it and without it)
        add_test(NAME erg.dust_look.${api}
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/erg_dust_look.py" $<TARGET_FILE:erg> --api ${api}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(erg.dust_look.${api} PROPERTIES PROCESSORS 3 SKIP_RETURN_CODE 77 LABELS ${api} TIMEOUT 300)
        # (two places under the same sky)
        add_test(NAME erg.horizon.${api}
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/erg_horizon.py" $<TARGET_FILE:erg> --api ${api}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(erg.horizon.${api} PROPERTIES PROCESSORS 2 SKIP_RETURN_CODE 77 LABELS ${api} TIMEOUT 300)
    endforeach()
    # (beside the creature, its deck near)
    set(erg_view --eye -14 11 6 --target 20 7 -8)
    add_erg_eye_test(vrsim_ipd0 --ipd 0 --tolerance 0 --max-bad 0 ${erg_view})
    add_erg_eye_test(vrsim_eyes --ipd 0.063 --max-bad 0.01 ${erg_view})
    add_erg_eye_test(vrsim_fov --ipd 0 --size 1080 720 --fov -45 26.565051177 45 -45 -26.565051177 45 45 -45 --tolerance 2
        --max-bad 0.001 --eye -14 9 6 --target 20 9 -8)
endif()
# -vr on the scripted stub runtime (core/nri/openxr_stub.cpp, headless), and with none
if (NTG_EXAMPLE_TESTS AND NOT ANDROID)
    set(NTG_XR_STUB_JSON "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/openxr_stub.json")
    # <name> <the stub's script> <what it must print> <the arguments>
    function(add_erg_vr_test name script expect)
        string(REPLACE ";" "\\;" script "${script}")
        add_test(NAME erg.${name}.vk COMMAND $<TARGET_FILE:erg> -vk -vr ${ARGN} WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(erg.${name}.vk PROPERTIES LABELS vk TIMEOUT 120
            ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=${script}"
            PASS_REGULAR_EXPRESSION "${expect}"
            FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse;Test FAILED;Validation Error")
    endfunction()
    add_erg_vr_test(vr_stub "ready_ms=1500" "Test PASSED" -test)
    # (nothing of the sand moves or fades while the ride is held)
    add_erg_vr_test(sand_held "ready_ms=200;unfocus_frame=400;refocus_frame=700" "Test PASSED" -test -frames 900 -script circle -sandCheck held)
    add_erg_vr_test(vr_msaa1 "ready_ms=500" "the mirror matches.*Test PASSED" -test -msaa 1 -windowSize 512 512)
    add_erg_vr_test(vr_mirror "ready_ms=500" "the mirror matches.*Test PASSED" -test -windowSize 512 512)
    add_erg_vr_test(vr_nomirror "ready_ms=500" "Mirror: 0 frames presented.*Test PASSED" -test -nomirror)
    add_erg_vr_test(vr_scale "ready_ms=500" "images of 256 x 256 an eye.*Test PASSED" -test -scale 0.5)
    add_erg_vr_test(vr_exit "ready_ms=200;exit_frame=30" "OpenXR: the runtime asked the app to exit" -hiddenWindow 100000)
    add_test(NAME erg.vr_no_runtime.vk COMMAND $<TARGET_FILE:erg> -vk -vr -test WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(erg.vr_no_runtime.vk PROPERTIES LABELS vk TIMEOUT 120
        ENVIRONMENT "XR_RUNTIME_JSON=${CMAKE_BINARY_DIR}/no_such_openxr_runtime.json" PASS_REGULAR_EXPRESSION "OpenXR: no runtime")
    if (Python3_FOUND)
        # The ride as the headset shows it (tools/erg_pose_check.py): <name> <the stub's script> <the checker's arguments>
        # <frames> <the example's>
        function(add_erg_pose_test name script expect frames)
            string(REPLACE ";" "\\;" script "${script}")
            add_test(NAME erg.${name}.vk
                COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/erg_pose_check.py" $<TARGET_FILE:erg> ${expect}
                    -- -vk -vr -poseDump -hiddenWindow ${frames} ${ARGN}
                WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
            set_tests_properties(erg.${name}.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 180
                ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=${script}")
        endfunction()
        add_erg_pose_test(vr_stub_ride "ready_ms=200" "" 1300 -script wander)
        add_erg_pose_test(vr_stub_steer "ready_ms=200;pace=60;steer=450,-650" "--steered;--faster=8.5" 1000)
        add_erg_pose_test(vr_stub_turn "ready_ms=200;turn=60,120,-180" "--turns=-30,-30,30" 500)
        # (a push while the ride is held turns nothing, then or after)
        add_erg_pose_test(vr_stub_unfocus "ready_ms=200;unfocus_frame=400;refocus_frame=500;turn=450" "--paused;400;500" 900 -script circle)
        add_erg_pose_test(vr_stub_no_input "ready_ms=200;no_input=1" "--auto" 1000)
        add_erg_pose_test(vr_stub_recentre "ready_ms=200;recentre_frame=60" "" 500)
        # (the headset put on after the session began: the head's place is the one it has then)
        add_erg_pose_test(vr_stub_late "ready_ms=200;move_frame=30;focus_frame=60" "--away;30;--paused;0;60" 500)
        # (the player walks off, and presses the button)
        add_erg_pose_test(vr_stub_button "ready_ms=200;move_frame=60;press=120" "--away;60" 500)
    endif()
endif()

# golden_line_nri_vr: a copy of golden_line_nri, to become the ride on a standalone Meta Quest (OpenXR).
add_tslang_nri_example(golden_line_nri_vr SOURCE examples/golden_line_nri_vr/golden_line_nri_vr.ts SHADERS golden_line_shaders DONUT_SHADERS OPENXR
    core/nri_frame_ring.ts core/nri_swap_chain.ts core/nri_donut_blit.ts core/nri_gpu_profiler.ts core/text_format.ts
    MEDIA golden_line fonts/OpenSans)
add_tslang_example_test(golden_line_nri_vr)
# -vrSim: both eyes in one multiview pass, side by side (Vulkan): the ride; the lake view with the eyes
# together (-ipd 0: the halves identical); each eye against the plain render from its position (within 3% of
# the pixels: the grass is placed once for both eyes, from behind them, where the plain render places its own)
add_tslang_example_test(golden_line_nri_vr SUFFIX vrsim APIS vk ARGS -vrSim)
add_tslang_example_test(golden_line_nri_vr SUFFIX vrsim_ipd0 APIS vk ARGS -vrSim -ipd 0 -clock 0 -eye 200 30 1500 -target 260 -5 1800)
if (NTG_EXAMPLE_TESTS AND NOT ANDROID)
    add_test(NAME golden_line_nri_vr.vrsim_eyes.vk
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_eye_compare.py" $<TARGET_FILE:golden_line_nri_vr>
            --api vk --ipd 1 --max-bad 0.03 --eye -42 2.5 2850 --target -45.3 1 2901 -- -clock 0 -msaa 1
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vrsim_eyes.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 600)
    # (the train beside the line, its steam and the plume's shadow drawn for each eye; within 5%: the plume is also
    # prepared once, from between the eyes)
    add_test(NAME golden_line_nri_vr.vrsim_eyes_train.vk
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_eye_compare.py" $<TARGET_FILE:golden_line_nri_vr>
            --api vk --ipd 1 --max-bad 0.05 --eye 24 1.5 1128 --target 12 0.5 1098 -- -clock 0 -trainz 1120 -msaa 1
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vrsim_eyes_train.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 600)
    # (-ipd 0 beside the train: each eye the same bytes as the plain render; the cascades fitted as for it)
    add_test(NAME golden_line_nri_vr.vrsim_exact_train.vk
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_eye_compare.py" $<TARGET_FILE:golden_line_nri_vr>
            --api vk --ipd 0 --max-bad 0 --tolerance 0 --eye 24 1.5 1128 --target 12 0.5 1098 -- -clock 0 -trainz 1120 -msaa 1
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vrsim_exact_train.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 600)
    # (the eyes' own angles, asymmetric as a headset's: each eye a crop of one plain render holding both; the same
    # angles for both eyes, their crops at its column 0, then the right eye mirrored, its crop 180 columns in: the
    # shadows' per-pixel noise differs there)
    add_test(NAME golden_line_nri_vr.vrsim_fov.vk
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_eye_compare.py" $<TARGET_FILE:golden_line_nri_vr>
            --api vk --ipd 0 --size 1080 720 --fov -45 26.565051177 45 -45 -45 26.565051177 45 -45 --tolerance 2 --max-bad 0.001
            --eye -42 2.5 2850 --target -45.3 2.5 2901 -- -clock 0 -msaa 1
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vrsim_fov.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 600)
    # (the same beside the train, its steam up: within 3%, the steam's screen-space field made once for the frustum
    # holding both eyes, sampled at each eye's own screen position)
    add_test(NAME golden_line_nri_vr.vrsim_fov_train.vk
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_eye_compare.py" $<TARGET_FILE:golden_line_nri_vr>
            --api vk --ipd 0 --size 1080 720 --fov -45 26.565051177 45 -45 -45 26.565051177 45 -45 --tolerance 2 --max-bad 0.03
            --eye 24 1.5 1128 --target 12 1.5 1098 -- -clock 0 -trainz 1120 -msaa 1
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vrsim_fov_train.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 600)
    add_test(NAME golden_line_nri_vr.vrsim_fov_mirrored.vk
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_eye_compare.py" $<TARGET_FILE:golden_line_nri_vr>
            --api vk --ipd 0 --size 1080 720 --fov -45 26.565051177 45 -45 -26.565051177 45 45 -45 --tolerance 2 --max-bad 0.005
            --eye -42 2.5 2850 --target -45.3 2.5 2901 -- -clock 0 -msaa 1
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vrsim_fov_mirrored.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 600)
    # (the window seat: the head carried by the coach without its roll, -vrPoseDump's lines over 300 frames)
    add_test(NAME golden_line_nri_vr.vrsim_seat.vk
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_pose_check.py" $<TARGET_FILE:golden_line_nri_vr>
            -- -vk -vrSim -vrSimSeat -shot seat -hiddenWindow 300 -vrPoseDump
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vrsim_seat.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 600)
    # (the head turned 30 degrees left and 10 down from a level anchor)
    add_test(NAME golden_line_nri_vr.vrsim_head.vk
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_eye_compare.py" $<TARGET_FILE:golden_line_nri_vr>
            --api vk --ipd 0 --head 30 -10 --tolerance 2 --max-bad 0.001
            --eye -42 2.5 2850 --target -45.3 2.5 2901 -- -clock 0 -msaa 1
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vrsim_head.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 600)
endif()
add_tslang_example_test(golden_line_nri_vr SUFFIX vrsim_train APIS vk ARGS -vrSim -ipd 0 -clock 0 -trainz 1120 -eye 24 1.5 1128 -target 12 0.5 1098)
# -vr (OpenXR, the window seat in the headset): with no runtime (XR_RUNTIME_JSON naming a file that isn't there) it
# says so and stops; on the system's runtime only with -DNTG_OPENXR_RUNTIME_TESTS=ON (SteamVR would open windows)
if (NTG_EXAMPLE_TESTS AND NOT ANDROID)
    add_test(NAME golden_line_nri_vr.vr_no_runtime.vk COMMAND $<TARGET_FILE:golden_line_nri_vr> -vk -vr -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vr_no_runtime.vk PROPERTIES LABELS vk TIMEOUT 120
        ENVIRONMENT "XR_RUNTIME_JSON=${CMAKE_BINARY_DIR}/no_such_openxr_runtime.json"
        PASS_REGULAR_EXPRESSION "OpenXR: no runtime")
    if (NTG_OPENXR_RUNTIME_TESTS)
        add_tslang_example_test(golden_line_nri_vr SUFFIX vr APIS vk ARGS -vr)
    endif()
    # On the scripted stub runtime (core/nri/openxr_stub.cpp): -vr's frames (READY 5 s in, after the loading), the seat held
    # through a system recentre of LOCAL (the head offset and turned in it, then jumped), and -profile's lines
    set(NTG_XR_STUB_JSON "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/openxr_stub.json")
    add_test(NAME golden_line_nri_vr.vr_stub.vk COMMAND $<TARGET_FILE:golden_line_nri_vr> -vk -vr -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vr_stub.vk PROPERTIES LABELS vk TIMEOUT 300
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=5000"
        PASS_REGULAR_EXPRESSION "Test PASSED" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse;Test FAILED")
    add_test(NAME golden_line_nri_vr.vr_stub_recentre.vk
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_pose_check.py" $<TARGET_FILE:golden_line_nri_vr>
            -- -vk -vr -hiddenWindow 300 -vrPoseDump
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vr_stub_recentre.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 600
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200\\;recentre_frame=60")
    add_test(NAME golden_line_nri_vr.vr_stub_profile.vk COMMAND $<TARGET_FILE:golden_line_nri_vr> -vk -vr -hiddenWindow 300 -profile
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vr_stub_profile.vk PROPERTIES LABELS vk TIMEOUT 600
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200"
        PASS_REGULAR_EXPRESSION "Profile: frame" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse")
    # The places (tools/vr_places_check.py, on the stub): <name> <the stub's script> <the checker's arguments> <the
    # example's>
    function(add_vr_places_test name script expect)
        add_test(NAME golden_line_nri_vr.${name}.vk
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_places_check.py" $<TARGET_FILE:golden_line_nri_vr>
                ${expect} -- -vk -vr -nosound -vrPoseDump ${ARGN}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        string(REPLACE ";" "\\;" script "${script}")
        set_tests_properties(golden_line_nri_vr.${name}.vk PROPERTIES SKIP_RETURN_CODE 77 LABELS vk TIMEOUT 600
            ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=${script}")
    endfunction()
    # (each place, held)
    add_vr_places_test(vr_stub_cab "ready_ms=200" "--expect=1" -hiddenWindow 300 -shot cab)
    add_vr_places_test(vr_stub_lineside "ready_ms=200" "--expect=2" -hiddenWindow 300 -shot trackside)
    # (the right stick pushed right twice, then left: 30 degrees each, about the head)
    add_vr_places_test(vr_stub_turn "ready_ms=200;turn=60,120,-180" "--expect=0;--turns=-30,-30,30" -hiddenWindow 260)
    # (the button: through the places and back; pressed again inside the fade, ignored; the focus lost inside the
    # fade; the system's recentre in the cab, the player back in the cab; the train gone by at the lineside, the player
    # set down ahead of it; -vrFade 0: black, every pixel)
    add_vr_places_test(vr_stub_places "ready_ms=200;press=60,200,340" "--expect=0,1,2,0" -hiddenWindow 700)
    add_vr_places_test(vr_stub_press_twice "ready_ms=200;press=20,23" "--expect=0,1" -hiddenWindow 200)
    add_vr_places_test(vr_stub_fade_unfocus "ready_ms=200;press=60;unfocus_frame=66;refocus_frame=120" "--expect=0,1;--held=68,119" -hiddenWindow 260)
    # (the button and the stick held while the focus comes back: nothing until they are let go; the train standing in
    # a tunnel, the lineside asked for: the train sent on to where one can stand; -trainz there, which never sends it
    # on: the view comes back all the same)
    add_vr_places_test(vr_stub_held "ready_ms=200;turn=110;press=116;unfocus_frame=60;refocus_frame=118" "--expect=0" -hiddenWindow 260)
    add_vr_places_test(vr_stub_standing "ready_ms=200;press=60" "--expect=1,2;--standing;--sent=150" -hiddenWindow 700 -shot cab -base 7350 -speed 0)
    add_vr_places_test(vr_stub_never_there "ready_ms=200;press=20" "--expect=2,0;--standing" -hiddenWindow 1200 -shot trackside -trainz 7350)
    add_vr_places_test(vr_stub_cab_recentre "ready_ms=200;press=60;recentre_frame=200" "--expect=0,1" -hiddenWindow 300)
    add_vr_places_test(vr_stub_passed "ready_ms=200" "--expect=2;--jumps=1" -hiddenWindow 1200 -shot trackside -speed 36)
    add_test(NAME golden_line_nri_vr.vr_black.vk COMMAND $<TARGET_FILE:golden_line_nri_vr> -vk -vr -test -vrFade 0
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vr_black.vk PROPERTIES LABELS vk TIMEOUT 300
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=5000"
        PASS_REGULAR_EXPRESSION "Test PASSED" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse;Test FAILED")
    # The window's mirror of the left eye (512 x 512 on the stub): the same pixels in a window of its size, and the
    # middle of them in a wide or a tall one; off with -nomirror; left out while the window is minimised, the
    # headset's frames going on.
    foreach (mirror "vr_mirror 512 512" "vr_mirror_wide 512 256" "vr_mirror_tall 256 512")
        separate_arguments(mirror)
        list(GET mirror 0 name)
        list(GET mirror 1 width)
        list(GET mirror 2 height)
        add_test(NAME golden_line_nri_vr.${name}.vk
            COMMAND $<TARGET_FILE:golden_line_nri_vr> -vk -vr -test -windowSize ${width} ${height}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line_nri_vr.${name}.vk PROPERTIES LABELS vk TIMEOUT 300
            ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=5000"
            PASS_REGULAR_EXPRESSION "the mirror matches.*Test PASSED" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse;Test FAILED")
    endforeach()
    # (a window that can only wait for the monitor, which would hold the headset to its rate: no mirror)
    add_test(NAME golden_line_nri_vr.vr_mirror_waits.vk
        COMMAND $<TARGET_FILE:golden_line_nri_vr> -vk -vr -nosound -mirrorForceVsync -hiddenWindow 60
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vr_mirror_waits.vk PROPERTIES LABELS vk TIMEOUT 300
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200"
        PASS_REGULAR_EXPRESSION "The window waits for the monitor: no mirror.*Mirror: 0 frames presented" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse")
    add_test(NAME golden_line_nri_vr.vr_nomirror.vk
        COMMAND $<TARGET_FILE:golden_line_nri_vr> -vk -vr -nosound -nomirror -hiddenWindow 60
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line_nri_vr.vr_nomirror.vk PROPERTIES LABELS vk TIMEOUT 300
        ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200"
        PASS_REGULAR_EXPRESSION "Mirror: 0 frames presented" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse")
    if (WIN32)
        add_test(NAME golden_line_nri_vr.vr_mirror_minimised.vk
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/vr_mirror_minimise.py" $<TARGET_FILE:golden_line_nri_vr>
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line_nri_vr.vr_mirror_minimised.vk PROPERTIES LABELS vk TIMEOUT 300
            ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200")
        # run_golden_line_steamvr.bat, on this build's folder: the ride starts, with the arguments given
        file(TO_NATIVE_PATH "${CMAKE_CURRENT_SOURCE_DIR}/run_golden_line_steamvr.bat" steamvr_script)
        add_test(NAME golden_line_nri_vr.vr_script.vk COMMAND "${steamvr_script}" -test
            WORKING_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR})
        set_tests_properties(golden_line_nri_vr.vr_script.vk PROPERTIES LABELS vk TIMEOUT 300
            ENVIRONMENT "D=${CMAKE_RUNTIME_OUTPUT_DIRECTORY};XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=ready_ms=200"
            PASS_REGULAR_EXPRESSION "desktop settings.*Test PASSED" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse;Test FAILED")
    endif()
    # -vr's settings, by the line it says them in (on the stub, whose eyes are 512 x 512): <name> <the stub's script>
    # <the line> <the example's arguments>
    function(add_vr_line_test name script line)
        add_test(NAME golden_line_nri_vr.${name}.vk
            COMMAND $<TARGET_FILE:golden_line_nri_vr> -vk -vr -nosound -hiddenWindow 30 ${ARGN}
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        string(REPLACE ";" "\\;" script "${script}")
        set_tests_properties(golden_line_nri_vr.${name}.vk PROPERTIES LABELS vk TIMEOUT 300
            ENVIRONMENT "XR_RUNTIME_JSON=${NTG_XR_STUB_JSON};NTG_XR_STUB=${script}"
            PASS_REGULAR_EXPRESSION "${line}" FAIL_REGULAR_EXPRESSION "DebugAllocator;OpenXR stub: misuse")
    endfunction()
    # (the full settings at the headset's size; the Quest's with -mobile; above 1 supersampled, up to the runtime's
    # largest image)
    add_vr_line_test(vr_settings_default "ready_ms=200" "images of 512 x 512 an eye, desktop settings")
    add_vr_line_test(vr_settings_mobile "ready_ms=200" "images of 307 x 307 an eye, mobile settings" -mobile)
    add_vr_line_test(vr_settings_mobile_scale "ready_ms=200" "images of 512 x 512 an eye, mobile settings" -mobile -scale 1)
    add_vr_line_test(vr_settings_supersampled "ready_ms=200" "images of 768 x 768 an eye, desktop settings" -scale 1.5)
    add_vr_line_test(vr_settings_max "ready_ms=200;max_size=600" "images of 600 x 600 an eye, desktop settings" -scale 2)
endif()

# Port of Donut-Samples' meshlets. D3D11 has no mesh shaders, so no DXBC.
donut_compile_shaders(
    TARGET meshlets_shaders
    PROJECT_NAME "Meshlets"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/meshlets.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/meshlets.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/meshlets/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/meshlets/spirv
    SHADERMAKE_OPTIONS_SPIRV "--spirvExt SPV_EXT_mesh_shader"
)
add_tslang_example(meshlets)
add_tslang_example_test(meshlets)
# meshlets with NRI and NRIFramework instead of Donut: meshlets' shaders.
add_tslang_nri_example(meshlets_nri SHADERS meshlets_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(meshlets_nri)

# Port of Donut-Samples' shader_specializations. Specialization constants are Vulkan-only.
donut_compile_shaders(
    TARGET shader_specializations_shaders
    PROJECT_NAME "Shader Specializations"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/shader_specializations.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/shader_specializations.hlsl
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/shader_specializations/spirv
)
add_tslang_example(shader_specializations)
add_tslang_example_test(shader_specializations)

# Port of Donut-Samples' headless: compute only, no window.
donut_compile_shaders_all_platforms(
    TARGET headless_shaders
    PROJECT_NAME "Headless"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/headless.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/headless.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/headless
)
# core/nvrhi.ts, NVRHI's interfaces called directly, and the modules it is made of: the layouts of
# the C++ ABI are core/nvrhi_abi.<os>.ts and the classes core/nvrhi_classes.<os>.ts (generated by
# tools/gen_nvrhi_classes.py), the files its imports take for the target (MSVC's on Windows, the
# Itanium ABI of Android's clang on Android).
if (WIN32)
    set(NVRHI_ABI_OS win32)
else()
    set(NVRHI_ABI_OS linux)
endif()
set(NVRHI_TS_SOURCES core/nvrhi_types.ts core/nvrhi_abi.${NVRHI_ABI_OS}.ts core/nvrhi_classes.${NVRHI_ABI_OS}.ts core/nvrhi.ts)
# tslang has no @cpp struct returns for 32-bit ARM (the Itanium ABI there returns them another
# way than x86-64 and AArch64), so armeabi-v7a has no core/nvrhi.ts: no headless or nvrhi_direct.
if (ANDROID AND CMAKE_ANDROID_ARCH_ABI STREQUAL "armeabi-v7a")
    set(NVRHI_DIRECT_BUILDS OFF)
else()
    set(NVRHI_DIRECT_BUILDS ON)
endif()

# It calls NVRHI directly through core/nvrhi.ts where the build can (MSVC, Android), as headless.cpp
# does, and through Donut's wrappers elsewhere or with -donut: headless.<api> tests the one path,
# headless.donut.<api> the other.
if (NVRHI_DIRECT_BUILDS)
    add_tslang_example(headless ${NVRHI_TS_SOURCES})
endif()
if (NOT ANDROID AND NTG_EXAMPLE_TESTS)
    set(headless_result "[\r\n]+Expected result: [0-9]+, computed result: [0-9]+[\r\n]+Test PASSED")
    if (MSVC)
        set(headless_path "Calling NVRHI directly \\(core/nvrhi\\.ts\\)\\.")
    else()
        set(headless_path "Calling NVRHI through Donut's wrappers\\.")
    endif()
    foreach(api dx12 vk)
        add_test(NAME headless.${api} COMMAND headless -${api} -debug WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(headless.${api} PROPERTIES PASS_REGULAR_EXPRESSION "${headless_path}${headless_result}"
            LABELS ${api} TIMEOUT 120)
        add_test(NAME headless.donut.${api} COMMAND headless -${api} -debug -donut WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(headless.donut.${api} PROPERTIES
            PASS_REGULAR_EXPRESSION "Calling NVRHI through Donut's wrappers\\.${headless_result}" LABELS ${api} TIMEOUT 120)
    endforeach()
endif()

# Not a port: a headless test of core/nvrhi.ts, NVRHI's interfaces called directly through their
# vtables (tslang @cpp classes), under MSVC's ABI or Android's (tools/gen_nvrhi_classes.py
# generates both). On Android it runs through adb shell, as headless does. It runs on D3D12 and
# Vulkan, so no DXBC (its bindless test's unbounded array needs shader model 5.1 at least).
donut_compile_shaders(
    TARGET nvrhi_direct_shaders
    PROJECT_NAME "NVRHI Direct"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_textured.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_depth.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_blend.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_push_constants.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_mrt.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_msaa.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_instanced.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_texture_uav.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_buffers.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_specialization.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_bindless.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_rt.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nvrhi_direct/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nvrhi_direct/spirv
)
# Its mesh shader on its own: SPIR-V's mesh shader extension named (ShaderMake's --spirvExt lists
# the only extensions DXC may use, which the other shaders need others of).
donut_compile_shaders(
    TARGET nvrhi_direct_mesh_shaders
    PROJECT_NAME "NVRHI Direct Mesh"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_mesh.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_mesh.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nvrhi_direct/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nvrhi_direct/spirv
    SHADERMAKE_OPTIONS_SPIRV "--spirvExt SPV_EXT_mesh_shader"
)
# And its sampler feedback shader: D3D12 only (FeedbackTexture2D), so DXIL only.
donut_compile_shaders(
    TARGET nvrhi_direct_feedback_shaders
    PROJECT_NAME "NVRHI Direct Feedback"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_feedback.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nvrhi_direct_feedback.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nvrhi_direct/dxil
)
if (NVRHI_DIRECT_BUILDS)
    add_tslang_example(nvrhi_direct ${NVRHI_TS_SOURCES})
    add_dependencies(nvrhi_direct nvrhi_direct_mesh_shaders nvrhi_direct_feedback_shaders)
endif()
if (NOT ANDROID)
    add_tslang_example_test(nvrhi_direct)
endif()

# Port of Donut-Samples' rt_triangle. Ray tracing needs D3D12 or Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET rt_triangle_shaders
    PROJECT_NAME "Ray Traced Triangle"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_triangle.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_triangle.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_triangle/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_triangle/spirv
)
add_tslang_example(rt_triangle)
add_tslang_example_test(rt_triangle)
# rt_triangle with NRI and NRIFramework instead of Donut: rt_triangle's shader library, blitted into the
# swap chain with Donut's blit (shaders/framework's rect_vs and blit_ps).
add_tslang_nri_example(rt_triangle_nri SHADERS rt_triangle_shaders core/nri_donut_blit.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(rt_triangle_nri)
if (TARGET donut_shaders AND TARGET rt_triangle_nri)
    add_dependencies(rt_triangle_nri donut_shaders)
endif()

# Port of Donut-Samples' vertex_buffer.
donut_compile_shaders_all_platforms(
    TARGET vertex_buffer_shaders
    PROJECT_NAME "Vertex Buffer"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/vertex_buffer.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/vertex_buffer.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/vertex_buffer
)
add_tslang_example(vertex_buffer core/matrix.ts MEDIA nvidia-logo.png)
add_tslang_example_test(vertex_buffer)
# vertex_buffer with NRI and NRIFramework instead of Donut: vertex_buffer's shaders, and the media
# folder's nvidia-logo.png.
add_tslang_nri_example(vertex_buffer_nri SHADERS vertex_buffer_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
# (On Android there is no vertex_buffer_nri, only its app; copy_media is defined below.)
if (TARGET vertex_buffer_nri)
    add_dependencies(vertex_buffer_nri copy_media)
endif()
add_tslang_example_test(vertex_buffer_nri)

# The whole media folder goes next to the executables, at build time so files added to it later are
# picked up without reconfiguring. copy_directory_if_different needs CMake 3.26.
if (CMAKE_VERSION VERSION_GREATER_EQUAL 3.26)
    set(MEDIA_COPY_COMMAND copy_directory_if_different)
else()
    set(MEDIA_COPY_COMMAND copy_directory)
endif()
add_custom_target(copy_media ALL
    COMMAND ${CMAKE_COMMAND} -E ${MEDIA_COPY_COMMAND} "${CMAKE_CURRENT_SOURCE_DIR}/media" "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media"
    COMMENT "Copying media to ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media")

# Port of Donut-Samples' threaded_rendering: no shaders of its own (Donut's forward shading).
# It renders Sponza from Khronos' glTF-Sample-Assets (52 MB, not in this repo); point this at a
# Donut-Samples media folder to have it copied next to the executables, or pass --scene <path>.
set(DONUT_SAMPLES_MEDIA_DIR "" CACHE PATH "Donut-Samples media folder, with glTF-Sample-Assets")
use_external_checkout(DONUT_SAMPLES_MEDIA_DIR Donut-Samples WHEN_EMPTY SUBDIR media NEEDS glTF-Sample-Assets/Models/Sponza)
if (DONUT_SAMPLES_MEDIA_DIR)
    file(COPY "${DONUT_SAMPLES_MEDIA_DIR}/glTF-Sample-Assets/Models/Sponza/glTF"
        DESTINATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/glTF-Sample-Assets/Models/Sponza")
    # rt_bindless: Sponza plus two animated BrainStem robots.
    file(COPY "${DONUT_SAMPLES_MEDIA_DIR}/glTF-Sample-Assets/Models/BrainStem/glTF"
        DESTINATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/glTF-Sample-Assets/Models/BrainStem")
    file(COPY "${DONUT_SAMPLES_MEDIA_DIR}/sponza-plus.scene.json"
        DESTINATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media")
    # rt_particles: its scene, environment map and smoke texture.
    file(COPY "${DONUT_SAMPLES_MEDIA_DIR}/rt_particles"
        DESTINATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media")
    # feature_demo: its UI fonts. It lists the scenes copied above (sponza-plus.scene.json, its
    # default, Sponza, BrainStem, rt_particles'); pass any other scene file on its command line.
    file(COPY "${DONUT_SAMPLES_MEDIA_DIR}/fonts"
        DESTINATION "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media")
endif()
add_tslang_example(threaded_rendering MEDIA glTF-Sample-Assets/Models/Sponza)
add_tslang_example_test(threaded_rendering)
# threaded_rendering with NRI and NRIFramework: Donut's forward shading and blit shaders
# (shaders/framework), Sponza loaded as Donut's engine loads it (core/nri_donut_scene.ts).
add_tslang_nri_example(threaded_rendering_nri core/donut_first_person_camera.ts core/nri_donut_textures.ts core/nri_swap_chain.ts)
add_tslang_example_test(threaded_rendering_nri)
if (TARGET donut_shaders AND TARGET threaded_rendering_nri)
    add_dependencies(threaded_rendering_nri donut_shaders)
endif()

# Port of Donut-Samples' deferred_shading: no shaders of its own (Donut's G-buffer fill and
# deferred lighting passes); uses media/nvidia-logo.png, copied with the media folder above.
add_tslang_example(deferred_shading core/matrix.ts MEDIA nvidia-logo.png)
add_tslang_example_test(deferred_shading)
# deferred_shading with NRI and NRIFramework: Donut's G-buffer fill, deferred lighting and blit
# shaders (shaders/framework), their constants filled by core/nri_donut_constants.ts.
add_tslang_nri_example(deferred_shading_nri core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(deferred_shading_nri)
if (TARGET donut_shaders AND TARGET deferred_shading_nri)
    add_dependencies(deferred_shading_nri donut_shaders)
endif()

# Port of Donut-Samples' rt_shadows: ray traced sun shadows on Sponza (see DONUT_SAMPLES_MEDIA_DIR
# above). Ray tracing needs D3D12 or Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET rt_shadows_shaders
    PROJECT_NAME "Ray Traced Shadows"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_shadows.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_shadows.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_shadows/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_shadows/spirv
)
add_tslang_example(rt_shadows core/matrix.ts MEDIA glTF-Sample-Assets/Models/Sponza)
add_tslang_example_test(rt_shadows)
# rt_shadows with NRI and NRIFramework instead of Donut: rt_shadows' shader library, Donut's G-buffer fill and
# blit shaders (shaders/framework), the scene loaded as Donut loads it (core/nri_donut_scene.ts).
add_tslang_nri_example(rt_shadows_nri SHADERS rt_shadows_shaders core/matrix.ts core/donut_first_person_camera.ts
    core/nri_donut_textures.ts core/nri_donut_blit.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(rt_shadows_nri)
if (TARGET donut_shaders AND TARGET rt_shadows_nri)
    add_dependencies(rt_shadows_nri donut_shaders)
endif()

# Port of Donut-Samples' variable_shading: variable rate shading of Sponza (see
# DONUT_SAMPLES_MEDIA_DIR above) from a compute-generated shading rate surface. D3D12 or Vulkan.
donut_compile_shaders(
    TARGET variable_shading_shaders
    PROJECT_NAME "Variable Shading"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/variable_shading.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/variable_shading.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/variable_shading/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/variable_shading/spirv
)
add_tslang_example(variable_shading core/matrix.ts MEDIA glTF-Sample-Assets/Models/Sponza)
add_tslang_example_test(variable_shading)

# variable_shading with NRI and NRIFramework instead of Donut: the example's shading rate compute
# shader, Donut's forward shading, TAA (motion vectors, resolve) and blit shaders (shaders/framework,
# donut_shaders), Sponza loaded as Donut's engine loads it. D3D12 and Vulkan (variable rate shading),
# as the Donut example.
add_tslang_nri_example(variable_shading_nri SHADERS variable_shading_shaders core/matrix.ts core/donut_first_person_camera.ts
    core/nri_donut_textures.ts core/nri_donut_blit.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(variable_shading_nri)
if (TARGET donut_shaders AND TARGET variable_shading_nri)
    add_dependencies(variable_shading_nri donut_shaders)
endif()

# Port of Donut-Samples' async_compute: a compute-queue worker thread animates textures that the
# render thread shows.
donut_compile_shaders_all_platforms(
    TARGET async_compute_shaders
    PROJECT_NAME "Async Compute"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/async_compute.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/async_compute.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/async_compute
)
add_tslang_example(async_compute)
add_tslang_example_test(async_compute)
# async_compute with NRI and NRIFramework instead of Donut: async_compute's shaders.
add_tslang_nri_example(async_compute_nri SHADERS async_compute_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(async_compute_nri)

# Port of Vulkan-Samples' compute_nbody: an N-body simulation in two compute passes, drawn as
# additively blended sprites.
donut_compile_shaders_all_platforms(
    TARGET compute_nbody_shaders
    PROJECT_NAME "Compute N-Body"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/compute_nbody.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/compute_nbody.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/compute_nbody
)
add_tslang_example(compute_nbody core/random.ts core/matrix.ts)
add_tslang_example_test(compute_nbody)
# compute_nbody with NRI and NRIFramework instead of Donut: compute_nbody's shaders.
add_tslang_nri_example(compute_nbody_nri SHADERS compute_nbody_shaders core/random.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(compute_nbody_nri)

# compute_nbody with collisions: a third compute pass makes the particles bounce off each other
# and off the heavy centers.
donut_compile_shaders_all_platforms(
    TARGET compute_nbody_collisions_shaders
    PROJECT_NAME "Compute N-Body Collisions"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/compute_nbody_collisions.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/compute_nbody_collisions.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/compute_nbody_collisions_post.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/compute_nbody_collisions
)
add_tslang_example(compute_nbody_collisions core/matrix.ts)
add_tslang_example_test(compute_nbody_collisions)
# Two heavy centers head on: their bounce keeps the momentum only if the compute passes, which
# share one binding set, are separated by UAV barriers (patches/nvrhi-uav-barriers-same-binding-set.patch).
add_tslang_example_test(compute_nbody_collisions SUFFIX head_on ARGS -attractors 2 -particles 1)
# Particles touching slower than 2 merge: the survivors absorb the others, keeping the total mass and volume.
add_tslang_example_test(compute_nbody_collisions SUFFIX merge ARGS -merge 2)
# Gravity between all pairs keeps the momentum, and so do the merges of the six heavy centers (-merge 20):
# the test checks the momentum and the angular momentum drifted by little (the merged spin keeps the
# angular momentum: their average drifts it 70 times more).
add_tslang_example_test(compute_nbody_collisions SUFFIX merge_heavy ARGS -fullgravity -attractors 6 -particles 1 -merge 20)
# Particles hit faster than 10 break in two, into room left for half as many again: the test checks
# some did, and the mass, the volume and (gravity between all pairs) the momentum were kept.
add_tslang_example_test(compute_nbody_collisions SUFFIX fragment ARGS -fullgravity -fragment 10 -room 50)
# The energy, with the heat kept: what the bounces, the friction, the springs' damping and the breaks
# lose is heat, so kinetic, potential and heat energy add up to what they started at.
add_tslang_example_test(compute_nbody_collisions SUFFIX energy ARGS -fullgravity -nocool -fragment 10 -room 50)
# And with merging: what a merge loses (motion, spins, the gravity's potential energy, the springs) is
# heat too. (Breaking used to be left out here: its free slots were taken in whatever order the GPU's
# atomics gave, so the runs differed and now and then one drifted past the limit. They are now taken
# in index order, and -merge 2 -fragment 10 -room 50 repeats.)
add_tslang_example_test(compute_nbody_collisions SUFFIX energy_merge ARGS -fullgravity -nocool -merge 2)

# compute_nbody_collisions with NRI and NRIFramework instead of Donut: compute_nbody_collisions' shaders,
# Donut's ThirdPersonCamera (core/donut_third_person_camera.ts). D3D11 skipped (the free slots'
# RWStructuredBuffer<uint>: NRI's D3D11 makes stride-4 buffers raw). The Donut example's variants.
add_tslang_nri_example(compute_nbody_collisions_nri SHADERS compute_nbody_collisions_shaders core/matrix.ts
    core/donut_third_person_camera.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(compute_nbody_collisions_nri)
add_tslang_example_test(compute_nbody_collisions_nri SUFFIX head_on ARGS -attractors 2 -particles 1)
add_tslang_example_test(compute_nbody_collisions_nri SUFFIX merge ARGS -merge 2)
add_tslang_example_test(compute_nbody_collisions_nri SUFFIX merge_heavy ARGS -fullgravity -attractors 6 -particles 1 -merge 20)
add_tslang_example_test(compute_nbody_collisions_nri SUFFIX fragment ARGS -fullgravity -fragment 10 -room 50)
add_tslang_example_test(compute_nbody_collisions_nri SUFFIX energy ARGS -fullgravity -nocool -fragment 10 -room 50)
add_tslang_example_test(compute_nbody_collisions_nri SUFFIX energy_merge ARGS -fullgravity -nocool -merge 2)

# Light bent by gravity: massive bodies orbit each other, and a compute pass traces light rays
# through their field every frame; the same tracing from the camera lenses the sky behind them.
donut_compile_shaders_all_platforms(
    TARGET gravity_light_bending_shaders
    PROJECT_NAME "Gravity Light Bending"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/gravity_light_bending.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/gravity_light_bending.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/gravity_light_bending
)
add_tslang_example(gravity_light_bending core/matrix.ts)
add_tslang_example_test(gravity_light_bending)
# No gravity: every ray goes straight, each point of its path on the line it started along.
add_tslang_example_test(gravity_light_bending SUFFIX straight ARGS -gravity 0)
# Without the lensed sky: the bodies drawn as sprites over the rays (a black hole a black disk).
add_tslang_example_test(gravity_light_bending SUFFIX nosky ARGS -scene blackhole -nosky)
# One mass, light passing it: each ray turns by general relativity's 4 G m / (c^2 b), and by half
# that as a Newtonian particle at speed c; the exact Schwarzschild path agrees far from the mass.
add_tslang_example_test(gravity_light_bending SUFFIX deflection ARGS -scene single -c 50 -bending 1)
add_tslang_example_test(gravity_light_bending SUFFIX newtonian ARGS -scene single -c 50 -bending 0)
add_tslang_example_test(gravity_light_bending SUFFIX schwarzschild ARGS -scene single -c 50 -bending 2)
# The mass a black hole (c = 5: r_s = 1.6, over its radius): the rays aimed within 3 sqrt(3) / 2 r_s
# of it fall in, the others escape.
add_tslang_example_test(gravity_light_bending SUFFIX capture ARGS -scene single -c 5 -bending 2)

# gravity_light_bending with NRI and NRIFramework instead of Donut: gravity_light_bending's shaders,
# Donut's ThirdPersonCamera (core/donut_third_person_camera.ts). The Donut example's variants.
add_tslang_nri_example(gravity_light_bending_nri SHADERS gravity_light_bending_shaders core/matrix.ts
    core/donut_third_person_camera.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(gravity_light_bending_nri)
add_tslang_example_test(gravity_light_bending_nri SUFFIX straight ARGS -gravity 0)
add_tslang_example_test(gravity_light_bending_nri SUFFIX nosky ARGS -scene blackhole -nosky)
add_tslang_example_test(gravity_light_bending_nri SUFFIX deflection ARGS -scene single -c 50 -bending 1)
add_tslang_example_test(gravity_light_bending_nri SUFFIX newtonian ARGS -scene single -c 50 -bending 0)
add_tslang_example_test(gravity_light_bending_nri SUFFIX schwarzschild ARGS -scene single -c 50 -bending 2)
add_tslang_example_test(gravity_light_bending_nri SUFFIX capture ARGS -scene single -c 5 -bending 2)

# Hydrogen orbitals as a Bohmian flow: particles sampled from |psi|^2 move with the wave function's
# guidance velocity, one compute pass a frame, and stay distributed as |psi(t)|^2.
donut_compile_shaders_all_platforms(
    TARGET atom_orbitals_shaders
    PROJECT_NAME "Atom Orbitals"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/atom_orbitals.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/atom_orbitals.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/atom_orbitals
)
add_tslang_example(atom_orbitals core/matrix.ts)
# 3d (m = 1): every particle circles the z axis at the angular speed 1 / rho^2 (L_z = 1), and <r>
# stays (3 n^2 - l (l + 1)) / 2.
add_tslang_example_test(atom_orbitals)
# atom_orbitals with NRI and NRIFramework instead of Donut: atom_orbitals's shaders, NRIFramework's ImGui.
add_tslang_nri_example(atom_orbitals_nri SHADERS atom_orbitals_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(atom_orbitals_nri)
# 1s + 2p0, equal parts: the cloud sloshes along z, <z>(t) = <1s|z|2p0> cos(3/8 t). The time scale
# ends the 5 seconds at 3/8 t = 11 pi, the cloud at its lowest (it starts at its highest).
add_tslang_example_test(atom_orbitals SUFFIX superposition ARGS -orbital 1 0 0 -mix 2 1 0 -weight 0.5 -timescale 18.430697)

# Port of Vulkan-Samples' terrain_tessellation: a heightmap terrain of quad patches, tessellated by
# their size on screen. Its textures (Vulkan-Samples' assets, KTX 1, not in this repo) are converted
# to DDS next to the executables; point this at a Vulkan-Samples assets folder.
set(VULKAN_SAMPLES_ASSETS_DIR "" CACHE PATH "Vulkan-Samples assets folder, with textures/terrain_*.ktx")
use_external_checkout(VULKAN_SAMPLES_ASSETS_DIR Vulkan-Samples-Assets WHEN_EMPTY)
# A host tool for those assets: the mip levels the framework generates for the ASTC textures it
# decodes, with the same stb_image_resize (Donut's copy of it), into DDS files.
if (VULKAN_SAMPLES_ASSETS_DIR AND NOT CMAKE_CROSSCOMPILING)
    add_executable(dds_mips tools/dds_mips.cpp)
    target_include_directories(dds_mips PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/external/Donut/thirdparty/stb/deprecated")
elseif (VULKAN_SAMPLES_ASSETS_DIR)
    # Cross-compiling (Android), it runs on this machine: the one a desktop build made, as ShaderMake.
    find_program(DONUT_HOST_DDS_MIPS dds_mips
        HINTS "${CMAKE_CURRENT_SOURCE_DIR}/build-release/bin" "${CMAKE_CURRENT_SOURCE_DIR}/build/bin"
        DOC "dds_mips built for the host (by a desktop build of this project)"
        NO_CMAKE_FIND_ROOT_PATH)
    if (NOT DONUT_HOST_DDS_MIPS)
        message(FATAL_ERROR "No dds_mips for the host, which the media of VULKAN_SAMPLES_ASSETS_DIR need: build "
                            "the desktop preset's (cmake --build --preset release --target dds_mips), "
                            "or set DONUT_HOST_DDS_MIPS")
    endif()
    add_executable(dds_mips IMPORTED GLOBAL)
    set_target_properties(dds_mips PROPERTIES IMPORTED_LOCATION "${DONUT_HOST_DDS_MIPS}")
endif()
donut_compile_shaders_all_platforms(
    TARGET terrain_tessellation_shaders
    PROJECT_NAME "Terrain Tessellation"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/terrain_tessellation.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/terrain_tessellation.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/terrain_tessellation
)
add_tslang_example(terrain_tessellation core/matrix.ts MEDIA terrain_tessellation)
add_tslang_example_test(terrain_tessellation)
# terrain_tessellation with NRI and NRIFramework instead of Donut: terrain_tessellation's shaders and textures, NRIFramework's ImGui.
add_tslang_nri_example(terrain_tessellation_nri SHADERS terrain_tessellation_shaders core/donut_first_person_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(terrain_tessellation_nri)
# The terrain's blit into the swap chain is Donut's (shaders/framework's rect_vs and blit_ps).
if (TARGET donut_shaders AND TARGET terrain_tessellation_nri)
    add_dependencies(terrain_tessellation_nri donut_shaders)
endif()
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(terrain_textures)
    foreach(texture skysphere_rgba terrain_texturearray_rgba terrain_heightmap_r16)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/${texture}.ktx")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/terrain_tessellation/${texture}.dds")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
            DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
            COMMENT "Converting ${texture}.ktx to DDS"
            VERBATIM)
        list(APPEND terrain_textures "${output}")
    endforeach()
    add_custom_target(terrain_tessellation_media DEPENDS ${terrain_textures})
    add_dependencies(terrain_tessellation terrain_tessellation_media)
endif()
if (TARGET terrain_tessellation_media AND TARGET terrain_tessellation_nri)
    add_dependencies(terrain_tessellation_nri terrain_tessellation_media)
endif()

# Port of Vulkan-Samples' instancing: thousands of rocks around a planet in one instanced draw, their
# positions, rotations, scales and texture layers in a per-instance vertex buffer. Its models and
# textures are Vulkan-Samples' assets too (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF files
# are copied, the KTX textures converted to DDS.
donut_compile_shaders_all_platforms(
    TARGET instancing_shaders
    PROJECT_NAME "Instancing"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/instancing.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/instancing.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/instancing
)
add_tslang_example(instancing core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/random.ts core/matrix.ts MEDIA instancing)
add_tslang_example_test(instancing)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(instancing_media)
    foreach(texture texturearray_rocks_color_rgba lavaplanet_color_rgba)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/${texture}.ktx")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/instancing/${texture}.dds")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
            DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
            COMMENT "Converting ${texture}.ktx to DDS"
            VERBATIM)
        list(APPEND instancing_media "${output}")
    endforeach()
    foreach(model rock planet)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/${model}.gltf")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/instancing/${model}.gltf")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${model}.gltf"
            VERBATIM)
        list(APPEND instancing_media "${output}")
    endforeach()
    add_custom_target(instancing_media DEPENDS ${instancing_media})
    add_dependencies(instancing instancing_media)
endif()

# instancing with NRI and NRIFramework instead of Donut: instancing's shaders, models and textures, NRIFramework's ImGui.
add_tslang_nri_example(instancing_nri SHADERS instancing_shaders core/random.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(instancing_nri)
if (TARGET instancing_media AND TARGET instancing_nri)
    add_dependencies(instancing_nri instancing_media)
endif()
# Donut's blit shaders (shaders/framework).
if (TARGET donut_shaders AND TARGET instancing_nri)
    add_dependencies(instancing_nri donut_shaders)
endif()

# Port of Vulkan-Samples' hdr: a reflective object in front of an HDR environment cube map, rendered
# to float targets with exposure, then a two-pass bloom of its bright parts. Its models and cube
# map are Vulkan-Samples' assets too (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF files are
# copied, the KTX cube map converted to DDS.
donut_compile_shaders_all_platforms(
    TARGET hdr_shaders
    PROJECT_NAME "HDR"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/hdr.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/hdr.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/hdr
)
add_tslang_example(hdr core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA hdr)
add_tslang_example_test(hdr)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/uffizi_rgba16f_cube.ktx")
    set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/hdr/uffizi_rgba16f_cube.dds")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
        DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
        COMMENT "Converting uffizi_rgba16f_cube.ktx to DDS"
        VERBATIM)
    set(hdr_media "${output}")
    foreach(model cube geosphere teapot torusknot)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/${model}.gltf")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/hdr/${model}.gltf")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${model}.gltf"
            VERBATIM)
        list(APPEND hdr_media "${output}")
    endforeach()
    add_custom_target(hdr_media DEPENDS ${hdr_media})
    add_dependencies(hdr hdr_media)
endif()

# hdr with NRI and NRIFramework instead of Donut: hdr's shaders, models and environment map.
add_tslang_nri_example(hdr_nri SHADERS hdr_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(hdr_nri)
if (TARGET hdr_media AND TARGET hdr_nri)
    add_dependencies(hdr_nri hdr_media)
endif()

# Port of Vulkan-Samples' calibrated_timestamps: its hdr sample (above: the same shaders, models and
# cube map), with pieces of its code timed by calibrated timestamps of the device's clock
# (VK_EXT_calibrated_timestamps; D3D12's command queue clock calibration), shown in the overlay.
donut_compile_shaders_all_platforms(
    TARGET calibrated_timestamps_shaders
    PROJECT_NAME "Calibrated Timestamps"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/hdr.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/hdr.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/calibrated_timestamps
)
add_tslang_example(calibrated_timestamps core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA fonts hdr)
if (TARGET hdr_media)
    add_dependencies(calibrated_timestamps hdr_media)
endif()
add_tslang_example_test(calibrated_timestamps)

# calibrated_timestamps with NRI and NRIFramework instead of Donut: hdr's shaders (the Donut
# example's calibrated_timestamps_shaders), models and cube map (hdr_media); the calibrated timestamps
# VK_EXT_calibrated_timestamps' (NRI patched to enable it) or D3D12's clock calibration. No D3D11.
add_tslang_nri_example(calibrated_timestamps_nri SHADERS calibrated_timestamps_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(calibrated_timestamps_nri)
if (TARGET hdr_media AND TARGET calibrated_timestamps_nri)
    add_dependencies(calibrated_timestamps_nri hdr_media)
endif()

# Port of Vulkan-Samples' ray_tracing_extended: Sponza ray traced with shadows and ambient
# occlusion, a refracting sheet whose BLAS is updated every frame, and flame particles instanced
# in a TLAS rebuilt every frame. Its scene and textures are Vulkan-Samples' assets too (see
# VULKAN_SAMPLES_ASSETS_DIR above): the glTF scene is copied, its ASTC textures decoded to DDS and
# the flame's KTX 2 texture converted. Ray tracing needs D3D12 or Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET ray_tracing_extended_shaders
    PROJECT_NAME "Ray Tracing Extended"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ray_tracing_extended.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ray_tracing_extended.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ray_tracing_extended/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ray_tracing_extended/spirv
)
add_tslang_example(ray_tracing_extended core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/random.ts core/ray_tracing_extended_scene.ts core/matrix.ts MEDIA ray_tracing_extended)
add_tslang_example_test(ray_tracing_extended)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(sponza_source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/sponza")
    set(ray_tracing_extended_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/ray_tracing_extended")
    set(ray_tracing_extended_media)
    foreach(file Sponza01.gltf Sponza01.bin)
        set(output "${ray_tracing_extended_output}/sponza/${file}")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${sponza_source}/${file}" "${output}"
            DEPENDS "${sponza_source}/${file}"
            COMMENT "Copying ${file}"
            VERBATIM)
        list(APPEND ray_tracing_extended_media "${output}")
    endforeach()
    # The scene's base color textures, and the flame's.
    set(sources)
    set(outputs)
    foreach(name background chain_texture lion spnza_bricks_a_diff sponza_arch_diff sponza_ceiling_a_diff
            sponza_column_a_diff sponza_column_b_diff sponza_column_c_diff sponza_curtain_blue_diff
            sponza_curtain_diff sponza_curtain_green_diff sponza_details_diff sponza_fabric_blue_diff
            sponza_fabric_diff sponza_fabric_green_diff sponza_flagpole_diff sponza_floor_a_diff sponza_roof_diff
            sponza_thorn_diff vase_dif vase_hanging vase_plant vase_round)
        list(APPEND sources "${sponza_source}/${name}.ktx")
        list(APPEND outputs "${ray_tracing_extended_output}/sponza/${name}.dds")
    endforeach()
    list(APPEND sources "${VULKAN_SAMPLES_ASSETS_DIR}/textures/generated_flame.ktx")
    list(APPEND outputs "${ray_tracing_extended_output}/generated_flame.dds")
    foreach(source output IN ZIP_LISTS sources outputs)
        get_filename_component(name "${source}" NAME)
        add_custom_command(OUTPUT "${output}"
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
            DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${CMAKE_CURRENT_SOURCE_DIR}/tools/astc.py"
            COMMENT "Converting ${name} to DDS"
            VERBATIM)
        list(APPEND ray_tracing_extended_media "${output}")
    endforeach()
    add_custom_target(ray_tracing_extended_media DEPENDS ${ray_tracing_extended_media})
    add_dependencies(ray_tracing_extended ray_tracing_extended_media)
endif()

# ray_tracing_extended with NRI and NRIFramework instead of Donut: its shaders, its scene and
# textures (ray_tracing_extended_media); the refraction sheet's BLAS updated in place every frame.
add_tslang_nri_example(ray_tracing_extended_nri SHADERS ray_tracing_extended_shaders core/matrix.ts core/random.ts
    core/donut_first_person_camera.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(ray_tracing_extended_nri)
if (TARGET ray_tracing_extended_media AND TARGET ray_tracing_extended_nri)
    add_dependencies(ray_tracing_extended_nri ray_tracing_extended_media)
endif()

# ray_tracing_invocation_reorder with NRI and NRIFramework instead of Donut: its shaders (the library
# with hit objects where the device has them: D3D12's shader model 6.9, the Agility SDK runtime's;
# Vulkan's VK_NV_ray_tracing_invocation_reorder, which NRI is patched to enable),
# ray_tracing_extended's scene and textures. The second test traces without reordering.
add_tslang_nri_example(ray_tracing_invocation_reorder_nri SHADERS ray_tracing_invocation_reorder_shaders core/matrix.ts
    core/random.ts core/donut_first_person_camera.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(ray_tracing_invocation_reorder_nri)
add_tslang_example_test(ray_tracing_invocation_reorder_nri SUFFIX noser ARGS -noser)
if (TARGET ray_tracing_extended_media AND TARGET ray_tracing_invocation_reorder_nri)
    add_dependencies(ray_tracing_invocation_reorder_nri ray_tracing_extended_media)
endif()

# Port of Vulkan-Samples' multi_draw_indirect: 225 meshes drawn by one indirect draw call, culled on
# the CPU or by a compute shader that writes the draws' instance counts. Its scene is Vulkan-Samples'
# assets too (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF scene is copied and the meshes' KTX
# textures (named after them, 0000_0000 .. 0014_0014) converted to DDS. The textures are one array
# of 225, more than D3D11 has slots for, so no DXBC.
donut_compile_shaders(
    TARGET multi_draw_indirect_shaders
    PROJECT_NAME "Multi-Draw Indirect"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/multi_draw_indirect.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/multi_draw_indirect.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/multi_draw_indirect/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/multi_draw_indirect/spirv
)
add_tslang_example(multi_draw_indirect core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA multi_draw_indirect)
add_tslang_example_test(multi_draw_indirect)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(vokselia_source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/vokselia")
    set(vokselia_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/multi_draw_indirect/vokselia")
    add_custom_command(OUTPUT "${vokselia_output}/vokselia.gltf"
        COMMAND "${CMAKE_COMMAND}" -E copy "${vokselia_source}/vokselia.gltf" "${vokselia_output}/vokselia.gltf"
        DEPENDS "${vokselia_source}/vokselia.gltf"
        COMMENT "Copying vokselia.gltf"
        VERBATIM)
    # One conversion for all the textures: a Python process each would take longer than the work.
    set(sources)
    set(outputs)
    set(arguments)
    foreach(row RANGE 14)
        foreach(column RANGE 14)
            set(name "000${row}_000${column}")
            string(REGEX REPLACE "0+([0-9][0-9][0-9][0-9])" "\\1" name "${name}")
            list(APPEND sources "${vokselia_source}/${name}.ktx")
            list(APPEND outputs "${vokselia_output}/${name}.dds")
            list(APPEND arguments "${vokselia_source}/${name}.ktx" "${vokselia_output}/${name}.dds")
        endforeach()
    endforeach()
    # 225 of them: their paths, in a file, as on a command line they would pass Windows' limit.
    string(JOIN "
" vokselia_list ${arguments})
    file(CONFIGURE OUTPUT "${CMAKE_CURRENT_BINARY_DIR}/vokselia_ktx_to_dds.txt" CONTENT "${vokselia_list}
" @ONLY)
    add_custom_command(OUTPUT ${outputs}
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "@${CMAKE_CURRENT_BINARY_DIR}/vokselia_ktx_to_dds.txt"
        DEPENDS ${sources} "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${CMAKE_CURRENT_SOURCE_DIR}/tools/astc.py"
            "${CMAKE_CURRENT_BINARY_DIR}/vokselia_ktx_to_dds.txt"
        COMMENT "Converting the vokselia textures to DDS"
        VERBATIM)
    add_custom_target(multi_draw_indirect_media DEPENDS "${vokselia_output}/vokselia.gltf" ${outputs})
    add_dependencies(multi_draw_indirect multi_draw_indirect_media)
endif()

# multi_draw_indirect with NRI and NRIFramework instead of Donut: its shaders and Vokselia scene.
add_tslang_nri_example(multi_draw_indirect_nri SHADERS multi_draw_indirect_shaders core/donut_first_person_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(multi_draw_indirect_nri)
if (TARGET multi_draw_indirect_media AND TARGET multi_draw_indirect_nri)
    add_dependencies(multi_draw_indirect_nri multi_draw_indirect_media)
endif()

# Port of Vulkan-Samples' async_compute (named apart from Donut-Samples' async_compute above): a
# shadow map and a 4K HDR forward pass of the Bonza scene, a bloom in compute shaders (on the
# compute queue with async queues on), and a tone mapping composite. Its scene is Vulkan-Samples'
# assets too (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF scene is copied and its base color
# textures (KTX 2 ASTC) decoded to DDS.
donut_compile_shaders_all_platforms(
    TARGET async_compute_bloom_shaders
    PROJECT_NAME "Async Compute Bloom"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/async_compute_bloom.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/async_compute_bloom.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/async_compute_bloom_post.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/async_compute_bloom
)
add_tslang_example(async_compute_bloom core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA async_compute_bloom)
add_tslang_example_test(async_compute_bloom)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(bonza_source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/bonza")
    set(bonza_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/async_compute_bloom/bonza")
    set(async_compute_bloom_media)
    foreach(file Bonza.gltf Bonza.bin)
        set(output "${bonza_output}/${file}")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${bonza_source}/${file}" "${output}"
            DEPENDS "${bonza_source}/${file}"
            COMMENT "Copying ${file}"
            VERBATIM)
        list(APPEND async_compute_bloom_media "${output}")
    endforeach()
    # The scene's base color textures, in one conversion: it decodes them in parallel. Then their
    # mip levels, which the framework generates for the ASTC textures it decodes (see
    # tools/dds_mips.cpp).
    set(sources)
    set(outputs)
    set(arguments)
    foreach(name SM_1MPlane_DefaultMaterial_BaseColor T_AtriumCrossStruts_D T_Banner_D T_Carpet_D T_CenterStatue_D
            T_ConcreteFloor_D T_Door_D T_FireEx_D T_Gray01 T_MetalBitsMerged_Part01_D T_Metal_Pillar_01_D T_Panel02_D
            T_Pillar_Tall_D T_Plant_D T_Plate_D T_Sofa_Long_D T_Statue_D T_Steel_D T_TrimAtlas01_D T_Trim_01 T_Wall2_D
            T_Wall_D T_Wall_RandomCrossStruts_D)
        list(APPEND sources "${bonza_source}/${name}.ktx")
        list(APPEND outputs "${bonza_output}/${name}.dds")
        list(APPEND arguments "${bonza_source}/${name}.ktx" "${bonza_output}/${name}.dds")
    endforeach()
    add_custom_command(OUTPUT ${outputs}
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" ${arguments}
        COMMAND dds_mips ${outputs}
        DEPENDS ${sources} "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${CMAKE_CURRENT_SOURCE_DIR}/tools/astc.py" dds_mips
        COMMENT "Decoding the Bonza textures to DDS"
        VERBATIM)
    add_custom_target(async_compute_bloom_media DEPENDS ${async_compute_bloom_media} ${outputs})
    add_dependencies(async_compute_bloom async_compute_bloom_media)
endif()

# async_compute_bloom with NRI and NRIFramework instead of Donut: its shaders and Bonza scene, the bloom on NRI's compute queue.
add_tslang_nri_example(async_compute_bloom_nri SHADERS async_compute_bloom_shaders core/donut_first_person_camera.ts core/matrix.ts core/nri_swap_chain.ts)
add_tslang_example_test(async_compute_bloom_nri)
if (TARGET async_compute_bloom_media AND TARGET async_compute_bloom_nri)
    add_dependencies(async_compute_bloom_nri async_compute_bloom_media)
endif()

# Port of Vulkan-Samples' oit_linked_lists: order-independent transparency, the fragments of 64
# transparent spheres gathered into per-pixel linked lists by their pixel shaders (atomics on a
# UAV texture and a counter), then sorted and blended over a background. Its model and texture are
# Vulkan-Samples' assets too (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF file is copied, the KTX
# texture converted to DDS.
donut_compile_shaders_all_platforms(
    TARGET oit_linked_lists_shaders
    PROJECT_NAME "OIT Linked Lists"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/oit_linked_lists.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/oit_linked_lists.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/oit_linked_lists
)
add_tslang_example(oit_linked_lists core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/random.ts core/matrix.ts MEDIA oit_linked_lists)
add_tslang_example_test(oit_linked_lists)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(oit_linked_lists_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/oit_linked_lists")
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/vulkan_logo_full.ktx")
    set(output "${oit_linked_lists_output}/vulkan_logo_full.dds")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
        DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
        COMMENT "Converting vulkan_logo_full.ktx to DDS"
        VERBATIM)
    set(oit_linked_lists_media "${output}")
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/geosphere.gltf")
    set(output "${oit_linked_lists_output}/geosphere.gltf")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
        DEPENDS "${source}"
        COMMENT "Copying geosphere.gltf"
        VERBATIM)
    list(APPEND oit_linked_lists_media "${output}")
    add_custom_target(oit_linked_lists_media DEPENDS ${oit_linked_lists_media})
    add_dependencies(oit_linked_lists oit_linked_lists_media)
endif()

# oit_linked_lists with NRI and NRIFramework instead of Donut: oit_linked_lists' shaders, model and background, NRIFramework's ImGui.
add_tslang_nri_example(oit_linked_lists_nri SHADERS oit_linked_lists_shaders core/random.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(oit_linked_lists_nri)
if (TARGET oit_linked_lists_media AND TARGET oit_linked_lists_nri)
    add_dependencies(oit_linked_lists_nri oit_linked_lists_media)
endif()

# Port of Vulkan-Samples' gshader_to_mshader: a model's normals drawn by a geometry shader, or by a
# mesh shader over meshlets. The mesh shader has a file of its own, without DXBC: D3D11 has no mesh
# shaders. The model is Vulkan-Samples' (see VULKAN_SAMPLES_ASSETS_DIR above), copied.
donut_compile_shaders_all_platforms(
    TARGET gshader_to_mshader_shaders
    PROJECT_NAME "Geometry Shader to Mesh Shader"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/gshader_to_mshader.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/gshader_to_mshader.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/gshader_to_mshader
)
donut_compile_shaders(
    TARGET gshader_to_mshader_mesh_shaders
    PROJECT_NAME "Geometry Shader to Mesh Shader"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/gshader_to_mshader_mesh.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/gshader_to_mshader_mesh.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/gshader_to_mshader/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/gshader_to_mshader/spirv
    SHADERMAKE_OPTIONS_SPIRV "--spirvExt SPV_EXT_mesh_shader"
)
add_tslang_example(gshader_to_mshader core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA gshader_to_mshader)
add_tslang_example_test(gshader_to_mshader)
add_dependencies(gshader_to_mshader gshader_to_mshader_mesh_shaders)
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/teapot.gltf")
    set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/gshader_to_mshader/teapot.gltf")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
        DEPENDS "${source}"
        COMMENT "Copying teapot.gltf"
        VERBATIM)
    add_custom_target(gshader_to_mshader_media DEPENDS "${output}")
    add_dependencies(gshader_to_mshader gshader_to_mshader_media)
endif()

# gshader_to_mshader with NRI and NRIFramework instead of Donut: its geometry and mesh shaders and teapot.
add_tslang_nri_example(gshader_to_mshader_nri SHADERS gshader_to_mshader_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
if (TARGET gshader_to_mshader_nri)
    add_dependencies(gshader_to_mshader_nri gshader_to_mshader_mesh_shaders)
endif()
add_tslang_example_test(gshader_to_mshader_nri)
if (TARGET gshader_to_mshader_media AND TARGET gshader_to_mshader_nri)
    add_dependencies(gshader_to_mshader_nri gshader_to_mshader_media)
endif()

# Port of Vulkan-Samples' sparse_image: a large texture on a plane, its pages mapped to memory and
# filled (level 0 from CPU-side data, the others from the level above) as the view needs them.
# Tiled textures: D3D12 and Vulkan only, so no DXBC. The texture is Vulkan-Samples' (see
# VULKAN_SAMPLES_ASSETS_DIR above), converted to DDS.
donut_compile_shaders(
    TARGET sparse_image_shaders
    PROJECT_NAME "Sparse Image"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/sparse_image.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/sparse_image.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/sparse_image/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/sparse_image/spirv
)
add_tslang_example(sparse_image core/matrix.ts MEDIA sparse_image)
add_tslang_example_test(sparse_image)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/vulkan_logo_full.ktx")
    set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/sparse_image/vulkan_logo_full.dds")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
        DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
        COMMENT "Converting vulkan_logo_full.ktx to DDS"
        VERBATIM)
    add_custom_target(sparse_image_media DEPENDS "${output}")
    add_dependencies(sparse_image sparse_image_media)
endif()

# Port of Vulkan-Samples' mesh_shader_culling: task (amplification) shaders cull the sub-rects of a
# square against a circle and launch mesh shaders for those kept, with the pipeline statistics of
# the draw. D3D11 has no mesh shaders, so no DXBC.
donut_compile_shaders(
    TARGET mesh_shader_culling_shaders
    PROJECT_NAME "Mesh Shader Culling"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/mesh_shader_culling.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/mesh_shader_culling.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/mesh_shader_culling/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/mesh_shader_culling/spirv
    SHADERMAKE_OPTIONS_SPIRV "--spirvExt SPV_EXT_mesh_shader"
)
add_tslang_example(mesh_shader_culling)
add_tslang_example_test(mesh_shader_culling)
# mesh_shader_culling with NRI and NRIFramework instead of Donut: mesh_shader_culling's shaders, NRIFramework's ImGui.
add_tslang_nri_example(mesh_shader_culling_nri SHADERS mesh_shader_culling_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(mesh_shader_culling_nri)

# Port of Vulkan-Samples' conservative_rasterization: a triangle drawn at low resolution with and
# without conservative rasterization, stretched over the screen, its real outline over it.
donut_compile_shaders_all_platforms(
    TARGET conservative_rasterization_shaders
    PROJECT_NAME "Conservative Rasterization"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/conservative_rasterization.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/conservative_rasterization.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/conservative_rasterization
)
add_tslang_example(conservative_rasterization core/matrix.ts)
add_tslang_example_test(conservative_rasterization)

# conservative_rasterization with NRI and NRIFramework instead of Donut: the same shaders.
add_tslang_nri_example(conservative_rasterization_nri SHADERS conservative_rasterization_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(conservative_rasterization_nri)

# Port of Vulkan-Samples' conditional_rendering: each node of a glTF model drawn or skipped by a
# value in a buffer the GPU reads as it executes the draws (D3D12 predication, Vulkan
# VK_EXT_conditional_rendering). Its model is Vulkan-Samples' (see VULKAN_SAMPLES_ASSETS_DIR above),
# copied.
donut_compile_shaders_all_platforms(
    TARGET conditional_rendering_shaders
    PROJECT_NAME "Conditional Rendering"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/conditional_rendering.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/conditional_rendering.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/conditional_rendering
)
add_tslang_example(conditional_rendering core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA conditional_rendering)
add_tslang_example_test(conditional_rendering)
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/Buggy/glTF-Embedded/Buggy.gltf")
    set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/conditional_rendering/Buggy.gltf")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
        DEPENDS "${source}"
        COMMENT "Copying Buggy.gltf"
        VERBATIM)
    add_custom_target(conditional_rendering_media DEPENDS "${output}")
    add_dependencies(conditional_rendering conditional_rendering_media)
endif()

# Port of Vulkan-Samples' rasterization_order_attachment_access: transparent spheres blended in the
# pixel shader over what it reads at the pixel, overlapping fragments of one draw ordered by
# rasterizer ordered views (D3D's ROVs, Vulkan's fragment shader interlock), or each sphere drawn
# alone with a barrier after it. Its model and texture are Vulkan-Samples' (see
# VULKAN_SAMPLES_ASSETS_DIR above): the glTF file copied, the KTX texture converted to DDS.
donut_compile_shaders_all_platforms(
    TARGET rasterization_order_attachment_access_shaders
    PROJECT_NAME "Rasterization Order Attachment Access"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rasterization_order_attachment_access.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rasterization_order_attachment_access.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rasterization_order_attachment_access
    SHADERMAKE_OPTIONS_SPIRV "--spirvExt SPV_EXT_fragment_shader_interlock"
)
add_tslang_example(rasterization_order_attachment_access core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/random.ts core/matrix.ts MEDIA rasterization_order_attachment_access)
add_tslang_example_test(rasterization_order_attachment_access)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(roaa_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/rasterization_order_attachment_access")
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/vulkan_logo_full.ktx")
    set(output "${roaa_output}/vulkan_logo_full.dds")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
        DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
        COMMENT "Converting vulkan_logo_full.ktx to DDS"
        VERBATIM)
    set(roaa_media "${output}")
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/geosphere.gltf")
    set(output "${roaa_output}/geosphere.gltf")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
        DEPENDS "${source}"
        COMMENT "Copying geosphere.gltf"
        VERBATIM)
    list(APPEND roaa_media "${output}")
    add_custom_target(rasterization_order_attachment_access_media DEPENDS ${roaa_media})
    add_dependencies(rasterization_order_attachment_access rasterization_order_attachment_access_media)
endif()

# rasterization_order_attachment_access with NRI and NRIFramework instead of Donut: its shaders, model and background.
add_tslang_nri_example(rasterization_order_attachment_access_nri SHADERS rasterization_order_attachment_access_shaders core/random.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(rasterization_order_attachment_access_nri)
if (TARGET rasterization_order_attachment_access_media AND TARGET rasterization_order_attachment_access_nri)
    add_dependencies(rasterization_order_attachment_access_nri rasterization_order_attachment_access_media)
endif()

# Port of Vulkan-Samples' fragment_shader_barycentric: a cube in front of a skybox, its pixel shader
# reading its barycentrics and the triangle's vertex colors (SV_Barycentrics, GetAttributeAtVertex:
# shader model 6.1, so no DXBC). Its models and textures are Vulkan-Samples' (see
# VULKAN_SAMPLES_ASSETS_DIR above): the glTF files copied, the KTX textures converted to DDS.
donut_compile_shaders(
    TARGET fragment_shader_barycentric_shaders
    PROJECT_NAME "Fragment Shader Barycentric"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fragment_shader_barycentric.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fragment_shader_barycentric.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/fragment_shader_barycentric/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/fragment_shader_barycentric/spirv
)
add_tslang_example(fragment_shader_barycentric core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA fragment_shader_barycentric)
add_tslang_example_test(fragment_shader_barycentric)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(barycentric_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/fragment_shader_barycentric")
    set(barycentric_media "")
    foreach(texture uffizi_rgba16f_cube checkerboard_rgba)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/${texture}.ktx")
        set(output "${barycentric_output}/${texture}.dds")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
            DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
            COMMENT "Converting ${texture}.ktx to DDS"
            VERBATIM)
        list(APPEND barycentric_media "${output}")
    endforeach()
    foreach(model cube textured_unit_cube)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/${model}.gltf")
        set(output "${barycentric_output}/${model}.gltf")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${model}.gltf"
            VERBATIM)
        list(APPEND barycentric_media "${output}")
    endforeach()
    add_custom_target(fragment_shader_barycentric_media DEPENDS ${barycentric_media})
    add_dependencies(fragment_shader_barycentric fragment_shader_barycentric_media)
endif()
# fragment_shader_barycentric with NRI and NRIFramework instead of Donut: fragment_shader_barycentric's shaders and models, NRIFramework's ImGui.
add_tslang_nri_example(fragment_shader_barycentric_nri SHADERS fragment_shader_barycentric_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(fragment_shader_barycentric_nri)
if (TARGET fragment_shader_barycentric_media AND TARGET fragment_shader_barycentric_nri)
    add_dependencies(fragment_shader_barycentric_nri fragment_shader_barycentric_media)
endif()

# Port of Vulkan-Samples' 16bit_arithmetic: a compute shader rendering blobs in FP32, or in FP16 with
# native 16-bit types (shader model 6.2: DXIL and SPIR-V only, in a file of their own, so the FP32
# path runs on D3D11 too).
donut_compile_shaders_all_platforms(
    TARGET 16bit_arithmetic_shaders
    PROJECT_NAME "16-bit Arithmetic"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/16bit_arithmetic.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/16bit_arithmetic.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/16bit_arithmetic
)
donut_compile_shaders(
    TARGET 16bit_arithmetic_fp16_shaders
    PROJECT_NAME "16-bit Arithmetic - FP16"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/16bit_arithmetic_fp16.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/16bit_arithmetic_fp16.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/16bit_arithmetic/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/16bit_arithmetic/spirv
)
add_tslang_example(16bit_arithmetic)
add_tslang_example_test(16bit_arithmetic)
# 16bit_arithmetic with NRI and NRIFramework instead of Donut: 16bit_arithmetic's shaders, NRIFramework's ImGui.
add_tslang_nri_example(16bit_arithmetic_nri SHADERS 16bit_arithmetic_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(16bit_arithmetic_nri)
add_dependencies(16bit_arithmetic 16bit_arithmetic_fp16_shaders)

# Port of Vulkan-Samples' compute_shader_derivatives: a compute shader taking derivatives of a
# procedural pattern (shader model 6.6, so no DXBC) to draw its edges.
donut_compile_shaders(
    TARGET compute_shader_derivatives_shaders
    PROJECT_NAME "Compute Shader Derivatives"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/compute_shader_derivatives.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/compute_shader_derivatives.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/compute_shader_derivatives/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/compute_shader_derivatives/spirv
    SHADER_MODEL 6_6
)
add_tslang_example(compute_shader_derivatives)
add_tslang_example_test(compute_shader_derivatives)
# compute_shader_derivatives with NRI and NRIFramework instead of Donut: compute_shader_derivatives's shaders, NRIFramework's ImGui.
add_tslang_nri_example(compute_shader_derivatives_nri SHADERS compute_shader_derivatives_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(compute_shader_derivatives_nri)

# Port of Vulkan-Samples' logic_op_dynamic_state: a cube combined with the background by a logic
# operation picked in the UI (an NVRHI patch adds them, see DONUT_NVRHI_PATCHES above). Its model
# and cube map are Vulkan-Samples' (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF file copied, the
# KTX cube map converted to DDS.
donut_compile_shaders_all_platforms(
    TARGET logic_op_dynamic_state_shaders
    PROJECT_NAME "Logic Operations Dynamic State"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/logic_op_dynamic_state.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/logic_op_dynamic_state.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/logic_op_dynamic_state
)
add_tslang_example(logic_op_dynamic_state core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA logic_op_dynamic_state)
add_tslang_example_test(logic_op_dynamic_state)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(logic_op_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/logic_op_dynamic_state")
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/uffizi_rgba16f_cube.ktx")
    set(output "${logic_op_output}/uffizi_rgba16f_cube.dds")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
        DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
        COMMENT "Converting uffizi_rgba16f_cube.ktx to DDS"
        VERBATIM)
    set(logic_op_media "${output}")
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/cube.gltf")
    set(output "${logic_op_output}/cube.gltf")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
        DEPENDS "${source}"
        COMMENT "Copying cube.gltf"
        VERBATIM)
    list(APPEND logic_op_media "${output}")
    add_custom_target(logic_op_dynamic_state_media DEPENDS ${logic_op_media})
    add_dependencies(logic_op_dynamic_state logic_op_dynamic_state_media)
endif()

# logic_op_dynamic_state with NRI and NRIFramework instead of Donut: logic_op_dynamic_state's shaders, model and environment map, NRIFramework's ImGui.
add_tslang_nri_example(logic_op_dynamic_state_nri SHADERS logic_op_dynamic_state_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(logic_op_dynamic_state_nri)
if (TARGET logic_op_dynamic_state_media AND TARGET logic_op_dynamic_state_nri)
    add_dependencies(logic_op_dynamic_state_nri logic_op_dynamic_state_media)
endif()
# Donut's blit shaders (shaders/framework).
if (TARGET donut_shaders AND TARGET logic_op_dynamic_state_nri)
    add_dependencies(logic_op_dynamic_state_nri donut_shaders)
endif()

# Port of Vulkan-Samples' oit_depth_peeling: order-independent transparency by depth peeling, up to 8
# layers combined over a background. Its model and texture are Vulkan-Samples' (see
# VULKAN_SAMPLES_ASSETS_DIR above): the glTF file copied, the KTX texture converted to DDS.
donut_compile_shaders_all_platforms(
    TARGET oit_depth_peeling_shaders
    PROJECT_NAME "OIT Depth Peeling"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/oit_depth_peeling.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/oit_depth_peeling.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/oit_depth_peeling
)
add_tslang_example(oit_depth_peeling core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA oit_depth_peeling)
add_tslang_example_test(oit_depth_peeling)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(depth_peeling_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/oit_depth_peeling")
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/vulkan_logo_full.ktx")
    set(output "${depth_peeling_output}/vulkan_logo_full.dds")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
        DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
        COMMENT "Converting vulkan_logo_full.ktx to DDS"
        VERBATIM)
    set(depth_peeling_media "${output}")
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/torusknot.gltf")
    set(output "${depth_peeling_output}/torusknot.gltf")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
        DEPENDS "${source}"
        COMMENT "Copying torusknot.gltf"
        VERBATIM)
    list(APPEND depth_peeling_media "${output}")
    add_custom_target(oit_depth_peeling_media DEPENDS ${depth_peeling_media})
    add_dependencies(oit_depth_peeling oit_depth_peeling_media)
endif()

# oit_depth_peeling with NRI and NRIFramework instead of Donut: oit_depth_peeling's shaders, model and background, NRIFramework's ImGui.
add_tslang_nri_example(oit_depth_peeling_nri SHADERS oit_depth_peeling_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(oit_depth_peeling_nri)
if (TARGET oit_depth_peeling_media AND TARGET oit_depth_peeling_nri)
    add_dependencies(oit_depth_peeling_nri oit_depth_peeling_media)
endif()

# Port of Vulkan-Samples' render_octomap: a SLAM map as an octomap (instanced voxels), a glTF mesh
# and Gaussian splats. Its map files are Vulkan-Samples' (see VULKAN_SAMPLES_ASSETS_DIR above),
# copied.
donut_compile_shaders_all_platforms(
    TARGET render_octomap_shaders
    PROJECT_NAME "Render Octomap"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/render_octomap.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/render_octomap.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/render_octomap
)
add_tslang_example(render_octomap core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/octomap_common.ts core/matrix.ts MEDIA render_octomap)
add_tslang_example_test(render_octomap)
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(octomap_source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/octmap_and_splats")
    file(GLOB octomap_files RELATIVE "${octomap_source}" "${octomap_source}/*.bin" "${octomap_source}/*.gltf")
    set(octomap_media "")
    foreach(name ${octomap_files})
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/render_octomap/${name}")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${octomap_source}/${name}" "${output}"
            DEPENDS "${octomap_source}/${name}"
            COMMENT "Copying ${name}"
            VERBATIM)
        list(APPEND octomap_media "${output}")
    endforeach()
    add_custom_target(render_octomap_media DEPENDS ${octomap_media})
    add_dependencies(render_octomap render_octomap_media)
endif()

# render_octomap with NRI and NRIFramework instead of Donut: its shaders and map.
add_tslang_nri_example(render_octomap_nri SHADERS render_octomap_shaders core/octomap_common.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(render_octomap_nri)
if (TARGET render_octomap_media AND TARGET render_octomap_nri)
    add_dependencies(render_octomap_nri render_octomap_media)
endif()

# Port of Vulkan-Samples' ray_tracing_invocation_reorder: ray_tracing_extended's scene with shader
# execution reordering of the primary rays (shader model 6.9's hit objects; Vulkan's
# SPV_NV_shader_invocation_reorder as inline SPIR-V), and a hit group per material. Ray tracing
# needs D3D12 or Vulkan, so no DXBC. Its scene and textures are ray_tracing_extended's (see there).
donut_compile_shaders(
    TARGET ray_tracing_invocation_reorder_shaders
    PROJECT_NAME "Ray Tracing Invocation Reorder"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ray_tracing_invocation_reorder.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ray_tracing_invocation_reorder.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ray_tracing_invocation_reorder/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ray_tracing_invocation_reorder/spirv
)
# Hit objects are shader model 6.9: the Agility SDK runtime on D3D12 (the OS's may not have it).
if (NVRHI_WITH_DX12)
    add_tslang_example(ray_tracing_invocation_reorder core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/random.ts core/ray_tracing_extended_scene.ts core/matrix.ts core/d3d12_agility_sdk.cpp)
else()
    add_tslang_example(ray_tracing_invocation_reorder core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/random.ts core/matrix.ts core/ray_tracing_extended_scene.ts MEDIA ray_tracing_extended)
endif()
add_tslang_example_test(ray_tracing_invocation_reorder)
if (TARGET ray_tracing_extended_media)
    add_dependencies(ray_tracing_invocation_reorder ray_tracing_extended_media)
endif()

# Port of Vulkan-Samples' msaa: the Space Module scene forward shaded with or without
# multisampling, its color (and, before an outline post-processing pass, depth) resolved by the
# render pass (Vulkan) or in a separate pass. Its scene is Vulkan-Samples' assets too (see
# VULKAN_SAMPLES_ASSETS_DIR above): the glTF scene is copied and its base color textures (KTX 1
# ASTC) decoded to DDS, with the mip levels the framework generates for them.
donut_compile_shaders_all_platforms(
    TARGET msaa_shaders
    PROJECT_NAME "MSAA"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/msaa.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/msaa.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/msaa_post.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/msaa
)
add_tslang_example(msaa core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA msaa)
add_tslang_example_test(msaa)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(space_module_source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/space_module")
    set(space_module_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/msaa/space_module")
    set(msaa_media)
    foreach(file SpaceModule.gltf SpaceModule.bin)
        set(output "${space_module_output}/${file}")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${space_module_source}/${file}" "${output}"
            DEPENDS "${space_module_source}/${file}"
            COMMENT "Copying ${file}"
            VERBATIM)
        list(APPEND msaa_media "${output}")
    endforeach()
    # The scene's base color textures, in one conversion (in parallel), then their mip levels (see
    # tools/dds_mips.cpp).
    set(sources)
    set(outputs)
    set(arguments)
    foreach(name T_CylinderRoom T_Metal_D T_Glass_D T_ScreenUIV2 T_Pedestal_D T_Phone_D T_CircuitBoardV2_LowerRes)
        list(APPEND sources "${space_module_source}/${name}.ktx")
        list(APPEND outputs "${space_module_output}/${name}.dds")
        list(APPEND arguments "${space_module_source}/${name}.ktx" "${space_module_output}/${name}.dds")
    endforeach()
    add_custom_command(OUTPUT ${outputs}
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" ${arguments}
        COMMAND dds_mips ${outputs}
        DEPENDS ${sources} "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${CMAKE_CURRENT_SOURCE_DIR}/tools/astc.py" dds_mips
        COMMENT "Decoding the Space Module textures to DDS"
        VERBATIM)
    add_custom_target(msaa_media DEPENDS ${msaa_media} ${outputs})
    add_dependencies(msaa msaa_media)
endif()

# msaa with NRI and NRIFramework instead of Donut: its shaders and space module, the multisampled color resolved by shaders/nri_msaa_resolve.hlsl.
add_tslang_nri_example(msaa_nri SHADERS msaa_shaders core/donut_first_person_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
if (TARGET msaa_nri)
    add_dependencies(msaa_nri nri_msaa_resolve_shaders)
endif()
add_tslang_example_test(msaa_nri)
if (TARGET msaa_media AND TARGET msaa_nri)
    add_dependencies(msaa_nri msaa_media)
endif()

# Port of Vulkan-Samples' dynamic_blending: two overlapping faces blended by a blend state set in
# the UI (the sample's dynamic state is a pipeline per combination here): blending on or off, its
# operations and factors, Vulkan's advanced blend operations, and each face's color write mask.
donut_compile_shaders_all_platforms(
    TARGET dynamic_blending_shaders
    PROJECT_NAME "Dynamic Blending"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_blending.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_blending.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_blending
)
add_tslang_example(dynamic_blending core/vulkan_samples_camera.ts core/matrix.ts core/text_format.ts)
add_tslang_example_test(dynamic_blending)
# dynamic_blending with NRI and NRIFramework instead of Donut: dynamic_blending's shaders, NRIFramework's ImGui.
add_tslang_nri_example(dynamic_blending_nri SHADERS dynamic_blending_shaders core/vulkan_samples_camera.ts core/matrix.ts core/text_format.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(dynamic_blending_nri)

# Port of Vulkan-Samples' texture_mipmap_generation: a texture's mip chain generated on the GPU from
# its first level, and a tunnel sampled through it without mip maps, with them, and with
# anisotropic filtering. Its model and texture are Vulkan-Samples' assets too (see
# VULKAN_SAMPLES_ASSETS_DIR above): the glTF file is copied, the KTX texture converted to DDS.
donut_compile_shaders_all_platforms(
    TARGET texture_mipmap_generation_shaders
    PROJECT_NAME "Texture MipMap Generation"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/texture_mipmap_generation.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/texture_mipmap_generation.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/texture_mipmap_generation
)
add_tslang_example(texture_mipmap_generation core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA texture_mipmap_generation)
add_tslang_example_test(texture_mipmap_generation)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(mipmap_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/texture_mipmap_generation")
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/checkerboard_rgba.ktx")
    set(output "${mipmap_output}/checkerboard_rgba.dds")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
        DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
        COMMENT "Converting checkerboard_rgba.ktx to DDS"
        VERBATIM)
    set(mipmap_media "${output}")
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/tunnel_cylinder.gltf")
    set(output "${mipmap_output}/tunnel_cylinder.gltf")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
        DEPENDS "${source}"
        COMMENT "Copying tunnel_cylinder.gltf"
        VERBATIM)
    list(APPEND mipmap_media "${output}")
    add_custom_target(texture_mipmap_generation_media DEPENDS ${mipmap_media})
    add_dependencies(texture_mipmap_generation texture_mipmap_generation_media)
endif()

# texture_mipmap_generation with NRI and NRIFramework instead of Donut: its shaders, model and texture, the mips drawn level by level.
add_tslang_nri_example(texture_mipmap_generation_nri SHADERS texture_mipmap_generation_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(texture_mipmap_generation_nri)
if (TARGET texture_mipmap_generation_media AND TARGET texture_mipmap_generation_nri)
    add_dependencies(texture_mipmap_generation_nri texture_mipmap_generation_media)
endif()

# Port of Vulkan-Samples' ray_tracing_position_fetch: a robot ray traced, its closest hit shader
# reading the hit triangles' vertex positions from the acceleration structure. Vulkan only
# (VK_KHR_ray_tracing_position_fetch; D3D12 has it through NVAPI only), so SPIR-V only. Its scene is
# Vulkan-Samples' assets too (see VULKAN_SAMPLES_ASSETS_DIR above), copied.
donut_compile_shaders(
    TARGET ray_tracing_position_fetch_shaders
    PROJECT_NAME "Ray Tracing Position Fetch"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ray_tracing_position_fetch.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ray_tracing_position_fetch.hlsl
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ray_tracing_position_fetch/spirv
)
add_tslang_example(ray_tracing_position_fetch core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA ray_tracing_position_fetch)
add_tslang_example_test(ray_tracing_position_fetch APIS vk)
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(position_fetch_media)
    foreach(file scene.gltf scene.bin)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/pica_pica_robot/${file}")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/ray_tracing_position_fetch/pica_pica_robot/${file}")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying pica_pica_robot/${file}"
            VERBATIM)
        list(APPEND position_fetch_media "${output}")
    endforeach()
    add_custom_target(ray_tracing_position_fetch_media DEPENDS ${position_fetch_media})
    add_dependencies(ray_tracing_position_fetch ray_tracing_position_fetch_media)
endif()

# ray_tracing_position_fetch with NRI and NRIFramework instead of Donut: its shaders and scene; Vulkan
# only, as the Donut example.
add_tslang_nri_example(ray_tracing_position_fetch_nri SHADERS ray_tracing_position_fetch_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(ray_tracing_position_fetch_nri APIS vk)
if (TARGET ray_tracing_position_fetch_media AND TARGET ray_tracing_position_fetch_nri)
    add_dependencies(ray_tracing_position_fetch_nri ray_tracing_position_fetch_media)
endif()

# Port of Vulkan-Samples' fragment_shading_rate_dynamic: a scene drawn with a shading rate image
# that a compute shader makes each frame from the scene's frequency content (its colors'
# screen-space derivatives, from a reduced size pass). Variable rate shading with shading rate
# images needs D3D12 or Vulkan, so no DXBC. Its models and textures are Vulkan-Samples' assets too
# (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF files are copied, the KTX textures converted to DDS.
donut_compile_shaders(
    TARGET fragment_shading_rate_dynamic_shaders
    PROJECT_NAME "Dynamic Fragment Shading Rate"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fragment_shading_rate_dynamic.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fragment_shading_rate_dynamic.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fragment_shading_rate_dynamic_compute.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/fragment_shading_rate_dynamic/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/fragment_shading_rate_dynamic/spirv
)
add_tslang_example(fragment_shading_rate_dynamic core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts MEDIA fragment_shading_rate_dynamic)
add_tslang_example_test(fragment_shading_rate_dynamic)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(shading_rate_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/fragment_shading_rate_dynamic")
    set(shading_rate_media)
    foreach(texture skysphere_rgba vulkan_logo_full)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/${texture}.ktx")
        set(output "${shading_rate_output}/${texture}.dds")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
            DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
            COMMENT "Converting ${texture}.ktx to DDS"
            VERBATIM)
        list(APPEND shading_rate_media "${output}")
    endforeach()
    foreach(model geosphere textured_unit_cube)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/${model}.gltf")
        set(output "${shading_rate_output}/${model}.gltf")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${model}.gltf"
            VERBATIM)
        list(APPEND shading_rate_media "${output}")
    endforeach()
    add_custom_target(fragment_shading_rate_dynamic_media DEPENDS ${shading_rate_media})
    add_dependencies(fragment_shading_rate_dynamic fragment_shading_rate_dynamic_media)
endif()

# fragment_shading_rate_dynamic with NRI and NRIFramework instead of Donut: fragment_shading_rate_dynamic's shaders, model and textures.
add_tslang_nri_example(fragment_shading_rate_dynamic_nri SHADERS fragment_shading_rate_dynamic_shaders core/vulkan_samples_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(fragment_shading_rate_dynamic_nri)
if (TARGET fragment_shading_rate_dynamic_media AND TARGET fragment_shading_rate_dynamic_nri)
    add_dependencies(fragment_shading_rate_dynamic_nri fragment_shading_rate_dynamic_media)
endif()

# Port of Vulkan-Samples' texture_compression_comparison: Sponza with its textures transcoded at
# load time from Basis Universal KTX 2 files (UASTC, Zstandard supercompressed) into the format
# picked: RGBA8, BC7 or BC3 (ASTC and ETC2 where the GPU has them and NVRHI the formats), timed. The
# transcoding is Basis Universal's own transcoder (BASIS_UNIVERSAL_FETCH_TAG), fetched at configure
# time and linked into this example only, through core/basis_transcoder.cpp. Its scene is
# Vulkan-Samples' assets too (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF scene and the KTX 2
# textures are copied. Its shaders are msaa's (the framework's base.vert and base.frag).
set(BASIS_UNIVERSAL_FETCH_TAG "v1_60" CACHE STRING "Git tag of Basis Universal, whose transcoder texture_compression_comparison uses")
include(FetchContent)
FetchContent_Declare(basis_universal
    GIT_REPOSITORY https://github.com/BinomialLLC/basis_universal.git
    GIT_TAG ${BASIS_UNIVERSAL_FETCH_TAG}
    GIT_SHALLOW TRUE
    # The transcoder only: not its CMake project (the encoder and tools).
    SOURCE_SUBDIR transcoder-only)
FetchContent_MakeAvailable(basis_universal)
# Its Zstandard decoder is C.
enable_language(C)
add_library(basisu_transcoder STATIC
    "${basis_universal_SOURCE_DIR}/transcoder/basisu_transcoder.cpp"
    "${basis_universal_SOURCE_DIR}/zstd/zstddeclib.c")
target_include_directories(basisu_transcoder PUBLIC "${basis_universal_SOURCE_DIR}/transcoder")
# KTX 2 files, with Zstandard supercompression (its own decoder); no texture formats it doesn't need.
target_compile_definitions(basisu_transcoder PUBLIC BASISD_SUPPORT_KTX2=1 BASISD_SUPPORT_KTX2_ZSTD=1)
if (MSVC)
    target_compile_options(basisu_transcoder PRIVATE /W0)
else()
    target_compile_options(basisu_transcoder PRIVATE -w)
endif()
# Its hash_map asserts call safe_shift_left(1ULL, ...), ambiguous between the uint32_t and uint64_t
# overloads where uint64_t is unsigned long (64-bit Linux); GCC 14+ rejects that in a template body
# even when the template isn't instantiated. Also its users', which include the header.
target_compile_options(basisu_transcoder PUBLIC $<$<AND:$<COMPILE_LANGUAGE:CXX>,$<CXX_COMPILER_ID:GNU>>:-Wno-template-body>)
donut_compile_shaders_all_platforms(
    TARGET texture_compression_comparison_shaders
    PROJECT_NAME "Texture Compression Comparison"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/texture_compression_comparison.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/msaa.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/texture_compression_comparison
)
add_tslang_example(texture_compression_comparison core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts core/transcoded_texture.ts core/basis_transcoder.cpp MEDIA texture_compression_comparison)
add_tslang_example_test(texture_compression_comparison)
target_link_libraries(texture_compression_comparison PRIVATE basisu_transcoder)
if (TARGET texture_compression_comparison_app)
    target_link_libraries(texture_compression_comparison_app PRIVATE basisu_transcoder)
endif()
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(sponza_ktx2_source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/sponza")
    set(sponza_ktx2_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/texture_compression_comparison/sponza")
    set(compression_media)
    foreach(file Sponza01.gltf Sponza01.bin)
        set(output "${sponza_ktx2_output}/${file}")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${sponza_ktx2_source}/${file}" "${output}"
            DEPENDS "${sponza_ktx2_source}/${file}"
            COMMENT "Copying ${file}"
            VERBATIM)
        list(APPEND compression_media "${output}")
    endforeach()
    # The scene's images (KTX 1 files) as the sample loads them instead: ktx2/<name>.ktx2.
    foreach(name sponza_flagpole_diff lion background sponza_thorn_diff vase_plant spnza_bricks_a_diff
            sponza_ceiling_a_diff sponza_column_a_diff sponza_arch_diff sponza_column_c_diff sponza_details_diff
            sponza_floor_a_diff sponza_column_b_diff vase_dif vase_hanging vase_round chain_texture
            sponza_curtain_blue_diff sponza_curtain_diff sponza_curtain_green_diff sponza_fabric_green_diff
            sponza_fabric_blue_diff sponza_fabric_diff sponza_roof_diff)
        set(output "${sponza_ktx2_output}/ktx2/${name}.ktx2")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${sponza_ktx2_source}/ktx2/${name}.ktx2" "${output}"
            DEPENDS "${sponza_ktx2_source}/ktx2/${name}.ktx2"
            COMMENT "Copying ${name}.ktx2"
            VERBATIM)
        list(APPEND compression_media "${output}")
    endforeach()
    add_custom_target(texture_compression_comparison_media DEPENDS ${compression_media})
    add_dependencies(texture_compression_comparison texture_compression_comparison_media)
endif()

# texture_compression_comparison with NRI and NRIFramework instead of Donut: its shaders (msaa.hlsl's),
# its scene and KTX 2 textures (texture_compression_comparison_media) and Basis Universal's transcoder
# (core/basis_transcoder.cpp, compiled into nri_interop).
add_tslang_nri_example(texture_compression_comparison_nri SHADERS texture_compression_comparison_shaders core/matrix.ts
    core/donut_first_person_camera.ts core/transcoded_texture.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(texture_compression_comparison_nri)
if (TARGET texture_compression_comparison_media AND TARGET texture_compression_comparison_nri)
    add_dependencies(texture_compression_comparison_nri texture_compression_comparison_media)
endif()

# Port of Vulkan-Samples' shader_quad_control: a triangle over the screen, its pixel shader run in
# full quads (VK_KHR_shader_quad_control's execution mode, as DXC's inline SPIR-V; D3D12 runs whole
# quads anyway), optionally each quad showing its top left pixel's value. Quad operations need
# shader model 6, so no DXBC.
donut_compile_shaders(
    TARGET shader_quad_control_shaders
    PROJECT_NAME "Shader Quad Control"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/shader_quad_control.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/shader_quad_control.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/shader_quad_control/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/shader_quad_control/spirv
)
add_tslang_example(shader_quad_control)
add_tslang_example_test(shader_quad_control)
# shader_quad_control with NRI and NRIFramework instead of Donut: shader_quad_control's shaders, NRIFramework's ImGui.
add_tslang_nri_example(shader_quad_control_nri SHADERS shader_quad_control_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(shader_quad_control_nri)

# Port of Vulkan-Samples' dynamic_line_rasterization: a cube's edges drawn as lines whose
# rasterization mode (rectangular, Bresenham, smooth), width and stipple are set in the UI (the
# sample's dynamic state is a pipeline per combination here; an NVRHI patch adds them, see
# DONUT_NVRHI_PATCHES above), over a grid on the ground. Width and stipple are Vulkan's only.
donut_compile_shaders_all_platforms(
    TARGET dynamic_line_rasterization_shaders
    PROJECT_NAME "Dynamic Line Rasterization"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_line_rasterization.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_line_rasterization.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_line_rasterization
)
add_tslang_example(dynamic_line_rasterization core/vulkan_samples_camera.ts core/matrix.ts core/text_format.ts)
add_tslang_example_test(dynamic_line_rasterization)

# dynamic_line_rasterization with NRI and NRIFramework instead of Donut: its shaders, NRIFramework's
# ImGui; the lines' rasterization mode, width and stipple through an NRI patch
# (patches/NRI-line-rasterization.patch). The test variants cover each mode and a wide line (Vulkan's).
add_tslang_nri_example(dynamic_line_rasterization_nri SHADERS dynamic_line_rasterization_shaders core/vulkan_samples_camera.ts
    core/matrix.ts core/text_format.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(dynamic_line_rasterization_nri)
add_tslang_example_test(dynamic_line_rasterization_nri SUFFIX bresenham ARGS -mode 2)
add_tslang_example_test(dynamic_line_rasterization_nri SUFFIX smooth ARGS -mode 3)
add_tslang_example_test(dynamic_line_rasterization_nri SUFFIX wide APIS vk ARGS -mode 1 -width 5 -nostipple)

# Port of Vulkan-Samples' extended_dynamic_state2: primitives over an environment cube map, each
# with depth bias and rasterizer discard switched in the UI, a cube of triangle strips with
# primitive restart (an NVRHI patch adds it, see DONUT_NVRHI_PATCHES above) and a tessellated
# wireframe geosphere (the sample's dynamic state is pipelines here). Its scene, cube and cube map
# are Vulkan-Samples' assets too (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF files are copied,
# the KTX cube map converted to DDS.
donut_compile_shaders_all_platforms(
    TARGET extended_dynamic_state2_shaders
    PROJECT_NAME "Extended Dynamic State 2"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/extended_dynamic_state2.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/extended_dynamic_state2.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/extended_dynamic_state2
)
add_tslang_example(extended_dynamic_state2 core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts core/text_format.ts MEDIA extended_dynamic_state2)
add_tslang_example_test(extended_dynamic_state2)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/uffizi_rgba16f_cube.ktx")
    set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/extended_dynamic_state2/uffizi_rgba16f_cube.dds")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
        DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
        COMMENT "Converting uffizi_rgba16f_cube.ktx to DDS"
        VERBATIM)
    set(extended_dynamic_state2_media "${output}")
    foreach(model primitives/primitives cube)
        get_filename_component(name "${model}" NAME)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/${model}.gltf")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/extended_dynamic_state2/${name}.gltf")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${name}.gltf"
            VERBATIM)
        list(APPEND extended_dynamic_state2_media "${output}")
    endforeach()
    add_custom_target(extended_dynamic_state2_media DEPENDS ${extended_dynamic_state2_media})
    add_dependencies(extended_dynamic_state2 extended_dynamic_state2_media)
endif()

# extended_dynamic_state2 with NRI and NRIFramework instead of Donut: its shaders, scenes and environment map.
add_tslang_nri_example(extended_dynamic_state2_nri SHADERS extended_dynamic_state2_shaders core/vulkan_samples_camera.ts core/matrix.ts core/text_format.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(extended_dynamic_state2_nri)
if (TARGET extended_dynamic_state2_media AND TARGET extended_dynamic_state2_nri)
    add_dependencies(extended_dynamic_state2_nri extended_dynamic_state2_media)
endif()

# Port of Vulkan-Samples' fragment_shading_rate: a scene drawn with a shading rate image made once
# on the CPU, rings of coarser rates around the center. Variable rate shading with shading rate
# images needs D3D12 or Vulkan, so no DXBC. Its models and textures are Vulkan-Samples' assets too
# (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF files are copied, the KTX textures converted to DDS.
donut_compile_shaders(
    TARGET fragment_shading_rate_shaders
    PROJECT_NAME "Fragment Shading Rate"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fragment_shading_rate.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fragment_shading_rate.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/fragment_shading_rate/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/fragment_shading_rate/spirv
)
add_tslang_example(fragment_shading_rate core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA fragment_shading_rate)
add_tslang_example_test(fragment_shading_rate)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(fragment_shading_rate_output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/fragment_shading_rate")
    set(fragment_shading_rate_media)
    foreach(texture skysphere_rgba metalplate01_rgba)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/${texture}.ktx")
        set(output "${fragment_shading_rate_output}/${texture}.dds")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
            DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
            COMMENT "Converting ${texture}.ktx to DDS"
            VERBATIM)
        list(APPEND fragment_shading_rate_media "${output}")
    endforeach()
    foreach(model geosphere textured_unit_cube)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/${model}.gltf")
        set(output "${fragment_shading_rate_output}/${model}.gltf")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${model}.gltf"
            VERBATIM)
        list(APPEND fragment_shading_rate_media "${output}")
    endforeach()
    add_custom_target(fragment_shading_rate_media DEPENDS ${fragment_shading_rate_media})
    add_dependencies(fragment_shading_rate fragment_shading_rate_media)
endif()

# fragment_shading_rate with NRI and NRIFramework instead of Donut: fragment_shading_rate's shaders, model and textures.
add_tslang_nri_example(fragment_shading_rate_nri SHADERS fragment_shading_rate_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(fragment_shading_rate_nri)
if (TARGET fragment_shading_rate_media AND TARGET fragment_shading_rate_nri)
    add_dependencies(fragment_shading_rate_nri fragment_shading_rate_media)
endif()

# Port of Vulkan-Samples' memory_budget: its instancing sample's rocks around a planet (instancing's
# shaders) with the memory heaps' usage and budget (VK_EXT_memory_budget, or DXGI's on D3D). Its
# models and textures are Vulkan-Samples' assets too (see VULKAN_SAMPLES_ASSETS_DIR above): the
# glTF files are copied, the KTX textures converted to DDS.
donut_compile_shaders_all_platforms(
    TARGET memory_budget_shaders
    PROJECT_NAME "Memory Budget"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/memory_budget.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/instancing.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/memory_budget
)
add_tslang_example(memory_budget core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/random.ts core/matrix.ts core/text_format.ts MEDIA memory_budget)
add_tslang_example_test(memory_budget)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(memory_budget_media)
    foreach(texture texturearray_rocks_color_rgba lavaplanet_color_rgba)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/${texture}.ktx")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/memory_budget/${texture}.dds")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
            DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
            COMMENT "Converting ${texture}.ktx to DDS"
            VERBATIM)
        list(APPEND memory_budget_media "${output}")
    endforeach()
    foreach(model rock planet)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/${model}.gltf")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/memory_budget/${model}.gltf")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${model}.gltf"
            VERBATIM)
        list(APPEND memory_budget_media "${output}")
    endforeach()
    add_custom_target(memory_budget_media DEPENDS ${memory_budget_media})
    add_dependencies(memory_budget memory_budget_media)
endif()

# Port of Vulkan-Samples' mobile_nerf (after Google's MobileNeRF): neural radiance fields baked into
# textured meshes, each pixel's color from its two feature textures run through the model's small
# MLP in the pixel shader; four Lego models, instanced. Its models are Vulkan-Samples' assets too
# (see VULKAN_SAMPLES_ASSETS_DIR above): each model's glTF mesh, feature textures and MLP are copied.
donut_compile_shaders_all_platforms(
    TARGET mobile_nerf_shaders
    PROJECT_NAME "Mobile NeRF"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/mobile_nerf.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/mobile_nerf.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/mobile_nerf
)
add_tslang_example(mobile_nerf core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/mobile_nerf_common.ts core/matrix.ts MEDIA mobile_nerf)
add_tslang_example_test(mobile_nerf)
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(mobile_nerf_media)
    foreach(model lego_ball_phone lego_boba_fett_phone lego_monster_truck_phone lego_tractor_phone)
        foreach(file shape0.gltf shape0.pngfeat0.png shape0.pngfeat1.png mlp.json)
            set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/morpheus_team/${model}/${file}")
            set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/mobile_nerf/${model}/${file}")
            add_custom_command(OUTPUT "${output}"
                COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
                DEPENDS "${source}"
                COMMENT "Copying ${model}/${file}"
                VERBATIM)
            list(APPEND mobile_nerf_media "${output}")
        endforeach()
    endforeach()
    add_custom_target(mobile_nerf_media DEPENDS ${mobile_nerf_media})
    add_dependencies(mobile_nerf mobile_nerf_media)
endif()

# mobile_nerf with NRI and NRIFramework instead of Donut: mobile_nerf's shaders and NeRF scenes.
add_tslang_nri_example(mobile_nerf_nri SHADERS mobile_nerf_shaders core/mobile_nerf_common.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(mobile_nerf_nri)
if (TARGET mobile_nerf_media AND TARGET mobile_nerf_nri)
    add_dependencies(mobile_nerf_nri mobile_nerf_media)
endif()

# Port of Vulkan-Samples' dynamic_primitive_clipping: an object drawn twice with user clip distances
# (SV_ClipDistance), the second time negated, the clip distance function picked in the UI, and
# depth clipping switched (the sample's dynamic state is a pipeline of its own here). Its models are
# Vulkan-Samples' assets too (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF files are copied.
donut_compile_shaders_all_platforms(
    TARGET dynamic_primitive_clipping_shaders
    PROJECT_NAME "Dynamic Primitive Clipping"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_primitive_clipping.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_primitive_clipping.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_primitive_clipping
)
add_tslang_example(dynamic_primitive_clipping core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts core/text_format.ts MEDIA dynamic_primitive_clipping)
add_tslang_example_test(dynamic_primitive_clipping)
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(dynamic_primitive_clipping_media)
    foreach(model teapot torusknot geosphere)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/${model}.gltf")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/dynamic_primitive_clipping/${model}.gltf")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${model}.gltf"
            VERBATIM)
        list(APPEND dynamic_primitive_clipping_media "${output}")
    endforeach()
    add_custom_target(dynamic_primitive_clipping_media DEPENDS ${dynamic_primitive_clipping_media})
    add_dependencies(dynamic_primitive_clipping dynamic_primitive_clipping_media)
endif()
# dynamic_primitive_clipping with NRI and NRIFramework instead of Donut: dynamic_primitive_clipping's shaders and models, NRIFramework's ImGui.
add_tslang_nri_example(dynamic_primitive_clipping_nri SHADERS dynamic_primitive_clipping_shaders core/vulkan_samples_camera.ts core/matrix.ts core/text_format.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(dynamic_primitive_clipping_nri)
if (TARGET dynamic_primitive_clipping_media AND TARGET dynamic_primitive_clipping_nri)
    add_dependencies(dynamic_primitive_clipping_nri dynamic_primitive_clipping_media)
endif()

# Port of Vulkan-Samples' mobile_nerf_rayquery: mobile_nerf's NeRFs found by inline ray queries in a
# pixel shader (a TLAS of the models' meshes) instead of rasterized, each hit's feature textures run
# through its model's MLP. It reads mobile_nerf's copy of the models. Ray queries need D3D12 or
# Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET mobile_nerf_rayquery_shaders
    PROJECT_NAME "Mobile NeRF Ray Query"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/mobile_nerf_rayquery.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/mobile_nerf_rayquery.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/mobile_nerf_rayquery/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/mobile_nerf_rayquery/spirv
)
add_tslang_example(mobile_nerf_rayquery core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/mobile_nerf_common.ts core/matrix.ts MEDIA mobile_nerf)
add_tslang_example_test(mobile_nerf_rayquery)
if (TARGET mobile_nerf_media)
    add_dependencies(mobile_nerf_rayquery mobile_nerf_media)
endif()

# mobile_nerf_rayquery with NRI and NRIFramework instead of Donut: its shaders and mobile_nerf's NeRF
# scenes.
add_tslang_nri_example(mobile_nerf_rayquery_nri SHADERS mobile_nerf_rayquery_shaders core/mobile_nerf_common.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(mobile_nerf_rayquery_nri)
if (TARGET mobile_nerf_media AND TARGET mobile_nerf_rayquery_nri)
    add_dependencies(mobile_nerf_rayquery_nri mobile_nerf_media)
endif()

# Port of Vulkan-Samples' ray_queries: Sponza rasterized, each pixel shaded by inline ray queries
# from its pixel shader against a TLAS of the scene (ambient occlusion and a hard shadow from a
# moving light). It reads ray_tracing_extended's copy of the scene. Ray queries need D3D12 or
# Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET ray_queries_shaders
    PROJECT_NAME "Ray Queries"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ray_queries.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ray_queries.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ray_queries/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ray_queries/spirv
)
add_tslang_example(ray_queries core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts MEDIA ray_tracing_extended)
add_tslang_example_test(ray_queries)
if (TARGET ray_tracing_extended_media)
    add_dependencies(ray_queries ray_tracing_extended_media)
endif()

# ray_queries with NRI and NRIFramework instead of Donut: its shaders and ray_tracing_extended's copy
# of Sponza.
add_tslang_nri_example(ray_queries_nri SHADERS ray_queries_shaders core/vulkan_samples_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(ray_queries_nri)
if (TARGET ray_tracing_extended_media AND TARGET ray_queries_nri)
    add_dependencies(ray_queries_nri ray_tracing_extended_media)
endif()

# Port of Vulkan-Samples' ray_tracing_reflection: two colored cubes over a slightly reflective floor
# between two mirrors, ray traced with reflections (rays bounced up to 64 times) and shadow rays.
# The scene is built in code. Ray tracing needs D3D12 or Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET ray_tracing_reflection_shaders
    PROJECT_NAME "Ray Tracing Reflection"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ray_tracing_reflection.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ray_tracing_reflection.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ray_tracing_reflection/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ray_tracing_reflection/spirv
)
add_tslang_example(ray_tracing_reflection core/vulkan_samples_camera.ts core/matrix.ts)
add_tslang_example_test(ray_tracing_reflection)

# ray_tracing_reflection with NRI and NRIFramework instead of Donut: the same shader library.
add_tslang_nri_example(ray_tracing_reflection_nri SHADERS ray_tracing_reflection_shaders core/vulkan_samples_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(ray_tracing_reflection_nri)

# Port of Vulkan-Samples' timestamp_queries: its hdr sample (hdr's shaders and models) with the GPU
# time of each pass measured by timer queries and shown in the UI.
donut_compile_shaders_all_platforms(
    TARGET timestamp_queries_shaders
    PROJECT_NAME "Timestamp Queries"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/timestamp_queries.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/hdr.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/timestamp_queries
)
add_tslang_example(timestamp_queries core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA hdr)
add_tslang_example_test(timestamp_queries)
if (TARGET hdr_media)
    add_dependencies(timestamp_queries hdr_media)
endif()

# timestamp_queries with NRI and NRIFramework instead of Donut: its shaders, hdr's models and environment map.
add_tslang_nri_example(timestamp_queries_nri SHADERS timestamp_queries_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(timestamp_queries_nri)
if (TARGET hdr_media AND TARGET timestamp_queries_nri)
    add_dependencies(timestamp_queries_nri hdr_media)
endif()

# Port of Vulkan-Samples' patch_control_points: a terrain drawn twice as wireframe tessellated
# patches, tessellated and colored by their edges' distance from the camera; the sample's second
# pipeline sets its patch control points dynamically. Its model is a Vulkan-Samples asset too (see
# VULKAN_SAMPLES_ASSETS_DIR above): the glTF file is copied.
donut_compile_shaders_all_platforms(
    TARGET patch_control_points_shaders
    PROJECT_NAME "Patch Control Points"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/patch_control_points.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/patch_control_points.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/patch_control_points
)
add_tslang_example(patch_control_points core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts MEDIA patch_control_points)
add_tslang_example_test(patch_control_points)
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/terrain/terrain.gltf")
    set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/patch_control_points/terrain.gltf")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
        DEPENDS "${source}"
        COMMENT "Copying terrain.gltf"
        VERBATIM)
    add_custom_target(patch_control_points_media DEPENDS "${output}")
    add_dependencies(patch_control_points patch_control_points_media)
endif()

# patch_control_points with NRI and NRIFramework instead of Donut: patch_control_points' shaders and terrain, NRIFramework's ImGui.
add_tslang_nri_example(patch_control_points_nri SHADERS patch_control_points_shaders core/vulkan_samples_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(patch_control_points_nri)
if (TARGET patch_control_points_media AND TARGET patch_control_points_nri)
    add_dependencies(patch_control_points_nri patch_control_points_media)
endif()

# Port of Vulkan-Samples' descriptor_indexing: two grids of rotating quads reading 64 small textures
# from bindless texture arrays, one by a non-uniform index, the other by streaming each quad's
# texture into a table already bound (update after bind). Bindless needs D3D12 or Vulkan, so no
# DXBC.
donut_compile_shaders(
    TARGET descriptor_indexing_shaders
    PROJECT_NAME "Descriptor Indexing"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/descriptor_indexing.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/descriptor_indexing.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/descriptor_indexing/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/descriptor_indexing/spirv
)
add_tslang_example(descriptor_indexing)
add_tslang_example_test(descriptor_indexing)
# descriptor_indexing with NRI and NRIFramework instead of Donut: descriptor_indexing's shaders.
add_tslang_nri_example(descriptor_indexing_nri SHADERS descriptor_indexing_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(descriptor_indexing_nri)

# Port of Vulkan-Samples' timeline_semaphore: Conway's Game of Life stepped on the compute queue,
# drawn by the graphics queue once the compute work is done (the sample orders its two queues'
# threads with a timeline semaphore; NVRHI orders the queues itself).
donut_compile_shaders_all_platforms(
    TARGET timeline_semaphore_shaders
    PROJECT_NAME "Timeline Semaphore"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/timeline_semaphore.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/timeline_semaphore.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/timeline_semaphore
)
add_tslang_example(timeline_semaphore)
add_tslang_example_test(timeline_semaphore)
# timeline_semaphore with NRI and NRIFramework instead of Donut: timeline_semaphore's shaders.
add_tslang_nri_example(timeline_semaphore_nri SHADERS timeline_semaphore_shaders core/nri_swap_chain.ts)
add_tslang_example_test(timeline_semaphore_nri)

# Port of Vulkan-Samples' color_write_enable: a triangle drawn into three targets, each written in
# one channel (or not at all, switched in the UI), then added up into the back buffer.
donut_compile_shaders_all_platforms(
    TARGET color_write_enable_shaders
    PROJECT_NAME "Color Write Enable"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/color_write_enable.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/color_write_enable.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/color_write_enable
)
add_tslang_example(color_write_enable)
add_tslang_example_test(color_write_enable)
# color_write_enable with NRI and NRIFramework instead of Donut: color_write_enable's shaders, NRIFramework's ImGui.
add_tslang_nri_example(color_write_enable_nri SHADERS color_write_enable_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(color_write_enable_nri)

# Port of Vulkan-Samples' dynamic_multisample_rasterization: the Space Module scene with its normal
# and metallic-roughness maps, drawn with the sample count picked in the UI (the sample's dynamic
# rasterization samples; pipelines per count here) and resolved into the back buffer. It reads
# msaa's copy of the scene and base color textures (see VULKAN_SAMPLES_ASSETS_DIR above); its
# other textures are decoded to DDS here.
donut_compile_shaders_all_platforms(
    TARGET dynamic_multisample_rasterization_shaders
    PROJECT_NAME "Dynamic Multisample Rasterization"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_multisample_rasterization.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_multisample_rasterization.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_multisample_rasterization
)
add_tslang_example(dynamic_multisample_rasterization core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA msaa dynamic_multisample_rasterization)
add_tslang_example_test(dynamic_multisample_rasterization)
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(sources)
    set(outputs)
    set(arguments)
    foreach(name PlaneCylinderRoom_M_CylinderRoom_Normal PlaneCylinderRoom_M_CylinderRoom_OcclusionRoughnessMetallic
            T_Metal_S T_Pedestal_N T_Pedestal_S phone_NORM phone_SPEC)
        list(APPEND sources "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/space_module/${name}.ktx")
        list(APPEND outputs "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/dynamic_multisample_rasterization/${name}.dds")
        list(APPEND arguments "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/space_module/${name}.ktx"
            "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/dynamic_multisample_rasterization/${name}.dds")
    endforeach()
    add_custom_command(OUTPUT ${outputs}
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" ${arguments}
        COMMAND dds_mips ${outputs}
        DEPENDS ${sources} "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${CMAKE_CURRENT_SOURCE_DIR}/tools/astc.py" dds_mips
        COMMENT "Decoding the Space Module's normal and metallic-roughness textures to DDS"
        VERBATIM)
    add_custom_target(dynamic_multisample_rasterization_media DEPENDS ${outputs})
    add_dependencies(dynamic_multisample_rasterization dynamic_multisample_rasterization_media msaa_media)
endif()

# dynamic_multisample_rasterization with NRI and NRIFramework instead of Donut: its shaders and msaa's space module.
add_tslang_nri_example(dynamic_multisample_rasterization_nri SHADERS dynamic_multisample_rasterization_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
# The NRI examples' multisample resolve by a shader (see the .hlsl).
donut_compile_shaders_all_platforms(
    TARGET nri_msaa_resolve_shaders
    PROJECT_NAME "NRI MSAA Resolve"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nri_msaa_resolve.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/nri_msaa_resolve.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nri_msaa_resolve
)
if (TARGET dynamic_multisample_rasterization_nri)
    add_dependencies(dynamic_multisample_rasterization_nri nri_msaa_resolve_shaders)
endif()
add_tslang_example_test(dynamic_multisample_rasterization_nri)
if (TARGET dynamic_multisample_rasterization_media AND TARGET msaa_media AND TARGET dynamic_multisample_rasterization_nri)
    add_dependencies(dynamic_multisample_rasterization_nri dynamic_multisample_rasterization_media msaa_media)
endif()

# Port of Vulkan-Samples' vertex_dynamic_state: hdr's skybox and a reflective cube, then a cube made
# in code with another vertex layout (the sample's dynamic vertex input; a pipeline per layout
# here). It reads hdr's copies of the models and cube map.
donut_compile_shaders_all_platforms(
    TARGET vertex_dynamic_state_shaders
    PROJECT_NAME "Vertex Dynamic State"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/vertex_dynamic_state.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/vertex_dynamic_state.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/vertex_dynamic_state
)
add_tslang_example(vertex_dynamic_state core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts MEDIA hdr)
add_tslang_example_test(vertex_dynamic_state)
if (TARGET hdr_media)
    add_dependencies(vertex_dynamic_state hdr_media)
endif()
# vertex_dynamic_state with NRI and NRIFramework instead of Donut: vertex_dynamic_state's shaders and model.
add_tslang_nri_example(vertex_dynamic_state_nri SHADERS vertex_dynamic_state_shaders core/vulkan_samples_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(vertex_dynamic_state_nri)
if (TARGET hdr_media AND TARGET vertex_dynamic_state_nri)
    add_dependencies(vertex_dynamic_state_nri hdr_media)
endif()

# Port of Vulkan-Samples' dynamic_rendering: hdr's skybox and a reflective geosphere (the sample's
# point, rendering without render pass objects, is how NVRHI draws anyway). vertex_dynamic_state's
# shaders; hdr's copies of the models and cube map.
donut_compile_shaders_all_platforms(
    TARGET dynamic_rendering_shaders
    PROJECT_NAME "Dynamic Rendering"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_rendering.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/vertex_dynamic_state.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_rendering
)
add_tslang_example(dynamic_rendering core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts MEDIA hdr)
add_tslang_example_test(dynamic_rendering)
if (TARGET hdr_media)
    add_dependencies(dynamic_rendering hdr_media)
endif()
# dynamic_rendering with NRI and NRIFramework instead of Donut: dynamic_rendering's shaders and models.
add_tslang_nri_example(dynamic_rendering_nri SHADERS dynamic_rendering_shaders core/vulkan_samples_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(dynamic_rendering_nri)
if (TARGET hdr_media AND TARGET dynamic_rendering_nri)
    add_dependencies(dynamic_rendering_nri hdr_media)
endif()

# Port of Vulkan-Samples' graphics_pipeline_library: a grid of spinning teapots, each with a pipeline
# of its own and a lighting model picked at random ("Add pipeline" adds one). The sample links them
# from pipeline libraries on a thread; NVRHI has no pipeline libraries: ordinary pipelines here. It
# reads hdr's copy of the model.
donut_compile_shaders_all_platforms(
    TARGET graphics_pipeline_library_shaders
    PROJECT_NAME "Graphics Pipeline Library"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/graphics_pipeline_library.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/graphics_pipeline_library.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/graphics_pipeline_library
)
add_tslang_example(graphics_pipeline_library core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts MEDIA hdr)
add_tslang_example_test(graphics_pipeline_library)
if (TARGET hdr_media)
    add_dependencies(graphics_pipeline_library hdr_media)
endif()

# Port of Vulkan-Samples' mesh_shading: one mesh shader workgroup outputs a red triangle (no vertex
# input, no task shader). Mesh shaders need D3D12 or Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET mesh_shading_shaders
    PROJECT_NAME "Mesh Shading"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/mesh_shading.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/mesh_shading.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/mesh_shading/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/mesh_shading/spirv
    SHADERMAKE_OPTIONS_SPIRV "--spirvExt SPV_EXT_mesh_shader"
)
add_tslang_example(mesh_shading)
add_tslang_example_test(mesh_shading)
# mesh_shading with NRI and NRIFramework instead of Donut: mesh_shading's shaders.
add_tslang_nri_example(mesh_shading_nri SHADERS mesh_shading_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(mesh_shading_nri)

# Port of Vulkan-Samples' dynamic_uniform_buffers: 125 spinning cubes, one draw each, their model
# matrices in slices of one uniform buffer (the sample's dynamic offsets are a binding set per slice
# here).
donut_compile_shaders_all_platforms(
    TARGET dynamic_uniform_buffers_shaders
    PROJECT_NAME "Dynamic Uniform Buffers"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_uniform_buffers.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_uniform_buffers.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_uniform_buffers
)
add_tslang_example(dynamic_uniform_buffers core/vulkan_samples_camera.ts core/matrix.ts)
add_tslang_example_test(dynamic_uniform_buffers)
# dynamic_uniform_buffers with NRI and NRIFramework instead of Donut: dynamic_uniform_buffers' shaders.
add_tslang_nri_example(dynamic_uniform_buffers_nri SHADERS dynamic_uniform_buffers_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(dynamic_uniform_buffers_nri)

# Port of LunarG VulkanSamples' Hologram (Sample-Programs/Hologram): 5000 pyramids, icospheres and teapots drifting and turning, each lit by
# its own light and blended with no depth buffer, their draws recorded by worker threads into
# command lists of their own (draw batches on the thread pool: the sample's secondary command
# buffers), each object's parameter block a slice of one constant buffer (the sample's dynamic
# offsets). The simulation runs on the main thread (the sample's workers step it too). The teapot
# is examples/hologram/hologram_teapot.ts (from the sample's Meshes.teapot.h, Chromium's BSD notice kept).
donut_compile_shaders_all_platforms(
    TARGET hologram_shaders
    PROJECT_NAME "Hologram"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/hologram.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/hologram.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/hologram
)
add_tslang_example(hologram examples/hologram/hologram_teapot.ts)
add_tslang_example_test(hologram)
add_tslang_example_test(hologram SUFFIX single_threaded ARGS -s)

# Port of golden-line (github.com/StarKnightt/golden-line, MIT), a three.js WebGPU page: an endless
# railway through countryside at golden hour. Its ground and sky so far: the world generated on the
# CPU as the original does (examples/golden_line/golden_line_world.ts, checked against the original's arrays), its
# terrain and atmosphere node materials in shaders/golden_line.hlsl; its trees (examples/golden_line/golden_line_trees.ts,
# _treegen.ts, _textures.ts, _vegetation.ts) culled and drawn by shaders/golden_line_trees.hlsl; its water
# (examples/golden_line/golden_line_water.ts, shaders/golden_line_water.hlsl) with a planar mirror; its grass, wheat,
# flowers and reeds (examples/golden_line/golden_line_grass.ts, shaders/golden_line_grass.hlsl); its train
# (examples/golden_line/golden_line_train.ts with the meshes of _loco.ts, _tender.ts, _coach.ts, built with the three.js
# geometry ports of _traingeo.ts, _extrude.ts and _wheels.ts; shaders/golden_line_train.hlsl), and inside
# it the footplate with its crew (_cab.ts) and the furnished saloon (_saloon.ts, its light baked by _bake.ts;
# shaders/golden_line_interior.hlsl); and its structures beside the line: the track and sleepers (_trackway.ts),
# telegraph poles, fences, mileposts, bales and dry-stone walls (_lineside.ts), built with the mesh writer of
# _structkit.ts and the surface textures of _surfaces.ts (shaders/golden_line_structures.hlsl).
donut_compile_shaders_all_platforms(
    TARGET golden_line_shaders
    PROJECT_NAME "Golden Line"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_common.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_trees.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_water.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_rtxprobe.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_grass.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_train.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_train.hlsli ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_interior.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_structures.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_hud.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_dlss5.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_rtxframe.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_rtxp.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_rtxp.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_guides.hlsli
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/golden_line
)
# -rtx's portable path with NRD (WITH_NRD_SDK): SIGMA's inputs packed by NRD's NRD.hlsli, and the composite with its
# shadow, beside golden_line's own shaders (D3D12 and Vulkan only: the portable path's APIs)
if (NRD_SDK_FOUND)
    donut_compile_shaders(
        TARGET golden_line_nrd_shaders
        PROJECT_NAME "Golden Line NRD"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_nrd.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_nrd.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/golden_line_rtxp.hlsli
        INCLUDES ${NRD_SDK_SHADERS_DIR}
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/golden_line/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/golden_line/spirv
    )
endif()
# -rtx: the trees' opacity micromaps baked at start-up (the OMM SDK's GPU baker, examples/opacity_micromaps/omm_bake.cpp;
# without the SDK -rtx throws) and traced by shader model 6.9's ray queries on D3D12 (the Agility SDK runtime)
set(GOLDEN_LINE_AGILITY_SDK "")
if (NVRHI_WITH_DX12)
    set(GOLDEN_LINE_AGILITY_SDK core/d3d12_agility_sdk.cpp)
endif()
add_tslang_example(golden_line examples/golden_line/golden_line_world.ts examples/golden_line/golden_line_stream.ts examples/golden_line/golden_line_sky.ts examples/golden_line/golden_line_treecore.ts examples/golden_line/golden_line_watercore.ts examples/golden_line/golden_line_grasscore.ts examples/golden_line/golden_line_structurecore.ts examples/golden_line/golden_line_traincore.ts examples/golden_line/golden_line_steamcore.ts examples/golden_line/golden_line_bloomcore.ts examples/golden_line/golden_line_trees.ts examples/golden_line/golden_line_treegen.ts
    examples/golden_line/golden_line_textures.ts examples/golden_line/golden_line_vegetation.ts examples/golden_line/golden_line_water.ts examples/golden_line/golden_line_grass.ts
    examples/golden_line/golden_line_train.ts examples/golden_line/golden_line_traingeo.ts examples/golden_line/golden_line_extrude.ts examples/golden_line/golden_line_wheels.ts
    examples/golden_line/golden_line_loco.ts examples/golden_line/golden_line_tender.ts examples/golden_line/golden_line_coach.ts examples/golden_line/golden_line_cab.ts examples/golden_line/golden_line_saloon.ts examples/golden_line/golden_line_bake.ts
    examples/golden_line/golden_line_structkit.ts examples/golden_line/golden_line_surfaces.ts examples/golden_line/golden_line_trackway.ts examples/golden_line/golden_line_lineside.ts
    examples/golden_line/golden_line_structures.ts examples/golden_line/golden_line_bridgekit.ts examples/golden_line/golden_line_bridges.ts
    examples/golden_line/golden_line_tunnel.ts examples/golden_line/golden_line_portal.ts examples/golden_line/golden_line_houses.ts examples/golden_line/golden_line_station.ts
    examples/golden_line/golden_line_signs.ts
    examples/golden_line/golden_line_shadowfit.ts examples/golden_line/golden_line_shadows.ts examples/golden_line/golden_line_puffs.ts
    examples/golden_line/golden_line_plume.ts examples/golden_line/golden_line_steam.ts examples/golden_line/golden_line_birdscore.ts examples/golden_line/golden_line_birds.ts examples/golden_line/golden_line_motescore.ts examples/golden_line/golden_line_motes.ts examples/golden_line/golden_line_bloom.ts examples/golden_line/golden_line_shots.ts examples/golden_line/golden_line_ride.ts
    examples/golden_line/golden_line_hudcore.ts examples/golden_line/golden_line_hud.ts examples/golden_line/golden_line_soundbank.ts examples/golden_line/golden_line_sound.ts examples/golden_line/golden_line_dlss5.ts examples/golden_line/golden_line_rtx.ts examples/golden_line/golden_line_rtxterrain.ts examples/golden_line/golden_line_rtxtrees.ts examples/golden_line/golden_line_rtxgrass.ts examples/golden_line/golden_line_rtxstructures.ts examples/golden_line/golden_line_profile.ts examples/golden_line/golden_line_rtxshader.ts examples/golden_line/golden_line_rtxframe.ts examples/golden_line/golden_line_guides.ts examples/golden_line/web_audio.ts examples/golden_line/web_audio_graph.ts examples/golden_line/web_audio_param.ts
    examples/golden_line/web_audio_convolver.ts examples/golden_line/web_audio_compressor.ts core/audio_output.ts core/audio_output.cpp
    examples/opacity_micromaps/omm_bake.ts examples/opacity_micromaps/omm_bake.cpp core/clas.ts core/clas.cpp core/fsr.ts core/fsr.cpp core/fsr_vk.cpp core/nrd.ts core/nrd_view.ts core/nrd.cpp core/ptlas.cpp ${GOLDEN_LINE_AGILITY_SDK})
target_link_libraries(golden_line PRIVATE ${WEB_AUDIO_LIBRARIES} ${OMM_SDK_LIBRARIES} ${NRD_SDK_LIBRARIES})
if (NRD_SDK_FOUND)
    add_dependencies(golden_line nrd_shaders golden_line_nrd_shaders)
endif()
add_tslang_example_test(golden_line)
add_tslang_example_test(golden_line SUFFIX cab ARGS -shot cab)
add_tslang_example_test(golden_line SUFFIX seat ARGS -shot seat)
# DLSS 5 over the opening take, in builds with DLSS-NR (it fails where the GPU or driver can't run it).
if (DLSS_NR_INCLUDE_DIRS)
    add_tslang_example_test(golden_line SUFFIX dlss5 ARGS -dlss5)
endif()
# The RTX showcase (-rtx: ray-traced shadows from a TLAS of the terrain and the train), in builds with DLSS and
# the D3D12 cluster API (the release-rtx preset), and its error on D3D11, which has no ray tracing.
if (DONUT_WITH_DLSS AND NVRHI_D3D12_WITH_DXRCLUSTER AND NOT ANDROID AND (NTG_EXAMPLE_TESTS OR NTG_PROJECT_FILE))
    add_tslang_example_test(golden_line SUFFIX rtx ARGS -rtx)
    # (the trees' count, then the opening take's shadow-box checks, the train's and the trees': not skipped by a changed
    # default)
    set_tests_properties(golden_line.rtx.dx12 golden_line.rtx.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX: terrain [1-9][0-9]* chunks as cluster BLASes[^\r\n]*[\r\n]+RTX terrain probe: 18 of 18 rays hit the terrain[\r\n]+RTX terrain hits: 18 of 18 shaded[\r\n]+RTX: trees [0-9]+ near, [0-9]+ far, 0 over [^\r\n]*[\r\n]+RTX: grass [1-9][0-9]* clumps, [1-9][0-9]* clusters in [1-9][0-9]* tiles [^\r\n]*, 0 over the room[\r\n]+RTX shadow: [0-9.]+ of [0-9.]+ [(][0-9.]+, at most [0-9.]+ with the lighting rays[)][\r\n]+RTX tree shadow: [0-9.]+ of [0-9.]+[\r\n]+RTX crown: [^\r\n]*[\r\n]+RTX grass shadow: [0-9.]+ [^\r\n]*[\r\n]+RTX grass lit: [0-9.]+ [^\r\n]*[\r\n]+RTX train reflections: [^\r\n]*[\r\n]+RTX bounce: [0-9.]+ of the ballast[^\r\n]*[\r\n]+Test PASSED")
    # the floating origin's step under the train, the coach and the bore from inside, the shadows back on the cascades
    add_tslang_example_test(golden_line SUFFIX rtx_trainz ARGS -rtx -trainz 1020)
    add_tslang_example_test(golden_line SUFFIX rtx_seat ARGS -rtx -shot seat)
    add_tslang_example_test(golden_line SUFFIX rtx_tunnel ARGS -rtx -shot tunnel)
    add_tslang_example_test(golden_line SUFFIX rtx_off ARGS -rtx -rtxShadows 0)
    # the lake's mirror (one target) beside the scene's three; the normal guide shown in the frame's place
    add_tslang_example_test(golden_line SUFFIX rtx_lake ARGS -rtx -preset lake)
    add_tslang_example_test(golden_line SUFFIX rtx_guides ARGS -rtx -rtxView 2)
    # the river under the viaduct writes the water's own guides (its roughness shown), not the bed's under it
    add_tslang_example_test(golden_line SUFFIX rtx_water_guides ARGS -rtx -preset bridge -rtxView 3)
    # the lighting rays' sky visibility: hidden under the engine, open over the ballast ahead; and turned off while
    # running
    add_tslang_example_test(golden_line SUFFIX rtx_sky_visibility ARGS -rtx -rtxView 4)
    add_tslang_example_test(golden_line SUFFIX rtx_lighting_toggle ARGS -rtx -rtxView 4 -rtxLightingAt 15 0)
    set_tests_properties(golden_line.rtx_sky_visibility.dx12 golden_line.rtx_sky_visibility.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX sky visibility: [^\r\n]*lighting 1[\r\n]+RTX sky visibility: canopy [0-9.]+ [^\r\n]*[\r\n]+Test PASSED")
    set_tests_properties(golden_line.rtx_lighting_toggle.dx12 golden_line.rtx_lighting_toggle.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX sky visibility: [^\r\n]*lighting 0[\r\n]+Test PASSED")
    # the river under the viaduct reflects its bank by rays (no mirror pass), by the planar mirror with them off, and
    # with them turned off while running; at another DLSS-RR quality; the train's paint at the blue hour
    add_tslang_example_test(golden_line SUFFIX rtx_river ARGS -rtx -preset bridge)
    add_tslang_example_test(golden_line SUFFIX rtx_river_off ARGS -rtx -preset bridge -rtxReflections 0)
    add_tslang_example_test(golden_line SUFFIX rtx_river_toggle ARGS -rtx -preset bridge -rtxReflectionsAt 15 0)
    add_tslang_example_test(golden_line SUFFIX rtx_river_q3 ARGS -rtx -preset bridge -rtxQuality 3)
    add_tslang_example_test(golden_line SUFFIX rtx_blue ARGS -rtx -time 1)
    set_tests_properties(golden_line.rtx_river.dx12 golden_line.rtx_river.vk golden_line.rtx_river_q3.dx12 golden_line.rtx_river_q3.vk
        PROPERTIES PASS_REGULAR_EXPRESSION "RTX river: bank [0-9.]+ [^\r\n]*, viaduct [0-9.]+ [^\r\n]*, mirror passes 0[\r\n]+Test PASSED")
    set_tests_properties(golden_line.rtx_river_off.dx12 golden_line.rtx_river_off.vk golden_line.rtx_river_toggle.dx12
        golden_line.rtx_river_toggle.vk PROPERTIES PASS_REGULAR_EXPRESSION "RTX river: bank [0-9.]+ [^\r\n]*, viaduct [0-9.]+ [^\r\n]*, mirror passes [1-9][0-9]*[\r\n]+Test PASSED")
    set_tests_properties(golden_line.rtx_water_guides.dx12 golden_line.rtx_water_guides.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX water roughness guide: [0-9.]+ [^\r\n]*[\r\n]+Test PASSED")
    # DLSS-RR's output as sharp as the scene it was given (a wrong jitter or motion blurs it)
    add_tslang_example_test(golden_line SUFFIX rtx_sharp ARGS -rtx -rtxSharpCheck)
    # DLSS-RR's quality changed while running (its targets and feature made again)
    add_tslang_example_test(golden_line SUFFIX rtx_quality_switch ARGS -rtx -rtxQualityAt 10 0)
    # DLSS 5 over the RTX frame (in builds with DLSS-NR, as the raster dlss5 test): its guides at the output's size,
    # the train's motion drawn into both guide sets; a quality change while it runs; and no guide view under it
    if (DLSS_NR_INCLUDE_DIRS)
        add_tslang_example_test(golden_line SUFFIX rtx_dlss5 ARGS -rtx -dlss5)
        set_tests_properties(golden_line.rtx_dlss5.dx12 golden_line.rtx_dlss5.vk PROPERTIES
            # (and the checks finished: a PASS regex overrides the exit code)
            PASS_REGULAR_EXPRESSION "RTX: train motion into DLSS-RR's guides 29 frames, DLSS 5's 29[\r\n]+DLSS 5 ran 30 frames, 1 resets[\r\n]+(.|[\r\n])*Test PASSED"
            FAIL_REGULAR_EXPRESSION "ERROR|Validation Error|D3D12 ERROR|D3D12 CORRUPTION|layerPrefix='Validation'|Test FAILED|uncaught")
        add_tslang_example_test(golden_line SUFFIX rtx_dlss5_quality_switch ARGS -rtx -dlss5 -rtxQualityAt 10 0)
        add_test(NAME golden_line.rtx_dlss5_view
            COMMAND golden_line -dx12 -rtx -dlss5 -rtxView 2 -test
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line.rtx_dlss5_view PROPERTIES
            PASS_REGULAR_EXPRESSION "-dlss5 can't be combined with -rtxView or -rtxSharpCheck"
            LABELS dx12
            TIMEOUT 300)
        # -profile's ride summary over a stretch of the director's ride with DLSS 5 on top (no -debug: the numbers are
        # the point): the GPU's frame within the 60 fps budget at 1280x720 (calibrated on an RTX 5080: 5.3-5.6 ms;
        # a smaller RTX GPU may need the bound raised), DLSS 5 timed, its history reset at a cut (2400 frames reach
        # two of the director's 6.5-10 s takes, one even without the chunk building's hitches)
        foreach(api dx12 vk)
            add_test(NAME golden_line.rtx_profile.${api}
                COMMAND golden_line -${api} -rtx -dlss5 -director -profile -hiddenWindow 2400
                WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
            set_tests_properties(golden_line.rtx_profile.${api} PROPERTIES
                FAIL_REGULAR_EXPRESSION "ERROR|Test FAILED|uncaught"
                PASS_REGULAR_EXPRESSION "DLSS 5 ran [0-9]+ frames, ([2-9]|[1-9][0-9]+) resets[\r\n]+Profile ride 1280x720: 2280 frames, GPU frame ([0-9]|1[0-5])\\.[0-9]+ ms average, [0-9.]+ ms worst. wall [0-9.]+ ms average, [0-9.]+ ms worst, [0-9]+ over 33\\.3 ms. DLSS 5 [0-9]+\\.[0-9]+ ms, upscale [0-9.]+ ms, denoise - ms, scene [0-9.]+ ms, NRD - ms, terrain [0-9.]+ ms"
                LABELS ${api}
                RUN_SERIAL TRUE
                TIMEOUT 300)
        endforeach()
    endif()
    # the other qualities DLSS-RR has (2 by default, 0 above, 5 in rtx_sharp), and the one it hasn't
    add_tslang_example_test(golden_line SUFFIX rtx_balanced ARGS -rtx -rtxQuality 1)
    add_tslang_example_test(golden_line SUFFIX rtx_ultra_performance ARGS -rtx -rtxQuality 3)
    # a minute of the director's ride (a window never shown): chunks stream out while frames in flight still trace
    # TLASes built over them
    foreach(api dx12 vk)
        add_test(NAME golden_line.rtx_director.${api}
            COMMAND golden_line -${api} -debug -rtx -director -hiddenWindow 3600
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line.rtx_director.${api} PROPERTIES
            FAIL_REGULAR_EXPRESSION "ERROR|Validation Error|D3D12 ERROR|D3D12 CORRUPTION|layerPrefix='Validation'|uncaught"
            # (chunks must have streamed out and been freed, and DLSS-RR's history reset at the cuts: else the ride
            # proved nothing)
            # (and no terrain hit slot reused while a TLAS in flight might still reference it; the far trees' band in
            # the reflections, none dropped from its room)
            PASS_REGULAR_EXPRESSION "RTX: [1-9][0-9]* chunk cluster BLASes released[\r\n]+RTX: 0 terrain hit slots reused early[\r\n]+RTX: structures [1-9][0-9]* meshes built, 0 hit slots reused early[\r\n]+RTX: DLSS-RR [0-9]+ frames, ([2-9]|[1-9][0-9]+) resets[^\r\n]*[\r\n]+RTX: tree band at most [1-9][0-9]* of [0-9]+, 0 over its room"
            LABELS ${api}
            TIMEOUT 300)
    endforeach()
    # -rtxLighting without -rtx: an error, not silently nothing
    add_test(NAME golden_line.rtx_lighting_raster
        COMMAND golden_line -dx12 -rtxLighting 1 -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line.rtx_lighting_raster PROPERTIES
        PASS_REGULAR_EXPRESSION "-rtxLighting needs -rtx"
        LABELS dx12
        TIMEOUT 300)
    # -rtxReflections without -rtx: an error, not silently nothing
    add_test(NAME golden_line.rtx_reflections_raster
        COMMAND golden_line -dx12 -rtxReflections 1 -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line.rtx_reflections_raster PROPERTIES
        PASS_REGULAR_EXPRESSION "-rtxReflections needs -rtx"
        LABELS dx12
        TIMEOUT 300)
    add_test(NAME golden_line.rtx_dx11
        COMMAND golden_line -dx11 -rtx -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line.rtx_dx11 PROPERTIES
        PASS_REGULAR_EXPRESSION "-rtx: ray tracing isn't available"
        LABELS dx11
        TIMEOUT 300)
    # more grass clumps within the ray-traced radius than the cluster room: a -test failure, never shadows silently missing
    foreach(api dx12 vk)
        add_test(NAME golden_line.rtx_grass_overflow.${api}
            COMMAND golden_line -${api} -rtx -rtxGrassCap 64 -test
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line.rtx_grass_overflow.${api} PROPERTIES
            PASS_REGULAR_EXPRESSION "grass clumps didn't fit"
            LABELS ${api}
            TIMEOUT 300)
    endforeach()
    # more trees in reach than the TLAS has room for: a -test failure, never shadows silently missing
    foreach(api dx12 vk)
        add_test(NAME golden_line.rtx_tree_overflow.${api}
            COMMAND golden_line -${api} -rtx -rtxTreeCap 64 -test
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line.rtx_tree_overflow.${api} PROPERTIES
            PASS_REGULAR_EXPRESSION "trees didn't fit the TLAS"
            LABELS ${api}
            TIMEOUT 300)
    endforeach()
    add_test(NAME golden_line.rtx_ultra_quality
        COMMAND golden_line -dx12 -rtx -rtxQuality 4 -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line.rtx_ultra_quality PROPERTIES
        PASS_REGULAR_EXPRESSION "-rtxQuality: DLSS Ray Reconstruction has no quality 4"
        LABELS dx12
        TIMEOUT 300)
endif()
# The RTX showcase's portable path (-rtx on a GPU without NVIDIA's clusters and DLSS, the RX 7900 XTX; forced here by
# -rtxPortable): triangle BLASes for the terrain, no grass in the TLAS, AMD FSR upscaling (the FSR SDK's DLLs beside
# the executable). See docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md.
if (FSR_SDK_FOUND AND NOT ANDROID AND (NTG_EXAMPLE_TESTS OR NTG_PROJECT_FILE))
    # (a build with FSR but without NRD: the tests take the rays' raw shadow, as -rtx's default would throw there)
    set(GL_RTXP_SIGMA "")
    # (-profile's NRD span: timed where NRD runs, "-" where it doesn't)
    set(GL_RTXP_NRD_MS "[0-9.]+")
    set(GL_RTXP_SPLIT "SIGMA, lighting and reflections REBLUR, [1-9][0-9]* composites[\r\n]+RTX: NRD [0-9.]+ SIGMA[+]REBLUR [0-9]+ frames, ([2-9]|[1-9][0-9]+) resets")
    if (NOT NRD_SDK_FOUND)
        set(GL_RTXP_SIGMA -rtxSigma 0 -rtxReblur 0)
        set(GL_RTXP_NRD_MS "-")
        set(GL_RTXP_SPLIT "raw visibility, lighting and reflections raw, [1-9][0-9]* composites")
    endif()
    # NRD (WITH_NRD_SDK): the portable path's denoiser, made with the FSR context at the render size
    if (NRD_SDK_FOUND)
        add_tslang_example_test(golden_line SUFFIX rtxp_nrd ARGS -rtxPortable)
        set_tests_properties(golden_line.rtxp_nrd.dx12 golden_line.rtxp_nrd.vk PROPERTIES
            PASS_REGULAR_EXPRESSION "RTX: NRD 4[.]18[.]0 SIGMA[+]REBLUR [0-9]+x[0-9]+[^\r\n]*(.|[\r\n])*Test PASSED")
    endif()
    # The sun's direct light split from the rest by the lit shaders' rtxp entries, put back by the composite before FSR:
    # with the rays' raw visibility (-rtxSigma 0) the opening take is stage 1's frame, its shadow to the split's rounding
    # (base and direct light each in half floats: 0.39087 against stage 1's 0.39070 on D3D12, 0.39150 against 0.39146 on
    # Vulkan); the coach's windows, the tunnel, the lake's mirror and the shadows
    # turned off (the trees back on the cascades) as on the RTX path
    add_tslang_example_test(golden_line SUFFIX rtxp_split ARGS -rtxPortable -rtxSigma 0 -rtxReblur 0)
    set_tests_properties(golden_line.rtxp_split.dx12 PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX: FSR [0-9.]+ [0-9]+ frames[^\r\n]*[\r\n]+RTX: sun split, raw visibility, lighting and reflections raw, [1-9][0-9]* composites(.|[\r\n])*RTX shadow: [0-9.]+ of [0-9.]+ [(]0[.]390[5-9][0-9]*"
        FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
    set_tests_properties(golden_line.rtxp_split.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX: FSR [0-9.]+ [0-9]+ frames[^\r\n]*[\r\n]+RTX: sun split, raw visibility, lighting and reflections raw, [1-9][0-9]* composites(.|[\r\n])*RTX shadow: [0-9.]+ of [0-9.]+ [(]0[.]391[3-6][0-9]*"
        FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
    # The lighting and reflection rays' light split out too (each its own pass of the material, ReBLUR's signals): with
    # one effect off its light stays the raster's, in the base, and the take is stage 2's (lighting off: the shadow
    # 0.42856 on D3D12, 0.42921 on Vulkan; reflections off: as the split's); -rtxView 6 shows the two signals alone
    add_tslang_example_test(golden_line SUFFIX rtxp_lighting_off ARGS -rtxPortable -rtxSigma 0 -rtxReblur 0 -rtxLighting 0)
    set_tests_properties(golden_line.rtxp_lighting_off.dx12 PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX: sun split, raw visibility, lighting and reflections raw, [1-9][0-9]* composites(.|[\r\n])*RTX shadow: [0-9.]+ of [0-9.]+ [(]0[.]428[3-8][0-9]*"
        FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
    set_tests_properties(golden_line.rtxp_lighting_off.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX: sun split, raw visibility, lighting and reflections raw, [1-9][0-9]* composites(.|[\r\n])*RTX shadow: [0-9.]+ of [0-9.]+ [(]0[.]429[0-4][0-9]*"
        FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
    add_tslang_example_test(golden_line SUFFIX rtxp_reflections_off ARGS -rtxPortable -rtxSigma 0 -rtxReblur 0 -rtxReflections 0)
    set_tests_properties(golden_line.rtxp_reflections_off.dx12 PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX: sun split, raw visibility, lighting and reflections raw, [1-9][0-9]* composites(.|[\r\n])*RTX shadow: [0-9.]+ of [0-9.]+ [(]0[.]390[5-9][0-9]*"
        FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
    set_tests_properties(golden_line.rtxp_reflections_off.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX: sun split, raw visibility, lighting and reflections raw, [1-9][0-9]* composites(.|[\r\n])*RTX shadow: [0-9.]+ of [0-9.]+ [(]0[.]391[3-6][0-9]*"
        FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
    add_tslang_example_test(golden_line SUFFIX rtxp_indirect_view ARGS -rtxPortable -rtxSigma 0 -rtxReblur 0 -rtxView 6)
    set_tests_properties(golden_line.rtxp_indirect_view.dx12 golden_line.rtxp_indirect_view.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX indirect: [0-9.]+ [(]at least [0-9.]+[)][\r\n]+RTX indirect noise: [0-9.]+ [(]raw, over [0-9.]+[)][\r\n]+Test PASSED"
        FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
    add_tslang_example_test(golden_line SUFFIX rtxp_seat ARGS -rtxPortable ${GL_RTXP_SIGMA} -shot seat)
    add_tslang_example_test(golden_line SUFFIX rtxp_tunnel ARGS -rtxPortable ${GL_RTXP_SIGMA} -shot tunnel)
    add_tslang_example_test(golden_line SUFFIX rtxp_lake ARGS -rtxPortable ${GL_RTXP_SIGMA} -preset lake)
    add_tslang_example_test(golden_line SUFFIX rtxp_off ARGS -rtxPortable ${GL_RTXP_SIGMA} -rtxShadows 0)
    # SIGMA denoises the sun's shadow: the shadow the composite used (-rtxView 5) has less speckle than the limit
    # (golden_line.ts' RTX_SHADOW_NOISE_MAX), which the rays' raw visibility is over
    if (NRD_SDK_FOUND)
        add_tslang_example_test(golden_line SUFFIX rtxp_sigma_noise ARGS -rtxPortable -rtxView 5)
        set_tests_properties(golden_line.rtxp_sigma_noise.dx12 golden_line.rtxp_sigma_noise.vk PROPERTIES
            PASS_REGULAR_EXPRESSION "RTX: NRD [0-9.]+ SIGMA[+]REBLUR [1-9][0-9]* frames, [1-9][0-9]* resets[\r\n]+(.|[\r\n])*RTX shadow noise: [0-9.]+ [(]at most [0-9.]+[)]"
            FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
        # ReBLUR denoises the lighting and reflection rays' light: what the composite put back (-rtxView 6) has less
        # speckle than the limit (golden_line.ts' RTX_INDIRECT_NOISE_MAX), which their raw light is over
        add_tslang_example_test(golden_line SUFFIX rtxp_reblur_noise ARGS -rtxPortable -rtxView 6)
        set_tests_properties(golden_line.rtxp_reblur_noise.dx12 golden_line.rtxp_reblur_noise.vk PROPERTIES
            PASS_REGULAR_EXPRESSION "RTX: NRD [0-9.]+ SIGMA[+]REBLUR [1-9][0-9]* frames, [1-9][0-9]* resets[\r\n]+(.|[\r\n])*RTX indirect noise: [0-9.]+ [(]at most [0-9.]+[)]"
            FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
        # ReBLUR's history carries on over the train, which rides with the chase camera (its motion's view Z change)
        add_tslang_example_test(golden_line SUFFIX rtxp_reblur_history ARGS -rtxPortable -rtxView 7)
        set_tests_properties(golden_line.rtxp_reblur_history.dx12 golden_line.rtxp_reblur_history.vk PROPERTIES
            PASS_REGULAR_EXPRESSION "RTX ReBLUR history: coach [0-9.]+, ballast [0-9.]+ frames, 0 origin steps [(]the coach at least [0-9.]+[)][\r\n]+Test PASSED"
            FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
        # and over the floating origin's step at 2048 m late in the run (the previous view rebased for NRD)
        add_tslang_example_test(golden_line SUFFIX rtxp_reblur_origin ARGS -rtxPortable -rtxView 7 -base 2040)
        set_tests_properties(golden_line.rtxp_reblur_origin.dx12 golden_line.rtxp_reblur_origin.vk PROPERTIES
            PASS_REGULAR_EXPRESSION "RTX ReBLUR history: coach [0-9.]+, ballast [0-9.]+ frames, 1 origin steps [(]the coach at least [0-9.]+[)][\r\n]+Test PASSED"
            FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
        add_tslang_example_test(golden_line SUFFIX rtxp_reblur_noise_off ARGS -rtxPortable -rtxReblur 0 -rtxView 6)
        set_tests_properties(golden_line.rtxp_reblur_noise_off.dx12 golden_line.rtxp_reblur_noise_off.vk PROPERTIES
            PASS_REGULAR_EXPRESSION "RTX indirect noise: [0-9.]+ [(]raw, over [0-9.]+[)]"
            FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
        add_tslang_example_test(golden_line SUFFIX rtxp_sigma_noise_off ARGS -rtxPortable -rtxSigma 0 -rtxView 5)
        set_tests_properties(golden_line.rtxp_sigma_noise_off.dx12 golden_line.rtxp_sigma_noise_off.vk PROPERTIES
            PASS_REGULAR_EXPRESSION "RTX shadow noise: [0-9.]+ [(]raw visibility, over [0-9.]+[)]"
            FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
    endif()
    # DLSS 5 is NVIDIA's: an error on the portable path
    add_test(NAME golden_line.rtxp_dlss5
        COMMAND golden_line -dx12 -rtxPortable ${GL_RTXP_SIGMA} -dlss5 -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line.rtxp_dlss5 PROPERTIES
        PASS_REGULAR_EXPRESSION "-rtxPortable can't be combined with -dlss5"
        LABELS dx12
        TIMEOUT 300)
    # the opening take: the terrain's chunks as triangle BLASes (the portable path's; the probe's rays hit and shade
    # them), the trees in the TLAS, no grass in it, and the shadow, tree and train-reflection checks of the RTX path;
    # then without micromaps (the leaves alpha-tested by the rays, as where the GPU has none). (One wildcard across
    # lines per pattern: CMake's regex backtracks without end on two over the -test log.)
    set(GOLDEN_LINE_RTXP_TERRAIN "RTX: terrain [1-9][0-9]* chunks as triangle BLASes[^\r\n]*[\r\n]+RTX terrain probe: 18 of 18 rays hit the terrain[\r\n]+RTX terrain hits: 18 of 18 shaded[\r\n]+")
    set(GOLDEN_LINE_RTXP_CHECKS "[\r\n]+RTX: grass not in the TLAS [(]portable path[)][\r\n]+RTX shadow: [^\r\n]*[\r\n]+RTX tree shadow: [^\r\n]*[\r\n]+RTX crown: [^\r\n]*[\r\n]+RTX train reflections: [^\r\n]*(.|[\r\n])*Test PASSED")
    add_tslang_example_test(golden_line SUFFIX rtxp ARGS -rtxPortable ${GL_RTXP_SIGMA})
    set_tests_properties(golden_line.rtxp.dx12 golden_line.rtxp.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "${GOLDEN_LINE_RTXP_TERRAIN}RTX: trees [0-9]+ near, [0-9]+ far, 0 over [^\r\n]*room${GOLDEN_LINE_RTXP_CHECKS}")
    add_tslang_example_test(golden_line SUFFIX rtxp_no_omm ARGS -rtxPortable ${GL_RTXP_SIGMA} -rtxNoOmm)
    set_tests_properties(golden_line.rtxp_no_omm.dx12 golden_line.rtxp_no_omm.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "${GOLDEN_LINE_RTXP_TERRAIN}RTX: trees [0-9]+ near, [0-9]+ far, 0 over [^\r\n]*room. leaves alpha-tested, no micromaps${GOLDEN_LINE_RTXP_CHECKS}")
    # the river reflects by rays (no mirror pass); the lighting rays' sky visibility
    add_tslang_example_test(golden_line SUFFIX rtxp_river ARGS -rtxPortable ${GL_RTXP_SIGMA} -preset bridge)
    set_tests_properties(golden_line.rtxp_river.dx12 golden_line.rtxp_river.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX river: bank [0-9.]+ [^\r\n]*, viaduct [0-9.]+ [^\r\n]*, mirror passes 0[\r\n]+Test PASSED")
    add_tslang_example_test(golden_line SUFFIX rtxp_sky_visibility ARGS -rtxPortable ${GL_RTXP_SIGMA} -rtxView 4)
    set_tests_properties(golden_line.rtxp_sky_visibility.dx12 golden_line.rtxp_sky_visibility.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX sky visibility: [^\r\n]*lighting 1[\r\n]+RTX sky visibility: canopy [0-9.]+ [^\r\n]*[\r\n]+Test PASSED")
    # FSR: its quality changed while running (its context made again); its output as sharp as the scene it was given (a
    # wrong jitter, motion or depth convention blurs it); FSR 3 asked for; a version it hasn't; the ride's cost
    add_tslang_example_test(golden_line SUFFIX rtxp_quality_switch ARGS -rtxPortable ${GL_RTXP_SIGMA} -rtxQualityAt 10 0)
    add_tslang_example_test(golden_line SUFFIX rtxp_sharp ARGS -rtxPortable ${GL_RTXP_SIGMA} -rtxSharpCheck)
    add_tslang_example_test(golden_line SUFFIX rtxp_fsr3 ARGS -rtxPortable ${GL_RTXP_SIGMA} -rtxFsr 3)
    set_tests_properties(golden_line.rtxp_fsr3.dx12 golden_line.rtxp_fsr3.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX: FSR 3\.[0-9.]+ 30 frames")
    add_test(NAME golden_line.rtxp_fsr_unknown
        COMMAND golden_line -dx12 -rtxPortable ${GL_RTXP_SIGMA} -rtxFsr 9 -test
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(golden_line.rtxp_fsr_unknown PROPERTIES
        PASS_REGULAR_EXPRESSION "-rtxFsr: no FSR 9 upscaler here [(]offered: "
        LABELS dx12
        TIMEOUT 300)
    # -profile's ride over a stretch of the director's ride (no -debug: the numbers are the point; 60 fps is measured
    # on the RX 7900 XTX, so only the line's shape here), FSR's history reset at the cuts
    foreach(api dx12 vk)
        add_test(NAME golden_line.rtxp_profile.${api}
            COMMAND golden_line -${api} -rtxPortable ${GL_RTXP_SIGMA} -director -profile -hiddenWindow 2400
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line.rtxp_profile.${api} PROPERTIES
            FAIL_REGULAR_EXPRESSION "ERROR|Test FAILED|uncaught"
            PASS_REGULAR_EXPRESSION "RTX: FSR [0-9.]+ [0-9]+ frames, ([2-9]|[1-9][0-9]+) resets[^\r\n]*[\r\n]+(.|[\r\n])*Profile ride 1280x720: 2280 frames, GPU frame [0-9.]+ ms average[^\r\n]*, upscale [0-9.]+ ms, denoise [0-9.]+ ms, scene [0-9.]+ ms, NRD ${GL_RTXP_NRD_MS} ms, terrain [0-9.]+ ms"
            LABELS ${api}
            RUN_SERIAL TRUE
            TIMEOUT 300)
    endforeach()
    # a minute of the director's ride: streamed-out chunks' triangle BLASes freed past the frames in flight
    foreach(api dx12 vk)
        add_test(NAME golden_line.rtxp_director.${api}
            COMMAND golden_line -${api} -debug -rtxPortable ${GL_RTXP_SIGMA} -director -hiddenWindow 3600
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line.rtxp_director.${api} PROPERTIES
            FAIL_REGULAR_EXPRESSION "ERROR|Validation Error|D3D12 ERROR|D3D12 CORRUPTION|layerPrefix='Validation'|uncaught"
            PASS_REGULAR_EXPRESSION "RTX: [1-9][0-9]* chunk triangle BLASes released[\r\n]+RTX: 0 terrain hit slots reused early[\r\n]+RTX: structures [1-9][0-9]* meshes built, 0 hit slots reused early[\r\n]+RTX: FSR [0-9.]+ [0-9]+ frames, ([2-9]|[1-9][0-9]+) resets[^\r\n]*[\r\n]+RTX: sun split, ${GL_RTXP_SPLIT}[\r\n]+RTX: tree band at most [1-9][0-9]* of [0-9]+, 0 over its room"
            LABELS ${api}
            TIMEOUT 300)
    endforeach()
    # The Performance plan's levers (stage 4: docs/superpowers/plans/2026-12-09-golden-line-rtx-amd-stage4.md): a bad
    # value names its range; the lighting rays' reach and the reflection rays' roughness gate change what they should
    foreach(lever reach roughness frames frames_low prepass reach_raster roughness_raster)
        if (lever STREQUAL "reach")
            set(GL_LEVER_ARGS -rtxLightReach 0)
            set(GL_LEVER_MESSAGE "-rtxLightReach must be over 0")
        elseif (lever STREQUAL "roughness")
            set(GL_LEVER_ARGS -rtxReflectRoughness 1.5)
            set(GL_LEVER_MESSAGE "-rtxReflectRoughness must be in 0[.][.]1")
        elseif (lever STREQUAL "frames")
            set(GL_LEVER_ARGS -rtxReblurFrames 64)
            set(GL_LEVER_MESSAGE "-rtxReblurFrames must be in 5[.][.]63")
        elseif (lever STREQUAL "frames_low")
            # (under 5 frames NRD's history fix, 3 frames, would outlast the fast history: always reconstructing)
            set(GL_LEVER_ARGS -rtxReblurFrames 4)
            set(GL_LEVER_MESSAGE "-rtxReblurFrames must be in 5[.][.]63")
        elseif (lever STREQUAL "reach_raster")
            # (the rays' levers without -rtx: nothing for them to change)
            set(GL_LEVER_ARGS -rtxLightReach 60)
            set(GL_LEVER_MESSAGE "-rtxLightReach needs -rtx")
        elseif (lever STREQUAL "roughness_raster")
            set(GL_LEVER_ARGS -rtxReflectRoughness 0.3)
            set(GL_LEVER_MESSAGE "-rtxReflectRoughness needs -rtx")
        else()
            set(GL_LEVER_ARGS -rtxNrdPrepass 2)
            set(GL_LEVER_MESSAGE "-rtxNrdPrepass must be 0 or 1")
        endif()
        set(GL_LEVER_PATH -rtxPortable ${GL_RTXP_SIGMA})
        if (lever MATCHES "_raster$")
            set(GL_LEVER_PATH "")
        endif()
        add_test(NAME golden_line.rtxp_lever_range_${lever}
            COMMAND golden_line -dx12 ${GL_LEVER_PATH} ${GL_LEVER_ARGS} -test
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line.rtxp_lever_range_${lever} PROPERTIES
            PASS_REGULAR_EXPRESSION "${GL_LEVER_MESSAGE}"
            FAIL_REGULAR_EXPRESSION "Test PASSED"
            LABELS dx12
            TIMEOUT 300)
    endforeach()
    add_tslang_example_test(golden_line SUFFIX rtxp_light_reach ARGS -rtxPortable ${GL_RTXP_SIGMA} -rtxView 4 -rtxLightReach 2)
    set_tests_properties(golden_line.rtxp_light_reach.dx12 golden_line.rtxp_light_reach.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX sky visibility: reach 2 m, open [0-9.]+ [(]at least [0-9.]+[)][\r\n]+Test PASSED"
        FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
    add_tslang_example_test(golden_line SUFFIX rtxp_reflect_roughness ARGS -rtxPortable ${GL_RTXP_SIGMA} -rtxReflectRoughness 0)
    set_tests_properties(golden_line.rtxp_reflect_roughness.dx12 golden_line.rtxp_reflect_roughness.vk PROPERTIES
        PASS_REGULAR_EXPRESSION "RTX train reflections: roughness gate 0, panel [0-9.]+ [(]at least [0-9.]+, no rays[)](.|[\r\n])*Test PASSED"
        FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
    if (NRD_SDK_FOUND)
        # ReBLUR's levers: they need ReBLUR; its history held to the cap; its pre-pass off; a short history over the
        # director's cuts and the chunks' streaming
        add_test(NAME golden_line.rtxp_lever_nrd_off
            COMMAND golden_line -dx12 -rtxPortable -rtxReblur 0 -rtxNrdPrepass 0 -test
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(golden_line.rtxp_lever_nrd_off PROPERTIES
            PASS_REGULAR_EXPRESSION "need ReBLUR"
            FAIL_REGULAR_EXPRESSION "Test PASSED"
            LABELS dx12
            TIMEOUT 300)
        # (the NVIDIA path, where the build has it: a build on the retail Agility runtime can't start it at all)
        if (DONUT_WITH_DLSS AND NVRHI_D3D12_WITH_DXRCLUSTER)
            add_test(NAME golden_line.rtxp_lever_nrd_nvidia
                COMMAND golden_line -dx12 -rtx -rtxReblurFrames 8 -test
                WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
            set_tests_properties(golden_line.rtxp_lever_nrd_nvidia PROPERTIES
                PASS_REGULAR_EXPRESSION "need ReBLUR"
                FAIL_REGULAR_EXPRESSION "Test PASSED"
                LABELS dx12
                TIMEOUT 300)
        endif()
        add_tslang_example_test(golden_line SUFFIX rtxp_reblur_frames ARGS -rtxPortable -rtxView 7 -rtxReblurFrames 8)
        set_tests_properties(golden_line.rtxp_reblur_frames.dx12 golden_line.rtxp_reblur_frames.vk PROPERTIES
            PASS_REGULAR_EXPRESSION "RTX ReBLUR history cap: 8 frames, coach [0-9.]+ [(]at least [0-9.]+, at most 8[.]5[)][\r\n]+Test PASSED"
            FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
        add_tslang_example_test(golden_line SUFFIX rtxp_nrd_prepass ARGS -rtxPortable -rtxView 6 -rtxNrdPrepass 0)
        set_tests_properties(golden_line.rtxp_nrd_prepass.dx12 golden_line.rtxp_nrd_prepass.vk PROPERTIES
            PASS_REGULAR_EXPRESSION "RTX indirect noise: [0-9.]+ [(]ReBLUR without its pre-pass, not checked[)][\r\n]+Test PASSED"
            FAIL_REGULAR_EXPRESSION "Test FAILED|uncaught")
        foreach(api dx12 vk)
            add_test(NAME golden_line.rtxp_lever_director.${api}
                COMMAND golden_line -${api} -debug -rtxPortable -rtxReblurFrames 5 -director -hiddenWindow 2400
                WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
            set_tests_properties(golden_line.rtxp_lever_director.${api} PROPERTIES
                FAIL_REGULAR_EXPRESSION "ERROR|Validation Error|D3D12 ERROR|D3D12 CORRUPTION|layerPrefix='Validation'|uncaught"
                PASS_REGULAR_EXPRESSION "RTX: NRD [0-9.]+ SIGMA[+]REBLUR [0-9]+ frames, ([2-9]|[1-9][0-9]+) resets, ReBLUR history 5 frames"
                LABELS ${api}
                TIMEOUT 300)
        endforeach()
    endif()
endif()

# Port of Vulkan-Samples' texture_loading: a lit quad with a texture loaded with its mip levels,
# sampled with a level of detail bias set in the UI. It reads fragment_shading_rate's copy of the
# texture (see VULKAN_SAMPLES_ASSETS_DIR above).
donut_compile_shaders_all_platforms(
    TARGET texture_loading_shaders
    PROJECT_NAME "Texture Loading"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/texture_loading.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/texture_loading.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/texture_loading
)
add_tslang_example(texture_loading core/vulkan_samples_camera.ts core/matrix.ts MEDIA fragment_shading_rate)
add_tslang_example_test(texture_loading)
if (TARGET fragment_shading_rate_media)
    add_dependencies(texture_loading fragment_shading_rate_media)
endif()
# texture_loading with NRI and NRIFramework instead of Donut: texture_loading's shaders, NRIFramework's ImGui.
add_tslang_nri_example(texture_loading_nri SHADERS texture_loading_shaders core/vulkan_samples_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(texture_loading_nri)
if (TARGET fragment_shading_rate_media AND TARGET texture_loading_nri)
    add_dependencies(texture_loading_nri fragment_shading_rate_media)
endif()

# Port of Vulkan-Samples' host_image_copy: texture_loading's lit, textured cube (its shaders), the
# texture written by the CPU with no staging buffer or command buffer: VK_EXT_host_image_copy on
# Vulkan, WriteToSubresource into a CPU-writable heap on D3D12 (Donut_CreateHostCopiedTexture).
# It reads fragment_shading_rate's copies of the texture and the cube.
donut_compile_shaders_all_platforms(
    TARGET host_image_copy_shaders
    PROJECT_NAME "Host Image Copy"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/texture_loading.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/texture_loading.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/host_image_copy
)
add_tslang_example(host_image_copy core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts MEDIA fonts fragment_shading_rate)
if (TARGET fragment_shading_rate_media)
    add_dependencies(host_image_copy fragment_shading_rate_media)
endif()
add_tslang_example_test(host_image_copy APIS dx12 vk)

# Port of Vulkan-Samples' buffer_device_address: 64 meshes animated by a compute shader and drawn
# instanced, each in a buffer the shaders reach only through its device address (vk::RawBufferLoad /
# vk::RawBufferStore), the table of addresses through its own, in push constants: no descriptors.
# Vulkan only (D3D shaders have no pointers), so SPIR-V only.
donut_compile_shaders(
    TARGET buffer_device_address_shaders
    PROJECT_NAME "Buffer Device Address"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/buffer_device_address.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/buffer_device_address.hlsl
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/buffer_device_address/spirv
)
add_tslang_example(buffer_device_address)
add_tslang_example_test(buffer_device_address APIS vk)
# buffer_device_address with NRI and NRIFramework instead of Donut: buffer_device_address's shaders (Vulkan).
add_tslang_nri_example(buffer_device_address_nri SHADERS buffer_device_address_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(buffer_device_address_nri APIS vk)

# Port of Vulkan-Samples' shader_debugprintf: a sky sphere and three lit spheres, the vertex shader
# printing positions with printf, which the validation layer (its printf setting on) instruments,
# reads back and delivers as messages that the UI shows (AppOptions.ShaderPrintf,
# Donut_UpdateShaderPrintfOutput). Vulkan only, with the validation layer (Vulkan SDK) installed, so
# SPIR-V only. It reads fragment_shading_rate_dynamic's copies of the sky sphere and its texture.
donut_compile_shaders(
    TARGET shader_debugprintf_shaders
    PROJECT_NAME "Shader debugprintf"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/shader_debugprintf.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/shader_debugprintf.hlsl
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/shader_debugprintf/spirv
)
add_tslang_example(shader_debugprintf core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA fonts fragment_shading_rate_dynamic)
if (TARGET fragment_shading_rate_dynamic_media)
    add_dependencies(shader_debugprintf fragment_shading_rate_dynamic_media)
endif()
add_tslang_example_test(shader_debugprintf APIS vk)

# shader_debugprintf with NRI and NRIFramework instead of Donut: its shaders (SPIR-V), the sky
# sphere and its texture (fragment_shading_rate_dynamic's copies), shader printf through the Vulkan
# validation layer (Nri_UseShaderPrintf: the layer and its printf setting on for this example's
# device, a messenger of the interop's own for its messages). Vulkan only, as the Donut example.
add_tslang_nri_example(shader_debugprintf_nri SHADERS shader_debugprintf_shaders core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(shader_debugprintf_nri APIS vk)
if (TARGET fragment_shading_rate_dynamic_media AND TARGET shader_debugprintf_nri)
    add_dependencies(shader_debugprintf_nri fragment_shading_rate_dynamic_media)
endif()

# Port of Vulkan-Samples' push_descriptors: two textured cubes, each draw's descriptors (the
# scene's and the cube's uniform buffers, its texture) pushed into the command buffer
# (VK_KHR_push_descriptor) instead of allocated sets: Donut_CreatePushDescriptorPipeline, raw
# Vulkan recorded into NVRHI's command list. Vulkan only, so SPIR-V only. Its crate textures are
# Vulkan-Samples' assets (see VULKAN_SAMPLES_ASSETS_DIR above), converted to DDS; the cube is
# fragment_shading_rate's copy.
donut_compile_shaders(
    TARGET push_descriptors_shaders
    PROJECT_NAME "Push Descriptors"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/push_descriptors.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/push_descriptors.hlsl
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/push_descriptors/spirv
)
add_tslang_example(push_descriptors core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts MEDIA fonts fragment_shading_rate push_descriptors)
if (VULKAN_SAMPLES_ASSETS_DIR)
    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    set(push_descriptors_media)
    foreach(texture crate01_color_height_rgba crate02_color_height_rgba)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/${texture}.ktx")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/push_descriptors/${texture}.dds")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
            DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
            COMMENT "Converting ${texture}.ktx to DDS"
            VERBATIM)
        list(APPEND push_descriptors_media "${output}")
    endforeach()
    add_custom_target(push_descriptors_media DEPENDS ${push_descriptors_media})
    add_dependencies(push_descriptors push_descriptors_media fragment_shading_rate_media)
endif()
add_tslang_example_test(push_descriptors APIS vk)
# push_descriptors with NRI and NRIFramework instead of Donut: push_descriptors' model and textures,
# NRIFramework's ImGui. Its own shaders (the same math): Donut's bind a combined image sampler, which
# NRI has none of, at explicit bindings; these push the uniform buffers as NRI root descriptors and
# keep the texture and sampler in a descriptor set. SPIR-V only.
donut_compile_shaders(
    TARGET push_descriptors_nri_shaders
    PROJECT_NAME "Push Descriptors NRI"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/push_descriptors_nri.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/push_descriptors_nri.hlsl
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/push_descriptors_nri/spirv
)
add_tslang_nri_example(push_descriptors_nri SHADERS push_descriptors_nri_shaders core/vulkan_samples_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(push_descriptors_nri APIS vk)
if (TARGET push_descriptors_media AND TARGET push_descriptors_nri)
    add_dependencies(push_descriptors_nri push_descriptors_media fragment_shading_rate_media)
endif()

# Port of Vulkan-Samples' descriptor_buffer_basic: push_descriptors' two textured cubes, their
# descriptor sets in descriptor buffers (VK_EXT_descriptor_buffer): buffers the CPU writes the
# descriptors into, bound once, each draw's sets at offsets in them
# (Donut_CreateDescriptorBufferPipeline, Donut_CreateDescriptorBuffer: raw Vulkan in NVRHI's command
# list). Vulkan only, so SPIR-V only. It reads push_descriptors' crate textures and
# fragment_shading_rate's cube.
donut_compile_shaders(
    TARGET descriptor_buffer_basic_shaders
    PROJECT_NAME "Descriptor Buffer Basic"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/descriptor_buffer_basic.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/descriptor_buffer_basic.hlsl
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/descriptor_buffer_basic/spirv
)
add_tslang_example(descriptor_buffer_basic core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts MEDIA fonts fragment_shading_rate push_descriptors)
if (TARGET push_descriptors_media)
    add_dependencies(descriptor_buffer_basic push_descriptors_media fragment_shading_rate_media)
endif()
add_tslang_example_test(descriptor_buffer_basic APIS vk)

# Port of Vulkan-Samples' separate_image_sampler: a textured quad, its sampler bound apart from the
# image (a binding set of its own), linear or nearest filtering picked in the UI. It reads
# fragment_shading_rate's copy of the texture.
donut_compile_shaders_all_platforms(
    TARGET separate_image_sampler_shaders
    PROJECT_NAME "Separate Image Sampler"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/separate_image_sampler.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/separate_image_sampler.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/separate_image_sampler
)
add_tslang_example(separate_image_sampler core/vulkan_samples_camera.ts core/matrix.ts MEDIA fragment_shading_rate)
add_tslang_example_test(separate_image_sampler)
if (TARGET fragment_shading_rate_media)
    add_dependencies(separate_image_sampler fragment_shading_rate_media)
endif()
# separate_image_sampler with NRI and NRIFramework instead of Donut: separate_image_sampler's shaders, NRIFramework's ImGui.
add_tslang_nri_example(separate_image_sampler_nri SHADERS separate_image_sampler_shaders core/vulkan_samples_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(separate_image_sampler_nri)
if (TARGET fragment_shading_rate_media AND TARGET separate_image_sampler_nri)
    add_dependencies(separate_image_sampler_nri fragment_shading_rate_media)
endif()

# Port of Vulkan-Samples' dynamic_rendering_local_read: deferred shading of a room lit by 64 point
# lights, then glass drawn forward over it. The sample reads its G-buffer in the same dynamic render
# pass (local read); here the composition and the glass are passes of their own. Its scenes and
# texture are Vulkan-Samples' assets too (see VULKAN_SAMPLES_ASSETS_DIR above): the glTF files are
# copied, the KTX texture converted to DDS.
donut_compile_shaders_all_platforms(
    TARGET dynamic_rendering_local_read_shaders
    PROJECT_NAME "Dynamic Rendering Local Read"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_rendering_local_read.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_rendering_local_read.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_rendering_local_read
)
add_tslang_example(dynamic_rendering_local_read core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/vulkan_samples_camera.ts core/matrix.ts MEDIA dynamic_rendering_local_read)
add_tslang_example_test(dynamic_rendering_local_read)
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(dynamic_rendering_local_read_media)
    foreach(scene subpass_scene_opaque subpass_scene_transparent)
        set(source "${VULKAN_SAMPLES_ASSETS_DIR}/scenes/${scene}.gltf")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/dynamic_rendering_local_read/${scene}.gltf")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${scene}.gltf"
            VERBATIM)
        list(APPEND dynamic_rendering_local_read_media "${output}")
    endforeach()
    set(source "${VULKAN_SAMPLES_ASSETS_DIR}/textures/transparent_glass_rgba.ktx")
    set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/dynamic_rendering_local_read/transparent_glass_rgba.dds")
    add_custom_command(OUTPUT "${output}"
        COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py" "${source}" "${output}"
        DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/ktx_to_dds.py"
        COMMENT "Converting transparent_glass_rgba.ktx to DDS"
        VERBATIM)
    list(APPEND dynamic_rendering_local_read_media "${output}")
    add_custom_target(dynamic_rendering_local_read_media DEPENDS ${dynamic_rendering_local_read_media})
    add_dependencies(dynamic_rendering_local_read dynamic_rendering_local_read_media)
endif()

# dynamic_rendering_local_read with NRI and NRIFramework instead of Donut: its shaders, scenes and glass texture.
add_tslang_nri_example(dynamic_rendering_local_read_nri SHADERS dynamic_rendering_local_read_shaders core/vulkan_samples_camera.ts core/matrix.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(dynamic_rendering_local_read_nri)
if (TARGET dynamic_rendering_local_read_media AND TARGET dynamic_rendering_local_read_nri)
    add_dependencies(dynamic_rendering_local_read_nri dynamic_rendering_local_read_media)
endif()

# Port of Vulkan-Samples' shader_object: a scene drawn with shader objects combined at draw time
# (any material vertex shader with any geometry shader and fragment shader), into output images of
# every supported format in turn, then post-processed. NVRHI has no shader objects: a pipeline per
# combination in use, created when first drawn. Its models and textures are other ports' copies (hdr,
# instancing, terrain_tessellation, texture_mipmap_generation).
donut_compile_shaders_all_platforms(
    TARGET shader_object_shaders
    PROJECT_NAME "Shader Object"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/shader_object.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/shader_object.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/shader_object
)
add_tslang_example(shader_object core/donut_gltf.ts core/gltf_model.ts core/json_tree.ts core/matrix.ts MEDIA hdr instancing/rock.gltf terrain_tessellation texture_mipmap_generation/checkerboard_rgba.dds)
add_tslang_example_test(shader_object)
foreach(media hdr_media instancing_media terrain_tessellation_media texture_mipmap_generation_media)
    if (TARGET ${media})
        add_dependencies(shader_object ${media})
    endif()
endforeach()

# Port of Vulkan-Samples' texture_compression_basisu: a quad with a Kodak image from a Basis Universal
# KTX 2 file (UASTC or ETC1S), transcoded on the CPU into the format picked (BC7, BC3 or RGBA8 here),
# timed. Basis Universal's transcoder (see texture_compression_comparison above), through
# core/basis_transcoder.cpp. Its KTX 2 files are Vulkan-Samples' assets (see VULKAN_SAMPLES_ASSETS_DIR
# above), copied.
donut_compile_shaders_all_platforms(
    TARGET texture_compression_basisu_shaders
    PROJECT_NAME "Texture Compression Basisu"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/texture_compression_basisu.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/texture_compression_basisu.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/texture_compression_basisu
)
add_tslang_example(texture_compression_basisu core/vulkan_samples_camera.ts core/matrix.ts core/text_format.ts core/transcoded_texture.ts core/basis_transcoder.cpp MEDIA texture_compression_basisu)
add_tslang_example_test(texture_compression_basisu)
target_link_libraries(texture_compression_basisu PRIVATE basisu_transcoder)
if (TARGET texture_compression_basisu_app)
    target_link_libraries(texture_compression_basisu_app PRIVATE basisu_transcoder)
endif()
if (VULKAN_SAMPLES_ASSETS_DIR)
    set(basisu_media)
    foreach(image kodim23 kodim20 kodim05 kodim03)
        foreach(codec UASTC ETC1S)
            set(file "${image}_${codec}.ktx2")
            set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/texture_compression_basisu/${file}")
            add_custom_command(OUTPUT "${output}"
                COMMAND "${CMAKE_COMMAND}" -E copy "${VULKAN_SAMPLES_ASSETS_DIR}/textures/basisu/${file}" "${output}"
                DEPENDS "${VULKAN_SAMPLES_ASSETS_DIR}/textures/basisu/${file}"
                COMMENT "Copying ${file}"
                VERBATIM)
            list(APPEND basisu_media "${output}")
        endforeach()
    endforeach()
    add_custom_target(texture_compression_basisu_media DEPENDS ${basisu_media})
    add_dependencies(texture_compression_basisu texture_compression_basisu_media)
endif()

# texture_compression_basisu with NRI and NRIFramework instead of Donut: its shaders, its KTX 2 files
# (texture_compression_basisu_media) and Basis Universal's transcoder (core/basis_transcoder.cpp,
# compiled into nri_interop).
add_tslang_nri_example(texture_compression_basisu_nri SHADERS texture_compression_basisu_shaders core/vulkan_samples_camera.ts
    core/matrix.ts core/text_format.ts core/transcoded_texture.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(texture_compression_basisu_nri)
if (TARGET texture_compression_basisu_media AND TARGET texture_compression_basisu_nri)
    add_dependencies(texture_compression_basisu_nri texture_compression_basisu_media)
endif()

# Port of the Xbox ATG FastBlockCompress sample (github.com/microsoft/Xbox-ATG-Samples,
# XDKSamples/Graphics/FastBlockCompress): BC1, BC3 and BC5 compression at run time in compute shaders
# (into R32G32_UINT / R32G32B32A32_UINT textures copied into BC textures) or on the CPU (the sample's
# SSE2 compressor, examples/fast_block_compress/fbc_cpu.cpp), compared with offline BC and BC7 versions side by side, RMS
# errors and timings shown. Its images are the sample's, not in this repo: point
# XBOX_ATG_SAMPLES_DIR at an Xbox-ATG-Samples checkout.
set(XBOX_ATG_SAMPLES_DIR "" CACHE PATH "Xbox-ATG-Samples checkout (github.com/microsoft/Xbox-ATG-Samples)")
use_external_checkout(XBOX_ATG_SAMPLES_DIR Xbox-ATG-Samples WHEN_EMPTY)
donut_compile_shaders_all_platforms(
    TARGET fast_block_compress_shaders
    PROJECT_NAME "Fast Block Compress"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fast_block_compress.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fast_block_compress.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fast_block_compress.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fast_block_compress_rms.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/fast_block_compress_quad.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/fast_block_compress
)
add_tslang_example(fast_block_compress core/text_format.ts examples/fast_block_compress/fbc_image.ts examples/fast_block_compress/fbc_texture.ts examples/fast_block_compress/fast_block_compress.cpp examples/fast_block_compress/fbc_cpu.cpp MEDIA fast_block_compress)
add_tslang_example_test(fast_block_compress)
if (XBOX_ATG_SAMPLES_DIR)
    set(fbc_media)
    foreach(file opaque_1024.DDS opaque_1024_offline_bc1.DDS opaque_1024_offline_bc7.dds
            opaque_512.dds opaque_512_offline_bc1.DDS opaque_512_offline_bc7.dds
            alpha.DDS alpha_offline_bc3.DDS alpha_offline_bc7.dds
            normal.dds normal_offline_bc5.DDS normal_offline_bc7.dds)
        set(source "${XBOX_ATG_SAMPLES_DIR}/XDKSamples/Graphics/FastBlockCompress/Assets/${file}")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/fast_block_compress/${file}")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${file}"
            VERBATIM)
        list(APPEND fbc_media "${output}")
    endforeach()
    add_custom_target(fast_block_compress_media DEPENDS ${fbc_media})
    add_dependencies(fast_block_compress fast_block_compress_media)
endif()

# Port of the Xbox ATG SimpleHDR_PC12 sample (PCSamples/Graphics/SimpleHDR_PC12): an HDR scene of
# blocks brighter than paper white, or the ST.2084 curve, in an HDR10 back buffer (R10G10B10A2,
# Rec.2020, ST.2084) when the display is in HDR mode, clipped to SDR otherwise. Its text uses the
# fonts of DONUT_SAMPLES_MEDIA_DIR above.
donut_compile_shaders_all_platforms(
    TARGET simple_hdr_shaders
    PROJECT_NAME "Simple HDR"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_hdr.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_hdr_scene.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_hdr_convert.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/simple_hdr
)
add_tslang_example(simple_hdr core/text_format.ts MEDIA fonts)
add_tslang_example_test(simple_hdr)

# simple_hdr with NRI and NRIFramework instead of Donut: simple_hdr's shaders; its text drawn by
# NRIFramework's ImGui (DONUT_SAMPLES_MEDIA_DIR's DroidSans Mono, as the Donut example's).
add_tslang_nri_example(simple_hdr_nri SHADERS simple_hdr_shaders core/text_format.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(simple_hdr_nri)

# Port of the Xbox ATG VideoTexturePC12 sample (PCSamples/Graphics/VideoTexturePC12): a video played
# by Media Foundation's Media Engine (examples/video_texture/video_player.cpp) into a texture shared with the app's
# device (D3D12, D3D11; through memory on Vulkan), on a spinning lit cube or as a sprite. Windows
# only; mfplat.dll is delay-loaded (Windows N editions lack it). The video is the sample's
# (XBOX_ATG_SAMPLES_DIR above), the text's font DONUT_SAMPLES_MEDIA_DIR's.
if (WIN32)
    donut_compile_shaders_all_platforms(
        TARGET video_texture_shaders
        PROJECT_NAME "Video Texture"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/video_texture.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/video_texture.hlsl
        OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/video_texture
    )
    add_tslang_example(video_texture core/matrix.ts examples/video_texture/video_player.ts examples/video_texture/video_player.cpp MEDIA fonts video_texture)
    add_tslang_example_test(video_texture)
    target_link_libraries(video_texture PRIVATE delayimp)
    target_link_options(video_texture PRIVATE /DELAYLOAD:mfplat.dll)
    if (XBOX_ATG_SAMPLES_DIR)
        set(source "${XBOX_ATG_SAMPLES_DIR}/Media/Videos/SampleVideo.mp4")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/video_texture/SampleVideo.mp4")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying SampleVideo.mp4"
            VERBATIM)
        add_custom_target(video_texture_media DEPENDS "${output}")
        add_dependencies(video_texture video_texture_media)
    endif()
endif()

# Copies files of the Xbox-ATG-Samples checkout (XBOX_ATG_SAMPLES_DIR; paths relative to it) into
# media/<dir> for an example, if the checkout is set; "path|name" copies the file under another name.
function(add_atg_media target dir)
    if (NOT XBOX_ATG_SAMPLES_DIR)
        return()
    endif()
    set(outputs)
    foreach(item ${ARGN})
        string(REPLACE "|" ";" parts "${item}")
        list(GET parts 0 file)
        list(LENGTH parts count)
        if (count GREATER 1)
            list(GET parts 1 name)
        else()
            get_filename_component(name "${file}" NAME)
        endif()
        set(source "${XBOX_ATG_SAMPLES_DIR}/${file}")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/${dir}/${name}")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${name}"
            VERBATIM)
        list(APPEND outputs "${output}")
    endforeach()
    add_custom_target(${target}_media DEPENDS ${outputs})
    add_dependencies(${target} ${target}_media)
endfunction()

# Port of the Xbox ATG Bokeh12 sample (XDKSamples/Graphics/Bokeh12): depth of field by point sprites,
# a sprite per pixel of a quarter-resolution copy of the scene, its size the circle of confusion,
# expanded by a geometry shader into near and far layers of three resolutions (viewports of one
# target, SV_ViewportArrayIndex), recombined with the in-focus scene. The scene is the sample's
# SDKMESH models (core/sdk_mesh.ts) from XBOX_ATG_SAMPLES_DIR; the text's font is
# DONUT_SAMPLES_MEDIA_DIR's.
donut_compile_shaders_all_platforms(
    TARGET bokeh_shaders
    PROJECT_NAME "Bokeh"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/bokeh.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/bokeh.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/bokeh_energy.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/bokeh_scene.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/bokeh
)
add_tslang_example(bokeh core/matrix.ts core/text_format.ts core/sdk_mesh.ts core/model_bytes.ts MEDIA fonts bokeh)
add_tslang_example_test(bokeh)
add_atg_media(bokeh bokeh
    Media/Meshes/MicroscopeCity/scanner.sdkmesh
    Media/Meshes/MicroscopeCity/occcity.sdkmesh
    Media/Meshes/MicroscopeCity/column.sdkmesh
    Media/Meshes/MicroscopeCity/scanner.dds
    Media/Meshes/MicroscopeCity/city.dds
    Media/Meshes/MicroscopeCity/column.dds
    XDKSamples/Graphics/Bokeh12/Assets/irishexa32.dds)

# bokeh with NRI and NRIFramework instead of Donut: its shaders (the geometry shader's two
# permutations), the sample's SDKMESH models (core/sdk_mesh.ts) and iris texture, the
# font. No D3D11: NRI's D3D11 backend has no structured buffers of 4-byte structures (the energy
# shader's scratch memory), so the tests are D3D12's and Vulkan's.
add_tslang_nri_example(bokeh_nri SHADERS bokeh_shaders core/matrix.ts core/text_format.ts core/sdk_mesh.ts core/model_bytes.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(bokeh_nri)
add_tslang_example_test(bokeh_nri SUFFIX slow ARGS -slow)
if (TARGET bokeh_media AND TARGET bokeh_nri)
    add_dependencies(bokeh_nri bokeh_media)
endif()

# Port of the Xbox ATG RaytracingAO_PC12 sample (PCSamples/Raytracing/RaytracingAO_PC12): ambient
# occlusion by ray tracing (DXR: primary rays, then a hemisphere of AO rays at each hit) beside
# MiniEngine's screen-space AO (a G-buffer, depth and normals downsampled and deinterleaved,
# SSAO at four resolutions, blurred and upsampled), split screen or one at a time, on the
# sample's SDKMESH dragon and maze (core/sdk_mesh.ts) from XBOX_ATG_SAMPLES_DIR; the text's font is
# DONUT_SAMPLES_MEDIA_DIR's. Ray tracing needs D3D12 or Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET raytracing_ao_shaders
    PROJECT_NAME "Raytracing AO"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_ao.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_ao.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_ao.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_ao_gbuffer.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_ao_ssao_prepare1.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_ao_ssao_prepare2.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_ao_ssao_render.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_ao_ssao_blur.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_ao_ssao_composite.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_ao/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_ao/spirv
)
add_tslang_example(raytracing_ao core/matrix.ts core/text_format.ts core/sdk_mesh.ts core/model_bytes.ts MEDIA fonts raytracing_ao)
add_tslang_example_test(raytracing_ao)
add_atg_media(raytracing_ao raytracing_ao
    Media/Meshes/Dragon/Dragon.sdkmesh
    Media/Meshes/Dragon/Dragon_Normal.dds
    Media/Meshes/Maze/Maze1.sdkmesh)

# raytracing_ao with NRI and NRIFramework instead of Donut: raytracing_ao's shaders (D3D12 and Vulkan:
# ray tracing; their storage textures' Vulkan formats declared for NRIFramework's validation), the
# sample's SDKMESH models (core/sdk_mesh.ts) and texture (raytracing_ao_media), Donut's
# blit shaders (donut_shaders), its HUD drawn by NRIFramework's ImGui.
add_tslang_nri_example(raytracing_ao_nri SHADERS raytracing_ao_shaders core/matrix.ts core/text_format.ts core/sdk_mesh.ts core/model_bytes.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(raytracing_ao_nri)
if (TARGET raytracing_ao_media AND TARGET raytracing_ao_nri)
    add_dependencies(raytracing_ao_nri raytracing_ao_media)
endif()
if (TARGET donut_shaders AND TARGET raytracing_ao_nri)
    add_dependencies(raytracing_ao_nri donut_shaders)
endif()

# Port of the Xbox ATG SimplePBR12_UWP sample (UWPSamples/Graphics/SimplePBR12_UWP): physically based
# rendering (ATGTK's PBREffect: Disney-style, image based lighting from radiance and irradiance cube
# maps) of a toy robot, blocks and a floor (SDKMESH, core/sdk_mesh.ts) with albedo, normal and
# roughness / metallic / ambient occlusion textures, under a sky box, into an HDR scene tone mapped
# (ACES filmic) or sent as HDR10 when the display is in HDR mode; an orbit camera on the mouse and
# keys. Its assets are XBOX_ATG_SAMPLES_DIR's, the text's font DONUT_SAMPLES_MEDIA_DIR's.
donut_compile_shaders_all_platforms(
    TARGET simple_pbr_shaders
    PROJECT_NAME "Simple PBR"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_pbr.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_pbr.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_pbr_sky.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_pbr_tonemap.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/simple_pbr
)
add_tslang_example(simple_pbr core/matrix.ts core/sdk_mesh.ts core/model_bytes.ts MEDIA fonts simple_pbr)
add_tslang_example_test(simple_pbr)
add_atg_media(simple_pbr simple_pbr
    Media/PBR/ToyRobot/Floor/Floor.sdkmesh
    Media/PBR/ToyRobot/Floor/Floor_BaseColor.dds
    "Media/PBR/ToyRobot/Floor/Floor_Normal.DDS|Floor_Normal.dds"
    "Media/PBR/ToyRobot/Floor/Floor_RMA.DDS|Floor_RMA.dds"
    Media/PBR/ToyRobot/ToyRobot/ToyRobot.sdkmesh
    Media/PBR/ToyRobot/ToyRobot/ToyRobot_BaseColor.dds
    "Media/PBR/ToyRobot/ToyRobot/Toyrobot_Normal.DDS|ToyRobot_Normal.dds"
    "Media/PBR/ToyRobot/ToyRobot/Toyrobot_RMA.DDS|ToyRobot_RMA.dds"
    Media/PBR/ToyRobot/WoodBlocks/WoodBlocks.sdkmesh
    Media/PBR/ToyRobot/WoodBlocks/WoodBlocks_BaseColor.dds
    "Media/PBR/ToyRobot/WoodBlocks/WoodBlocks_Normal.DDS|WoodBlocks_Normal.dds"
    "Media/PBR/ToyRobot/WoodBlocks/WoodBlocks_RMA.DDS|WoodBlocks_RMA.dds"
    Media/HDR/Stonewall_Ref_radiance.dds
    Media/HDR/Stonewall_Ref_irradiance.dds)

# simple_pbr with NRI and NRIFramework instead of Donut: simple_pbr's shaders, its SDKMESH reader
# (core/sdk_mesh.ts) and XBOX_ATG_SAMPLES_DIR's models and textures
# (simple_pbr_media).
add_tslang_nri_example(simple_pbr_nri SHADERS simple_pbr_shaders core/matrix.ts core/sdk_mesh.ts core/model_bytes.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(simple_pbr_nri)
if (TARGET simple_pbr_media AND TARGET simple_pbr_nri)
    add_dependencies(simple_pbr_nri simple_pbr_media)
endif()

# Port of the Xbox ATG SimpleComputePC12 sample (PCSamples/IntroGraphics/SimpleComputePC12): a
# Mandelbrot fractal drawn by a compute shader, synchronously in the frame's command list or
# asynchronously on the compute queue by a worker thread (Donut_CreateAsyncComputeLoop), panned and
# zoomed with the keyboard. Async compute needs a compute queue (D3D12, Vulkan); D3D11 runs only
# the synchronous path. The text's font is DONUT_SAMPLES_MEDIA_DIR's.
donut_compile_shaders_all_platforms(
    TARGET simple_compute_shaders
    PROJECT_NAME "Simple Compute"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_compute.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_compute.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/simple_compute
)
add_tslang_example(simple_compute core/text_format.ts MEDIA fonts)
add_tslang_example_test(simple_compute)
# simple_compute with NRI and NRIFramework instead of Donut: simple_compute's shaders, NRIFramework's ImGui.
add_tslang_nri_example(simple_compute_nri SHADERS simple_compute_shaders core/text_format.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(simple_compute_nri)
# simple_compute has no draw of its own to show the fractal with: 16bit_arithmetic's visualization shaders.
if (TARGET 16bit_arithmetic_shaders AND TARGET simple_compute_nri)
    add_dependencies(simple_compute_nri 16bit_arithmetic_shaders)
endif()

# Port of the Xbox ATG SimpleBezierPC12 sample (PCSamples/IntroGraphics/SimpleBezierPC12): a Mobius
# strip of four Bezier patches tessellated by hull and domain shaders, in integer, fractional even
# or fractional odd partitioning, solid or wireframe. The text's font is DONUT_SAMPLES_MEDIA_DIR's.
donut_compile_shaders_all_platforms(
    TARGET simple_bezier_shaders
    PROJECT_NAME "Simple Bezier"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_bezier.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/simple_bezier.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/simple_bezier
)
add_tslang_example(simple_bezier core/text_format.ts MEDIA fonts)
add_tslang_example_test(simple_bezier)
# simple_bezier with NRI and NRIFramework instead of Donut: simple_bezier's shaders, NRIFramework's ImGui.
add_tslang_nri_example(simple_bezier_nri SHADERS simple_bezier_shaders core/text_format.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(simple_bezier_nri)

# Port of the Xbox ATG MouseCursor UWP sample (UWPSamples/System/MouseCursor): a menu picked with the
# absolute mouse cursor, a first-person room turned by the captured mouse's relative motion, and a
# real-time strategy map with a cursor of the sample's own that scrolls it at the window's edges.
# Its SDKMESH models (core/sdk_mesh.ts) and menu images are XBOX_ATG_SAMPLES_DIR's, the text's font
# DONUT_SAMPLES_MEDIA_DIR's.
donut_compile_shaders_all_platforms(
    TARGET mouse_cursor_shaders
    PROJECT_NAME "Mouse Cursor"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/mouse_cursor.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/mouse_cursor.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/mouse_cursor
)
add_tslang_example(mouse_cursor core/matrix.ts core/sdk_mesh.ts core/model_bytes.ts MEDIA fonts mouse_cursor)
add_tslang_example_test(mouse_cursor)
add_atg_media(mouse_cursor mouse_cursor
    Media/Meshes/FPSRoom/FPSRoom.sdkmesh
    Media/Meshes/FPSRoom/ABox001LightingMap.dds
    Media/Meshes/FPSRoom/ACeilingLightingMap.dds
    Media/Meshes/FPSRoom/AFloortLightingMap.dds
    Media/Meshes/FPSRoom/AWallsLightingMap.dds
    Media/Meshes/FPSRoom/Ceiling.dds
    Media/Meshes/FPSRoom/Cement.dds
    Media/Meshes/FPSRoom/clouds.dds
    Media/Meshes/FPSRoom/Pillar.dds
    Media/Meshes/RTSMap/3DRTSMap.sdkmesh
    Media/Meshes/RTSMap/LabelBase.dds
    Media/Meshes/RTSMap/Labels.dds
    Media/Meshes/RTSMap/Map3DColor.dds
    UWPSamples/System/MouseCursor/Assets/background_flat.png
    UWPSamples/System/MouseCursor/Assets/green_tile.png
    UWPSamples/System/MouseCursor/Assets/green_tile_border.png)

# mouse_cursor with NRI and NRIFramework instead of Donut: its shaders, the sample's SDKMESH models
# (the reader is in nri_interop) and menu images, the font; the mouse and keys polled each frame.
add_tslang_nri_example(mouse_cursor_nri SHADERS mouse_cursor_shaders core/matrix.ts core/sdk_mesh.ts core/model_bytes.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(mouse_cursor_nri)
if (TARGET mouse_cursor_media AND TARGET mouse_cursor_nri)
    add_dependencies(mouse_cursor_nri mouse_cursor_media)
endif()

# Port of the Xbox ATG Collision UWP sample (UWPSamples/System/CollisionUWP): DirectXMath's collision
# types (core/directx_collision.cpp: frustum, boxes, oriented boxes, spheres, triangles, rays) tested
# against each other, the objects drawn as lines colored by the results, with an orbit camera. The
# text's font is DONUT_SAMPLES_MEDIA_DIR's.
donut_compile_shaders_all_platforms(
    TARGET collision_shaders
    PROJECT_NAME "Collision"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/collision.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/collision.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/collision
)
# DirectXMath is the Windows SDK's; elsewhere (Android, Linux) it is fetched at configure time
# (DIRECTXMATH_FETCH_TAG; headers only, not its CMake project), with core/sal/sal.h for the
# annotations it uses.
if (NOT WIN32)
    set(DIRECTXMATH_FETCH_TAG "jun2026" CACHE STRING "Git tag of DirectXMath, which collision uses on Android")
    FetchContent_Declare(directxmath
        GIT_REPOSITORY https://github.com/microsoft/DirectXMath.git
        GIT_TAG ${DIRECTXMATH_FETCH_TAG}
        GIT_SHALLOW TRUE
        SOURCE_SUBDIR Inc)
    FetchContent_MakeAvailable(directxmath)
    set_source_files_properties(core/directx_collision.cpp PROPERTIES
        INCLUDE_DIRECTORIES "${directxmath_SOURCE_DIR}/Inc;${CMAKE_CURRENT_SOURCE_DIR}/core/sal")
endif()
add_tslang_example(collision core/matrix.ts core/directx_collision.ts core/directx_collision.cpp MEDIA fonts)
add_tslang_example_test(collision)
# collision with NRI and NRIFramework instead of Donut: collision's shaders, NRIFramework's ImGui.
add_tslang_nri_example(collision_nri SHADERS collision_shaders core/matrix.ts core/directx_collision.ts core/directx_collision.cpp core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(collision_nri)

# Port of NVIDIA's DXR tutorial 14 (Refit, github.com/NVIDIAGameWorks/DxrTutorials): three
# triangles and a plane, two rotating, ray traced with per-instance colors and shadow rays; the
# top-level acceleration structure refitted in place every frame. Needs D3D12 or Vulkan.
donut_compile_shaders(
    TARGET dxr_refit_shaders
    PROJECT_NAME "DXR Refit"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dxr_refit.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dxr_refit.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dxr_refit/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dxr_refit/spirv
)
add_tslang_example(dxr_refit)
add_tslang_example_test(dxr_refit)
# dxr_refit with NRI and NRIFramework instead of Donut: dxr_refit's shader library.
add_tslang_nri_example(dxr_refit_nri SHADERS dxr_refit_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(dxr_refit_nri)

# Port of DirectX-Graphics-Samples' D3D12RaytracingProceduralGeometry: procedural geometry in AABBs
# (analytic, volumetric metaballs, signed distance fields and a fractal) intersected by
# intersection shaders, over a checkered plane, with reflection and shadow rays and a hit group
# per AABB geometry and ray type. Needs D3D12 or Vulkan.
donut_compile_shaders(
    TARGET procedural_geometry_shaders
    PROJECT_NAME "Procedural Geometry"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/procedural_geometry.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/procedural_geometry.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/procedural_geometry_compat.h
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/procedural_geometry_helper.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/procedural_geometry_primitives.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/procedural_geometry_analytic.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/procedural_geometry_volumetric.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/procedural_geometry_sdf.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/procedural_geometry_fractals.hlsli
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/procedural_geometry/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/procedural_geometry/spirv
    # -Vd: the intersection shaders read RayTCurrent(), which DXC loads without the Volatile access the
    # Vulkan memory model asks for (VUID-StandaloneSpirv-VulkanMemoryModel-04679). DXC 1.10's validator
    # refuses that (the Linux builds, which have no Vulkan SDK DXC). The SDK's DXC 1.9 emits the same
    # load and doesn't check it.
    SHADERMAKE_OPTIONS_SPIRV "--compilerOptions=-Vd"
)
add_tslang_example(procedural_geometry core/directx_math.ts)
add_tslang_example_test(procedural_geometry)

# procedural_geometry with NRI and NRIFramework instead of Donut: the same shader library.
add_tslang_nri_example(procedural_geometry_nri SHADERS procedural_geometry_shaders core/directx_math.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(procedural_geometry_nri)

# Copies files of a DirectX-Graphics-Samples checkout (DIRECTX_GRAPHICS_SAMPLES_DIR; paths relative
# to it) into media/<dir> for an example, if the checkout is set.
set(DIRECTX_GRAPHICS_SAMPLES_DIR "" CACHE PATH "DirectX-Graphics-Samples checkout (github.com/microsoft/DirectX-Graphics-Samples)")
use_external_checkout(DIRECTX_GRAPHICS_SAMPLES_DIR DirectX-Graphics-Samples WHEN_EMPTY)
function(add_dxgs_media target dir)
    if (NOT DIRECTX_GRAPHICS_SAMPLES_DIR)
        return()
    endif()
    set(outputs)
    foreach(file ${ARGN})
        get_filename_component(name "${file}" NAME)
        set(source "${DIRECTX_GRAPHICS_SAMPLES_DIR}/${file}")
        set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/${dir}/${name}")
        add_custom_command(OUTPUT "${output}"
            COMMAND "${CMAKE_COMMAND}" -E copy "${source}" "${output}"
            DEPENDS "${source}"
            COMMENT "Copying ${name}"
            VERBATIM)
        list(APPEND outputs "${output}")
    endforeach()
    add_custom_target(${target}_media DEPENDS ${outputs})
    add_dependencies(${target} ${target}_media)
endfunction()

# Port of DirectX-Graphics-Samples' D3D12RaytracingOpacityMicromaps: an alpha-tested tree (its
# leaves' any-hit shader samples an alpha texture) ray traced with shadow rays, its leaves'
# triangles carrying opacity micromaps baked offline (2- or 4-state, subdivision levels 1 to 12)
# that settle most hits without the any-hit shader; keys toggle the micromaps, their format and
# level, the any-hit shader, a view of where it ran, and rebuilding the acceleration structures
# every frame. D3D12 needs raytracing tier 1.2 (the Agility SDK runtime, with NVRHI's DXR 1.2
# path), Vulkan VK_EXT_opacity_micromap. Its model, micromaps and textures (~190 MB) are the
# sample's: point DIRECTX_GRAPHICS_SAMPLES_DIR at a DirectX-Graphics-Samples checkout. With -bake
# (WITH_OMM_SDK) the micromaps are baked at run time instead, by the Opacity Micro-Map SDK's GPU
# baker (examples/opacity_micromaps/omm_bake.cpp).
donut_compile_shaders(
    TARGET opacity_micromaps_shaders
    PROJECT_NAME "Opacity Micromaps"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/opacity_micromaps.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/opacity_micromaps.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/opacity_micromaps/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/opacity_micromaps/spirv
)
if (NVRHI_WITH_DX12)
    add_tslang_example(opacity_micromaps core/directx_math.ts examples/opacity_micromaps/omm_bake.ts examples/opacity_micromaps/omm_bake.cpp core/d3d12_agility_sdk.cpp
        MEDIA fonts opacity_micromaps)
else()
    add_tslang_example(opacity_micromaps core/directx_math.ts examples/opacity_micromaps/omm_bake.ts examples/opacity_micromaps/omm_bake.cpp MEDIA fonts opacity_micromaps)
endif()
target_link_libraries(opacity_micromaps PRIVATE ${OMM_SDK_LIBRARIES})
add_tslang_example_test(opacity_micromaps)
if (OMM_SDK_LIBRARIES)
    # -bake: the micromaps baked at run time by the Opacity Micro-Map SDK's GPU baker rather than
    # loaded from the sample's files.
    add_tslang_example_test(opacity_micromaps SUFFIX bake ARGS -bake)
endif()
set(omm_media)
set(omm_dir "Samples/Desktop/D3D12Raytracing/src/D3D12RaytracingOpacityMicromaps")
foreach(file treeModel.bin jacaranda_tree_leaves_alpha_4k.dds jacaranda_tree_trunk_diff_4k.dds
        jacaranda_tree_branches_diff_4k.dds jacaranda_tree_leaves_diff_4k.dds)
    list(APPEND omm_media "${omm_dir}/${file}")
endforeach()
foreach(level RANGE 1 12)
    list(APPEND omm_media "${omm_dir}/treeOMM_SubD${level}_2State.bin" "${omm_dir}/treeOMM_SubD${level}_4State.bin")
endforeach()
add_dxgs_media(opacity_micromaps opacity_micromaps ${omm_media})

# Partitioned top level acceleration structures (PTLAS): Vulkan's VK_NV_partitioned_acceleration_structure
# and D3D12's preview (devblogs.microsoft.com/directx/clas-ptlas-preview). A grid of cubes in 16
# partitions, a ground and orbiting cubes in the global partition (which half the spinning tile
# joins while it spins), kept up to date by sparse operations a compute shader writes each frame
# (instance writes, instance updates, partition
# translations; core/ptlas.cpp builds them natively), checked per pixel against an ordinary TLAS of
# the same instances. D3D12 needs the preview Agility SDK (WITH_D3D12_PREVIEW_SDK; ahead-of-time
# builds only, the JIT DLL exports the pinned one) and Windows' Developer Mode.
donut_compile_shaders(
    TARGET ptlas_shaders
    PROJECT_NAME "Partitioned TLAS"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ptlas.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ptlas.hlsl ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ptlas_animate.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/ptlas_scene.hlsli
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ptlas/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/ptlas/spirv
)
if (D3D12_PREVIEW_SDK_VERSION)
    add_tslang_example(ptlas core/ptlas.ts core/ptlas.cpp core/d3d12_preview_sdk.cpp)
else()
    add_tslang_example(ptlas core/ptlas.ts core/ptlas.cpp)
endif()
add_tslang_example_test(ptlas APIS dx12)
# With the validation layer: Vulkan SDK 1.4.363 or newer. 1.4.321's doesn't know
# VK_DESCRIPTOR_TYPE_PARTITIONED_ACCELERATION_STRUCTURE_NV (it crashes in VkLayer_khronos_validation.dll).
add_tslang_example_test(ptlas APIS vk)

# Port of DirectX-Graphics-Samples' D3D12RaytracingPartitionedTLAS (NVIDIA's port of vk_partitioned_tlas):
# a 16 x 16 grid of dominoes in 16 partitions, toppled by GPU physics, a compute shader appending a PTLAS
# instance write for each domino that moved (counted on the GPU, core/ptlas.cpp's
# Donut_ResetPtlasGpuWrites), or writing every instance of a regular TLAS refitted instead (-tlas); the
# three partition modes (update the partition, move moving dominoes to the global partition, or only the
# far ones); a ray traced image (GGX sun, shadows, AO, reflections, refraction) composited into a sketch
# style. Same requirements as ptlas.
file(GLOB PARTITIONED_TLAS_SHADER_SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/partitioned_tlas/*)
donut_compile_shaders(
    TARGET partitioned_tlas_shaders
    PROJECT_NAME "Partitioned TLAS dominoes"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/partitioned_tlas.cfg
    SOURCES ${PARTITIONED_TLAS_SHADER_SOURCES}
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/partitioned_tlas/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/partitioned_tlas/spirv
)
if (D3D12_PREVIEW_SDK_VERSION)
    add_tslang_example(partitioned_tlas core/directx_math.ts core/text_format.ts core/ptlas.ts core/ptlas.cpp core/d3d12_preview_sdk.cpp)
else()
    add_tslang_example(partitioned_tlas core/directx_math.ts core/text_format.ts core/ptlas.ts core/ptlas.cpp)
endif()
add_tslang_example_test(partitioned_tlas APIS dx12)
# Vulkan SDK 1.4.363 or newer, as ptlas.
add_tslang_example_test(partitioned_tlas APIS vk)
# The regular TLAS, refitted (patches/nvrhi-tlas-from-buffer-refit.patch), and the moving dominoes moved
# into the global partition.
add_tslang_example_test(partitioned_tlas SUFFIX tlas APIS dx12 ARGS -tlas)
add_tslang_example_test(partitioned_tlas SUFFIX tlas APIS vk ARGS -tlas)
add_tslang_example_test(partitioned_tlas SUFFIX mode2 APIS dx12 ARGS -mode 2)
add_tslang_example_test(partitioned_tlas SUFFIX mode2 APIS vk ARGS -mode 2)

# Port of DirectX-Graphics-Samples' D3D12RaytracingClusteredGeometry: spheres, a torus, a cube, a Klein
# bottle and a glass slab floor decomposed into clusters of up to 256 triangles, each a CLAS built by
# GPU-driven operations (core/clas.cpp), each object a cluster BLAS of its CLASes; an animated sphere's
# CLASes instantiated every frame from cluster templates and its deformed vertices; a spiral of clones;
# glass, chrome and per-cluster colors through ClusterID(). D3D12's preview (as partitioned_tlas) and
# the preview DXC's shader model 6.10, or Vulkan's VK_NV_cluster_acceleration_structure (no COMPRESSED1
# vertices) with VK_KHR_ray_tracing_position_fetch, its SPIR-V from the Vulkan SDK's DXC (the cluster
# intrinsics as inline SPIR-V built-ins: shaders/clustered_geometry_spirv.cfg).
file(GLOB CLUSTERED_GEOMETRY_SHADER_SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/clustered_geometry/*)
if (D3D12_PREVIEW_SDK_VERSION AND DXC_PREVIEW_PATH)
    set(SHADERMAKE_DXC_PATH "${DXC_PREVIEW_PATH}")
    donut_compile_shaders(
        TARGET clustered_geometry_shaders
        PROJECT_NAME "Clustered Geometry"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/clustered_geometry.cfg
        SOURCES ${CLUSTERED_GEOMETRY_SHADER_SOURCES}
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/clustered_geometry/dxil
    )
    unset(SHADERMAKE_DXC_PATH)
endif()
donut_compile_shaders(
    TARGET clustered_geometry_spirv_shaders
    PROJECT_NAME "Clustered Geometry - SPIR-V"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/clustered_geometry_spirv.cfg
    SOURCES ${CLUSTERED_GEOMETRY_SHADER_SOURCES}
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/clustered_geometry/spirv
)
if (D3D12_PREVIEW_SDK_VERSION AND DXC_PREVIEW_PATH)
    # core/ptlas.cpp: Donut_EnableD3D12RaytracingPreview.
    add_tslang_example(clustered_geometry core/directx_math.ts core/text_format.ts core/clas.ts core/clas.cpp core/ptlas.cpp core/d3d12_preview_sdk.cpp)
    add_tslang_example_test(clustered_geometry APIS dx12)
    # The traditional path (a DXR1 BLAS per object), COMPRESSED1 vertices, and settings switched while it
    # runs (rebuilds: traditional and back, 1000 clones, CLASes sized first).
    add_tslang_example_test(clustered_geometry SUFFIX traditional APIS dx12 ARGS -geometryMode traditional)
    add_tslang_example_test(clustered_geometry SUFFIX compressed APIS dx12 ARGS -vertexFormat compressed)
    add_tslang_example_test(clustered_geometry SUFFIX switches APIS dx12
        ARGS -at 1:geom-traditional -at 2:geom-clusters -at 2:extra-1k -at 3:alloc-getsizes)
else()
    add_tslang_example(clustered_geometry core/directx_math.ts core/text_format.ts core/clas.ts core/clas.cpp core/ptlas.cpp)
endif()
add_dependencies(clustered_geometry clustered_geometry_spirv_shaders)
add_tslang_example_test(clustered_geometry APIS vk)
add_tslang_example_test(clustered_geometry SUFFIX traditional APIS vk ARGS -geometryMode traditional)
add_tslang_example_test(clustered_geometry SUFFIX switches APIS vk
    ARGS -at 1:geom-traditional -at 2:geom-clusters -at 2:extra-1k -at 3:alloc-getsizes)

# Port of DirectX-Graphics-Samples' D3D12RaytracingMiniEngineSample: MiniEngine's Sponza (its sponza.h3d
# and DDS textures, from DIRECTX_GRAPHICS_SAMPLES_DIR) as a BLAS per mesh, and the sample's seven modes
# (keys 1 to 7): rasterized, barycentrics of primary and reflection rays, shadow rays, diffuse hit
# shading with shadow maps or shadow rays, reflections. Its ray tracing pipelines are the sample's state
# objects with their libraries swapped; its per-mesh local root signature is the instance ID and a
# bindless texture table here. The camera follows MiniEngine's math (core/directx_math.ts).
file(GLOB RAYTRACING_MINI_ENGINE_SHADER_SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_mini_engine/*)
donut_compile_shaders(
    TARGET raytracing_mini_engine_shaders
    PROJECT_NAME "Raytracing MiniEngine"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_mini_engine.cfg
    SOURCES ${RAYTRACING_MINI_ENGINE_SHADER_SOURCES}
    # The sample's project compiles them so: row-major matrices (its DynamicCB's cameraToWorld is the
    # transposed inverse view-projection matrix), HLSL 2017 (2018 here: ShaderMake enables 16-bit types).
    SHADERMAKE_OPTIONS "--matrixRowMajor --compilerOptions \"-HV 2018\""
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_mini_engine/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_mini_engine/spirv
)
# Its rasterization: MiniEngine's model shaders, compiled as MiniEngine compiles them (HLSL 2021,
# column-major matrices).
donut_compile_shaders(
    TARGET raytracing_mini_engine_raster_shaders
    PROJECT_NAME "Raytracing MiniEngine - raster"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_mini_engine_raster.cfg
    SOURCES ${RAYTRACING_MINI_ENGINE_SHADER_SOURCES}
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_mini_engine/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_mini_engine/spirv
    SHADERMAKE_OPTIONS "--hlsl2021"
)
add_tslang_example(raytracing_mini_engine core/directx_math.ts examples/raytracing_mini_engine/msvc_fast_math.cpp)
add_dependencies(raytracing_mini_engine raytracing_mini_engine_raster_shaders)
if (DIRECTX_GRAPHICS_SAMPLES_DIR)
    set(sponza_dir "Samples/Desktop/D3D12Raytracing/src/D3D12RaytracingMiniEngineSample/Sponza")
    file(GLOB sponza_textures RELATIVE "${DIRECTX_GRAPHICS_SAMPLES_DIR}" "${DIRECTX_GRAPHICS_SAMPLES_DIR}/${sponza_dir}/*.dds")
    add_dxgs_media(raytracing_mini_engine raytracing_mini_engine ${sponza_dir}/sponza.h3d ${sponza_textures})
endif()
# Each mode from the sample's second-floor camera position (3).
foreach(mode 1 2 3 4 5 6 7)
    add_tslang_example_test(raytracing_mini_engine SUFFIX mode${mode} ARGS -mode ${mode})
endforeach()

# Port of DirectX-Graphics-Samples' D3D12MeshShaders MeshletRender: the Stanford dragon drawn by a
# mesh shader alone (a group per meshlet, no vertex or index buffers bound), each meshlet in a color
# of its own. Its model is the sample's meshlet file (core/meshlet_model.ts reads it), from
# DIRECTX_GRAPHICS_SAMPLES_DIR. Mesh shaders need D3D12 or Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET meshlet_render_shaders
    PROJECT_NAME "Meshlet Render"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/meshlet_render.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/meshlet_render.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/meshlet_render/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/meshlet_render/spirv
    SHADERMAKE_OPTIONS_SPIRV "--spirvExt SPV_EXT_mesh_shader"
)
add_tslang_example(meshlet_render core/simple_camera.ts core/directx_math.ts core/meshlet_model.ts core/model_bytes.ts MEDIA meshlet_render)
add_dxgs_media(meshlet_render meshlet_render Samples/Desktop/D3D12MeshShaders/src/Assets/Dragon_LOD0.bin)
add_tslang_example_test(meshlet_render)
# meshlet_render with NRI and NRIFramework instead of Donut: meshlet_render's shaders and model.
add_tslang_nri_example(meshlet_render_nri SHADERS meshlet_render_shaders core/simple_camera.ts core/directx_math.ts core/meshlet_model.ts core/model_bytes.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(meshlet_render_nri)
if (TARGET meshlet_render_media AND TARGET meshlet_render_nri)
    add_dependencies(meshlet_render_nri meshlet_render_media)
endif()

# Port of DirectX-Graphics-Samples' D3D12MeshShaders MeshletCull: amplification shaders cull the
# dragon's meshlets against a second camera's frustum and by their normal cones; that camera's
# frustum and model are drawn, the meshlet under the mouse highlighted (a ray cast on the CPU) and,
# selected with Tab, its bounding sphere and normal cone drawn by mesh shaders. Its models are the
# sample's (core/meshlet_model.ts), from DIRECTX_GRAPHICS_SAMPLES_DIR. Mesh shaders need D3D12 or
# Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET meshlet_cull_shaders
    PROJECT_NAME "Meshlet Cull"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/meshlet_cull.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/meshlet_cull.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/meshlet_cull_visualizers.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/meshlet_cull/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/meshlet_cull/spirv
    SHADERMAKE_OPTIONS_SPIRV "--spirvExt SPV_EXT_mesh_shader"
)
add_tslang_example(meshlet_cull core/directx_math.ts core/meshlet_model.ts core/model_bytes.ts MEDIA meshlet_cull)
add_dxgs_media(meshlet_cull meshlet_cull
    Samples/Desktop/D3D12MeshShaders/src/Assets/Dragon_LOD0.bin
    Samples/Desktop/D3D12MeshShaders/src/Assets/Camera.bin)
add_tslang_example_test(meshlet_cull)
# meshlet_cull with NRI and NRIFramework instead of Donut: meshlet_cull's shaders and models.
add_tslang_nri_example(meshlet_cull_nri SHADERS meshlet_cull_shaders core/directx_math.ts core/meshlet_model.ts core/model_bytes.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(meshlet_cull_nri)
if (TARGET meshlet_cull_media AND TARGET meshlet_cull_nri)
    add_dependencies(meshlet_cull_nri meshlet_cull_media)
endif()

# Port of DirectX-Graphics-Samples' D3D12MeshShaders MeshletInstancing: a cube of toy robots drawn by a
# mesh shader alone, a group per meshlet and instance, several instances of each subset's last meshlet
# packed into one group, in batches of at most 65536 groups. Its model is the sample's
# (core/meshlet_model.ts), from DIRECTX_GRAPHICS_SAMPLES_DIR. Mesh shaders need D3D12 or Vulkan, so
# no DXBC.
donut_compile_shaders(
    TARGET meshlet_instancing_shaders
    PROJECT_NAME "Meshlet Instancing"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/meshlet_instancing.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/meshlet_instancing.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/meshlet_instancing/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/meshlet_instancing/spirv
    SHADERMAKE_OPTIONS_SPIRV "--spirvExt SPV_EXT_mesh_shader"
)
add_tslang_example(meshlet_instancing core/simple_camera.ts core/directx_math.ts core/meshlet_model.ts core/model_bytes.ts MEDIA meshlet_instancing)
add_dxgs_media(meshlet_instancing meshlet_instancing Samples/Desktop/D3D12MeshShaders/src/Assets/ToyRobot.bin)
add_tslang_example_test(meshlet_instancing)
# meshlet_instancing with NRI and NRIFramework instead of Donut: meshlet_instancing's shaders and model.
add_tslang_nri_example(meshlet_instancing_nri SHADERS meshlet_instancing_shaders core/simple_camera.ts core/directx_math.ts core/meshlet_model.ts core/model_bytes.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(meshlet_instancing_nri)
if (TARGET meshlet_instancing_media AND TARGET meshlet_instancing_nri)
    add_dependencies(meshlet_instancing_nri meshlet_instancing_media)
endif()

# Port of DirectX-Graphics-Samples' D3D12MeshShaders DynamicLOD: a cube of dragons, an amplification
# shader thread per dragon culling it and picking one of six levels of detail by its size on screen,
# then mesh shader groups reading that LOD's meshlets from arrays of buffers. Its models are the
# sample's (core/meshlet_model.ts), from DIRECTX_GRAPHICS_SAMPLES_DIR. Mesh shaders need D3D12 or
# Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET dynamic_lod_shaders
    PROJECT_NAME "Dynamic LOD"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_lod.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_lod.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_lod/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_lod/spirv
    SHADERMAKE_OPTIONS_SPIRV "--spirvExt SPV_EXT_mesh_shader"
)
add_tslang_example(dynamic_lod core/simple_camera.ts core/directx_math.ts core/meshlet_model.ts core/model_bytes.ts MEDIA dynamic_lod)
set(dynamic_lod_media)
foreach(level RANGE 0 5)
    list(APPEND dynamic_lod_media "Samples/Desktop/D3D12MeshShaders/src/Assets/Dragon_LOD${level}.bin")
endforeach()
add_dxgs_media(dynamic_lod dynamic_lod ${dynamic_lod_media})
add_tslang_example_test(dynamic_lod)
# dynamic_lod with NRI and NRIFramework instead of Donut: dynamic_lod's shaders and models.
add_tslang_nri_example(dynamic_lod_nri SHADERS dynamic_lod_shaders core/simple_camera.ts core/directx_math.ts core/meshlet_model.ts core/model_bytes.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(dynamic_lod_nri)
if (TARGET dynamic_lod_media AND TARGET dynamic_lod_nri)
    add_dependencies(dynamic_lod_nri dynamic_lod_media)
endif()

# Port of DirectX-Graphics-Samples' D3D12ExecuteIndirect: 1024 triangles drawn by one indirect call,
# a compute shader first culling their commands to the middle of the screen and the call taking their
# count from a buffer (Vulkan's drawIndirectCount). The sample's per-command root CBVs are instance
# indices here (see shaders/execute_indirect.hlsl). D3D12 or Vulkan (D3D11 has no indirect counts).
donut_compile_shaders(
    TARGET execute_indirect_shaders
    PROJECT_NAME "Execute Indirect"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/execute_indirect.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/execute_indirect.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/execute_indirect/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/execute_indirect/spirv
)
add_tslang_example(execute_indirect core/random.ts core/directx_math.ts)
add_tslang_example_test(execute_indirect)
# execute_indirect with NRI and NRIFramework instead of Donut: execute_indirect's shaders (D3D12, Vulkan).
add_tslang_nri_example(execute_indirect_nri SHADERS execute_indirect_shaders core/random.ts core/directx_math.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(execute_indirect_nri)

# Port of DirectX-Graphics-Samples' D3D12DynamicIndexing: 120 copies of a city, each draw's pixel shader
# picking the city's material from an array of 120 textures by an index set per draw. Its data file
# (the city's mesh and BC1 texture) is the sample's, from DIRECTX_GRAPHICS_SAMPLES_DIR. Texture arrays
# need D3D12 or Vulkan here, so no DXBC.
donut_compile_shaders(
    TARGET dynamic_indexing_shaders
    PROJECT_NAME "Dynamic Indexing"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_indexing.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/dynamic_indexing.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_indexing/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/dynamic_indexing/spirv
)
add_tslang_example(dynamic_indexing core/directx_math.ts core/simple_camera.ts MEDIA dynamic_indexing)
add_dxgs_media(dynamic_indexing dynamic_indexing Samples/Desktop/D3D12DynamicIndexing/src/occcity.bin)
add_tslang_example_test(dynamic_indexing)
# dynamic_indexing with NRI and NRIFramework instead of Donut: dynamic_indexing's shaders and data
# file.
add_tslang_nri_example(dynamic_indexing_nri SHADERS dynamic_indexing_shaders core/directx_math.ts core/simple_camera.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
if (TARGET dynamic_indexing_media AND TARGET dynamic_indexing_nri)
    add_dependencies(dynamic_indexing_nri dynamic_indexing_media)
endif()
add_tslang_example_test(dynamic_indexing_nri)

# Port of DirectX-Graphics-Samples' D3D12HDR: SDR and HDR gradients and the Rec.709 and Rec.2020 gamuts
# drawn linearly into a float target and presented with the display's curve (sRGB, ST.2084 for
# HDR10, linear for scRGB), the back buffers' format switched at run time (8-bit, R10G10B10A2,
# RGBA16_FLOAT), the UI's text composed over the scene. Its tests run each format. D3D12 or Vulkan
# (D3D11 can't change the back buffers' format here).
donut_compile_shaders(
    TARGET hdr_display_shaders
    PROJECT_NAME "HDR Display"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/hdr_display.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/hdr_display.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/hdr_display/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/hdr_display/spirv
)
add_tslang_example(hdr_display MEDIA fonts)
add_tslang_example_test(hdr_display)
add_tslang_example_test(hdr_display SUFFIX 10bit ARGS -testFormat 10)
add_tslang_example_test(hdr_display SUFFIX 16bit ARGS -testFormat 16)

# hdr_display with NRI and NRIFramework instead of Donut: hdr_display's shaders (D3D12 and Vulkan
# only, as the Donut example's), its UI layer's text drawn by NRIFramework's ImGui; 8-bit, 10-bit
# and 16-bit float swap chains (-testFormat).
add_tslang_nri_example(hdr_display_nri SHADERS hdr_display_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(hdr_display_nri)
add_tslang_example_test(hdr_display_nri SUFFIX 10bit ARGS -testFormat 10)
add_tslang_example_test(hdr_display_nri SUFFIX 16bit ARGS -testFormat 16)

# Port of DirectX-Graphics-Samples' D3D12nBodyGravity: two clusters of 5000 particles, every particle
# pulling on every other, stepped by a compute shader on the compute queue and drawn as additive point
# sprites a geometry shader expands.
donut_compile_shaders(
    TARGET n_body_gravity_shaders
    PROJECT_NAME "n-Body Gravity"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/n_body_gravity.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/n_body_gravity_draw.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/n_body_gravity_cs.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/n_body_gravity/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/n_body_gravity/spirv
)
add_tslang_example(n_body_gravity core/random.ts core/simple_camera.ts core/directx_math.ts)
add_tslang_example_test(n_body_gravity)
# n_body_gravity with NRI and NRIFramework instead of Donut: n_body_gravity's shaders.
add_tslang_nri_example(n_body_gravity_nri SHADERS n_body_gravity_shaders core/random.ts core/simple_camera.ts core/directx_math.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(n_body_gravity_nri)

# Copies a folder of the DirectX-Graphics-Samples checkout into an example's media folder, whole.
function(add_dxgs_media_directory target dir source_dir)
    if (NOT DIRECTX_GRAPHICS_SAMPLES_DIR)
        return()
    endif()
    get_filename_component(name "${source_dir}" NAME)
    set(stamp "${CMAKE_CURRENT_BINARY_DIR}/${target}_${name}_media.stamp")
    file(GLOB_RECURSE sources "${DIRECTX_GRAPHICS_SAMPLES_DIR}/${source_dir}/*")
    add_custom_command(OUTPUT "${stamp}"
        COMMAND "${CMAKE_COMMAND}" -E copy_directory "${DIRECTX_GRAPHICS_SAMPLES_DIR}/${source_dir}"
            "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/${dir}/${name}"
        COMMAND "${CMAKE_COMMAND}" -E touch "${stamp}"
        DEPENDS ${sources}
        COMMENT "Copying ${name}"
        VERBATIM)
    add_custom_target(${target}_${name}_media DEPENDS "${stamp}")
    add_dependencies(${target} ${target}_${name}_media)
endfunction()

# Port of DirectX-Graphics-Samples' D3D12RaytracingRealTimeDenoisedAmbientOcclusion: ray traced
# ambient occlusion at one ray per pixel, denoised spatio-temporally (reverse reprojection into a
# temporal cache, variance-guided blending, an edge-stopping a-trous filter, a disocclusion blur),
# over a scene of PBRT models (a house, cars, a dragon, a spaceship: the sample's parser, in
# examples/denoised_rtao/pbrt) and procedural grass a compute shader regenerates every frame; a specular path tracer
# makes the G-buffer. Its assets (~140 MB) are the sample's, from DIRECTX_GRAPHICS_SAMPLES_DIR.
# Ray tracing pipelines: D3D12 or Vulkan. Windows only: the textures are loaded through WIC, and the
# PBRT parser takes its definitions from windows.h.
if (WIN32)
    file(GLOB DENOISED_RTAO_SHADER_SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/denoised_rtao/*)
    donut_compile_shaders(
        TARGET denoised_rtao_shaders
        PROJECT_NAME "Denoised RTAO"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/denoised_rtao.cfg
        SOURCES ${DENOISED_RTAO_SHADER_SOURCES}
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/denoised_rtao/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/denoised_rtao/spirv
        SHADERMAKE_OPTIONS_SPIRV "--vulkanMemoryLayout dx"
    )
    add_tslang_example(denoised_rtao core/directx_math.ts examples/denoised_rtao/hemisphere_samples.ts examples/denoised_rtao/pbrt_scene.ts examples/denoised_rtao/denoised_rtao.cpp examples/denoised_rtao/pbrt/PBRTParser.cpp examples/denoised_rtao/pbrt/PlyParser.cpp
        MEDIA denoised_rtao)
    add_dxgs_media_directory(denoised_rtao denoised_rtao
        Samples/Desktop/D3D12Raytracing/src/D3D12RaytracingRealTimeDenoisedAmbientOcclusion/Assets)
    add_tslang_example_test(denoised_rtao)
    add_tslang_example_test(denoised_rtao SUFFIX raw ARGS -raw)
    add_tslang_example_test(denoised_rtao SUFFIX shaded ARGS -shaded)
endif()

# Port of DirectX-Graphics-Samples' D3D12Multithreading: a room of 1025 draws lit by three moving
# spotlights, the first casting shadows, its shadow pass and scene pass recorded by three worker
# threads into command lists of their own (DrawBatch in core/donut_interop.cpp). Its data file
# (SquidRoom.bin: the mesh and 74 textures; core/squid_room.ts says where) is the sample's, from
# DIRECTX_GRAPHICS_SAMPLES_DIR. Command lists recorded on other threads: D3D12 or Vulkan.
donut_compile_shaders(
    TARGET multithreading_shaders
    PROJECT_NAME "Multithreading"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/multithreading.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/multithreading.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/multithreading/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/multithreading/spirv
)
add_tslang_example(multithreading core/directx_math.ts core/squid_room.ts MEDIA multithreading)
add_dxgs_media(multithreading multithreading Samples/Desktop/D3D12Multithreading/src/SquidRoom.bin)
add_tslang_example_test(multithreading)
add_tslang_example_test(multithreading SUFFIX single_threaded ARGS -singleThreaded)

# multithreading with NRI and NRIFramework instead of Donut: the sample's shaders, its SquidRoom
# data (multithreading_media), Donut's blit shaders (donut_shaders); the draws recorded on C++ worker
# threads by nri_interop's draw passes.
add_tslang_nri_example(multithreading_nri SHADERS multithreading_shaders core/directx_math.ts core/squid_room.ts core/nri_donut_blit.ts core/nri_swap_chain.ts)
if (TARGET multithreading_media AND TARGET multithreading_nri)
    add_dependencies(multithreading_nri multithreading_media)
endif()
if (TARGET donut_shaders AND TARGET multithreading_nri)
    add_dependencies(multithreading_nri donut_shaders)
endif()
add_tslang_example_test(multithreading_nri)
add_tslang_example_test(multithreading_nri SUFFIX single_threaded ARGS -singleThreaded)

# Port of DirectX-Graphics-Samples' D3D12Bundles: 30 copies of a city drawn with two pipeline states
# taking turns, from a bundle recorded once (a draw batch here: DrawBatch in core/donut_interop.cpp)
# that every frame executes. Its data file (the city's mesh and BC1 texture) is the sample's, from
# DIRECTX_GRAPHICS_SAMPLES_DIR. D3D12 or Vulkan here, as the other DirectX-Graphics-Samples ports.
donut_compile_shaders(
    TARGET bundles_shaders
    PROJECT_NAME "Bundles"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/bundles.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/bundles.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/bundles/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/bundles/spirv
)
add_tslang_example(bundles core/directx_math.ts core/simple_camera.ts MEDIA bundles)
add_dxgs_media(bundles bundles Samples/Desktop/D3D12Bundles/src/occcity.bin)
add_tslang_example_test(bundles)
# bundles' scene with NRI and NRIFramework instead of Donut (NRI has no bundles: the draws are
# recorded every frame): bundles' shaders and data file.
add_tslang_nri_example(bundles_nri SHADERS bundles_shaders core/directx_math.ts core/simple_camera.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
if (TARGET bundles_media AND TARGET bundles_nri)
    add_dependencies(bundles_nri bundles_media)
endif()
add_tslang_example_test(bundles_nri)

# Port of DirectX-Graphics-Samples' D3D12RaytracingSimpleLighting: a ray traced cube lit by a point
# light circling it, the closest hit shader interpolating the hit triangle's vertex normals (found
# through its 16-bit indices). Ray tracing pipelines: D3D12 or Vulkan. The vertices' 24-byte struct
# keeps its D3D layout in SPIR-V (--vulkanMemoryLayout dx).
donut_compile_shaders(
    TARGET raytracing_simple_lighting_shaders
    PROJECT_NAME "Raytracing Simple Lighting"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_simple_lighting.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_simple_lighting.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_simple_lighting/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_simple_lighting/spirv
    SHADERMAKE_OPTIONS_SPIRV "--vulkanMemoryLayout dx"
)
add_tslang_example(raytracing_simple_lighting core/directx_math.ts)
add_tslang_example_test(raytracing_simple_lighting)

# Port of DirectX-Graphics-Samples' D3D12RaytracingHelloWorld: one triangle ray traced in screen space
# (orthographic rays along z), showing the hit's barycentrics inside a stencil window and the
# dispatch coordinates around it. Ray tracing pipelines: D3D12 or Vulkan.
donut_compile_shaders(
    TARGET raytracing_hello_world_shaders
    PROJECT_NAME "Raytracing Hello World"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_hello_world.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_hello_world.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_hello_world/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_hello_world/spirv
)
add_tslang_example(raytracing_hello_world)
add_tslang_example_test(raytracing_hello_world)

# Port of DirectX-Graphics-Samples' D3D12RaytracingHelloShaderExecutionReordering: Hello World's
# screen-space rays on a full screen quad, every fourth column doing five times the closest hit
# shader's artificial work; rays traced into hit objects, the threads reordered by a heavy/light hint
# (REORDER=0 without, -noreorder), then invoked. D3D12: shader model 6.9 (Agility SDK runtime);
# Vulkan: SPV_NV_shader_invocation_reorder as inline SPIR-V.
donut_compile_shaders(
    TARGET raytracing_hello_ser_shaders
    PROJECT_NAME "Raytracing Hello SER"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_hello_ser.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_hello_ser.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_hello_ser/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_hello_ser/spirv
)
if (NVRHI_WITH_DX12)
    add_tslang_example(raytracing_hello_ser core/text_format.ts core/d3d12_agility_sdk.cpp)
else()
    add_tslang_example(raytracing_hello_ser core/text_format.ts)
endif()
add_tslang_example_test(raytracing_hello_ser)

# raytracing_simple_lighting with NRI and NRIFramework instead of Donut: the same shader library.
add_tslang_nri_example(raytracing_simple_lighting_nri SHADERS raytracing_simple_lighting_shaders core/directx_math.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(raytracing_simple_lighting_nri)

# Port of DirectX-Graphics-Samples' D3D12RaytracingLibrarySubobjects: the Simple Lighting cube (lit
# green), its ray tracing state object made of the DXIL library alone, whose HLSL defines the
# subobjects: the global and local root signatures, the association, the hit group, the shader and
# pipeline configs. DXIL subobjects: D3D12 only, through D3D12 directly
# (Donut_CreateD3D12LibraryRtPipeline).
if (NVRHI_WITH_DX12)
    donut_compile_shaders(
        TARGET raytracing_library_subobjects_shaders
        PROJECT_NAME "Raytracing Library Subobjects"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_library_subobjects.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/raytracing_library_subobjects.hlsl
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/raytracing_library_subobjects/dxil
    )
    add_tslang_example(raytracing_library_subobjects core/directx_math.ts)
    add_tslang_example_test(raytracing_library_subobjects APIS dx12)
endif()

# Port of DirectX-Graphics-Samples' D3D12HelloGenericPrograms: a triangle drawn twice with generic
# programs (graphics pipelines made as state objects from shaders and subobjects) instead of
# pipeline state objects, the second program added to the first one's state object. D3D12 only,
# shader model 6.8: the Agility SDK runtime (core/d3d12_agility_sdk.cpp).
if (NVRHI_WITH_DX12)
    donut_compile_shaders(
        TARGET generic_programs_shaders
        PROJECT_NAME "Generic Programs"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/generic_programs.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/generic_programs.hlsl
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/generic_programs/dxil
    )
    add_tslang_example(generic_programs core/d3d12_agility_sdk.cpp)
    add_tslang_example_test(generic_programs APIS dx12)
endif()

# Port of DirectX-Graphics-Samples' D3D12RaytracingSakuraForestSER: a ray traced forest (13525
# instances: floor cubes, reflective cubes, trees, bushes) under a fractal sky, its primary rays
# traced into hit objects and reordered (MaybeReorderThread) by the hit, a reflection hint, or both.
# D3D12 only (shader model 6.9 hit objects, the Agility SDK runtime); the state object comes from
# the DXIL library's subobjects (the sample builds them in C++), its OBJ models load with the
# sample's loader (examples/sakura_forest_ser/obj_model.ts). Its models and textures come from DIRECTX_GRAPHICS_SAMPLES_DIR,
# a checkout from August 2025 or later (the sample is newer than some). The tests fix the
# random forest's seeds and run each sort mode.
if (NVRHI_WITH_DX12)
    donut_compile_shaders(
        TARGET sakura_forest_ser_shaders
        PROJECT_NAME "Sakura Forest SER"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/sakura_forest_ser.cfg
        SOURCES
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/sakura_forest_ser.hlsl
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/sakura_forest_ser_star.hlsli
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/sakura_forest_ser/dxil
        SHADER_MODEL 6_9
    )
    add_tslang_example(sakura_forest_ser core/directx_math.ts examples/sakura_forest_ser/obj_model.ts core/model_bytes.ts core/d3d12_agility_sdk.cpp
        MEDIA fonts)
    set(sakura_dir "Samples/Desktop/D3D12Raytracing/src/D3D12RaytracingSakuraForestSER")
    if (DIRECTX_GRAPHICS_SAMPLES_DIR AND NOT EXISTS "${DIRECTX_GRAPHICS_SAMPLES_DIR}/${sakura_dir}")
        message(STATUS "sakura_forest_ser: ${DIRECTX_GRAPHICS_SAMPLES_DIR} has no ${sakura_dir} (an older checkout): no media")
    else()
        add_dxgs_media(sakura_forest_ser sakura_forest_ser ${sakura_dir}/trunk.obj ${sakura_dir}/leaves.obj ${sakura_dir}/bush.obj
            ${sakura_dir}/tree-trunk.jpg ${sakura_dir}/bush-texture.jpg)
    endif()
    foreach(mode 0 1 2 3)
        add_tslang_example_test(sakura_forest_ser SUFFIX sort${mode} APIS dx12 ARGS -seed 1 2 -sortMode ${mode})
    endforeach()
endif()

# Port of DirectX-Graphics-Samples' D3D12MemoryManagement: a grid of large images (TileGrid.dds and
# 4096 x 4096 generated checkerboards) streamed into video memory a mip level at a time under the
# process's DXGI budget: reserved textures, each level backed by heaps of its own, mapped and filled
# on a copy queue by a paging thread that makes them resident again (MakeResident) or evicts them
# (Evict) by priority (examples/memory_management/paged_images.ts). D3D12 only. TileGrid.dds comes from
# DIRECTX_GRAPHICS_SAMPLES_DIR (without it, only the generated images). The tests: everything paged
# in under the kernel's budget (a 16 GB card's), paging under a 512 MB override, and trimming to it
# once everything is in.
if (NVRHI_WITH_DX12)
    donut_compile_shaders(
        TARGET memory_management_shaders
        PROJECT_NAME "Memory Management"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/memory_management.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/memory_management.hlsl
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/memory_management/dxil
    )
    add_tslang_example(memory_management examples/memory_management/paged_images.ts
        examples/memory_management/paging_device.ts examples/memory_management/paging_device.cpp core/model_bytes.ts MEDIA fonts)
    add_dxgs_media(memory_management memory_management TechniqueDemos/D3D12MemoryManagement/src/TileGrid.dds)
    add_tslang_example_test(memory_management APIS dx12)
    add_tslang_example_test(memory_management SUFFIX budget APIS dx12 ARGS -budget 512)
    add_tslang_example_test(memory_management SUFFIX trim APIS dx12 ARGS -budget 512 -budgetFrame 10)
endif()

# Port of DirectX-Graphics-Samples' D3D12SM6WaveIntrinsics: a triangle whose pixels show wave
# intrinsics at work (lane indices, first and last lanes, active lanes, broadcasts, reductions,
# prefix sums, quad shuffles; keys 1-9), composed with a UI layer and magnified around the mouse
# while its left button is down. Shader model 6 wave intrinsics: D3D12 or Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET wave_intrinsics_shaders
    PROJECT_NAME "Wave Intrinsics"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/wave_intrinsics.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/wave_intrinsics.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/wave_intrinsics_magnify.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/wave_intrinsics/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/wave_intrinsics/spirv
)
add_tslang_example(wave_intrinsics MEDIA fonts)
add_tslang_example_test(wave_intrinsics)

# wave_intrinsics with NRI and NRIFramework instead of Donut: the same shaders.
add_tslang_nri_example(wave_intrinsics_nri SHADERS wave_intrinsics_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(wave_intrinsics_nri)

# Port of DirectX-Graphics-Samples' D3D12DepthBoundsTest: a triangle at depths 0.1 to 0.9 drawn into
# the depth buffer, then again with depth testing off and the depth bounds test on (an NVRHI patch
# adds it, see DONUT_NVRHI_PATCHES above), animated bounds keeping only part of it. D3D12 and Vulkan
# have the test; D3D11 draws the whole triangle, as the sample without it.
donut_compile_shaders_all_platforms(
    TARGET depth_bounds_test_shaders
    PROJECT_NAME "Depth Bounds Test"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/depth_bounds_test.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/depth_bounds_test.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/depth_bounds_test
)
add_tslang_example(depth_bounds_test)
add_tslang_example_test(depth_bounds_test)
# depth_bounds_test with NRI and NRIFramework instead of Donut: depth_bounds_test's shaders.
add_tslang_nri_example(depth_bounds_test_nri SHADERS depth_bounds_test_shaders core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(depth_bounds_test_nri)

# Port of DirectX-Graphics-Samples' D3D12PredicationQueries: a translucent quad moving across a far
# one, which is drawn only if the previous frame's binary occlusion query found its bounding box
# visible: occlusion queries resolved on the GPU into the values that predicate the draw (D3D12's
# predication, Vulkan's VK_EXT_conditional_rendering). Not D3D11.
donut_compile_shaders(
    TARGET predication_queries_shaders
    PROJECT_NAME "Predication Queries"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/predication_queries.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/predication_queries.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/predication_queries/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/predication_queries/spirv
)
add_tslang_example(predication_queries)
add_tslang_example_test(predication_queries)

# Port of DirectX-Graphics-Samples' D3D12SmallResources: 77 small (32 x 32) textures, either placed
# in one heap at D3D12's 4 KB small resource alignment or created as committed resources (64 KB each);
# Space switches, the window title shows the GPU memory in use. D3D12 and Vulkan.
donut_compile_shaders(
    TARGET small_resources_shaders
    PROJECT_NAME "Small Resources"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/small_resources.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/small_resources.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/small_resources/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/small_resources/spirv
)
add_tslang_example(small_resources core/random.ts)
add_tslang_example_test(small_resources)
# small_resources with NRI and NRIFramework instead of Donut: small_resources' shaders.
add_tslang_nri_example(small_resources_nri SHADERS small_resources_shaders core/random.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(small_resources_nri)
add_tslang_example_test(small_resources_nri SUFFIX committed ARGS -committed)

# Port of DirectX-Graphics-Samples' D3D12ReservedResources: a quad sampling one level of a reserved
# (tiled) 256 x 256 texture; the arrow keys pick the level, whose tiles get mapped to its own heap
# (the packed levels of the mip tail to one shared heap) while the previous level's are unmapped.
# D3D12 (tiled resources) or Vulkan (sparse residency). The tests step from the last level to level
# 0 (a level of whole tiles) and to level 3 (packed into the mip tail on NVIDIA's D3D12).
donut_compile_shaders(
    TARGET reserved_resources_shaders
    PROJECT_NAME "Reserved Resources"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/reserved_resources.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/reserved_resources.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/reserved_resources/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/reserved_resources/spirv
)
add_tslang_example(reserved_resources)
add_tslang_example_test(reserved_resources)
add_tslang_example_test(reserved_resources SUFFIX packed ARGS -mip 3)

# Port of Donut-Samples' rt_bindless: bindless ray tracing of an animated scene (see
# DONUT_SAMPLES_MEDIA_DIR above), with a ray tracing pipeline or, with -rayQuery, inline ray
# queries in a compute shader. Ray tracing needs D3D12 or Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET rt_bindless_shaders
    PROJECT_NAME "Bindless Ray Tracing"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_bindless.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_bindless.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_bindless/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_bindless/spirv
)
add_tslang_example(rt_bindless core/matrix.ts MEDIA sponza-plus.scene.json glTF-Sample-Assets/Models/Sponza glTF-Sample-Assets/Models/BrainStem)
add_tslang_example_test(rt_bindless)

# rt_bindless with NRI and NRIFramework instead of Donut: rt_bindless' shaders (the ray tracing library
# and, -rayQuery, the compute shader: one permutation blob), Donut's skinning and blit shaders
# (shaders/framework), the scene loaded and animated as Donut's engine does it
# (core/nri_donut_animated_scene.ts). D3D12 or Vulkan.
add_tslang_nri_example(rt_bindless_nri SHADERS rt_bindless_shaders core/matrix.ts core/donut_first_person_camera.ts
    core/nri_donut_textures.ts core/nri_donut_blit.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(rt_bindless_nri)
add_tslang_example_test(rt_bindless_nri SUFFIX rayquery ARGS -rayQuery)
if (TARGET donut_shaders AND TARGET rt_bindless_nri)
    add_dependencies(rt_bindless_nri donut_shaders)
endif()

# Port of Donut-Samples' bindless_rendering: Sponza (see DONUT_SAMPLES_MEDIA_DIR above) drawn with
# no vertex or index buffers bound, the vertex shader fetching them, and the pixel shader the
# material textures, from the scene's bindless buffer and texture arrays. Bindless needs D3D12 or
# Vulkan, so no DXBC.
donut_compile_shaders(
    TARGET bindless_rendering_shaders
    PROJECT_NAME "Bindless Rendering"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/bindless_rendering.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/bindless_rendering.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/bindless_rendering/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/bindless_rendering/spirv
)
add_tslang_example(bindless_rendering core/matrix.ts MEDIA glTF-Sample-Assets/Models/Sponza)
add_tslang_example_test(bindless_rendering)
# bindless_rendering with NRI and NRIFramework: the same shaders, Sponza loaded as Donut's engine
# loads it (core/nri_donut_scene.ts), its textures' mip chains blitted with Donut's blit shaders
# (shaders/framework).
add_tslang_nri_example(bindless_rendering_nri SHADERS bindless_rendering_shaders core/matrix.ts core/donut_first_person_camera.ts
    core/nri_donut_textures.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(bindless_rendering_nri)
if (TARGET donut_shaders AND TARGET bindless_rendering_nri)
    add_dependencies(bindless_rendering_nri donut_shaders)
endif()

# Donut's forward shading of Sponza (see DONUT_SAMPLES_MEDIA_DIR above) under an environment map
# (Donut's EnvironmentMapPass), its sun's shadows from a PlanarShadowMap fitted to the whole scene.
# The environment map is rt_particles' lat-long BC7 DDS, or with -ktx2 the KTX 2 file
# tools/dds_to_ktx2.py makes of it here (the same blocks, through Donut's KTX 2 loader). No shaders
# of its own; all APIs.
add_tslang_example(environment_map core/matrix.ts MEDIA glTF-Sample-Assets/Models/Sponza rt_particles)
add_tslang_example_test(environment_map)
find_package(Python3 REQUIRED COMPONENTS Interpreter)
set(source "${CMAKE_CURRENT_SOURCE_DIR}/media/rt_particles/environment-map.dds")
set(output "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/environment_map/environment-map.ktx2")
add_custom_command(OUTPUT "${output}"
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/media/environment_map"
    COMMAND "${Python3_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/dds_to_ktx2.py" "${source}" "${output}"
    DEPENDS "${source}" "${CMAKE_CURRENT_SOURCE_DIR}/tools/dds_to_ktx2.py"
    COMMENT "Converting environment-map.dds to KTX 2"
    VERBATIM)
add_custom_target(environment_map_media DEPENDS "${output}")
add_dependencies(environment_map environment_map_media)
# A viewer for the characters Humanoit (github.com/azakhary/humanoit, MIT), a browser character editor,
# exports as GLB files: skinning, a shadowed studio light rig, skin with separable subsurface scattering,
# eyes, brows, lashes and hair cards, and clip playback. The exports hold Epic Games' character data,
# under Epic's terms, so none is here: pass one with --scene <file.glb>. Without it (and in the test) it
# shows glTF-Sample-Assets' BrainStem. HUMANOIT_CHARACTER, an exported .glb, adds a test of that file.
set(HUMANOIT_CHARACTER "" CACHE FILEPATH "A character .glb exported from Humanoit, for humanoit_viewer's character test")
donut_compile_shaders_all_platforms(
    TARGET humanoit_viewer_shaders
    PROJECT_NAME "Humanoit Viewer"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_anime.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_anime.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_cloth.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_common.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_drawn.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_eyes.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_folds.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_frame.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_guides.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_guides.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_hair.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_looks.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_makeup.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_post.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_skin.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_strands.hlsl
    OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/humanoit_viewer
)
# The fine strands lit by the far-field hair BCSDF of a checkout of NVIDIA's RTXCR (-rtxcrHair), and light scattered under
# the skin by its diffusion profile (-rtxcrSkin): only its headers are used, in place, so a checkout named here doesn't
# bring in what RTXCR_DIR does (NVAPI, NRD). RTXCR_DIR's by default.
set(HUMANOIT_RTXCR_DIR "" CACHE PATH "RTXCR checkout for humanoit_viewer's -rtxcrHair and -rtxcrSkin (RTXCR_DIR if empty)")
set(HUMANOIT_RTXCR "${HUMANOIT_RTXCR_DIR}")
if (NOT HUMANOIT_RTXCR)
    set(HUMANOIT_RTXCR "${RTXCR_DIR}")
endif()
if (HUMANOIT_RTXCR)
    donut_compile_shaders(
        TARGET humanoit_viewer_rtxcr_shaders
        PROJECT_NAME "Humanoit Viewer RTXCR"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_rtxcr.cfg
        SOURCES
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_rtxcr.hlsl
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_rtxcr_skin.hlsl
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_strands.hlsl
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_guides.hlsli
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/humanoit_viewer_frame.hlsli
        INCLUDES ${HUMANOIT_RTXCR}/libraries/rtxcr/material/shaders/include
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/humanoit_viewer/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/humanoit_viewer/spirv
    )
    set_source_files_properties(examples/humanoit_viewer/gltf_file.cpp PROPERTIES COMPILE_DEFINITIONS HUMANOIT_WITH_RTXCR)
endif()
add_tslang_example(humanoit_viewer core/matrix.ts examples/humanoit_viewer/character_rig.ts
    examples/humanoit_viewer/idle_motion.ts examples/humanoit_viewer/idle_routines.ts examples/humanoit_viewer/light_moods.ts
    examples/humanoit_viewer/studio_lights.ts
    examples/humanoit_viewer/makeup.ts examples/humanoit_viewer/eye_colors.ts
    examples/humanoit_viewer/hair_colors.ts
    examples/humanoit_viewer/body_pose.ts examples/humanoit_viewer/skeleton_math.ts examples/humanoit_viewer/studio_seat.ts
    examples/humanoit_viewer/skin_looks.ts examples/humanoit_viewer/skin_relief.ts
    examples/humanoit_viewer/skin_response.ts examples/humanoit_viewer/texel_levels.ts
    examples/humanoit_viewer/character_face.ts examples/humanoit_viewer/character_eyes.ts
    examples/humanoit_viewer/character_dlss5.ts
    examples/humanoit_viewer/drawn_head.ts examples/humanoit_viewer/drawn_surface.ts
    examples/humanoit_viewer/drawn_features.ts examples/humanoit_viewer/drawn_neck.ts examples/humanoit_viewer/drawn_outline.ts
    examples/humanoit_viewer/hair_clusters.ts examples/humanoit_viewer/hair_locks.ts
    examples/humanoit_viewer/hair_strands.ts examples/humanoit_viewer/hair_motion.ts
    examples/humanoit_viewer/skirt_motion.ts
    examples/humanoit_viewer/character_mesh.ts
    examples/humanoit_viewer/eyelids.ts
    examples/humanoit_viewer/skin_measures.ts
    examples/humanoit_viewer/body_measures.ts
    examples/humanoit_viewer/hair_sample.ts
    examples/humanoit_viewer/scalp.ts
    examples/humanoit_viewer/neck_cut.ts
    examples/humanoit_viewer/face_chart.ts
    examples/humanoit_viewer/skirt_cloth.ts
    examples/humanoit_viewer/under_skirt.ts
    examples/humanoit_viewer/gltf_character.ts examples/humanoit_viewer/gltf_textures.ts
    examples/humanoit_viewer/gltf_expressions.ts
    core/json_tree.ts examples/humanoit_viewer/gltf_file.ts examples/humanoit_viewer/gltf_file.cpp
    examples/humanoit_viewer/fbx_file.ts examples/humanoit_viewer/fbx_motion.ts examples/humanoit_viewer/motion_fit.ts
    MEDIA fonts glTF-Sample-Assets/Models/BrainStem)
if (HUMANOIT_RTXCR)
    add_dependencies(humanoit_viewer humanoit_viewer_rtxcr_shaders)
endif()
add_tslang_example_test(humanoit_viewer)
add_tslang_example_test(humanoit_viewer SUFFIX resize ARGS -resizeAt 10)
add_tslang_example_test(humanoit_viewer SUFFIX ui ARGS -ui)
add_tslang_example_test(humanoit_viewer SUFFIX anime ARGS -view anime)
# Expressions, on a generated ball that covers 41% of the frame at rest: a sparse morph target asked for, and one a
# clip animates (tools/generate_morph_ball.py).
set(HUMANOIT_MORPH_BALL ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/morph_ball.gltf)
add_tslang_example_test(humanoit_viewer SUFFIX expression ARGS --scene ${HUMANOIT_MORPH_BALL} -time 0 -expression lift=1
    -litMin 49 -litMax 51)
add_tslang_example_test(humanoit_viewer SUFFIX expression_clip ARGS --scene ${HUMANOIT_MORPH_BALL} -time 1.5
    -litMin 54 -litMax 56)
# A file that isn't there: it says so and ends.
if (NTG_EXAMPLE_TESTS AND NOT ANDROID)
    add_test(NAME humanoit_viewer.no_file.vk COMMAND $<TARGET_FILE:humanoit_viewer> -vk -test --scene no_such_character.gltf
        WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
    set_tests_properties(humanoit_viewer.no_file.vk PROPERTIES LABELS vk TIMEOUT 120
        PASS_REGULAR_EXPRESSION "Cannot load the character no_such_character.gltf")
endif()
# Eyes that follow the cursor: the ball's stretch and flatten it.
add_tslang_example_test(humanoit_viewer SUFFIX eyes_up ARGS --scene ${HUMANOIT_MORPH_BALL} -eyes cursor -cursor 0.5,0
    -litMin 56 -litMax 58)
add_tslang_example_test(humanoit_viewer SUFFIX eyes_down ARGS --scene ${HUMANOIT_MORPH_BALL} -eyes cursor -cursor 0.5,1
    -litMin 41 -litMax 44)
# Humanoit's wet eyes behind lids (tools/generate_lidded_eyes.py): open, and one closed and the other half.
set(HUMANOIT_LIDDED_EYES ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/lidded_eyes.gltf)
add_tslang_example_test(humanoit_viewer SUFFIX wet_eyes ARGS --scene ${HUMANOIT_LIDDED_EYES} -yaw 0 -pitch 0 -eyes still
    -litMin 6.6 -litMax 7.3)
add_tslang_example_test(humanoit_viewer SUFFIX wet_eyes_blink ARGS --scene ${HUMANOIT_LIDDED_EYES} -yaw 0 -pitch 0 -eyes still
    -expression eyeBlinkLeft=0.5,eyeBlinkRight=1 -litMin 3.9 -litMax 4.5)
# The same eyes in other colors: less lit than the plain white ones and full of fibers, brown ones partly as red as the makeup's
# test looks for, gray ones not.
add_tslang_example_test(humanoit_viewer SUFFIX eyes_brown ARGS --scene ${HUMANOIT_LIDDED_EYES} -yaw 0 -pitch 0 -eyes still
    -skinDetail 0 -eyeColor 3 -litMin 3.5 -litMax 4.0 -paintMin 0.05 -paintMax 0.11 -reliefMin 2.1 -reliefMax 2.6)
add_tslang_example_test(humanoit_viewer SUFFIX eyes_gray ARGS --scene ${HUMANOIT_LIDDED_EYES} -yaw 0 -pitch 0 -eyes still
    -skinDetail 0 -eyeColor 12 -litMin 3.5 -litMax 4.0 -paintMin 0 -paintMax 0.035 -reliefMin 2.2 -reliefMax 2.8)
# Irises as newer exports have them, a normal map for their relief, and gray but for that (0.9% without it); and as the ones with
# Epic's irises do.
add_tslang_example_test(humanoit_viewer SUFFIX eye_relief ARGS -yaw 0 -pitch 0 -eyes still -skinDetail 0
    --scene ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/relief_eyes.gltf
    -litMin 5.8 -litMax 6.3 -reliefMin 1.7 -reliefMax 1.99)
add_tslang_example_test(humanoit_viewer SUFFIX creator_eyes ARGS -yaw 0 -pitch 0 -eyes still -skinDetail 0
    --scene ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/creator_eyes.gltf
    -litMin 5.7 -litMax 6.2 -reliefMin 1.99 -reliefMax 2.25)
# The drawn head, on a generated body (tools/generate_drawn_body.py) held turned by a clip: it covers less of the frame
# than the body's own.
set(HUMANOIT_DRAWN_BODY ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/drawn_body.gltf)
add_tslang_example_test(humanoit_viewer SUFFIX drawn_head ARGS --scene ${HUMANOIT_DRAWN_BODY} -view anime -face -time 0.5
    -expression jawOpen=1 -litMin 24 -litMax 26)
add_tslang_example_test(humanoit_viewer SUFFIX own_head ARGS --scene ${HUMANOIT_DRAWN_BODY} -view anime -face -time 0.5
    -ownHead -litMin 31 -litMax 34)
# Its hair as solid locks, which are wider than the cards they're made from, and as the cards.
set(HUMANOIT_DRAWN_HAIR ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/drawn_hair.gltf)
add_tslang_example_test(humanoit_viewer SUFFIX solid_hair ARGS --scene ${HUMANOIT_DRAWN_HAIR} -view anime -face -time 0.5
    -litMin 39.3 -litMax 40.3)
add_tslang_example_test(humanoit_viewer SUFFIX hair_cards ARGS --scene ${HUMANOIT_DRAWN_HAIR} -view anime -face -time 0.5
    -hairCards -litMin 36.4 -litMax 37.3)
# In the realistic look, its hair as fine strands, which let less light through than its cards.
add_tslang_example_test(humanoit_viewer SUFFIX fine_hair ARGS --scene ${HUMANOIT_DRAWN_HAIR} -face -time 0.5
    -litMin 45.4 -litMax 47.5)
add_tslang_example_test(humanoit_viewer SUFFIX lit_cards ARGS --scene ${HUMANOIT_DRAWN_HAIR} -face -time 0.5
    -hairCards -litMin 52.5 -litMax 54.5)
# Red hair, by how much of the frame is red, as strands, locks and cards, and with black roots, which leave less of it.
foreach (look IN ITEMS "fine_red 25.9 27.9" "fine_roots 22.8 24.8 -rootColor 101010 -rootLength 60 -rootBlend 20"
    "solid_red 24.8 25.6 -view anime" "solid_roots 23.8 24.7 -view anime -rootColor 101010 -rootLength 60 -rootBlend 20"
    "cards_red 31.5 34 -hairCards")
    string(REPLACE " " ";" look "${look}")
    list(POP_FRONT look name least most)
    add_tslang_example_test(humanoit_viewer SUFFIX ${name} ARGS --scene ${HUMANOIT_DRAWN_HAIR} -face -time 0.5
        -hairColor c01010 ${look} -litMin 30 -litMax 60 -paintMin ${least} -paintMax ${most})
endforeach()
# Red locks among the export's hair or colored hair, by how much of the frame is red: all of them, and half.
# The solid locks of this regular hair hang on the last digits of its strands, and which are colored on them: 6.9 or 7.6.
foreach (look IN ITEMS "accent_all 30.1 32.1 -accentShare 1" "accent_half 13.7 15.7 -accentShare 0.5"
    "accent_solid 7.3 9.1 -accentShare 0.5 -hairColor 7 -view anime")
    string(REPLACE " " ";" look "${look}")
    list(POP_FRONT look name least most)
    add_tslang_example_test(humanoit_viewer SUFFIX ${name} ARGS --scene ${HUMANOIT_DRAWN_HAIR} -face -time 0.5
        -accentColor c01010 ${look} -litMin 30 -litMax 60 -paintMin ${least} -paintMax ${most})
endforeach()
# What the editor's "Game hair" and "Game brows and lashes" choices export: its own strands, and a closed shell with solid
# brows and lashes. By how much is red: the hair, the brows, or the lashes.
foreach (look IN ITEMS "own_strands strand 7.3 9.3" "own_strands_solid strand 21.9 23.9 -view anime"
    "hair_shell shell 19.3 20.4" "hair_shell_anime shell 8.1 9.1 -view anime"
    "solid_brows shell 0.55 0.8 -hairColor 7 -browColor c01010"
    "solid_lashes shell 0.24 0.37 -hairColor 7 -lashColor c01010")
    string(REPLACE " " ";" look "${look}")
    list(POP_FRONT look name kind least most)
    add_tslang_example_test(humanoit_viewer SUFFIX ${name} ARGS -face -time 0.5 -litMin 25 -litMax 45
        --scene ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/${kind}_hair.gltf ${look} -paintMin ${least} -paintMax ${most})
endforeach()
# Hair in a breeze, which blows it into view from the side.
add_tslang_example_test(humanoit_viewer SUFFIX fine_hair_sways ARGS --scene ${HUMANOIT_DRAWN_HAIR} -face -yaw 60 -pitch 0
    -warmUp 1 -breeze 1 -swingMin 60 -swingMax 230 -litMin 32.3 -litMax 35.8)
add_tslang_example_test(humanoit_viewer SUFFIX own_strands_sway ARGS
    --scene ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/strand_hair.gltf -face -yaw 60 -pitch 0
    -warmUp 1 -breeze 1 -swingMin 60 -swingMax 230 -litMin 32 -litMax 35)
add_tslang_example_test(humanoit_viewer SUFFIX solid_hair_sways ARGS --scene ${HUMANOIT_DRAWN_HAIR} -view anime -face -yaw 60
    -pitch 0 -warmUp 1 -breeze 1 -swingMin 60 -swingMax 230 -litMin 37.4 -litMax 40.6)
# A head that shakes quickly takes its hair along, which only trails it by some centimetres.
foreach (look IN ITEMS "fine_hair_follows full" "solid_hair_follows anime")
    string(REPLACE " " ";" look "${look}")
    list(POP_FRONT look name view)
    add_tslang_example_test(humanoit_viewer SUFFIX ${name} ARGS -face -view ${view} -clip Shaken -warmUp 1 -breeze 0
        --scene ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/shaken_hair.gltf
        -swingMin 15 -swingMax 90 -litMin 20 -litMax 60)
endforeach()
# From a head that's upside down it hangs down.
foreach (look IN ITEMS "fine_hair_hangs full" "solid_hair_hangs anime")
    string(REPLACE " " ";" look "${look}")
    list(POP_FRONT look name view)
    add_tslang_example_test(humanoit_viewer SUFFIX ${name} ARGS -face -view ${view} -clip "Upside down" -warmUp 1 -breeze 0
        --scene ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/shaken_hair.gltf
        -swingMin 500 -swingMax 1000 -litMin 4 -litMax 25)
endforeach()
if (HUMANOIT_RTXCR)
    # Lit from behind, where RTXCR's formula lets more light through the hair (30% without it).
    add_tslang_example_test(humanoit_viewer SUFFIX rtxcr_hair ARGS --scene ${HUMANOIT_DRAWN_HAIR} -face -time 0.5
        -lightAngle 180 -rtxcrHair -litMin 42.5 -litMax 45)
endif()
# The idle motion, on a figure of boxes (tools/generate_idle_body.py): its bright arms hang, seen from the side, and stay
# out to the sides, a third as large from there, without it.
set(HUMANOIT_IDLE_BODY ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/idle_body.gltf)
add_tslang_example_test(humanoit_viewer SUFFIX idle ARGS --scene ${HUMANOIT_IDLE_BODY} -yaw 90 -pitch 0 -time 3
    -litMin 1.0 -litMax 1.4)
add_tslang_example_test(humanoit_viewer SUFFIX still ARGS --scene ${HUMANOIT_IDLE_BODY} -yaw 90 -pitch 0 -still
    -litMin 0.4 -litMax 0.6)
# Humanoit's poses, on a figure whose bones have the axes of its exports': bright arms and legs, 2.3% (from the side) and 5.7%
# (from the front) of the frame as the file has them.
set(HUMANOIT_POSE_BODY ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/pose_body.gltf)
# An idle routine takes the hips to a side, for the legs to be seen apart (2.93% without it).
add_tslang_example_test(humanoit_viewer SUFFIX routine_stands ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 90 -pitch 0
    -routine standard -time 2.5 -litMin 3.05 -litMax 3.2)
# Humanoit's light rigs: the backdrop has the rig's colors, and the light ones are bright all over but for the figure's dark
# parts. Without any light nothing is bright.
foreach (HUMANOIT_MOOD daylight sienna softbox)
    add_tslang_example_test(humanoit_viewer SUFFIX mood_${HUMANOIT_MOOD} ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0
        -time 0.5 -mood ${HUMANOIT_MOOD} -litMin 96 -litMax 97.5)
endforeach()
add_tslang_example_test(humanoit_viewer SUFFIX mood_carbon ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0 -time 0.5
    -mood carbon -litMin 5.3 -litMax 6)
add_tslang_example_test(humanoit_viewer SUFFIX lamps_off ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0 -time 0.5
    -lamps 0,0,0,0 -litMin 0 -litMax 1)
# What's other than the rig's: a backdrop of one color (also checked in the corner), all lights red (by how much of the frame is),
# only a rim light, moved to the front, and lenses, which leave the character as large as it was.
add_tslang_example_test(humanoit_viewer SUFFIX backdrop ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0 -time 0.5
    -backdrop 40c080 -litMin 5.7 -litMax 6.3)
add_tslang_example_test(humanoit_viewer SUFFIX red_lights ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0 -time 0.5
    -keyColor ff0000 -fillColor ff0000 -ambientColor ff0000 -lamps 1,1,0,1 -litMin 5.3 -litMax 6 -paintMin 5 -paintMax 5.7)
add_tslang_example_test(humanoit_viewer SUFFIX rim_alone ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0 -time 0.5
    -lamps 0,0,0,0 -rim 180,10,2 -rimColor ff0000 -litMin 5.3 -litMax 6 -paintMin 5 -paintMax 5.6)
add_tslang_example_test(humanoit_viewer SUFFIX portrait_lights ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0 -time 0.5
    -portraitLights -litMin 5.3 -litMax 6)
foreach (HUMANOIT_LENS 35 200)
    add_tslang_example_test(humanoit_viewer SUFFIX lens_${HUMANOIT_LENS} ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0
        -time 0.5 -lens ${HUMANOIT_LENS} -litMin 5.2 -litMax 6.2)
endforeach()
add_tslang_example_test(humanoit_viewer SUFFIX pose_squat ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 90 -pitch 0 -pose squat
    -litMin 3.4 -litMax 3.95)
add_tslang_example_test(humanoit_viewer SUFFIX pose_stride ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 90 -pitch 0 -pose stride
    -litMin 4.5 -litMax 5.1)
add_tslang_example_test(humanoit_viewer SUFFIX pose_reach ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0 -pose reach
    -litMin 3.6 -litMax 4.2)
# Sitting, on a sofa, which is most of what's bright: from the front, and from the side, where an arm of it hides the hips.
add_tslang_example_test(humanoit_viewer SUFFIX pose_sitting ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0 -pose sitting
    -litMin 21.5 -litMax 23.2)
add_tslang_example_test(humanoit_viewer SUFFIX pose_sitting_side ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 90 -pitch 0 -pose sitting
    -litMin 7.7 -litMax 8.4)
# Movements from FBX files (tools/generate_motion_fbx.py), of a file and out of an archive, seen from the side: the arms go up,
# and the shins back, 3 m away from where the figure stood, for the camera to follow (1.7% as it stands).
set(HUMANOIT_MOTIONS ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data)
add_tslang_example_test(humanoit_viewer SUFFIX motion_raise ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 90 -pitch 0
    -motions ${HUMANOIT_MOTIONS}/raise.fbx -time 1.999 -litMin 2.12 -litMax 2.25)
add_tslang_example_test(humanoit_viewer SUFFIX motion_kneel ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 90 -pitch 0
    -motions ${HUMANOIT_MOTIONS}/motions.zip -clip kneel -time 1.999 -litMin 1.95 -litMax 2.08)
# Paths with letters that aren't in the system's own code page (core/utf8.manifest).
set(HUMANOIT_UTF8_DATA "${CMAKE_BINARY_DIR}/test_data/é ж 日")
configure_file(${HUMANOIT_POSE_BODY} "${HUMANOIT_UTF8_DATA}/körper.gltf" COPYONLY)
configure_file(${HUMANOIT_MOTIONS}/raise.fbx "${HUMANOIT_UTF8_DATA}/raise.fbx" COPYONLY)
add_tslang_example_test(humanoit_viewer SUFFIX utf8_paths ARGS --scene "${HUMANOIT_UTF8_DATA}/körper.gltf" -yaw 90 -pitch 0
    -motions "${HUMANOIT_UTF8_DATA}" -time 1.999 -litMin 2.12 -litMax 2.25)
add_tslang_example_test(humanoit_viewer SUFFIX motion_plays ARGS --scene ${HUMANOIT_POSE_BODY} -yaw 0 -pitch 0
    -motions ${HUMANOIT_MOTIONS}/raise.fbx -litMin 3.5 -litMax 4.6)
# A skirt that moves (tools/generate_idle_body.py): it hangs as the file has it on a figure that stands, swings behind one that
# is moved, up to the 85 mm it may, and goes with the bones alone if that's asked for.
set(HUMANOIT_SKIRT_BODY ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/skirt_body.gltf)
add_tslang_example_test(humanoit_viewer SUFFIX skirt_hangs ARGS --scene ${HUMANOIT_SKIRT_BODY} -yaw 0 -pitch 0 -still
    -breeze 0 -litMin 4.2 -litMax 4.7 -swingMin 0 -swingMax 4)
add_tslang_example_test(humanoit_viewer SUFFIX skirt_swings ARGS --scene ${HUMANOIT_SKIRT_BODY} -yaw 0 -pitch 0
    -motions ${HUMANOIT_MOTIONS}/raise.fbx -litMin 2.8 -litMax 3.4 -swingMin 40 -swingMax 86)
add_tslang_example_test(humanoit_viewer SUFFIX skirt_skinned ARGS --scene ${HUMANOIT_SKIRT_BODY} -yaw 0 -pitch 0
    -motions ${HUMANOIT_MOTIONS}/raise.fbx -skinnedSkirt -litMin 3.3 -litMax 3.65 -swingMin 0 -swingMax 0)
# What's under a skirt: the viewer adds shorts if that's only skin or see-through, and not over the file's own swimsuit, shorts, leggings or
# pyjamas.
foreach (HUMANOIT_UNDER skin:1 swimsuit:0 shorts:0 leggings:0 pyjamas:0 sheer:1)
    string(REPLACE ":" ";" HUMANOIT_UNDER ${HUMANOIT_UNDER})
    list(GET HUMANOIT_UNDER 0 HUMANOIT_WORN)
    list(GET HUMANOIT_UNDER 1 HUMANOIT_ADDED)
    add_tslang_example_test(humanoit_viewer SUFFIX under_skirt_${HUMANOIT_WORN} ARGS
        --scene ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/${HUMANOIT_WORN}_skirt.gltf
        -yaw 0 -pitch 0 -still -litMin 1 -litMax 99 -shorts ${HUMANOIT_ADDED})
endforeach()
# The garments' materials, on panels of them (tools/generate_cloth_panels.py): the light cloth darkens in its folds and under
# another layer, and the metal reflects a soft box.
set(HUMANOIT_CLOTH_PANELS ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/cloth_panels.gltf)
add_tslang_example_test(humanoit_viewer SUFFIX cloth ARGS --scene ${HUMANOIT_CLOTH_PANELS} -yaw 0 -pitch 0
    -litMin 14.5 -litMax 16.5)
add_tslang_example_test(humanoit_viewer SUFFIX plain_cloth ARGS --scene ${HUMANOIT_CLOTH_PANELS} -yaw 0 -pitch 0 -plainCloth
    -litMin 25.3 -litMax 27.3)
# Makeup, on a dark generated face (tools/generate_lidded_eyes.py): how much of the frame is red with it, and without.
set(HUMANOIT_MAKEUP_FACE ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/makeup_face.gltf)
add_tslang_example_test(humanoit_viewer SUFFIX makeup ARGS --scene ${HUMANOIT_MAKEUP_FACE} -yaw 0 -pitch 0 -eyes still
    -makeup evening -paintMin 5.9 -paintMax 6.9)
add_tslang_example_test(humanoit_viewer SUFFIX makeup_moves ARGS --scene ${HUMANOIT_MAKEUP_FACE} -yaw 0 -pitch 0 -eyes still
    -makeup mod -expression jawOpen=1,eyeBlinkLeft=1,eyeBlinkRight=1 -paintMin 6.7 -paintMax 7.7)
add_tslang_example_test(humanoit_viewer SUFFIX makeup_anime ARGS --scene ${HUMANOIT_MAKEUP_FACE} -yaw 0 -pitch 0 -eyes still
    -view anime -makeup evening -paintMin 1.0 -paintMax 1.6)
add_tslang_example_test(humanoit_viewer SUFFIX makeup_off ARGS --scene ${HUMANOIT_MAKEUP_FACE} -yaw 0 -pitch 0 -eyes still
    -paintMin 0 -paintMax 0.05)
# The skin's pores and the lips' folds, on the same face: how much of the frame is uneven from pixel to pixel.
add_tslang_example_test(humanoit_viewer SUFFIX skin_detail ARGS --scene ${HUMANOIT_MAKEUP_FACE} -yaw 0 -pitch 0 -eyes still
    -reliefMin 7 -reliefMax 14)
add_tslang_example_test(humanoit_viewer SUFFIX plain_skin ARGS --scene ${HUMANOIT_MAKEUP_FACE} -yaw 0 -pitch 0 -eyes still
    -skinDetail 0 -reliefMin 0.5 -reliefMax 3)
# Another look of the skin on the same face: a light tone, by how much of the frame is lit, with freckles, by how uneven it is.
add_tslang_example_test(humanoit_viewer SUFFIX skin_tone ARGS --scene ${HUMANOIT_MAKEUP_FACE} -yaw 0 -pitch 0 -eyes still
    -skinDetail 0 -skinTone 3 -litMin 56.5 -litMax 58.5 -reliefMin 0.5 -reliefMax 3)
add_tslang_example_test(humanoit_viewer SUFFIX skin_freckles ARGS --scene ${HUMANOIT_MAKEUP_FACE} -yaw 0 -pitch 0 -eyes still
    -skinDetail 0 -skinTone 3 -skin freckled -litMin 56.5 -litMax 58.5 -reliefMin 6 -reliefMax 7.5)
# The light through thin skin: a plate 2 mm thick gets as red as the makeup's test looks for, one 40 mm thick doesn't.
set(HUMANOIT_THIN_SKIN ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/thin_skin.gltf)
add_tslang_example_test(humanoit_viewer SUFFIX skin_glow ARGS --scene ${HUMANOIT_THIN_SKIN} -yaw 0 -pitch 0 -skinDetail 0
    -lightAngle -30 -litMax 99 -skinGlow 2 -paintMin 35 -paintMax 42)
add_tslang_example_test(humanoit_viewer SUFFIX no_skin_glow ARGS --scene ${HUMANOIT_THIN_SKIN} -yaw 0 -pitch 0 -skinDetail 0
    -lightAngle -30 -litMax 99 -skinGlow 0 -paintMin 0 -paintMax 1)
# The folds of the skin where an expression pulls, on a face whose expressions move nothing themselves, and without them.
set(HUMANOIT_FOLD_FACE ${CMAKE_CURRENT_SOURCE_DIR}/examples/humanoit_viewer/test_data/fold_face.gltf)
set(HUMANOIT_FOLDS browInnerUp=1,mouthSmileLeft=1,mouthSmileRight=1,eyeSquintLeft=1,eyeSquintRight=1)
add_tslang_example_test(humanoit_viewer SUFFIX skin_folds ARGS --scene ${HUMANOIT_FOLD_FACE} -yaw 0 -pitch 0 -eyes still
    -expression ${HUMANOIT_FOLDS} -skinDetail 0 -foldDetail 2 -reliefMin 2.1 -reliefMax 2.5)
# An idle routine's smile, which folds the skin (1.44% without it).
add_tslang_example_test(humanoit_viewer SUFFIX routine_smiles ARGS --scene ${HUMANOIT_FOLD_FACE} -yaw 0 -pitch 0 -eyes still
    -routine expressive -time 3.4 -skinDetail 0 -foldDetail 2 -reliefMin 1.57 -reliefMax 1.72)
if (HUMANOIT_RTXCR)
    # RTXCR's profile, far enough for the skin's pores to go in the light under it (21.7% with the viewer's own scattering).
    add_tslang_example_test(humanoit_viewer SUFFIX rtxcr_skin ARGS --scene ${HUMANOIT_FOLD_FACE} -yaw 0 -pitch 0 -eyes still
        -time 0.5 -skinDetail 2 -scattering 3 -rtxcrSkin -reliefMin 4 -reliefMax 7)
endif()
add_tslang_example_test(humanoit_viewer SUFFIX no_skin_folds ARGS --scene ${HUMANOIT_FOLD_FACE} -yaw 0 -pitch 0 -eyes still
    -expression ${HUMANOIT_FOLDS} -skinDetail 0 -foldDetail 0 -reliefMin 1.2 -reliefMax 1.6)
# DLSS 5 over the realistic and the anime look, of a character that moves, and at another size, in builds with DLSS-NR (it fails where
# the GPU or driver can't run it).
if (DLSS_NR_INCLUDE_DIRS)
    add_tslang_example_test(humanoit_viewer SUFFIX dlss5 ARGS -dlss5 --scene ${HUMANOIT_DRAWN_HAIR} -litMin 1)
    add_tslang_example_test(humanoit_viewer SUFFIX dlss5_anime ARGS -dlss5 --scene ${HUMANOIT_DRAWN_HAIR} -view anime -litMin 1)
    add_tslang_example_test(humanoit_viewer SUFFIX dlss5_seated ARGS -dlss5 --scene ${HUMANOIT_POSE_BODY} -pose sitting -litMin 1)
    add_tslang_example_test(humanoit_viewer SUFFIX dlss5_resize ARGS -dlss5 -resizeAt 10)
endif()
if (HUMANOIT_CHARACTER)
    add_tslang_example_test(humanoit_viewer SUFFIX character ARGS --scene ${HUMANOIT_CHARACTER})
    add_tslang_example_test(humanoit_viewer SUFFIX character_pose ARGS --scene ${HUMANOIT_CHARACTER} -pose contrapposto)
    # (Fails for exports without expressions.)
    add_tslang_example_test(humanoit_viewer SUFFIX character_smile ARGS --scene ${HUMANOIT_CHARACTER} -face -expression Smile)
    add_tslang_example_test(humanoit_viewer SUFFIX character_anime ARGS --scene ${HUMANOIT_CHARACTER} -view anime)
    add_tslang_example_test(humanoit_viewer SUFFIX character_anime_smile ARGS --scene ${HUMANOIT_CHARACTER} -view anime -face
        -expression Smile)
endif()

# environment_map with NRI and NRIFramework: Donut's passes' shaders (shaders/framework), Sponza
# loaded as Donut's engine loads it (core/nri_donut_scene.ts); the DDS environment map only.
add_tslang_nri_example(environment_map_nri core/matrix.ts core/donut_first_person_camera.ts core/nri_donut_textures.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(environment_map_nri)
if (TARGET donut_shaders AND TARGET environment_map_nri)
    add_dependencies(environment_map_nri donut_shaders)
endif()

# Port of Donut-Samples' rt_reflections: ray traced shadows and reflections on Sponza (see
# DONUT_SAMPLES_MEDIA_DIR above). D3D12 only, as in the sample: its hit groups use local
# binding layouts (local root signatures), so no SPIR-V.
donut_compile_shaders(
    TARGET rt_reflections_shaders
    PROJECT_NAME "Ray Traced Reflections"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_reflections.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_reflections.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_reflections/dxil
)
add_tslang_example(rt_reflections core/matrix.ts MEDIA glTF-Sample-Assets/Models/Sponza)
add_tslang_example_test(rt_reflections)

# rt_reflections with NRI and NRIFramework instead of Donut. NRI's shader tables hold shader identifiers
# alone (no local root signatures), so its shader library is its own: shaders/rt_reflections_nri.hlsl, whose
# reflection closest-hit shader finds the hit geometry's resources in the scene's buffers and texture array;
# D3D12 or Vulkan. Donut's G-buffer fill and blit shaders (shaders/framework), the scene loaded as Donut
# loads it (core/nri_donut_scene.ts).
donut_compile_shaders(
    TARGET rt_reflections_nri_shaders
    PROJECT_NAME "Ray Traced Reflections - NRI"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_reflections_nri.cfg
    SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_reflections_nri.hlsl
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_reflections_nri/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_reflections_nri/spirv
)
add_tslang_nri_example(rt_reflections_nri SHADERS rt_reflections_nri_shaders core/matrix.ts core/donut_first_person_camera.ts
    core/nri_donut_textures.ts core/nri_donut_blit.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(rt_reflections_nri)
if (TARGET donut_shaders AND TARGET rt_reflections_nri)
    add_dependencies(rt_reflections_nri donut_shaders)
endif()

# Port of Donut-Samples' rt_particles: ray query rendering of billboard and intersection
# particles with multi-layer alpha blending (see DONUT_SAMPLES_MEDIA_DIR above), with an ImGui
# settings window. D3D12 or Vulkan.
donut_compile_shaders(
    TARGET rt_particles_shaders
    PROJECT_NAME "Ray Traced Particles"
    CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_particles.cfg
    SOURCES
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_particles.hlsl
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_particles_geometry.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_particles_mlab.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_particles_utils.hlsli
        ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rt_particles_cb.h
    DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_particles/dxil
    SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rt_particles/spirv
)
add_tslang_example(rt_particles core/random.ts core/matrix.ts MEDIA rt_particles nvidia-logo.png)
add_tslang_example_test(rt_particles)

# rt_particles with NRI and NRIFramework instead of Donut: rt_particles' shaders (D3D12 and Vulkan:
# ray queries), its scene as Donut's engine loads it (core/nri_donut_scene.ts) with the particle
# mesh added, its textures (media/rt_particles, nvidia-logo.png: copied at configure), Donut's blit
# shaders (donut_shaders).
add_tslang_nri_example(rt_particles_nri SHADERS rt_particles_shaders core/matrix.ts core/random.ts
    core/donut_third_person_camera.ts core/nri_donut_textures.ts core/nri_donut_blit.ts core/nri_frame_ring.ts core/nri_swap_chain.ts)
add_tslang_example_test(rt_particles_nri)
if (TARGET donut_shaders AND TARGET rt_particles_nri)
    add_dependencies(rt_particles_nri donut_shaders)
endif()

# Port of Donut-Samples' work_graphs: deferred shading of a procedural scene with one D3D12 work
# graph (light culling and per-material shading nodes), or with two compute dispatches. D3D12 only,
# shader model 6.8, and the Agility SDK runtime (core/d3d12_agility_sdk.cpp exports its version).
if (NVRHI_WITH_DX12)
    donut_compile_shaders(
        TARGET work_graphs_shaders
        PROJECT_NAME "Work Graphs"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/work_graphs.cfg
        SOURCES
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/work_graphs_animation.hlsl
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/work_graphs_gbuffer_fill.hlsl
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/work_graphs_light_culling.hlsl
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/work_graphs_deferred_shading.hlsl
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/work_graphs_broadcasting.hlsl
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/work_graphs_scene_data.hlsli
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/work_graphs_materials.hlsli
            ${CMAKE_CURRENT_SOURCE_DIR}/shaders/work_graphs_lighting.hlsli
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/work_graphs/dxil
        SHADER_MODEL 6_8
    )
    add_tslang_example(work_graphs core/random.ts core/matrix.ts core/d3d12_agility_sdk.cpp)
    add_tslang_example_test(work_graphs APIS dx12)
endif()

# Port of Donut-Samples' feature_demo: Donut's full renderer (deferred or forward shading, cascaded
# shadows, SSAO, procedural sky, TAA or MSAA, bloom, tone mapping, light probes, material picking)
# over a loaded scene, with an ImGui settings window and material editor; DLSS with
# DONUT_WITH_DLSS=ON. No shaders of its own; needs the scenes and fonts of DONUT_SAMPLES_MEDIA_DIR above.
# RTXPT's SampleGame (core/rtxpt_game.ts) runs in scenes with its GameSettings node (RTXPT's Bistro).
add_tslang_example(feature_demo core/matrix.ts core/text_format.ts core/rtxpt_game.ts MEDIA fonts sponza-plus.scene.json glTF-Sample-Assets rt_particles)
add_tslang_example_test(feature_demo)
copy_dlss_library(feature_demo)

# NVIDIA's Real-Time Denoisers (NRD), the RTXCR checkout's: rtxcr_pathtracer's ReBLUR and ReLAX
# denoising. Built as RTXCR builds it (its external/CMakeLists.txt): the library without its shaders
# embedded, the shaders compiled to bin/shaders/nrd/<dxil|spirv> with the register shifts NRD's
# Vulkan bindings are made for. The encodings (NRD_NORMAL_ENCODING, NRD_ROUGHNESS_ENCODING) are
# written to the checkout's NRDConfig.hlsli, which NRD's shaders and rtxcr_pathtracer's denoiser
# shaders both include, so the three agree. NRD is under the same license as RTXCR: nothing of it
# is copied here.
if (RTXCR_DIR)
    set(RTXCR_NRD_DIR "${RTXCR_DIR}/external/RayTracingDenoiser")
    set(NRD_NORMAL_ENCODING "2" CACHE STRING "Normal encoding variant (0-4, matches nrd::NormalEncoding)")
    set(NRD_ROUGHNESS_ENCODING "1" CACHE STRING "Roughness encoding variant (0-2, matches nrd::RoughnessEncoding)")
    set(NRD_EMBEDS_SPIRV_SHADERS OFF CACHE BOOL "NRD embeds SPIRV shaders" FORCE)
    set(NRD_EMBEDS_DXIL_SHADERS OFF CACHE BOOL "NRD embeds DXIL shaders" FORCE)
    set(NRD_EMBEDS_DXBC_SHADERS OFF CACHE BOOL "NRD embeds DXBC shaders" FORCE)
    # A static library: under tslang's JIT donut_interop_shared.dll is loaded without its folder in the DLL
    # search path, so an NRD.dll beside it would not be found.
    set(NRD_STATIC_LIBRARY ON CACHE BOOL "Build static library" FORCE)
    add_subdirectory("${RTXCR_NRD_DIR}" "${CMAKE_BINARY_DIR}/nrd")

    file(GLOB_RECURSE NRD_SHADER_SOURCES CONFIGURE_DEPENDS "${RTXCR_NRD_DIR}/Shaders/*.hlsl" "${RTXCR_NRD_DIR}/Shaders/*.hlsli")
    get_target_property(NRD_MATHLIB_SOURCE_DIR MathLib SOURCE_DIR)
    set(NRD_SHADERMAKE_GENERAL "--flatten --stripReflection --WX --allResourcesBound -D NRD_INTERNAL")
    donut_compile_shaders(
        TARGET nrd_shaders
        PROJECT_NAME "NRD"
        CONFIG ${RTXCR_NRD_DIR}/Shaders/Shaders.cfg
        SOURCES ${NRD_SHADER_SOURCES}
        INCLUDES ${NRD_MATHLIB_SOURCE_DIR} ${RTXCR_NRD_DIR}/Shaders
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nrd/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nrd/spirv
        SHADERMAKE_OPTIONS_DXIL ${NRD_SHADERMAKE_GENERAL}
        SHADERMAKE_OPTIONS_SPIRV "${NRD_SHADERMAKE_GENERAL} --sRegShift 0 --bRegShift 2 --uRegShift 3 --tRegShift 20"
    )
    if (TARGET donut_interop_shared)
        target_link_libraries(donut_interop_shared PRIVATE NRD)
        add_dependencies(donut_interop_shared nrd_shaders)
    endif()
endif()

# Port of NVIDIA's RTX Character Rendering pathtracer sample (github.com/NVIDIA-RTX/RTXCR): a path
# tracer for hair and skin (the Claire scene). The sample is under the NVIDIA RTX SDKs License,
# which doesn't allow copying it into an open source repository, so nothing of it is copied: with
# RTXCR_DIR set to a checkout (with its submodules and assets pulled, see its README), the sample's
# shaders compile in place (shaders/rtxcr_pathtracer.cfg names them) and the example loads its
# scene from RTXCR_DIR/assets.
if (RTXCR_DIR)
    donut_compile_shaders(
        TARGET rtxcr_pathtracer_shaders
        PROJECT_NAME "RTXCR Pathtracer"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxcr_pathtracer.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxcr_pathtracer.cfg
        INCLUDES
            ${RTXCR_DIR}/samples/pathtracer
            ${RTXCR_DIR}/libraries/rtxcr/material/shaders/include
            ${RTXCR_DIR}/libraries/rtxcr/geometry/shaders/include
            ${RTXCR_NRD_DIR}/Shaders
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxcr_pathtracer/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxcr_pathtracer/spirv
        SHADERMAKE_OPTIONS "--sourceDir ${RTXCR_DIR}/samples/pathtracer/shaders"
    )
    donut_compile_shaders(
        TARGET rtxcr_pathtracer_vs_shaders
        PROJECT_NAME "RTXCR Pathtracer Full-screen"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxcr_pathtracer_vs.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxcr_pathtracer_vs.hlsl
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxcr_pathtracer/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxcr_pathtracer/spirv
    )
    # The sample's morph target pass, for the animated hair of the two examples.
    foreach (example rtxcr_pathtracer rtxcr_raster)
        donut_compile_shaders(
            TARGET ${example}_morph_shaders
            PROJECT_NAME "RTXCR Morph Targets"
            CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxcr_morph.cfg
            SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxcr_morph.hlsl
            INCLUDES
                ${RTXCR_DIR}/samples/pathtracer
                ${RTXCR_DIR}/libraries/rtxcr/material/shaders/include
                ${RTXCR_DIR}/libraries/rtxcr/geometry/shaders/include
            DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/${example}/dxil
            SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/${example}/spirv
        )
    endforeach()
    add_tslang_example(rtxcr_pathtracer core/matrix.ts core/rtxcr_morph.ts core/rtxcr_scene.ts core/rtxcr.cpp MEDIA fonts)
    add_dependencies(rtxcr_pathtracer rtxcr_pathtracer_vs_shaders rtxcr_pathtracer_morph_shaders nrd_shaders)
    target_link_libraries(rtxcr_pathtracer PRIVATE NRD)
    add_tslang_example_test(rtxcr_pathtracer ARGS -width 960 -height 540 --scene ${RTXCR_DIR}/assets/claire.scene.json)
    add_tslang_example_test(rtxcr_pathtracer SUFFIX animation
        ARGS -width 960 -height 540 -enableAnimation 1 --scene ${RTXCR_DIR}/assets/claire.animation.scene.json)
    # Denoised with NRD instead of accumulating: ReBLUR and ReLAX, the animated hair too.
    add_tslang_example_test(rtxcr_pathtracer SUFFIX nrd_reblur
        ARGS -width 960 -height 540 -denoiser 1 -nrdMode 0 -frames 32 --scene ${RTXCR_DIR}/assets/claire.scene.json)
    add_tslang_example_test(rtxcr_pathtracer SUFFIX nrd_relax
        ARGS -width 960 -height 540 -denoiser 1 -nrdMode 1 -frames 32 --scene ${RTXCR_DIR}/assets/claire.scene.json)
    add_tslang_example_test(rtxcr_pathtracer SUFFIX nrd_animation
        ARGS -width 960 -height 540 -denoiser 1 -nrdMode 0 -enableAnimation 1 --scene ${RTXCR_DIR}/assets/claire.animation.scene.json)
    # The hair's tessellation changed while rendering: from DOTS to polytubes, the animated hair too.
    add_tslang_example_test(rtxcr_pathtracer SUFFIX switch
        ARGS -width 960 -height 540 -hairTessellationType 1 -switchTessellation 0 --scene ${RTXCR_DIR}/assets/claire.scene.json)
    add_tslang_example_test(rtxcr_pathtracer SUFFIX animation_switch
        ARGS -width 960 -height 540 -hairTessellationType 1 -switchTessellation 0 -enableAnimation 1
        --scene ${RTXCR_DIR}/assets/claire.animation.scene.json)
    # D3D12: to and from linear swept spheres.
    add_tslang_example_test(rtxcr_pathtracer SUFFIX lss_switch APIS dx12
        ARGS -width 960 -height 540 -hairTessellationType 2 -switchTessellation 1 --scene ${RTXCR_DIR}/assets/claire.scene.json)
    add_tslang_example_test(rtxcr_pathtracer SUFFIX animation_lss_switch APIS dx12
        ARGS -width 960 -height 540 -hairTessellationType 1 -switchTessellation 2 -enableAnimation 1
        --scene ${RTXCR_DIR}/assets/claire.animation.scene.json)

    # The same scene rasterized (examples/rtxcr_raster.ts): Donut's forward shading pass with a pixel shader of its
    # own, which shades the hair with RTXCR's far-field hair BCSDF (RTXCR_DIR's material library, included).
    donut_compile_shaders(
        TARGET rtxcr_raster_shaders
        PROJECT_NAME "RTXCR Raster"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxcr_raster.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxcr_raster_ps.hlsl
        INCLUDES ${RTXCR_DIR}/libraries/rtxcr/material/shaders/include
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxcr_raster/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxcr_raster/spirv
    )
    add_tslang_example(rtxcr_raster core/matrix.ts core/rtxcr_morph.ts core/rtxcr_scene.ts core/rtxcr.cpp MEDIA fonts)
    add_dependencies(rtxcr_raster rtxcr_raster_shaders rtxcr_raster_morph_shaders)
    target_link_libraries(rtxcr_raster PRIVATE NRD)
    add_tslang_example_test(rtxcr_raster ARGS -width 960 -height 540 --scene ${RTXCR_DIR}/assets/claire.scene.json)
    add_tslang_example_test(rtxcr_raster SUFFIX dots
        ARGS -width 960 -height 540 -hairTessellationType 1 --scene ${RTXCR_DIR}/assets/claire.scene.json)
    # The animation scene's hair: morph target vertex buffers (no permanent state) the morph target pass writes.
    add_tslang_example_test(rtxcr_raster SUFFIX animation
        ARGS -width 960 -height 540 -enableAnimation 1 --scene ${RTXCR_DIR}/assets/claire.animation.scene.json)
    add_tslang_example_test(rtxcr_raster SUFFIX animation_dots
        ARGS -width 960 -height 540 -hairTessellationType 1 -enableAnimation 1
        --scene ${RTXCR_DIR}/assets/claire.animation.scene.json)
endif()

# Port of NVIDIA's RTX Path Tracing sample (github.com/NVIDIA-RTX/RTXPT): its reference path tracer, its
# real-time mode (NRD, TAA) and its game (SampleGame, core/rtxpt_game.ts; its props are read from the checkout's
# Assets/SampleGame at run time).
# Under the NVIDIA RTX SDKs License like RTXCR, so nothing of it is copied here: with RTXPT_DIR set to
# a checkout, the sample's renderer library (scene, materials, lights, environment map, the path tracer's
# run-time pipeline baker, tone mapping, accumulation: rtxpt_core) and its shaders compile in place;
# examples/rtxpt/rtxpt.ts is the sample's host (Sample.cpp) and examples/rtxpt/rtxpt.cpp the glue.
if (RTXPT_DIR)
    # Tracy's headers: RTXPT's code marks profiler zones, which are empty without TRACY_ENABLE.
    FetchContent_Declare(tracy
        GIT_REPOSITORY https://github.com/wolfpld/tracy.git
        GIT_TAG v0.14.1
        GIT_SHALLOW TRUE
        SOURCE_SUBDIR do-not-build)
    FetchContent_MakeAvailable(tracy)

    # NRD (the real-time mode's denoiser, also under the NVIDIA RTX SDKs License): RTXPT's submodule, built
    # in place as a static library with RTXPT's settings (External/CMakeLists.txt). Its shaders are compiled
    # below by ShaderMake, not embedded; NRD's CMake fetches MathLib (its shaders' include).
    set(NRD_STATIC_LIBRARY ON CACHE BOOL "" FORCE)
    set(NRD_NORMAL_ENCODING "2" CACHE STRING "" FORCE)
    set(NRD_ROUGHNESS_ENCODING "1" CACHE STRING "" FORCE)
    set(NRD_IS_SUBMODULE ON)
    set(NRD_EMBEDS_SPIRV_SHADERS OFF CACHE BOOL "" FORCE)
    set(NRD_EMBEDS_DXIL_SHADERS OFF CACHE BOOL "" FORCE)
    set(NRD_EMBEDS_DXBC_SHADERS OFF CACHE BOOL "" FORCE)
    set(NRD_DISABLE_SHADER_COMPILATION ON CACHE BOOL "" FORCE)
    set(NRD_SHADERS_PATH "${CMAKE_BINARY_DIR}/NRDShaders" CACHE STRING "" FORCE)
    add_subdirectory(${RTXPT_DIR}/External/Nrd ${CMAKE_BINARY_DIR}/rtxpt_nrd EXCLUDE_FROM_ALL)
    get_target_property(RTXPT_MATHLIB_DIR MathLib SOURCE_DIR)

    set(RTXPT_SOURCE_DIR "${RTXPT_DIR}/Rtxpt")
    add_library(rtxpt_core STATIC
        ${RTXPT_SOURCE_DIR}/SampleCommon/SampleCommon.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/ExtendedScene.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/PTPipelineBaker.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/ComputePipelineBaker.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/ShaderCompilerUtils.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/RenderTargets.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/PackingUtils.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/ComputePass.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/BlasPool.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/BlasCompactor.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/GpuProfiler.cpp
        ${RTXPT_SOURCE_DIR}/SampleCommon/DirectoryModifiedMonitor.cpp
        ${RTXPT_SOURCE_DIR}/Lighting/LightsBaker.cpp
        ${RTXPT_SOURCE_DIR}/Lighting/Distant/EnvMapBaker.cpp
        ${RTXPT_SOURCE_DIR}/Lighting/Distant/EnvMapImportanceSamplingBaker.cpp
        ${RTXPT_SOURCE_DIR}/Lighting/Distant/SampleProceduralSky.cpp
        ${RTXPT_SOURCE_DIR}/Materials/MaterialsBaker.cpp
        ${RTXPT_SOURCE_DIR}/ToneMapper/ToneMappingPasses.cpp
        ${RTXPT_SOURCE_DIR}/ProcessingPasses/AccumulationPass.cpp
        ${RTXPT_SOURCE_DIR}/ProcessingPasses/PostProcess.cpp
        ${RTXPT_SOURCE_DIR}/ProcessingPasses/DenoisingGuidesBaker.cpp
        ${RTXPT_SOURCE_DIR}/NRD/NrdIntegration.cpp
        ${RTXPT_SOURCE_DIR}/NRD/NrdConfig.cpp
        ${RTXPT_SOURCE_DIR}/SceneRenderCache.cpp
        ${RTXPT_SOURCE_DIR}/Misc/ShaderDebug.cpp)
    set_target_properties(rtxpt_core PROPERTIES CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON)
    target_link_libraries(rtxpt_core PUBLIC donut_core donut_render donut_app donut_engine NRD)
    target_include_directories(rtxpt_core PUBLIC
        ${RTXPT_SOURCE_DIR}
        ${RTXPT_DIR}/External
        ${RTXPT_DIR}/External/Rtxdi/Include
        ${RTXPT_DIR}/External/Nrd/Include
        ${RTXPT_DIR}/External/cxxopts/include
        ${tracy_SOURCE_DIR}/public)
    # No NVAPI (NVRHI_WITH_NVAPI is off without RTXCR_DIR): shader execution reordering and opacity
    # micromaps through DXR 1.2, the Agility SDK's.
    target_compile_definitions(rtxpt_core PUBLIC RTXPT_D3D12_WITH_NVAPI=0
        RTXPT_D3D_AGILITY_SDK_VERSION=${DONUT_D3D_AGILITY_SDK_VERSION})
    set(RTXPT_GLUE_INCLUDES "${RTXPT_SOURCE_DIR};${RTXPT_DIR}/External;${RTXPT_DIR}/External/Rtxdi/Include;${RTXPT_DIR}/External/Nrd/Include;${RTXPT_DIR}/External/cxxopts/include;${tracy_SOURCE_DIR}/public")
    set_source_files_properties(examples/rtxpt/rtxpt.cpp PROPERTIES
        INCLUDE_DIRECTORIES "${RTXPT_GLUE_INCLUDES}"
        COMPILE_DEFINITIONS "RTXPT_D3D12_WITH_NVAPI=0;RTXPT_D3D_AGILITY_SDK_VERSION=${DONUT_D3D_AGILITY_SDK_VERSION}"
        COMPILE_OPTIONS "$<IF:$<CXX_COMPILER_ID:MSVC>,/std:c++20,-std=c++20>")

    # The shaders RTXPT's passes create through the ShaderFactory, at bin/shaders/rtxpt/<dxil|spirv>.
    set(RTXPT_SHADERMAKE_OPTIONS "--sourceDir ${RTXPT_SOURCE_DIR}")
    if (DONUT_D3D_AGILITY_SDK_VERSION GREATER_EQUAL 619)
        string(APPEND RTXPT_SHADERMAKE_OPTIONS " -m 6_9")
    endif()
    donut_compile_shaders(
        TARGET rtxpt_shaders
        PROJECT_NAME "RTXPT"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxpt.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxpt.cfg
        INCLUDES ${RTXPT_DIR}/External ${RTXPT_DIR}/External/Rtxdi/Include ${RTXPT_DIR}/External/Nrd/Shaders
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxpt/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxpt/spirv
        SHADERMAKE_OPTIONS "${RTXPT_SHADERMAKE_OPTIONS}"
    )
    # NRD's shaders, at bin/shaders/nrd/<dxil|spirv> (NrdIntegration asks the ShaderFactory for "nrd/...").
    # NRD_INTERNAL enables the permutation macros its Shaders.cfg uses, as in RTXPT's build.
    donut_compile_shaders(
        TARGET rtxpt_nrd_shaders
        PROJECT_NAME "NRD"
        CONFIG ${RTXPT_DIR}/External/Nrd/Shaders/Shaders.cfg
        SOURCES ${RTXPT_DIR}/External/Nrd/Shaders/Shaders.cfg
        INCLUDES ${RTXPT_MATHLIB_DIR} ${RTXPT_DIR}/External/Nrd/Shaders
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nrd/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/nrd/spirv
        SHADERMAKE_OPTIONS "-D NRD_INTERNAL"
    )

    # The sample's code finds its Assets folder (environment maps, the procedural sky's textures) next to the
    # executable or one folder up (SampleCommon.cpp's GetLocalPath): a link to RTXPT_DIR/Assets there.
    if (NOT EXISTS "${CMAKE_BINARY_DIR}/Assets")
        if (WIN32)
            file(TO_NATIVE_PATH "${CMAKE_BINARY_DIR}/Assets" RTXPT_ASSETS_LINK)
            file(TO_NATIVE_PATH "${RTXPT_DIR}/Assets" RTXPT_ASSETS_TARGET)
            execute_process(COMMAND cmd /c mklink /J "${RTXPT_ASSETS_LINK}" "${RTXPT_ASSETS_TARGET}" OUTPUT_QUIET)
        else()
            file(CREATE_LINK "${RTXPT_DIR}/Assets" "${CMAKE_BINARY_DIR}/Assets" SYMBOLIC)
        endif()
    endif()

    # The path tracer's shaders compile at run time (a permutation per material and setting), by the DXC
    # of RTXPT's checkout, from bin/ShaderDynamic/: the layout RTXPT's ShaderCompilerUtils looks for
    # next to the executable (examples/rtxpt/rtxpt.cpp makes that bin/ under the JIT too). Donut's shader headers
    # are this repository's, which the C++ side's structures (materials, lights) come from.
    set(RTXPT_DYNAMIC_DIR "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/ShaderDynamic")
    set(RTXPT_DXC_DIR "${RTXPT_DIR}/External/dxc/build/native/bin/x64")
    if (NOT EXISTS "${RTXPT_DXC_DIR}/dxc.exe")
        message(WARNING "RTXPT_DIR has no ${RTXPT_DXC_DIR}/dxc.exe: configure the checkout with its own CMake once, which downloads it")
    endif()
    file(GLOB RTXPT_NVAPI_SHADER_HEADERS "${RTXPT_DIR}/External/NVAPI/nvHLSL*.h" "${RTXPT_DIR}/External/NVAPI/nvShader*.h")
    add_custom_target(rtxpt_dynamic_shaders
        COMMAND ${CMAKE_COMMAND} -E copy_directory_if_different "${RTXPT_DXC_DIR}" "${RTXPT_DYNAMIC_DIR}/Tools/d3d12/x64"
        COMMAND ${CMAKE_COMMAND} -E copy_directory_if_different "${RTXPT_DXC_DIR}" "${RTXPT_DYNAMIC_DIR}/Tools/vk/x64"
        COMMAND ${CMAKE_COMMAND} -E copy_directory_if_different "${RTXPT_SOURCE_DIR}/Shaders" "${RTXPT_DYNAMIC_DIR}/Source/Rtxpt"
        COMMAND ${CMAKE_COMMAND} -E copy_directory_if_different "${CMAKE_CURRENT_SOURCE_DIR}/external/Donut/include/donut/shaders" "${RTXPT_DYNAMIC_DIR}/Source/External/donut/shaders"
        COMMAND ${CMAKE_COMMAND} -E make_directory "${RTXPT_DYNAMIC_DIR}/Source/External/NVAPI"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${RTXPT_NVAPI_SHADER_HEADERS} "${RTXPT_DYNAMIC_DIR}/Source/External/NVAPI"
        COMMAND ${CMAKE_COMMAND} -E copy_directory_if_different "${RTXPT_DIR}/External/Rtxdi/Include" "${RTXPT_DYNAMIC_DIR}/Source/External/Rtxdi/Include"
        COMMAND ${CMAKE_COMMAND} -E copy_directory_if_different "${RTXPT_DIR}/External/SHARC/include" "${RTXPT_DYNAMIC_DIR}/Source/External/SHARC/include"
        COMMENT "Copying RTXPT's run-time shader compiler and shader sources to bin/ShaderDynamic")

    if (TARGET donut_interop_shared)
        target_link_libraries(donut_interop_shared PRIVATE rtxpt_core)
        add_dependencies(donut_interop_shared rtxpt_shaders rtxpt_nrd_shaders rtxpt_dynamic_shaders rtxpt_oidn_shaders)
    endif()

    # This repository's own shaders, beside the sample's.
    donut_compile_shaders(
        TARGET rtxpt_oidn_shaders
        PROJECT_NAME "RTXPT Open Image Denoise"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxpt_oidn.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxpt_oidn.hlsl
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxpt/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxpt/spirv
    )

    set(RTXPT_MODULES examples/rtxpt/rtxpt_renderer.ts examples/rtxpt/rtxpt_view.ts examples/rtxpt/rtxpt_oidn.ts examples/rtxpt/oidn.ts
        core/rtxpt_game.ts examples/rtxpt/rtxpt.cpp examples/rtxpt/oidn.cpp)
    # The path tracer is shader model 6.9 on D3D12 (DXR 1.2's hit objects): the Agility SDK runtime.
    if (NVRHI_WITH_DX12)
        add_tslang_example(rtxpt ${RTXPT_MODULES} core/d3d12_agility_sdk.cpp MEDIA fonts)
    else()
        add_tslang_example(rtxpt ${RTXPT_MODULES} MEDIA fonts)
    endif()
    add_dependencies(rtxpt rtxpt_shaders rtxpt_nrd_shaders rtxpt_dynamic_shaders rtxpt_oidn_shaders)
    target_link_libraries(rtxpt PRIVATE rtxpt_core)
    copy_dlss_library(rtxpt)
    # 32 samples after the sample's capture warm-up (its --captureSimple): the frame Rtxpt.exe saves with
    # --referenceSamplesPerPixel 32 --overrideToReferenceMode --captureSimple (bit-identical on D3D12 for these scenes).
    add_tslang_example_test(rtxpt ARGS -width 960 -height 540 -frames 127 -referenceSamplesPerPixel 32 -captureWarmup 64
        -overrideToReferenceMode --scene ${RTXPT_DIR}/Assets/kitchen.scene.json)
    # D3D12 only: with an environment map that isn't a cubemap (this scene's .exr), the sample's EnvMapBaker binds
    # a black cube map array where its shader declares a cube map, which Vulkan's validation reports.
    add_tslang_example_test(rtxpt SUFFIX transparent_machines APIS dx12 ARGS -width 960 -height 540 -frames 127
        -referenceSamplesPerPixel 32 -captureWarmup 64 -overrideToReferenceMode --scene ${RTXPT_DIR}/Assets/transparent-machines.scene.json)
    add_tslang_example_test(rtxpt SUFFIX programmer_art ARGS -width 960 -height 540 -frames 127 -referenceSamplesPerPixel 32
        -captureWarmup 64 -overrideToReferenceMode --scene ${RTXPT_DIR}/Assets/programmer-art.scene.json)
    if (OIDN_FOUND)
        # Open Image Denoise over the 32 samples, once the guides have their 64 frames too, and in a window that shrinks.
        add_tslang_example_test(rtxpt SUFFIX oidn ARGS -width 960 -height 540 -frames 170 -referenceSamplesPerPixel 32
            -captureWarmup 64 -overrideToReferenceMode -oidn --scene ${RTXPT_DIR}/Assets/kitchen.scene.json)
        add_tslang_example_test(rtxpt SUFFIX oidn_resize ARGS -width 960 -height 540 -frames 270 -referenceSamplesPerPixel 32
            -captureWarmup 64 -overrideToReferenceMode -oidn -resizeAt 170 --scene ${RTXPT_DIR}/Assets/kitchen.scene.json)
    endif()
    # The real-time mode with the denoiser (NRD) and TAA, as Rtxpt.exe --overrideToRealtimeMode --realtimeAA 1
    # --useReSTIRGI 0 --overrideRadianceCacheMode 0 --overrideSubSamplingMode 0 renders it (within ~1/255 mean).
    add_tslang_example_test(rtxpt SUFFIX realtime_reblur ARGS -width 960 -height 540 -frames 200 -overrideToRealtimeMode
        -overrideAutoexposureOff -stopAnimations -realtimeAA 1 -nrdMethod 0 --scene ${RTXPT_DIR}/Assets/kitchen.scene.json)
    add_tslang_example_test(rtxpt SUFFIX realtime_relax ARGS -width 960 -height 540 -frames 200 -overrideToRealtimeMode
        -overrideAutoexposureOff -stopAnimations -realtimeAA 1 -nrdMethod 1 --scene ${RTXPT_DIR}/Assets/kitchen.scene.json)
    # SampleGame (core/rtxpt_game.ts): the camera attached to the police ship, its lights on, the frame at 25 s as
    # Rtxpt.exe --propCameraAttach SHIP_police_squad --captureSequence --sequenceWarmupStart 24 --sequenceRecordStart 25
    # --sequenceFPS 60 saves it (which starts its warm-up once the scene has loaded, about 46 frames in).
    add_tslang_example_test(rtxpt SUFFIX samplegame ARGS -width 960 -height 540 -frames 106 -captureStart 46
        -captureStartTime 24 -captureWarmup 60 -overrideToRealtimeMode -overrideAutoexposureOff -realtimeAA 1
        -propCameraAttach SHIP_police_squad --scene ${RTXPT_DIR}/Assets/bistro-programmer-art.scene.json)
    if (DONUT_WITH_DLSS)
        # DLSS in place of TAA (-dlss, the real-time mode's realtimeAA 2) and DLSS-RR (3, the sample's default), both
        # upscaling at the default balanced mode, and DLSS 5 over the reference image (TAA, DLSS and the plain image
        # where they aren't available).
        add_tslang_example_test(rtxpt SUFFIX realtime_dlss ARGS -width 960 -height 540 -frames 200 -overrideToRealtimeMode
            -overrideAutoexposureOff -stopAnimations -dlss --scene ${RTXPT_DIR}/Assets/kitchen.scene.json)
        add_tslang_example_test(rtxpt SUFFIX realtime_dlss_rr ARGS -width 960 -height 540 -frames 200 -overrideToRealtimeMode
            -overrideAutoexposureOff -stopAnimations -realtimeAA 3 --scene ${RTXPT_DIR}/Assets/kitchen.scene.json)
        add_tslang_example_test(rtxpt SUFFIX dlss5 ARGS -width 960 -height 540 -frames 127 -referenceSamplesPerPixel 32
            -captureWarmup 64 -overrideToReferenceMode -dlss5 --scene ${RTXPT_DIR}/Assets/kitchen.scene.json)
    endif()
endif()

# Port of NVIDIA's RTXDI Minimal Sample (github.com/NVIDIA-RTX/RTXDI, Samples/MinimalSample): ReSTIR DI
# direct lighting from emissive triangles, the sample's two compute shaders on Donut's G-buffer.
# Under the NVIDIA RTX SDKs License like RTXPT, so nothing of it is copied here: with RTXDI_DIR set to a
# checkout, the RTXDI runtime library (importance sampling context, ReSTIR DI/GI/PT, ReGIR: rtxdi_runtime)
# builds from it and the sample's shaders compile in place.
if (RTXDI_DIR)
    # The library's own CMake builds a static library from an explicit list and, with it, compile tests of
    # the resampling headers (and expects the checkout's own Donut): the sources are compiled here instead.
    file(GLOB RTXDI_RUNTIME_SOURCES "${RTXDI_DIR}/Libraries/Rtxdi/Source/*.cpp")
    add_library(rtxdi_runtime STATIC ${RTXDI_RUNTIME_SOURCES})
    set_target_properties(rtxdi_runtime PROPERTIES CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON POSITION_INDEPENDENT_CODE ON)
    target_include_directories(rtxdi_runtime PUBLIC ${RTXDI_DIR}/Libraries/Rtxdi/Include)

    # The glue includes the library's headers; examples/rtxdi_minimal/rtxdi_minimal.cpp also the Minimal Sample's
    # ShaderParameters.h in place (it declares the structures the shaders read), examples/rtxdi_minimal/rtxdi.cpp doesn't.
    set_source_files_properties(examples/rtxdi_minimal/rtxdi.cpp PROPERTIES
        INCLUDE_DIRECTORIES "${RTXDI_DIR}/Libraries/Rtxdi/Include")
    set_source_files_properties(examples/rtxdi_minimal/rtxdi_minimal.cpp PROPERTIES
        INCLUDE_DIRECTORIES "${RTXDI_DIR}/Libraries/Rtxdi/Include;${RTXDI_DIR}/Samples/MinimalSample/Shaders")
    if (TARGET donut_interop_shared)
        target_link_libraries(donut_interop_shared PRIVATE rtxdi_runtime)
    endif()

    # The sample's shaders at bin/shaders/rtxdi_minimal/<dxil|spirv>. They are in the checkout's
    # Samples/MinimalSample/Shaders (--sourceDir) and include its ../Types.h-style headers relative to the
    # file (--relaxedInclude). donut_compile_shaders passes the SPIR-V define and the Vulkan register
    # offsets the shaders' bindings rely on, as the checkout's own compileshaders.cmake does.
    #
    # The shaders read the neighbor offsets as Buffer<float2>, which DXC gives the SPIR-V image format Rg32f by
    # default, while the buffer's view is RG8_SNORM (Vulkan: undefined reads, and a validation warning).
    # -fspv-use-unknown-image-format takes the format from the view instead (SPIR-V only: DXIL has no such
    # thing). The Vulkan SDK's DXC (1.8) doesn't know it: the SPIR-V is compiled by the DXC that compiles the
    # DXIL (SHADERMAKE_DXC_PATH, 1.9), which has SPIR-V output too.
    set(SHADERMAKE_DXC_VK_PATH "${SHADERMAKE_DXC_PATH}")
    # RTXDI includes "Rtxdi/Utils/RandomSamplerstate.hlsli" (RAB_Surface.hlsli, PathTracerRandomContext.hlsli), and
    # the file is RandomSamplerState.hlsli. Windows doesn't mind the case, but Linux can't find it. A header of
    # that name in the build tree includes the real one.
    set(RTXDI_CASE_INCLUDE_DIR "${CMAKE_CURRENT_BINARY_DIR}/rtxdi_case_include")
    file(WRITE "${RTXDI_CASE_INCLUDE_DIR}/Rtxdi/Utils/RandomSamplerstate.hlsli"
        "// Generated by native_ts_graphics' CMakeLists.txt: RTXDI includes this header with the wrong case.\n#include \"Rtxdi/Utils/RandomSamplerState.hlsli\"\n")
    donut_compile_shaders(
        TARGET rtxdi_minimal_shaders
        PROJECT_NAME "RTXDI"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxdi_minimal.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxdi_minimal.cfg
        INCLUDES ${RTXDI_DIR}/Libraries/Rtxdi/Include ${RTXDI_CASE_INCLUDE_DIR}
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxdi_minimal/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxdi_minimal/spirv
        SHADER_MODEL 6_5
        SHADERMAKE_OPTIONS "--sourceDir ${RTXDI_DIR}/Samples/MinimalSample/Shaders --relaxedInclude ../Types.h"
        SHADERMAKE_OPTIONS_SPIRV "--compilerOptions=-fspv-use-unknown-image-format"
    )
    unset(SHADERMAKE_DXC_VK_PATH)

    # The scene loads from ../Assets relative to bin/ (as the sample finds its Assets folder): a link to
    # RTXDI_DIR/Assets at CMAKE_BINARY_DIR/Assets, one level above the executable.
    if (NOT EXISTS "${CMAKE_BINARY_DIR}/Assets")
        if (WIN32)
            file(TO_NATIVE_PATH "${CMAKE_BINARY_DIR}/Assets" RTXDI_ASSETS_LINK)
            file(TO_NATIVE_PATH "${RTXDI_DIR}/Assets" RTXDI_ASSETS_TARGET)
            execute_process(COMMAND cmd /c mklink /J "${RTXDI_ASSETS_LINK}" "${RTXDI_ASSETS_TARGET}" OUTPUT_QUIET)
        else()
            file(CREATE_LINK "${RTXDI_DIR}/Assets" "${CMAKE_BINARY_DIR}/Assets" SYMBOLIC)
        endif()
    endif()

    # examples/rtxdi_minimal/rtxdi_di.ts: what the RTXDI samples share (the context, resources and light preparation, the
    # render targets); add_tslang_example makes rtxdi_minimal depend on rtxdi_minimal_shaders.
    add_tslang_example(rtxdi_minimal core/matrix.ts core/text_format.ts examples/rtxdi_minimal/rtxdi_di.ts ${RTXDI_GLUE_SOURCES} MEDIA fonts)
    target_link_libraries(rtxdi_minimal PRIVATE rtxdi_runtime)
    # Sanity checks (-test), not reference compares: reference comparisons need a build of the original sample
    # (its MinimalSample.exe, from RTXDI_DIR). noresampling: initial sampling only; unbiased: the sample's
    # unbiased resampling; moving: the camera moves every frame (motion vectors, temporal reuse); resize: the
    # offscreen back buffer is resized to three quarters at frame 10 (the test checks the new size).
    add_tslang_example_test(rtxdi_minimal ARGS -width 1280 -height 720 -frames 60)
    add_tslang_example_test(rtxdi_minimal SUFFIX noresampling ARGS -width 1280 -height 720 -frames 60 -noResampling)
    add_tslang_example_test(rtxdi_minimal SUFFIX unbiased ARGS -width 1280 -height 720 -frames 60 -unbiased)
    add_tslang_example_test(rtxdi_minimal SUFFIX moving ARGS -width 1280 -height 720 -frames 60 -moveCamera 0.01 0 0)
    add_tslang_example_test(rtxdi_minimal SUFFIX resize ARGS -width 1280 -height 720 -frames 20 -resizeAt 10)
endif()

# Port of NVIDIA's RTX Mega Geometry demo (github.com/NVIDIA-RTX/RTXMG), its cluster tessellation path:
# subdivision surfaces tessellated into clusters every frame and path traced. Under the NVIDIA RTX SDKs
# License, so nothing of it is copied: with RTXMG_DIR set, its library builds from the checkout (see
# RTXMG_DIR above), the demo's shaders compile in place (shaders/rtxmg_demo.cfg names them) and the
# example loads its scenes from RTXMG_DIR/assets.
if (RTXMG_DIR)
    set(DONUT_WITH_DX11 OFF)  # no D3D11 shaders, as for the library's
    # D3D12's DXR clusters (NVRHI_D3D12_WITH_DXRCLUSTER): the path tracer's _dxr variant is shader model
    # 6.10, which only the preview DXC compiles (the SPIR-V stays the Vulkan SDK's DXC's).
    if (NVRHI_D3D12_WITH_DXRCLUSTER)
        if (NOT DXC_PREVIEW_PATH)
            message(FATAL_ERROR "rtxmg_demo with NVRHI_D3D12_WITH_DXRCLUSTER needs the preview DXC (WITH_D3D12_PREVIEW_SDK)")
        endif()
        set(SHADERMAKE_DXC_PATH "${DXC_PREVIEW_PATH}")
    endif()
    donut_compile_shaders_all_platforms(
        TARGET rtxmg_demo_shaders
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxmg_demo.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/rtxmg_demo.cfg
        OUTPUT_BASE ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/rtxmg_demo
        SHADERMAKE_OPTIONS "${RTXMG_SHADERMAKE_OPTIONS} --sourceDir ${RTXMG_DIR}/demo"
        SHADERMAKE_OPTIONS_SPIRV ${RTXMG_SHADERMAKE_OPTIONS_SPIRV}
        SHADER_MODEL ${RTXMG_SHADERS_SHADERMODEL}
        IGNORE_INCLUDES ${RTXMG_SHADERS_IGNORED_INCLUDES}
        INCLUDES ${RTXMG_SHADERS_INCLUDE_DIR}
    )
    unset(DONUT_WITH_DX11)
    unset(SHADERMAKE_DXC_PATH)
    if (NVRHI_D3D12_WITH_DXRCLUSTER)
        # The Agility SDK runtime in bin/D3D12, the 1.722 preview with DXR clusters (Developer Mode only).
        add_tslang_example(rtxmg_demo examples/rtxmg_demo/rtxmg.ts ${RTXMG_GLUE_SOURCES} core/d3d12_agility_sdk.cpp)
    else()
        add_tslang_example(rtxmg_demo examples/rtxmg_demo/rtxmg.ts ${RTXMG_GLUE_SOURCES})
    endif()
    target_link_libraries(rtxmg_demo PRIVATE rtxmg)
    add_dependencies(rtxmg_demo rtxmg_demo_shaders cluster_tess_shaders hiz_shaders envmap_shaders)
    # The kitchen set (its first animation frame, as the demo shows it paused), path traced. D3D12 only
    # with NVRHI_D3D12_WITH_DXRCLUSTER, Developer Mode and driver 621.01+: else that test exits as skipped.
    add_tslang_example_test(rtxmg_demo ARGS -width 1280 -height 720
        --media ${RTXMG_DIR}/assets --scene subdivision/amy_kitchenset.scene.json)
endif()

# NVIDIA Streamline (WITH_STREAMLINE above): examples/streamline_demo/streamline.cpp starts it from bin/streamline/ and hooks the
# device's creation (AppOptions.Streamline); D3D12 and Vulkan.
# The frame is the Streamline Sample's (STREAMLINE_SAMPLE_DIR above), whose shaders compile in place: its
# ray generation library (REFLECT_MATERIALS 1 on D3D12, 0 on Vulkan, as the sample loads them) and the UI
# composite pixel shader. The sample's SPIR-V has ShaderMake's own register shifts, not Donut's (its
# global binding layout sets the matching Vulkan offsets: SRVs 200, constant buffers 300, UAVs 400).
if (WITH_STREAMLINE AND WIN32 AND STREAMLINE_SAMPLE_DIR)
    donut_compile_shaders(
        TARGET streamline_demo_shaders
        PROJECT_NAME "Streamline Demo"
        CONFIG ${CMAKE_CURRENT_SOURCE_DIR}/shaders/streamline_demo.cfg
        SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/shaders/streamline_demo.cfg
        DXIL ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/streamline_demo/dxil
        SPIRV_DXC ${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/shaders/streamline_demo/spirv
        SHADERMAKE_OPTIONS "--sourceDir ${STREAMLINE_SAMPLE_DIR}/src"
        SHADERMAKE_OPTIONS_SPIRV "--tRegShift 200 --sRegShift 128 --bRegShift 300 --uRegShift 400"
    )
    add_tslang_example(streamline_demo core/matrix.ts examples/streamline_demo/streamline.cpp MEDIA fonts sponza-plus.scene.json glTF-Sample-Assets)
    add_dependencies(streamline_demo copy_streamline_binaries)
    # DLSS, DLSS-RR, DeepDVC and Reflex supported, or skipped (no RTX GPU, old driver); then without
    # Streamline (-slDisable), where nothing may report supported: always skipped, failed otherwise. Both
    # check the frame first (media/sponza-plus.scene.json: its second robot is behind the camera).
    add_tslang_example_test(streamline_demo ARGS -width 1280 -height 720)
    add_tslang_example_test(streamline_demo SUFFIX sl_disabled ARGS -width 1280 -height 720 -slDisable)
    # Reflex low latency with DLSS. On Vulkan under the validation layer its sleep (NvLowLatencyVk) crashed in the
    # driver unless the layer's handle wrapping is off, which examples/streamline_demo/streamline.cpp sees to.
    add_tslang_example_test(streamline_demo SUFFIX reflex ARGS -width 1280 -height 720 -reflex 1 -dlss 3)
    # The sample's frame 120 at its size, in its scene, one test per lighting / anti-aliasing mode of its
    # reference frames (ray traced, deferred, TAA), each saving its frame (bin/streamline_demo_<mode>_<api>.png)
    # for comparing with the sample's.
    set(STREAMLINE_DEMO_SCENE ${STREAMLINE_SAMPLE_DIR}/media/sponza-plus.scene.json)
    foreach(api dx12 vk)
        add_tslang_example_test(streamline_demo SUFFIX rt APIS ${api} ARGS -width 1920 -height 1080
            --scene ${STREAMLINE_DEMO_SCENE} -testOutput streamline_demo_rt_${api}.png)
        add_tslang_example_test(streamline_demo SUFFIX deferred APIS ${api} ARGS -width 1920 -height 1080
            --scene ${STREAMLINE_DEMO_SCENE} -noRT -testOutput streamline_demo_deferred_${api}.png)
        add_tslang_example_test(streamline_demo SUFFIX taa APIS ${api} ARGS -width 1920 -height 1080
            --scene ${STREAMLINE_DEMO_SCENE} -aa taa -testOutput streamline_demo_taa_${api}.png)
        # DLSS-SR MaxQuality (the reference's -DLSS_mode 3: 1280x720 to 1920x1080), then the same switching
        # to MaxPerformance at frame 60 (render targets and DLSS's resources made again).
        add_tslang_example_test(streamline_demo SUFFIX dlss APIS ${api} ARGS -width 1920 -height 1080
            --scene ${STREAMLINE_DEMO_SCENE} -dlss 3 -testOutput streamline_demo_dlss_${api}.png)
        add_tslang_example_test(streamline_demo SUFFIX dlss_switch APIS ${api} ARGS -width 1920 -height 1080
            --scene ${STREAMLINE_DEMO_SCENE} -dlss 3 -testDlssModeSwitch)
        # DLSS Ray Reconstruction MaxQuality (the reference's -DLSSRR_mode 3, anti-aliasing none: 1280x720 to
        # 1920x1080).
        add_tslang_example_test(streamline_demo SUFFIX dlssrr APIS ${api} ARGS -width 1920 -height 1080
            --scene ${STREAMLINE_DEMO_SCENE} -dlssRR 3 -testOutput streamline_demo_dlssrr_${api}.png)
        # The same asked for TAA from the start and DLSS-SR at frame 60 (as the UI could): anti-aliasing stays
        # none under RR (no jitter, DLSS-SR never evaluated).
        add_tslang_example_test(streamline_demo SUFFIX dlssrr_aa APIS ${api} ARGS -width 1920 -height 1080
            --scene ${STREAMLINE_DEMO_SCENE} -dlssRR 3 -aa taa -testAAUnderRR)
    endforeach()
    # DeepDVC on the color before the UI (the reference's -DeepDVC_on: intensity 0.5, saturation boost 0.75):
    # its frame more saturated than any plain one. On Vulkan without -debug: the DeepDVC plugin leaves its
    # buffers (nv.ngx.deepdvc.resource) alive at vkDestroyDevice, which the validation layer reports; the
    # Streamline Sample's own run does the same, and the plugin has no explicit free.
    add_tslang_example_test(streamline_demo SUFFIX deepdvc APIS dx12 ARGS -width 1920 -height 1080
        --scene ${STREAMLINE_DEMO_SCENE} -deepdvc -testOutput streamline_demo_deepdvc_dx12.png)
    add_tslang_example_test(streamline_demo SUFFIX deepdvc NO_DEBUG APIS vk ARGS -width 1920 -height 1080
        --scene ${STREAMLINE_DEMO_SCENE} -deepdvc -testOutput streamline_demo_deepdvc_vk.png)
    # DLSS Frame Generation at 2x (Reflex forced on, as the sample does): it acts on presented frames only, so
    # headless (no swap chain) the demo checks it's supported, logs that it's skipped and renders as usual.
    add_tslang_example_test(streamline_demo SUFFIX dlssg ARGS -width 1280 -height 720 -dlssg 2)
    # 3x: the multiplier survives the UI's clamp by DLSS-G's state, also without one (D3D12 while it's off).
    add_tslang_example_test(streamline_demo SUFFIX dlssg3 ARGS -width 1280 -height 720 -dlssg 3)
    # The windowed path without a visible window (-hiddenWindow <frames>: the window never shown, the run ends
    # after that many frames): DLSS-G at 2x on a swap chain, on and its state ok for most frames, and on Vulkan
    # the window found for its swap chain (the surface made through the interposer's hook after the device).
    # Without -debug on Vulkan: DLSS-G's own pacer (nv.sl.dlss_g.cmdCtx.pacer) submits its fake swap chain
    # buffer in the wrong layout, which the validation layer reports (the Streamline Sample's run too).
    # A hidden window's frames never reach the display, and DLSS-G then presents no generated frame: the frames
    # it reported at 2x are logged, not checked (the visible run is the user's).
    foreach(api dx12 vk)
        if (NOT NTG_EXAMPLE_TESTS)
            break()
        endif()
        set(hidden_debug_arg -debug)
        if (api STREQUAL "vk")
            set(hidden_debug_arg)
        endif()
        add_test(NAME streamline_demo.hidden_dlssg.${api}
            COMMAND streamline_demo -${api} ${hidden_debug_arg} -width 1280 -height 720 -dlssg 2 -hiddenWindow 120
            WORKING_DIRECTORY ${CMAKE_RUNTIME_OUTPUT_DIRECTORY})
        set_tests_properties(streamline_demo.hidden_dlssg.${api} PROPERTIES
            FAIL_REGULAR_EXPRESSION "ERROR|Validation Error|D3D12 ERROR|D3D12 CORRUPTION|layerPrefix='Validation'|Hidden window FAILED|Could not find a window|without device being created"
            SKIP_RETURN_CODE 77
            LABELS ${api}
            TIMEOUT 300)
    endforeach()
endif()

# jit_runtime: what running the examples' .ts under the tslang JIT (run_jit*.bat, .vscode/launch.json)
# loads from a build directory, without compiling the examples themselves: donut_interop_shared, the
# media and every example's dependencies (its shaders, and those some add, e.g. rtxcr_raster's morph
# target pass). Collected here, after the last add_tslang_example.
if (NOT ANDROID)
    add_custom_target(jit_runtime)
    add_dependencies(jit_runtime donut_interop_shared copy_media)
    # the NRI examples' library, and their shaders
    if (TARGET nri_interop)
        add_dependencies(jit_runtime nri_interop_build basic_triangle_shaders mesh_shading_shaders meshlets_shaders depth_bounds_test_shaders small_resources_shaders descriptor_indexing_shaders dynamic_uniform_buffers_shaders bundles_shaders dynamic_indexing_shaders vertex_buffer_shaders async_compute_shaders timeline_semaphore_shaders compute_nbody_shaders execute_indirect_shaders buffer_device_address_shaders texture_loading_shaders separate_image_sampler_shaders compute_shader_derivatives_shaders)
    endif()
    get_property(TSLANG_EXAMPLES GLOBAL PROPERTY TSLANG_EXAMPLES)
    foreach(example IN LISTS TSLANG_EXAMPLES)
        get_target_property(example_dependencies ${example} MANUALLY_ADDED_DEPENDENCIES)
        if (example_dependencies)
            add_dependencies(jit_runtime ${example_dependencies})
        endif()
    endforeach()
endif()

# NTG_PROJECT_FILES: the .cmake files of projects built on this repository from outside it (a
# repository with this one as its submodule, adding it with add_subdirectory and setting this list
# first). Each is included here, after all of the above, in this directory's scope: it uses
# add_tslang_nri_example, add_tslang_example_test, add_tslang_android_release and the rest with
# absolute paths to its own files (CMAKE_CURRENT_LIST_DIR), and its tests are added even when
# NTG_EXAMPLE_TESTS is off. NTG_PROJECT_FILE names the one being included.
foreach(NTG_PROJECT_FILE IN LISTS NTG_PROJECT_FILES)
    include("${NTG_PROJECT_FILE}")
endforeach()
unset(NTG_PROJECT_FILE)
