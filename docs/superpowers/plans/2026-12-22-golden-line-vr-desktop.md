# golden_line_nri_vr: the desktop side of SteamVR. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a PC, `golden_line_nri_vr -vk -vr` runs at desktop quality on the GPU the headset asks for, shows the left eye in its window, and starts from one script.

**Architecture:** The options block gets the new defaults. `nri_openxr.cpp` asks the runtime for its GPU on a short-lived Vulkan instance, and `Nri_CreateDevice` picks NRI's adapter by that GPU's LUID or UUID. A new module, `golden_line_nri_vr_mirror.ts`, tone-maps the left eye into its own window-sized texture within the headset's frame. After the headset's frame has ended, it copies that texture to the window in a separate submission.

**Tech Stack:** tslang TypeScript, C++ (OpenXR 1.0 `XR_KHR_vulkan_enable`, Vulkan, NRI, GLFW), CMake/CTest, Python 3.

**Spec:** `docs/superpowers/specs/2026-12-22-golden-line-steamvr-design.md`: its **Settings**, **Mirror**, **GPU**, **Starting it** and **Docs** parts, the second of its two PRs. The first is merged (#414).

## Global Constraints

- On the desktop, `-vr` takes the full settings at `-scale 1` of the runtime's recommended size. `-mobile` gives the Quest's: the mobile settings at scale 0.6. On Android nothing changes: mobile settings, 0.6, no mirror.
- With `-vr`, `-scale` goes from 0.25 to 2 and never past the runtime's largest image. Without `-vr` it stays 0.25 to 1.
- The headset's submission never waits for the window: no window semaphore on it, and the window's swapchain has no v-sync.
- A failure in the mirror (no image to acquire, no pipeline) costs the mirror, never the ride.
- `golden_line` and `golden_line_nri` don't change. No shader changes.
- Automated runs are headless on the stub runtime. None starts SteamVR, and none shows a window.
- `core/nri.ts` is generated: change `core/nri/nri_interop.d.ts` and run `python tools/gen_nri_classes.py`.
- It must build with `-mm` gc, rc and own. A new `.ts` file needs a CMake re-run before it links.
- Branch `golden-line-vr-steamvr` from `origin/main`. The user's own changes (`run_jit_golden_line.bat`, `external/Donut`) are never committed.

## One departure from the spec, for approval

The spec says a resized window must not stop the headset's frames. Windows runs its own loop while a title bar or an edge is held, and GLFW's event call doesn't return until it is let go. During that time the app sends no new frames, and what the headset shows is up to SteamVR. This plan accepts that: frames go on as soon as the mouse is released. Avoiding it means moving rendering to another thread, which is a change to every NRI example's loop. Minimising, restoring and the size change itself are handled.

## Review Focus

1. **The window minimised during the ride.** Expected: the headset's frames go on, and the mirror comes back on restoring. The frame function waits for events while a resizable window has no area, so today this would freeze the headset. Task 3 (`vr_mirror_minimised`) covers the mirror's part; the wait itself can't run with a hidden window, so it is on the headset checklist.
2. **The right eye, or the wrong frame, in the mirror.** Expected: the left eye of the same frame, fade included. Pinned in Task 3 (every pixel compared, and the black test).
3. **A laptop whose default GPU isn't the headset's.** Expected: the ride runs on the headset's. Pinned in Task 2 (`gpu=1`).
4. **A runtime that can't answer the GPU question early.** Expected: the adapter is chosen as before, and a mismatch names both GPUs. Pinned in Task 2 (`gpu=1;gpu_early_fail=1`).
5. **`-scale 2` on a headset with large images.** Expected: clamped to the runtime's maximum, not a failed swapchain. Pinned in Task 1 (`max_size=600`).

---

### Task 1: Desktop settings by default

**Files:**
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr.ts` (the args block that starts `if (this.vr)`, `createXr`), `core/nri/nri_openxr.cpp`, `core/nri/nri_interop.d.ts`, `core/nri.ts` (regenerated), `core/nri/openxr_stub.cpp`
- Test: `CMakeLists.txt`, after `golden_line_nri_vr.vr_black.vk`

**Interfaces:**
- Produces: `Nri.xrMaxWidth(): int`, `Nri.xrMaxHeight(): int` (`Nri_XrMaxWidth/Height`: the views' `maxImageRectWidth/Height`, after `Nri.xrCreateInstance`).
- Produces: the stub's key `max_size=<n>`: both maxima are `n` (by default twice the recommended 512).
- Produces: the console line `OpenXR: <n> images of <w> x <h> an eye, <desktop|mobile> settings`.

- [ ] **Step 1: Write the failing tests.** Add a CMake function `add_vr_line_test(name script line ARGN)`: the example with `-vk -vr -nosound -hiddenWindow 30` and `ARGN` on the stub, `PASS_REGULAR_EXPRESSION` the line, `FAIL_REGULAR_EXPRESSION "OpenXR stub: misuse"`, label `vk`, timeout 300. Escape the script's `;` as `add_vr_places_test` does.

| Test | Script | Arguments | Line |
| --- | --- | --- | --- |
| `vr_settings_default` | `ready_ms=200` | | `images of 512 x 512 an eye, desktop settings` |
| `vr_settings_mobile` | `ready_ms=200` | `-mobile` | `images of 307 x 307 an eye, mobile settings` |
| `vr_settings_mobile_scale` | `ready_ms=200` | `-mobile -scale 1` | `images of 512 x 512 an eye, mobile settings` |
| `vr_settings_supersampled` | `ready_ms=200` | `-scale 1.5` | `images of 768 x 768 an eye, desktop settings` |
| `vr_settings_max` | `ready_ms=200;max_size=600` | `-scale 2` | `images of 600 x 600 an eye, desktop settings` |

Also change `vr_stub_press_twice` to `press=20,23`. The fade runs on real time, and the heavier default settings would make its old gap of 6 frames less safe.

- [ ] **Step 2: Run them.** `ctest --test-dir build-release-rtx-own -j4 -R "vr_settings"`. Expected: 5 FAIL.
- [ ] **Step 3: Implement.** `-scale` is stored as given while parsing and clamped after the loop, by whether `vr` is on. With `-vr`, `mobile` is what the options left it as (its default is `Nri.isMobile()`), and an unset scale is 0.6 when `mobile` or on Android, else 1. `-desktop` on Android keeps today's result: full settings at 0.6. `createXr` clamps each side to the runtime's maximum, keeping the aspect: one factor for both.
- [ ] **Step 4: Fix the Quest build's include.** In `nri_openxr.cpp`, move `#include <cmath>` out of the `_WIN32` block to the other standard headers. #414 put it there, so elsewhere `fabsf` depends on another header bringing it in.
- [ ] **Step 5: Run.** The five tests and `ctest -j4 -R "golden_line_nri_vr\.vr_"`. Expected: all PASS. If a pose or fade test fails on time alone, say so in the ledger and give that test `-mobile`; don't loosen its checks.
- [ ] **Step 6: Commit.** `golden_line_nri_vr: desktop settings by default with -vr`

### Task 2: The GPU the headset asks for

**Files:**
- Modify: `core/nri/nri_openxr.cpp`, `core/nri/nri_openxr.h`, `core/nri/nri_interop.cpp` (`Nri_CreateDevice`), `core/nri/openxr_stub.cpp`
- Test: `CMakeLists.txt`, beside `openxr_nri.stub_no_input.vk`

**Interfaces:**
- Produces, in `nri_openxr.h`: `bool NriXr_WantedAdapter(nri::Uid_t* uid)`. True when `Nri_XrCreateInstance` has succeeded and the runtime has answered. `uid` is built as NRI's `ConstructUid` does: the LUID in `low` when valid, else the UUID's two halves.
- Produces: the stub's keys `gpu=<n>` (the GPU it names: the n-th by its present ranking, 0 the best, Microsoft's layered D3D12 devices left out) and `gpu_early_fail=1` (`xrGetVulkanGraphicsDeviceKHR` fails on its first call only). When there is no n-th GPU the stub prints `OpenXR stub: no GPU <n>` and names the best.
- Produces: the console line `OpenXR: the headset is on <GPU name>`.

- [ ] **Step 1: Write the failing tests,** both on `openxr_nri` (it only clears, so a weak GPU will do) with `SKIP_REGULAR_EXPRESSION "OpenXR stub: no GPU 1"`:
  - `openxr_nri.stub_gpu.vk`: `-vk -test`, script `ready_ms=200;gpu=1`. Passes on `OpenXR: the headset is on .*Test PASSED`.
  - `openxr_nri.stub_gpu_unanswered.vk`: the same with `;gpu_early_fail=1`. Passes on `OpenXR: the headset wants .+, not the device's .+`. A CTest skip expression is checked before the exit code, so the example's exit 77 needs no `SKIP_RETURN_CODE`.
- [ ] **Step 2: Run them.** `ctest --test-dir build-release-rtx-own -R "stub_gpu"`. Expected on this PC (RTX 5080 and Intel): 2 FAIL, the first with `the headset wants another GPU`.
- [ ] **Step 3: Implement `NriXr_WantedAdapter`.** Load the Vulkan loader at run time, as the stub does. Create an instance at API 1.1 with the runtime's instance extensions. Call `xrGetVulkanGraphicsRequirementsKHR`, then `xrGetVulkanGraphicsDeviceKHR`, read `VkPhysicalDeviceIDProperties` and the name, and destroy the instance on every path. Any failure returns false and prints one line. On Android return false without asking: there is one GPU.
- [ ] **Step 4: Use it in `Nri_CreateDevice`.** For Vulkan only. Enumerate up to 16 adapters instead of 2, so that a third GPU can be found, and take the one whose `uid` matches. The headset's choice wins over the command line's adapter index, because the session can't run on another. With no match, choose as now. Every other example must keep choosing the same adapter.
- [ ] **Step 5: Name both GPUs** in `Nri_XrCreateSession`'s mismatch message: `OpenXR: the headset wants <name>, not the device's <name>`.
- [ ] **Step 6: Run.** `ctest -j4 -R "openxr_nri\.|multiview_nri|basic_triangle_nri"`. Expected: all PASS, neither GPU test skipped on this PC.
- [ ] **Step 7: Commit.** `OpenXR: the device is made on the GPU the headset asks for`

### Task 3: The mirror

**Files:**
- Create: `examples/golden_line_nri_vr/golden_line_nri_vr_mirror.ts`, `tools/vr_mirror_minimise.py`
- Modify: `examples/golden_line_nri_vr/golden_line_nri_vr.ts` (options, `initialize`, `record`'s eye loop, `renderXrFrame`, `run`'s test check, `destroy`), `core/nri/nri_interop.cpp`, `core/nri/nri_interop.d.ts`, `core/nri.ts` (regenerated)
- Test: `CMakeLists.txt`

**Interfaces:**
- Consumes: Task 1's defaults (the stub's eye is 512 x 512 at scale 1).
- Produces, on `NriSample`:
  - `setSwapChainVsync(on: int)`: overrides the command line's v-sync for swapchains made after it, and only that. NRIFramework's own `m_Vsync` must stay as it is: it also decides how many frames are queued (2 with it, 3 without), and a third would add a frame of latency in the headset.
  - `isMinimized(): int`: 1 while the window is iconified or has no area.
- Produces, in the new module: `@final class Mirror` with
  - `init(sample, device, queue, shaders: string, layout: NriPipelineLayout, queuedFrameNum: int): boolean`
  - `draw(commandBuffer: NriCommandBuffer, pool: NriDescriptorPool, layout: NriPipelineLayout, set: NriDescriptorSet, eyeWidth: int, eyeHeight: int)`: the left eye into its texture.
  - `present(frameIndex: int)`: the texture into the window.
  - `presented: int`, `readBack(): int[]` (under `-test`), `destroy()`.
- Produces: the option `-nomirror`, and at exit `Mirror: <n> frames presented`.

- [ ] **Step 1: Write the failing tests.**
  - In `-vr -test` with the mirror on, the example also checks the mirror. With `s = max(w / eyeW, h / eyeH)`, when `s` is 1 every window pixel must equal the left eye's pixel at the centred crop's offset, within 1/255 a channel. For any other `s` the window must not be black, unless `-vrFade 0`, when it must be all black. A failure prints `Test FAILED: the mirror ...` with the first differing pixel.
  - CTest, each `-vk -vr -test` with `ready_ms=5000`, passing on `the mirror matches.*Test PASSED`: `vr_mirror` (`-windowSize 512 512`), `vr_mirror_wide` (`-windowSize 512 256`), `vr_mirror_tall` (`-windowSize 256 512`).
  - `vr_nomirror`: `-nomirror -hiddenWindow 60`, passing on `Mirror: 0 frames presented`.
  - `vr_mirror_minimised`: `tools/vr_mirror_minimise.py <exe>`. It runs `-vk -vr -nosound -vrPoseDump -hiddenWindow 400` on the stub, and once POSE lines flow posts `WM_SIZE` with `SIZE_MINIMIZED` to the hidden window at frame 100 and `SIZE_RESTORED` at frame 200. That drives GLFW's iconify callback without showing anything. It asserts that there are 400 POSE lines, that `presented` is between 200 and 350, and that the exit code is 0. Windows only.
  - `vr_black` gains the mirror's check by itself.
- [ ] **Step 2: Run them.** `ctest -j4 -R "vr_mirror|vr_nomirror"`. Expected: 5 FAIL.
- [ ] **Step 3: Let the loop run minimised.** In `TsSample::RenderFrame`, the wait for a window with no area is skipped when `m_KeepActive` is set. The output size then stays the last one. Only the OpenXR examples set it.
- [ ] **Step 4: Implement `Mirror`.**
  - It owns the `NriSwapChain`, made after `setSwapChainVsync(0)`, a texture of the window's size in the window's view format, a `tonemap_scaled` pipeline for that format, and one command allocator and buffer for each queued frame.
  - `draw` runs in the eye loop after eye 0's tone mapping, while `hdr` and the glow still hold the left eye. It uses the same descriptor set, so the exposure and fade are that eye's. The viewport is the eye scaled by `s` and centred, which puts it outside the window on one axis; the scissor is the window.
  - `present` runs after `Nri.xrEndFrame`, before `frames.signal`: acquire, copy the texture to the window's image, submit with the window's semaphores, present. It resets its slot's allocator there; `frames.wait` has already covered that slot.
  - When minimised, or when acquire gives -1, it does nothing. When `resized()`, it waits for the device, remakes the swapchain and the texture, and skips that frame.
  - Under `-test` it copies the texture to a readback buffer in the headset's command buffer. `-testOutput` must still save the eye: read the mirror first.
  - If `init` fails, it prints one line and the ride goes on without a mirror.
- [ ] **Step 5: No mirror on Android** or with `-nomirror`: no swapchain is made with `-vr` in either case, where today one is made and never used.
- [ ] **Step 6: Run,** then prove the test: draw after eye 1 instead of eye 0, and `vr_mirror` must FAIL; put it back. Then `ctest -j4 -R "golden_line_nri_vr\.|openxr_nri\."`. Expected: all PASS.
- [ ] **Step 7: Measure.** `-profile -hiddenWindow 600` on the stub with and without `-nomirror`, one at a time. Expected: the GPU time differs by under 0.3 ms. If it is more, find out why before going on. Keep the numbers for the docs.
- [ ] **Step 8: Commit.** `golden_line_nri_vr: the left eye mirrored in the window`

### Task 4: The script, the docs, and all three memory models

**Files:**
- Create: `run_golden_line_steamvr.bat`
- Modify: `README.md`, `docs/golden_line_vr.md`, `CMakeLists.txt`

- [ ] **Step 1: Write the failing test** `golden_line_nri_vr.vr_script.vk` (Windows only): `cmd /c run_golden_line_steamvr.bat -test` from the repository's root, with `D` set to the build's `bin` and the stub's environment. Passes on `Test PASSED`.
- [ ] **Step 2: Write the script,** in the style of `run_rtxmg.bat`: `D` is `build-release/bin` unless already set, then `golden_line_nri_vr.exe -vk -vr %*`. If the exe isn't there, it prints the two `cmake` commands that build it and exits 1. It returns the example's exit code. It neither starts SteamVR nor changes the active runtime.
- [ ] **Step 3: Update the docs.**
  - `README.md`: the VR command becomes `run_golden_line_steamvr.bat`, with `build-release/bin/golden_line_nri_vr.exe -vk -vr` as what it runs.
  - `docs/golden_line_vr.md`: a SteamVR section with starting it, the switches (`-scale`, `-mobile`, `-desktop`, `-nomirror`), Task 3's numbers, and which runtime is active when both SteamVR's and Meta's are installed and where each is chosen. The new tests go in the table; the blank line that splits that table goes. The departure above goes under the mirror. "What's next" loses its first item.
  - The headset checklist gains: the window shows the left eye; minimise and restore it during the ride, and the headset doesn't stop; resize it, and there is at most one hitch; compare `-scale 1`, `-scale 0.7` and `-mobile` with SteamVR's frame timing.
- [ ] **Step 4: Build and test in rc, own and gc:** `ctest -R "golden_line|openxr_nri|multiview_nri"` in rc, and `openxr_nri`, `golden_line_nri_vr` and the basic ride tests in the other two. Expected: all PASS.
- [ ] **Step 5: Build the Quest APK:** `python tools/android.py build --abi arm64 golden_line_nri_vr` (the SDK and NDK are in `C:\Android`), then `tools/apk_check.py` as in the docs. Expected: both succeed.
- [ ] **Step 6: Commit.** `golden_line_nri_vr: a script to start it on SteamVR, and the docs`

### Before the PR

One fresh reviewer reads the whole branch. After the fixes, the user does the headset checklist's new items: the stub can't show SteamVR's frame timing, a real minimised window, or a real second GPU.
