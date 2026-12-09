/// <reference path="../donut_handles.d.ts" />
// AMD FSR upscaling (core/fsr.cpp)

// Handles of the module's objects (see donut_handles.d.ts).
@cpp declare class FsrHandle extends ObjectHandle { private readonly __fsr: index; }

// AMD FSR upscaling (core/fsr.cpp, linked only into the examples that list it; the FSR SDK's ffx-api) on the app's
// device (Donut_GetNvrhiDevice, D3D12 or Vulkan). Null where the SDK's loader (amd_fidelityfx_loader_dx12.dll /
// amd_fidelityfx_loader_vk.dll) isn't beside the executable or offers no upscaler for the device. Free it with
// Donut_DestroyFsr before the app.
@nodrops declare function Donut_CreateFsr(device: Opaque): FsrHandle | null;
@nodrops declare function Donut_DestroyFsr(fsr: FsrHandle): void;
// The upscaler versions the loader offers (newest first) and their names ("FSR 4.1.2", ...).
@nodrops declare function Donut_GetFsrVersionCount(fsr: FsrHandle): int;
@nodrops declare function Donut_GetFsrVersionName(fsr: FsrHandle, index: int): string;
// The upscaler for renders up to maxRenderWidth x maxRenderHeight into displayWidth x displayHeight (linear HDR
// colour, reversed depth, its own exposure); versionIndex -1 the loader's default (the newest), else that version.
// Any previous one is destroyed first (the GPU idled). 1 if made.
@nodrops declare function Donut_CreateFsrContext(fsr: FsrHandle, maxRenderWidth: int, maxRenderHeight: int, displayWidth: int,
    displayHeight: int, versionIndex: int): int;
// The name of the version the context runs ("" before one is made).
@nodrops declare function Donut_GetFsrActiveVersion(fsr: FsrHandle): string;
// The render size for a display size at a quality mode (0 native AA, 1 quality, 2 balanced, 3 performance, 4 ultra
// performance): width | height << 16, 0 if there is none.
@nodrops declare function Donut_GetFsrRenderSize(fsr: FsrHandle, displayWidth: int, displayHeight: int, qualityMode: int): int;
// The jitter sequence's length for a render width into a display width.
@nodrops declare function Donut_GetFsrJitterPhaseCount(fsr: FsrHandle, renderWidth: int, displayWidth: int): int;
// Upscales color (linear HDR, renderWidth x renderHeight of it) into output (the context's display size), guided by
// depth (reversed) and motion (render pixels, previous minus current), the jitter the scene was drawn with (render
// pixels), the frame's time (ms), the camera's planes and vertical field of view (radians). reset: no history. 1 if
// dispatched.
@nodrops declare function Donut_DispatchFsr(fsr: FsrHandle, commandList: CommandListHandle, color: TextureHandle, depth: TextureHandle,
    motion: TextureHandle, output: TextureHandle, jitterX: number, jitterY: number, renderWidth: int, renderHeight: int,
    frameTimeMs: number, cameraNear: number, cameraFar: number, fovY: number, reset: int): int;
