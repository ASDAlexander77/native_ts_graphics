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
// jitter the scene was drawn with (render pixels), the render size, the frame's index (one more every frame), reset (no
// history: 1), the distance past which nothing is denoised and the scene's milliseconds since the last frame (NRD weighs
// the motion by them; 0: the wall clock's). NRD's motion (IN_MV) is in render pixels, previous minus current.
@nodrops declare function Donut_SetNrdCommon(nrd: NrdHandle, worldToView: Ref<f32>, viewToClip: Ref<f32>, jitterX: number,
    jitterY: number, width: int, height: int, frameIndex: int, reset: int, denoisingRange: number, frameMilliseconds: number): void;
// SIGMA's light: the direction to the sun (world).
@nodrops declare function Donut_SetNrdSigma(nrd: NrdHandle, lightX: number, lightY: number, lightZ: number): void;
// ReBLUR's hit distance normalization (ReblurSettings::hitDistanceParameters A, B, C), the same the caller's
// REBLUR_FrontEnd_GetNormHitDist uses. Its outputs' .w is then the history length in frames.
@nodrops declare function Donut_SetNrdReblur(nrd: NrdHandle, hitA: number, hitB: number, hitC: number): void;
// IN_MV's third component is the view Z's change, previous minus current (NRD's 2.5D motion: moving surfaces keep their
// history), with on != 0; else the motion is 2D.
@nodrops declare function Donut_SetNrdMotionViewZ(nrd: NrdHandle, on: int): void;
// ReBLUR's budget: its history at most maxFrames frames (5..63: the history fix's 3 frames under the fast history) and its pre-pass blur (prepass 0: none).
@nodrops declare function Donut_SetNrdReblurBudget(nrd: NrdHandle, maxFrames: int, prepass: int): void;
// The world's origin moved by (x, y, z) since the last Donut_SetNrdCommon (a floating origin's step): the previous view
// is put in the new coordinates, so the history carries on.
@nodrops declare function Donut_ShiftNrdOrigin(nrd: NrdHandle, x: number, y: number, z: number): void;
// The texture in one of NRD's slots (an nrd::ResourceType value of NRD's Include/NRDDescs.h).
@nodrops declare function Donut_SetNrdResource(nrd: NrdHandle, resourceType: int, texture: TextureHandle): void;
// Records the denoisers of the mask with the view and slots set. 1 if recorded, 0 (the slot in the log) if a slot a
// dispatch needs isn't set.
@nodrops declare function Donut_DenoiseNrd(nrd: NrdHandle, commandList: CommandListHandle, denoisers: int): int;
