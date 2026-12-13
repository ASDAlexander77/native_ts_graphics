[← README](../README.md)

# Android

The `android-x86_64` (emulator), `android-arm64` (devices) and `android-arm32` (32-bit devices,
`armeabi-v7a`) presets cross-compile with the Android NDK for API 29, Vulkan only. `tools/android.py` builds them, starts an emulator, and runs
and tests the examples on it; what it does by hand is under *Without the script*.

## What to install

- the Android NDK (r30 is the one tested), in `ANDROID_NDK_HOME`;
- the Android SDK, in `ANDROID_HOME` (or next to the NDK): platform-tools, build-tools,
  platform 29, and for an emulator the emulator, an x86_64 system image and a virtual device:

  ```
  sdkmanager "platform-tools" "build-tools;35.0.0" "platforms;android-29" "emulator" "system-images;android-34;google_apis;x86_64"
  avdmanager create avd -n api34_x86_64 -k "system-images;android-34;google_apis;x86_64"
  ```

  The API 34 Google APIs image also runs arm64 apps, translated (simple ones: `feature_demo`
  crashes the emulator);
- a JDK (17 or later) for signing, in `JAVA_HOME` (or in `jdk/` next to the SDK);
- Python 3, and the Vulkan SDK (`VULKAN_SDK`) for DXC;
- tslang with its Android libraries, `<tslang>/android/<abi>/lib`.

Shaders are compiled at build time by ShaderMake, which has to run on this machine, so the
Android build takes the desktop build's `build-release/bin/ShaderMake.exe` (or
`DONUT_HOST_SHADERMAKE`). The script builds it if it isn't there, in the Visual Studio
environment.

## Build and test

```
python tools/android.py build
python tools/android.py emulator
python tools/android.py test
```

- `build` configures `build-android-x86_64` if it isn't, and builds the headless tests
  (`headless`, `nvrhi_direct`) and every example's APK, `bin/<example>.apk`; name examples to build only theirs
  (`build basic_triangle vertex_buffer`), and `--abi arm64` builds for devices.
- `emulator` starts the newest virtual device (`--avd <name>` picks one, `--no-window` hides
  it) unless a device is connected, and waits for it to boot. `adb emu kill` stops it.
- `test` runs the headless tests, then installs and starts each example: it has to be running after 20 s
  (`--seconds`), and to close without a crash on Back. Screenshots and logs go to
  `build-android-x86_64/android-test`. With no examples named, it tests the ones that run on the
  emulator: 65 of them (`EMULATOR_EXAMPLES` in `tools/android.py`). Its Vulkan is the host GPU's, through
  the emulator's graphics passthrough, which exposes fewer extensions than the GPU has, so the
  others, which need ray tracing, mesh shaders, variable rate shading, conditional
  rendering, push descriptors, descriptor buffers, sparse or reserved resources and the like, stop
  at once with a message saying what the device lacks (`test` reports them as failures; they
  are for devices).
- `ctest` runs CTest's Vulkan tests on the device: the headless tests, then each example's
  `-test` (with its CTest arguments, passed in the activity's `args` extra), PASSED when it
  prints "Test PASSED" and exits with 0, SKIPPED when it exits with 77 (the device lacks a
  feature it needs, see `unsupported` in `core/test_check.ts`). Name regular expressions to run
  only those (`ctest bokeh "^simple_"`); `--timeout` is each test's limit (300 s). Logs go to
  `build-android-x86_64/android-ctest`. On the emulator started without its window, Vulkan is
  llvmpipe (Mesa's software renderer): it divides exactly where GPUs approximate, which a few
  checks allow for (`simple_compute`).
- `run <example>` installs and starts one and follows its log (Ctrl+C stops following);
  `--screenshot shot.png` takes a screenshot instead. `headless` runs the headless tests alone (`headless`, `nvrhi_direct`, through `adb shell`).

`test`, `run` and `headless` start an emulator themselves if no device is connected; with more
than one, pass `--serial`. On a phone: enable USB debugging, `build --abi arm64`, and
`test --abi arm64 <examples>`.

`--abi arm32` builds `armeabi-v7a`. It needs a tslang release carrying the armeabi-v7a collector,
async runtime and default library (`android/armeabi-v7a/lib`, `defaultlib/lib/arm`). It has no
`headless` or `nvrhi_direct`: tslang cannot call C++ vtables that return structs on 32-bit ARM, so
`core/nvrhi.ts` is not built there (the other examples go through Donut's wrappers). Donut needs
Vulkan 1.3, which many 32-bit-only devices lack (a Galaxy Tab A 10.1 reports 1.1: the app starts,
creates its Vulkan instance and stops there). So far it has only been built and started on that
device: no frame has been rendered on 32-bit ARM, and only `basic_triangle` has been built.

## How the examples run

Each example is an app, `<example>_apk` (not built by default): `bin/<example>.apk`, a
NativeActivity running `lib<example>.so` (the example with `core/android_main.cpp`), with its
shaders and the media its `add_tslang_example(<example> MEDIA ...)` lists (the files and folders
of `media/` it reads), signed with a debug key made in the build folder (an app installed from
another build folder has to be uninstalled first; the script does that). Packaging
(`tools/package_apk.py`) needs the SDK's build tools and platform 29 (`ANDROID_HOME`, or the SDK
next to the NDK, or `ANDROID_SDK_DIR`), a JDK (`JAVA_HOME`, or `ANDROID_JAVA_HOME`) and Python.
`rt_reflections` has no APK that builds: it is D3D12-only.

The window is the activity's, through GLFW's Android platform
(`patches/glfw-android-platform.patch`): one finger drives the mouse cursor and left button
(look around, orbit), Back is Escape, and the display density is the content scale. Two fingers
navigate a 3D view through the input the cameras already read: their centre is the cursor with the
middle button down (pan), spreading or pinching scrolls (zoom) and, past a dead zone, holds W/S
(forward/back); moving their centre holds D/A (right/left) and E/Q (up/down) until they come back
or are lifted. What the examples print goes to logcat
under their name. An example runs once per process: Back, or the activity leaving the screen,
closes it and the process exits. Their shaders and media are extracted into the app's storage on
the first start after an install.

The default library comes from tslang's tree for the Android triple; the collector and the async
runtime from `<tslang>/android/<abi>/lib` (`TSLANG_ANDROID_LIB_DIR`).

## Without the script

With `ANDROID_NDK_HOME` set, and `adb` and `emulator` (the SDK's `platform-tools` and `emulator`)
on the `PATH`:

```
cmake --preset android-x86_64
cmake --build --preset android-x86_64 --target headless basic_triangle_apk

emulator -avd api34_x86_64 -no-audio -no-boot-anim
adb wait-for-device

adb install -r build-android-x86_64/bin/basic_triangle.apk
adb shell am start -n org.native_ts_graphics.basic_triangle/android.app.NativeActivity
adb logcat -s basic_triangle DEBUG
adb exec-out screencap -p > shot.png
adb shell am force-stop org.native_ts_graphics.basic_triangle
```

`headless` needs no window and runs as a plain executable, next to its shaders as in `bin/`:

```
adb shell mkdir -p /data/local/tmp/native_ts_graphics/shaders
adb push build-android-x86_64/bin/headless /data/local/tmp/native_ts_graphics/
adb push build-android-x86_64/bin/shaders/framework build-android-x86_64/bin/shaders/headless /data/local/tmp/native_ts_graphics/shaders/
adb shell "cd /data/local/tmp/native_ts_graphics && chmod +x headless && ./headless"
```

It prints `Test PASSED`. A native crash shows in logcat under `DEBUG`; the APKs hold a stripped
library, and the build folder's `android/<example>/lib<example>.so` keeps the symbols for
`ndk-stack -sym build-android-x86_64/android/<example>`.

How touch input reaches the examples is described in [android_input.md](android_input.md).
