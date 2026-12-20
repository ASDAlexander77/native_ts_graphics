// nri_openxr.cpp's side of nri_interop: what Nri_CreateDevice adds for OpenXR.
#pragma once

#include <cstdint>

// The Vulkan instance and device extensions the OpenXR runtime asked for (Nri_XrCreateInstance), for the
// device Nri_CreateDevice makes next: none without an OpenXR instance.
void NriXr_VulkanExtensions(const char* const** instance, uint32_t* instanceNum, const char* const** device, uint32_t* deviceNum);
