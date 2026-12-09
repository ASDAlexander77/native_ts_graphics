// The Vulkan half of core/fsr.cpp: the FSR SDK's D3D12 and Vulkan headers declare the same callback types
// differently, so they can't share a file. The backend description and textures as the upscaler's resources.

#if defined(_WIN32) && defined(DONUT_WITH_FSR_SDK)
#include <nvrhi/nvrhi.h>
#include <nvrhi/vulkan.h>
#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>
#include <ffx_api.h>
#include <vk/ffx_api_vk.h>

// A Vulkan backend description (core/fsr.cpp frees it with FsrDestroyVkBackend); null without vkGetDeviceProcAddr.
ffxApiHeader* FsrCreateVkBackend(nvrhi::IDevice* device, void* getDeviceProcAddr)
{
    if (!getDeviceProcAddr)
        return nullptr;
    auto* desc = new ffxCreateBackendVKDesc{};
    desc->header.type = FFX_API_CREATE_CONTEXT_DESC_TYPE_BACKEND_VK;
    desc->deviceContext.vkDevice = device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
    desc->deviceContext.vkPhysicalDevice = device->getNativeObject(nvrhi::ObjectTypes::VK_PhysicalDevice);
    desc->deviceContext.vkDeviceProcAddr = reinterpret_cast<PFN_vkGetDeviceProcAddr>(getDeviceProcAddr);
    return &desc->header;
}

void FsrDestroyVkBackend(ffxApiHeader* backend)
{
    delete reinterpret_cast<ffxCreateBackendVKDesc*>(backend);
}

// What ffxQueryDescGetVersions takes as the device: the backend's VkDeviceContext.
void* FsrVkDeviceContext(ffxApiHeader* backend)
{
    return &reinterpret_cast<ffxCreateBackendVKDesc*>(backend)->deviceContext;
}

// An NVRHI texture as the upscaler's resource, in `state`.
FfxApiResource FsrVkResource(nvrhi::ITexture* texture, uint32_t state)
{
    const nvrhi::TextureDesc& desc = texture->getDesc();
    VkImageCreateInfo info{ VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO };
    info.imageType = VK_IMAGE_TYPE_2D;
    info.format = nvrhi::vulkan::convertFormat(desc.format);
    info.extent = { desc.width, desc.height, 1 };
    info.mipLevels = desc.mipLevels;
    info.arrayLayers = 1;
    info.usage = desc.isUAV ? VK_IMAGE_USAGE_STORAGE_BIT : 0;
    VkImage image = texture->getNativeObject(nvrhi::ObjectTypes::VK_Image);
    return ffxApiGetResourceVK(reinterpret_cast<void*>(image), ffxApiGetImageResourceDescriptionVK(image, info, 0), state);
}
#endif
