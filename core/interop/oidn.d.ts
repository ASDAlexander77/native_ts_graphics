/// <reference path="../donut_handles.d.ts" />
// Intel Open Image Denoise (examples/rtxpt/oidn.cpp)

// Handles of the module's objects (see donut_handles.d.ts).
@cpp declare class OidnHandle { private readonly __oidn: index; }

// The images of a filter, 3 floats a pixel, rows from the top without padding.
enum OidnImage {
    // Linear HDR colour.
    Color = 0,
    // 0 to 1.
    Albedo = 1,
    // World or view space, -1 to 1.
    Normal = 2,
    // The denoised colour.
    Output = 3
}

// Open Image Denoise (examples/rtxpt/oidn.cpp, linked only into the examples that list it) on the fastest device it
// finds: a GPU (CUDA, HIP, SYCL) or the CPU. Null, with the reason in the log, without its DLLs in oidn/ beside the
// executable (a build without WITH_OIDN) or a device. Free it with Donut_DestroyOidn.
@nodrops declare function Donut_CreateOidn(): OidnHandle | null;
@nodrops declare function Donut_DestroyOidn(oidn: OidnHandle): void;
// The device's name and type, e.g. "NVIDIA GeForce RTX 5080 (CUDA)".
@nodrops declare function Donut_GetOidnDeviceName(oidn: OidnHandle): string;
// Makes the images width x height. False (the reason in the log) if there isn't the memory.
@nodrops declare function Donut_ResizeOidn(oidn: OidnHandle, width: int, height: int): boolean;
// An image's memory, width * height * 12 bytes, to fill before Donut_ExecuteOidn or to read after it; valid until the
// next Donut_ResizeOidn.
@nodrops declare function Donut_GetOidnImage(oidn: OidnHandle, image: OidnImage): Opaque;
// Denoises Color into Output guided by Albedo and Normal, which it takes as noise-free, and waits for it. False (the
// reason in the log) on failure.
@nodrops declare function Donut_ExecuteOidn(oidn: OidnHandle): boolean;
