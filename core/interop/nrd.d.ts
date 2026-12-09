/// <reference path="../donut_handles.d.ts" />
// NVIDIA's Real-Time Denoisers (core/nrd.cpp)

// Handles of the module's objects (see donut_handles.d.ts).
@cpp declare class NrdHandle extends ObjectHandle { private readonly __nrd: index; }

// NRD (core/nrd.cpp, linked only into the examples that list it; fetched with WITH_NRD_SDK) on the app's device
// (Donut_GetNvrhiDevice, D3D12 or Vulkan): an instance with the denoisers of the mask (1 SIGMA_SHADOW, 2
// REBLUR_DIFFUSE_SPECULAR) for textures of width x height. Null (the cause in the log) without NRD, or where its
// shaders (bin/shaders/nrd/<dxil|spirv>) aren't beside the executable. Free it with Donut_DestroyNrd before the app.
@nodrops declare function Donut_CreateNrd(device: Opaque, denoisers: int, width: int, height: int): NrdHandle | null;
@nodrops declare function Donut_DestroyNrd(nrd: NrdHandle): void;
// NRD's version ("4.18.0").
@nodrops declare function Donut_GetNrdVersion(nrd: NrdHandle): string;
// The pool textures at a new size (the GPU idled; the history starts over). 1 if made.
@nodrops declare function Donut_ResizeNrd(nrd: NrdHandle, width: int, height: int): int;
// The frame's view: worldToView and the unjittered viewToClip (16 floats each, Donut's row-vector matrices), the
// jitter the scene was drawn with (render pixels), the render size, the frame's index, reset (no history: 1) and the
// distance past which nothing is denoised. NRD's motion (IN_MV) is in render pixels, previous minus current.
@nodrops declare function Donut_SetNrdCommon(nrd: NrdHandle, worldToView: Ref<f32>, viewToClip: Ref<f32>, jitterX: number,
    jitterY: number, width: int, height: int, frameIndex: int, reset: int, denoisingRange: number): void;
// SIGMA's light: the direction to the sun (world).
@nodrops declare function Donut_SetNrdSigma(nrd: NrdHandle, lightX: number, lightY: number, lightZ: number): void;
// The texture in one of NRD's slots (an nrd::ResourceType value of NRD's Include/NRDDescs.h).
@nodrops declare function Donut_SetNrdResource(nrd: NrdHandle, resourceType: int, texture: TextureHandle): void;
// Records the denoisers of the mask with the view and slots set. 1 if recorded, 0 (the slot in the log) if a slot a
// dispatch needs isn't set.
@nodrops declare function Donut_DenoiseNrd(nrd: NrdHandle, commandList: CommandListHandle, denoisers: int): int;
