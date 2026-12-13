[← README](../README.md)

# How the TypeScript build works

The project registers a CMake *language* (`TSLANG`) that:

- owns its own source extension (`.ts`),
- is built with **tslang --emit=obj**,
- produces `.obj` files that CMake links automatically alongside regular C++.

CMake then handles dependency tracking and incremental builds for `.ts` sources the same way it
does for `.cpp`.

- `enable_language(TSLANG)` runs `CMakeDetermineTSLANGCompiler.cmake`, which finds `tslang`, then
  loads `CMakeTSLANGInformation.cmake`, which registers the compile rule
  (`CMAKE_TSLANG_COMPILE_OBJECT` — *tslang --emit=obj*).
- Because `CMAKE_TSLANG_SOURCE_FILE_EXTENSIONS` contains `ts`, any `.ts` source is routed to
  tslang and compiled to a `.obj`.
- That `.obj` is added to the target and linked with the C++ objects using the C++ linker
  (`CMAKE_TSLANG_LINK_EXECUTABLE`).
- Change one example's `.ts` and only it recompiles.
- tslang can't write a depfile, so the files a `.ts` imports or references aren't tracked for it:
  list them as its `OBJECT_DEPENDS`, as `CMakeLists.txt` does for `core/`.

The examples can also run under tslang's JIT, against the shared build of the interop layer
(`run_jit.bat examples/<name>.ts [-- args]` does this from the repo root):

```
tslang --emit=jit --shared-libs=build/bin/donut_interop_shared.dll examples/basic_triangle.ts -- -dx12
```

- Program arguments go after `--`.
- The JIT caches each compiled module in a `__jit` folder next to its source (ignored by git). A
  module is compiled again when it, a file it imports, its options or tslang change. Needs
  pre-alpha94 or later: pre-alpha93's cache crashed a run that compiled two or more modules
  ([TypeScriptCompiler#548](https://github.com/ASDAlexander77/TypeScriptCompiler/pull/548)).
- The shared library also holds the C++ modules some examples link (`core/sdkmesh.cpp`,
  `core/meshlet_model.cpp`, `examples/memory_management/paged_images.cpp`, ...), and applies the D3D12 Agility SDK
  runtime from `bin/D3D12` (the executables that need it opt in through their exports, which
  `tslang.exe` doesn't have).

## Passing flags

```cmake
set(CMAKE_TSLANG_FLAGS "--opt_level=3")                       # global
set_source_files_properties(mycode.ts PROPERTIES
    COMPILE_OPTIONS "--define;TSLANG=1")                      # per-file
```

## Using it without a first-class language

If you don't need a first-class language, either:

- Mark a file as an already-built object and just link it:
  `set_source_files_properties(mycode.obj PROPERTIES EXTERNAL_OBJECT TRUE GENERATED TRUE)`
  and add it to `add_executable`, producing it with `add_custom_command`; or
- Compile a differently-named file *as C++*:
  `set_source_files_properties(mycode.tslang PROPERTIES LANGUAGE CXX)`.

Use the `TSLANG` language setup when `.ts` is a source type you compile often and want CMake to
treat as first-class.

## Memory model

The default library is compiled separately for each memory model, and a program has to link
the build matching the model it was compiled with. One variable drives both:

```
cmake --preset default -DTSLANG_MEMORY_MODEL=rc
```

It selects `defaultlib/lib/<target>/<debug|release>/<model>` (on Windows
`defaultlib/lib/x86_64/pc/windows/msvc/release/gc`, as `tslang --print-default-lib-dir=lib` names
it) as the link directory and adds `-mm=<model>` to the compile flags, so the two cannot disagree.
Valid values are `gc` (default), `rc`, `own` and `none`; only `gc` links Boehm. `own` is the
single-owner model: each value has one owner and ownership mistakes are compile errors. Every
example builds and passes its tests under it (the `default-own` preset, `build-own`), and CI builds
it on each pull request so a change that breaks it fails there.
