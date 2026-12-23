// nri_openxr.cpp's side of nri_interop: what Nri_CreateDevice adds for OpenXR.
#pragma once

#include <cstdint>

#include "NRI.h"

struct GLFWwindow;

// The Vulkan instance and device extensions the OpenXR runtime asked for (Nri_XrCreateInstance), for the
// device Nri_CreateDevice makes next: none without an OpenXR instance.
void NriXr_VulkanExtensions(const char* const** instance, uint32_t* instanceNum, const char* const** device, uint32_t* deviceNum);

// Asks the OpenXR runtime which GPU the headset is on, before the device is made: true with its uid (as NRI's
// AdapterDesc has it), false without an OpenXR instance or an answer.
bool NriXr_WantedAdapter(nri::Uid_t* uid);

// Whether the Vulkan device can present in the window without waiting for the monitor, as an NRI swap chain without
// v-sync does (IMMEDIATE); NRI falls back to waiting otherwise. Before the window's swap chain is made.
bool NriXr_PresentsUnsynced(nri::Device* device, GLFWwindow* window);
