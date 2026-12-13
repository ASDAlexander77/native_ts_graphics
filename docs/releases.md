[← README](../README.md)

# Releases

Pushing a `v*` tag runs `.github/workflows/release.yml`: every example is built in Release on Windows
x64 and Linux x64 (Ubuntu 24.04, GCC 14), under each memory model (`gc`, `rc`, `own`), once as the
`base` build and once per NVIDIA SDK family, and the archives
(`native_ts_graphics-<tag>-<os>-x64-<variant>-<mm>.zip` / `.tar.gz`, made by `tools/package_release.py`
from `bin/`) are published as the tag's GitHub release. Running the workflow by hand, or a pull request
that edits it, builds the same archives as workflow artifacts only.

| Variant | Adds | Platforms |
| --- | --- | --- |
| `base` | every example, no NVIDIA SDK code (`WITH_OMM_SDK=OFF`) | Windows, Linux |
| `omm` | `opacity_micromaps -bake` (Opacity Micro-Map SDK) | Windows |
| `dlss` | DLSS in `feature_demo` (and DLSS 5 / DLSS-NR on Windows) | Windows, Linux |
| `streamline` | `streamline_demo` | Windows |
| `rtxcr`, `rtxdi`, `rtxmg` | that RTX SDK's example(s), checked out from `external/` without assets | Windows, Linux |
| `rtxpt` | `rtxpt` (its sources are Windows-only) | Windows |

Every archive but `base` contains software under the NVIDIA RTX SDKs License (or the SDK's own
license): it carries `NOTICE.txt` (`tools/release/NVIDIA_NOTICE.txt`) and the license files of every
SDK and library the build fetched under `licenses/`. Under `own`, the SDK variants build with
`TSLANG_OWN_MEMORY_MODEL_FALLBACK=count`. The Linux executables need the system's Vulkan loader and
libcurl (`libvulkan1`, `libcurl4`), and `rtxmg_demo` TBB (`libtbb12`).
