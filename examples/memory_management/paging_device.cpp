// Direct3D 12's and DXGI's part of paging textures into video memory, which NVRHI has nothing for: reserved
// (tiled) textures, the heaps behind their mips, residency (MakeResident, Evict), the process's memory
// budget, a copy queue, and the events a paging thread waits for. What is paged, when and with what is
// decided in paged_images.ts; Donut_* (core/interop/paging_device.d.ts; paging_device.ts wraps them as
// PagingDevice).
//
// The textures are created in the COMMON state and never transitioned: the copy queue's writes and
// the graphics queue's reads promote the levels they touch implicitly (and they decay back), each
// queue touching levels the other doesn't, which NVRHI is told nothing about (the handles it gets
// are in a ShaderResource state it keeps).

#include <nvrhi/nvrhi.h>

#ifdef _WIN32
#include <d3d12.h>
#include <dxgi1_4.h>
#include <wrl/client.h>

#include <cstdint>
#include <cstdio>
#include <memory>
#include <vector>

#include "../../core/donut_api.h"

using Microsoft::WRL::ComPtr;

namespace
{
    constexpr UINT MAX_MIP_COUNT = 16;

    struct PagedTexture
    {
        ComPtr<ID3D12Resource> resource;
        nvrhi::TextureHandle texture;
        D3D12_PACKED_MIP_INFO packed{};
        D3D12_SUBRESOURCE_TILING tilings[MAX_MIP_COUNT]{};
        std::vector<ComPtr<ID3D12Heap>> heaps[MAX_MIP_COUNT];
    };

    enum Woken
    {
        WOKEN_Timeout,
        WOKEN_Work,
        WOKEN_Budget,
        WOKEN_Stop,
    };

    struct Event
    {
        HANDLE handle;
        explicit Event(bool manualReset) : handle(CreateEventW(nullptr, manualReset, FALSE, nullptr)) {}
        ~Event() { CloseHandle(handle); }
        Event(const Event&) = delete;
        Event& operator=(const Event&) = delete;
    };
}

struct PagingDevice
{
    nvrhi::DeviceHandle nvrhiDevice;
    ComPtr<ID3D12Device> device;
    ComPtr<ID3D12CommandQueue> graphicsQueue;
    ComPtr<IDXGIAdapter3> adapter;
    std::vector<std::unique_ptr<PagedTexture>> textures;

    ComPtr<ID3D12CommandQueue> copyQueue;
    ComPtr<ID3D12CommandAllocator> copyAllocator;
    ComPtr<ID3D12GraphicsCommandList> copyList;
    ComPtr<ID3D12Fence> copyFence;
    uint64_t copyFenceValue = 0;
    Event copyDone{ false };

    ComPtr<ID3D12Resource> uploadBuffer;
    PagedTexture* uploadTexture = nullptr;
    UINT uploadLevel = 0;
    D3D12_PLACED_SUBRESOURCE_FOOTPRINT uploadLayout{};
    UINT uploadRowCount = 0;
    UINT64 uploadRowSize = 0;

    ComPtr<ID3D12Fence> frameFence;
    uint64_t lastFrame = 0;
    Event frameDone{ false };

    Event work{ false };
    Event budgetChanged{ false };
    Event stop{ true };
    DWORD budgetCookie = 0;
    bool budgetRegistered = false;

    bool Init(nvrhi::IDevice* appDevice)
    {
        nvrhiDevice = appDevice;
        if (nvrhiDevice->getGraphicsAPI() != nvrhi::GraphicsAPI::D3D12)
            return false;
        device = static_cast<ID3D12Device*>(nvrhiDevice->getNativeObject(nvrhi::ObjectTypes::D3D12_Device).pointer);
        graphicsQueue = static_cast<ID3D12CommandQueue*>(
            nvrhiDevice->getNativeQueue(nvrhi::ObjectTypes::D3D12_CommandQueue, nvrhi::CommandQueue::Graphics).pointer);
        D3D12_FEATURE_DATA_D3D12_OPTIONS options = {};
        if (FAILED(device->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS, &options, sizeof(options)))
            || options.TiledResourcesTier == D3D12_TILED_RESOURCES_TIER_NOT_SUPPORTED)
        {
            fprintf(stderr, "The device has no tiled resources\n");
            return false;
        }

        // The adapter, for its memory budget.
        ComPtr<IDXGIFactory4> factory;
        if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))
            || FAILED(factory->EnumAdapterByLuid(device->GetAdapterLuid(), IID_PPV_ARGS(&adapter))))
            return false;

        D3D12_COMMAND_QUEUE_DESC queueDesc = {};
        queueDesc.Type = D3D12_COMMAND_LIST_TYPE_COPY;
        if (FAILED(device->CreateCommandQueue(&queueDesc, IID_PPV_ARGS(&copyQueue)))
            || FAILED(device->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_COPY, IID_PPV_ARGS(&copyAllocator)))
            || FAILED(device->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_COPY, copyAllocator.Get(), nullptr, IID_PPV_ARGS(&copyList)))
            || FAILED(device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&copyFence)))
            || FAILED(device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&frameFence))))
            return false;
        copyQueue->SetName(L"Paging copy queue");
        budgetRegistered = SUCCEEDED(adapter->RegisterVideoMemoryBudgetChangeNotificationEvent(budgetChanged.handle, &budgetCookie));
        return true;
    }

    ~PagingDevice()
    {
        if (budgetRegistered)
            adapter->UnregisterVideoMemoryBudgetChangeNotification(budgetCookie);
        // The GPU done with the frames that drew from the textures.
        if (frameFence)
        {
            graphicsQueue->Signal(frameFence.Get(), ++lastFrame);
            frameFence->SetEventOnCompletion(lastFrame, frameDone.handle);
            WaitForSingleObject(frameDone.handle, INFINITE);
        }
    }

    int AddTexture(UINT width, UINT height, UINT levels, DXGI_FORMAT format)
    {
        auto t = std::make_unique<PagedTexture>();
        D3D12_RESOURCE_DESC desc = {};
        desc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
        desc.Width = width;
        desc.Height = height;
        desc.DepthOrArraySize = 1;
        desc.MipLevels = UINT16(levels);
        desc.Format = format;
        desc.SampleDesc.Count = 1;
        desc.Layout = D3D12_TEXTURE_LAYOUT_64KB_UNDEFINED_SWIZZLE;
        if (levels > MAX_MIP_COUNT
            || FAILED(device->CreateReservedResource(&desc, D3D12_RESOURCE_STATE_COMMON, nullptr, IID_PPV_ARGS(&t->resource))))
        {
            fprintf(stderr, "Failed to create a reserved resource (%u x %u, %u levels)\n", width, height, levels);
            return -1;
        }
        UINT numTilings = MAX_MIP_COUNT;
        device->GetResourceTiling(t->resource.Get(), nullptr, &t->packed, nullptr, &numTilings, 0, t->tilings);

        nvrhi::TextureDesc textureDesc;
        textureDesc.width = width;
        textureDesc.height = height;
        textureDesc.mipLevels = levels;
        textureDesc.format = format == DXGI_FORMAT_BC1_UNORM ? nvrhi::Format::BC1_UNORM : nvrhi::Format::RGBA8_UNORM;
        textureDesc.dimension = nvrhi::TextureDimension::Texture2D;
        textureDesc.initialState = nvrhi::ResourceStates::ShaderResource;
        textureDesc.keepInitialState = true;
        textureDesc.debugName = "Paged image";
        t->texture = nvrhiDevice->createHandleForNativeTexture(nvrhi::ObjectTypes::D3D12_Resource, t->resource.Get(), textureDesc);
        if (!t->texture)
            return -1;
        textures.push_back(std::move(t));
        return int(textures.size()) - 1;
    }

    uint8_t* BeginUpload(PagedTexture* t, UINT level)
    {
        const D3D12_RESOURCE_DESC desc = t->resource->GetDesc();
        UINT64 totalBytes = 0;
        device->GetCopyableFootprints(&desc, level, 1, 0, &uploadLayout, &uploadRowCount, &uploadRowSize, &totalBytes);
        D3D12_HEAP_PROPERTIES uploadHeap = {};
        uploadHeap.Type = D3D12_HEAP_TYPE_UPLOAD;
        D3D12_RESOURCE_DESC bufferDesc = {};
        bufferDesc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
        bufferDesc.Width = totalBytes;
        bufferDesc.Height = 1;
        bufferDesc.DepthOrArraySize = 1;
        bufferDesc.MipLevels = 1;
        bufferDesc.SampleDesc.Count = 1;
        bufferDesc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
        uint8_t* data = nullptr;
        const D3D12_RANGE readRange = { 0, 0 };
        if (FAILED(device->CreateCommittedResource(&uploadHeap, D3D12_HEAP_FLAG_NONE, &bufferDesc,
                D3D12_RESOURCE_STATE_GENERIC_READ, nullptr, IID_PPV_ARGS(uploadBuffer.ReleaseAndGetAddressOf())))
            || FAILED(uploadBuffer->Map(0, &readRange, reinterpret_cast<void**>(&data))))
        {
            fprintf(stderr, "Failed to create an upload buffer\n");
            return nullptr;
        }
        uploadTexture = t;
        uploadLevel = level;
        return data + uploadLayout.Offset;
    }

    bool FinishUpload()
    {
        uploadBuffer->Unmap(0, nullptr);
        D3D12_TEXTURE_COPY_LOCATION dst = {};
        dst.pResource = uploadTexture->resource.Get();
        dst.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
        dst.SubresourceIndex = uploadLevel;
        D3D12_TEXTURE_COPY_LOCATION src = {};
        src.pResource = uploadBuffer.Get();
        src.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
        src.PlacedFootprint = uploadLayout;
        copyList->CopyTextureRegion(&dst, 0, 0, 0, &src, nullptr);
        if (FAILED(copyList->Close()))
            return false;
        ID3D12CommandList* lists[] = { copyList.Get() };
        copyQueue->ExecuteCommandLists(1, lists);
        copyQueue->Signal(copyFence.Get(), ++copyFenceValue);
        if (copyFence->GetCompletedValue() < copyFenceValue)
        {
            copyFence->SetEventOnCompletion(copyFenceValue, copyDone.handle);
            WaitForSingleObject(copyDone.handle, INFINITE);
        }
        copyAllocator->Reset();
        copyList->Reset(copyAllocator.Get(), nullptr);
        uploadBuffer.Reset();
        return true;
    }

    bool QueryMemory(DXGI_QUERY_VIDEO_MEMORY_INFO& info)
    {
        return SUCCEEDED(adapter->QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &info));
    }
};

extern "C"
{
    DONUT_API PagingDevice* Donut_CreatePagingDevice(void* device)
    {
        auto pagingDevice = std::make_unique<PagingDevice>();
        return pagingDevice->Init(static_cast<nvrhi::IDevice*>(device)) ? pagingDevice.release() : nullptr;
    }

    DONUT_API void Donut_DestroyPagingDevice(PagingDevice* pagingDevice)
    {
        delete pagingDevice;
    }

    DONUT_API int Donut_AddPagedTexture(PagingDevice* pagingDevice, int width, int height, int levels, int dxgiFormat)
    {
        return pagingDevice->AddTexture(UINT(width), UINT(height), UINT(levels), DXGI_FORMAT(dxgiFormat));
    }

    DONUT_API nvrhi::ITexture* Donut_GetPagedTexture(PagingDevice* pagingDevice, int texture)
    {
        return pagingDevice->textures[texture]->texture;
    }

    DONUT_API int Donut_GetStandardMipCount(PagingDevice* pagingDevice, int texture)
    {
        return pagingDevice->textures[texture]->packed.NumStandardMips;
    }

    DONUT_API int Donut_GetPackedMipCount(PagingDevice* pagingDevice, int texture)
    {
        return pagingDevice->textures[texture]->packed.NumPackedMips;
    }

    DONUT_API int Donut_GetPackedMipTileCount(PagingDevice* pagingDevice, int texture)
    {
        return int(pagingDevice->textures[texture]->packed.NumTilesForPackedMips);
    }

    DONUT_API int Donut_GetMipTilesWide(PagingDevice* pagingDevice, int texture, int mip)
    {
        return int(pagingDevice->textures[texture]->tilings[mip].WidthInTiles);
    }

    DONUT_API int Donut_GetMipTilesHigh(PagingDevice* pagingDevice, int texture, int mip)
    {
        return int(pagingDevice->textures[texture]->tilings[mip].HeightInTiles);
    }

    DONUT_API int Donut_AddMipHeap(PagingDevice* pagingDevice, int texture, int mip, int byteSize)
    {
        D3D12_HEAP_DESC heapDesc = {};
        heapDesc.SizeInBytes = UINT64(byteSize);
        heapDesc.Properties.Type = D3D12_HEAP_TYPE_DEFAULT;
        heapDesc.Flags = D3D12_HEAP_FLAG_DENY_RT_DS_TEXTURES | D3D12_HEAP_FLAG_DENY_BUFFERS;
        ComPtr<ID3D12Heap> heap;
        if (FAILED(pagingDevice->device->CreateHeap(&heapDesc, IID_PPV_ARGS(&heap))))
            return 0;
        pagingDevice->textures[texture]->heaps[mip].push_back(heap);
        return 1;
    }

    DONUT_API void Donut_MapMipTiles(PagingDevice* pagingDevice, int texture, int mip, int x, int y, int tiles, int heap)
    {
        PagedTexture& t = *pagingDevice->textures[texture];
        D3D12_TILED_RESOURCE_COORDINATE coordinates = {};
        coordinates.Subresource = UINT(mip);
        coordinates.X = UINT(x);
        coordinates.Y = UINT(y);
        D3D12_TILE_REGION_SIZE regionSize = {};
        regionSize.NumTiles = UINT(tiles);
        const D3D12_TILE_RANGE_FLAGS rangeFlags = D3D12_TILE_RANGE_FLAG_NONE;
        const UINT rangeOffset = 0;
        const UINT rangeCount = UINT(tiles);
        pagingDevice->copyQueue->UpdateTileMappings(t.resource.Get(), 1, &coordinates, &regionSize, t.heaps[mip][heap].Get(), 1,
            &rangeFlags, &rangeOffset, &rangeCount, D3D12_TILE_MAPPING_FLAG_NO_HAZARD);
    }

    DONUT_API int Donut_MakeMipHeapResident(PagingDevice* pagingDevice, int texture, int mip, int heap)
    {
        ID3D12Pageable* pageable = pagingDevice->textures[texture]->heaps[mip][heap].Get();
        return SUCCEEDED(pagingDevice->device->MakeResident(1, &pageable)) ? 1 : 0;
    }

    DONUT_API int Donut_EvictMipHeap(PagingDevice* pagingDevice, int texture, int mip, int heap)
    {
        ID3D12Pageable* pageable = pagingDevice->textures[texture]->heaps[mip][heap].Get();
        return SUCCEEDED(pagingDevice->device->Evict(1, &pageable)) ? 1 : 0;
    }

    DONUT_API uint8_t* Donut_BeginLevelUpload(PagingDevice* pagingDevice, int texture, int level)
    {
        return pagingDevice->BeginUpload(pagingDevice->textures[texture].get(), UINT(level));
    }

    DONUT_API int Donut_GetLevelUploadRowCount(PagingDevice* pagingDevice)
    {
        return int(pagingDevice->uploadRowCount);
    }

    DONUT_API int Donut_GetLevelUploadRowPitch(PagingDevice* pagingDevice)
    {
        return int(pagingDevice->uploadLayout.Footprint.RowPitch);
    }

    DONUT_API int Donut_GetLevelUploadRowSize(PagingDevice* pagingDevice)
    {
        return int(pagingDevice->uploadRowSize);
    }

    DONUT_API int Donut_FinishLevelUpload(PagingDevice* pagingDevice)
    {
        return pagingDevice->FinishUpload() ? 1 : 0;
    }

    DONUT_API double Donut_GetVideoMemoryUsage(PagingDevice* pagingDevice)
    {
        DXGI_QUERY_VIDEO_MEMORY_INFO info{};
        return pagingDevice->QueryMemory(info) ? double(info.CurrentUsage) : -1.0;
    }

    DONUT_API double Donut_GetVideoMemoryBudget(PagingDevice* pagingDevice)
    {
        DXGI_QUERY_VIDEO_MEMORY_INFO info{};
        return pagingDevice->QueryMemory(info) ? double(info.Budget) : -1.0;
    }

    DONUT_API void Donut_MarkFrameEnd(PagingDevice* pagingDevice, int frame)
    {
        pagingDevice->lastFrame = uint64_t(frame);
        pagingDevice->graphicsQueue->Signal(pagingDevice->frameFence.Get(), pagingDevice->lastFrame);
    }

    DONUT_API int Donut_GetFinishedFrame(PagingDevice* pagingDevice)
    {
        return int(pagingDevice->frameFence->GetCompletedValue());
    }

    DONUT_API int Donut_WaitForFrame(PagingDevice* pagingDevice, int frame)
    {
        pagingDevice->frameFence->SetEventOnCompletion(uint64_t(frame), pagingDevice->frameDone.handle);
        const HANDLE handles[] = { pagingDevice->frameDone.handle, pagingDevice->stop.handle };
        return WaitForMultipleObjects(2, handles, FALSE, INFINITE) == WAIT_OBJECT_0 ? 1 : 0;
    }

    DONUT_API int Donut_WaitForWork(PagingDevice* pagingDevice, int timeoutMs)
    {
        const HANDLE handles[] = { pagingDevice->stop.handle, pagingDevice->work.handle, pagingDevice->budgetChanged.handle };
        switch (WaitForMultipleObjects(3, handles, FALSE, timeoutMs < 0 ? INFINITE : DWORD(timeoutMs)))
        {
        case WAIT_OBJECT_0:
            return WOKEN_Stop;
        case WAIT_OBJECT_0 + 1:
            return WOKEN_Work;
        case WAIT_OBJECT_0 + 2:
            return WOKEN_Budget;
        }
        return WOKEN_Timeout;
    }

    DONUT_API void Donut_WakeForWork(PagingDevice* pagingDevice)
    {
        SetEvent(pagingDevice->work.handle);
    }

    DONUT_API void Donut_WakeToStop(PagingDevice* pagingDevice)
    {
        SetEvent(pagingDevice->stop.handle);
    }
}
#endif
