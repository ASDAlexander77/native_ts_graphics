/// <reference path="../donut_handles.d.ts" />
// Direct3D 12's part of paging textures into video memory (examples/memory_management/paging_device.cpp, which only the examples
// that list it link; what to page is decided in examples/memory_management/paged_images.ts): reserved textures whose levels are
// backed by heaps made here, mapped and filled on a copy queue, made resident or evicted; the process's memory budget; and the
// events a paging thread waits for. A texture is the number Donut_AddPagedTexture gave it. Mips are heaps' owners: a standard
// level each, and one more, the standard levels' count, for all the packed ones.

// Handles of the module's objects (see donut_handles.d.ts).
@cpp declare class PagingDeviceHandle { private readonly __pagingDevice: index; }

// device: the app's (Donut_GetNvrhiDevice). Null if it isn't a D3D12 one with tiled resources.
@nodrops declare function Donut_CreatePagingDevice(device: Opaque): PagingDeviceHandle | null;
// Waits for the graphics queue's frames to finish, then frees it. No thread may use it any more; call it before the app's end.
@nodrops declare function Donut_DestroyPagingDevice(pagingDevice: PagingDeviceHandle): void;
// Adds a reserved texture of nothing yet, of a DXGI_FORMAT (28 RGBA8, 71 BC1). Its number, -1 on failure.
@nodrops declare function Donut_AddPagedTexture(pagingDevice: PagingDeviceHandle, width: int, height: int, levels: int, dxgiFormat: int): int;
// NVRHI's handle for it, the paging device's: don't release it.
@nodrops declare function Donut_GetPagedTexture(pagingDevice: PagingDeviceHandle, texture: int): TextureHandle;
// Its levels with tiles of their own, the packed ones after them, the tiles those share, and a standard level's tiles.
@nodrops declare function Donut_GetStandardMipCount(pagingDevice: PagingDeviceHandle, texture: int): int;
@nodrops declare function Donut_GetPackedMipCount(pagingDevice: PagingDeviceHandle, texture: int): int;
@nodrops declare function Donut_GetPackedMipTileCount(pagingDevice: PagingDeviceHandle, texture: int): int;
@nodrops declare function Donut_GetMipTilesWide(pagingDevice: PagingDeviceHandle, texture: int, mip: int): int;
@nodrops declare function Donut_GetMipTilesHigh(pagingDevice: PagingDeviceHandle, texture: int, mip: int): int;
// Makes a mip's next heap, resident; 0 on failure.
@nodrops declare function Donut_AddMipHeap(pagingDevice: PagingDeviceHandle, texture: int, mip: int, byteSize: int): int;
// Maps so many tiles, from tile x, y of a mip on, to the start of its heap.
@nodrops declare function Donut_MapMipTiles(pagingDevice: PagingDeviceHandle, texture: int, mip: int, x: int, y: int, tiles: int, heap: int): void;
// MakeResident (0 on failure) and Evict of one of a mip's heaps.
@nodrops declare function Donut_MakeMipHeapResident(pagingDevice: PagingDeviceHandle, texture: int, mip: int, heap: int): int;
@nodrops declare function Donut_EvictMipHeap(pagingDevice: PagingDeviceHandle, texture: int, mip: int, heap: int): int;
// Memory to write a level into, null on failure; its rows (of texels or blocks) and their distance and size in bytes.
@nodrops declare function Donut_BeginLevelUpload(pagingDevice: PagingDeviceHandle, texture: int, level: int): Ref<u8> | null;
@nodrops declare function Donut_GetLevelUploadRowCount(pagingDevice: PagingDeviceHandle): int;
@nodrops declare function Donut_GetLevelUploadRowPitch(pagingDevice: PagingDeviceHandle): int;
@nodrops declare function Donut_GetLevelUploadRowSize(pagingDevice: PagingDeviceHandle): int;
// Copies what was written into the level, and waits until it's there; 0 on failure.
@nodrops declare function Donut_FinishLevelUpload(pagingDevice: PagingDeviceHandle): int;
// The process's local video memory in use and its budget (bytes); -1 if they can't be told.
@nodrops declare function Donut_GetVideoMemoryUsage(pagingDevice: PagingDeviceHandle): number;
@nodrops declare function Donut_GetVideoMemoryBudget(pagingDevice: PagingDeviceHandle): number;
// Marks the end of a frame (numbered from 1 on) on the graphics queue; the last marked one that finished; waits for one to
// (0 if woken to stop first).
@nodrops declare function Donut_MarkFrameEnd(pagingDevice: PagingDeviceHandle, frame: int): void;
@nodrops declare function Donut_GetFinishedFrame(pagingDevice: PagingDeviceHandle): int;
@nodrops declare function Donut_WaitForFrame(pagingDevice: PagingDeviceHandle, frame: int): int;
// The paging thread's sleep (timeoutMs -1: as long as it takes) and what ended it: 0 the time, 1 Donut_WakeForWork, 2 a change
// of the budget, 3 Donut_WakeToStop (from then on always).
@nodrops declare function Donut_WaitForWork(pagingDevice: PagingDeviceHandle, timeoutMs: int): int;
@nodrops declare function Donut_WakeForWork(pagingDevice: PagingDeviceHandle): void;
@nodrops declare function Donut_WakeToStop(pagingDevice: PagingDeviceHandle): void;
