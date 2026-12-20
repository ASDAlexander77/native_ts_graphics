# Included by zstd's project() (CMAKE_PROJECT_zstd_INCLUDE_BEFORE in the top-level CMakeLists.txt),
# in zstd's policy scope, before it enables ASM. See there.
# CMP0194 exists from CMake 4.1 on; older CMake (the Linux runners) doesn't know it and has the OLD behavior.
if(POLICY CMP0194)
    cmake_policy(SET CMP0194 OLD)
endif()
