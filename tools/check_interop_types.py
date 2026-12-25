"""Checks that core/donut_interop.d.ts declares the interop functions as the C++ defines them.

Every Donut_* (and Streamline_*, examples/streamline_demo/streamline.cpp's, and Rtxdi_*, examples/rtxdi_minimal/rtxdi.cpp's and examples/rtxdi_minimal/rtxdi_minimal.cpp's) function defined in an `extern "C"` block of
core/*.cpp and examples/*/*.cpp must be declared in
donut_interop.d.ts with the same parameters, and each C++ type must map to the TypeScript type
TYPES (or HANDLES, for object pointers) gives it. The callback types (RenderFn <->
RenderCallback, ...) are compared the same way.

    python tools/check_interop_types.py [--fix] [--strict] [--stamp FILE] [--root DIR]

--fix:    where C++ takes or returns a handle type or a typed pointer (float*, int*, ...) that the
          .d.ts still declares Opaque, rewrite the .d.ts with the handle or Ref<T> type (keeping
          `| null`), then check again.
--root:   the repository to check (default: this script's); the tests point it at fixtures.
--strict: a void* parameter or return is an error unless RAW_MEMORY lists it.
--stamp:  written on success (the build's dependency on this check).

Exit status 1, with one line per problem, when they disagree.
"""

import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# C++ types of plain values and raw memory -> the TypeScript types they may be declared as.
# `int` may also be any enum, or alias of int, declared in donut_interop.d.ts.
TYPES = {
    "void": {"void"},
    "int": {"int"},
    "bool": {"boolean"},
    "double": {"number"},
    "const char*": {"string"},
    "const char* const*": {"Ref<string>"},
    "void*": {"Opaque"},
    "const void*": {"Opaque"},
    # Arrays of a known element type: TypeScript passes Ref of an array element. (tslang doesn't
    # check the element type, so these document what the memory holds.)
    "float*": {"Ref<f32>"},
    "double*": {"Ref<number>"},
    "const float*": {"Ref<f32>"},
    "int*": {"Ref<int>"},
    "const int*": {"Ref<int>"},
    "uint8_t*": {"Ref<u8>"},
    "const uint8_t*": {"Ref<u8>"},
}

# Pointers to C++ objects -> handle types (declared in donut_handles.d.ts). Filled in stage by
# stage as functions move from void* to these.
HANDLES = {
    "App": "AppHandle",
    "FrameContext": "FrameHandle",
    "TsRenderPass": "PassHandle",
    "AdapterList": "AdapterListHandle",
    "nvrhi::IResource": "ResourceHandle",
    "nvrhi::ICommandList": "CommandListHandle",
    "nvrhi::IBuffer": "BufferHandle",
    "nvrhi::ITexture": "TextureHandle",
    "nvrhi::IStagingTexture": "StagingTextureHandle",
    "nvrhi::ISampler": "SamplerHandle",
    "nvrhi::IHeap": "HeapHandle",
    "nvrhi::IShader": "ShaderHandle",
    "nvrhi::IShaderLibrary": "ShaderLibraryHandle",
    "nvrhi::IInputLayout": "InputLayoutHandle",
    "InputLayoutDesc": "InputLayoutDescHandle",
    "nvrhi::IBindingLayout": "BindingLayoutHandle",
    "nvrhi::IBindingSet": "BindingSetHandle",
    "nvrhi::IDescriptorTable": "DescriptorTableHandle",
    "nvrhi::BindingSetDesc": "BindingSetDescHandle",
    "nvrhi::BindingLayoutDesc": "BindingLayoutDescHandle",
    "nvrhi::BindlessLayoutDesc": "BindlessLayoutDescHandle",
    "donut::engine::DescriptorTableManager": "DescriptorTableManagerHandle",
    "nvrhi::IFramebuffer": "FramebufferHandle",
    "FramebufferFactoryRef": "FramebufferFactoryHandle",
    "nvrhi::IGraphicsPipeline": "GraphicsPipelineHandle",
    "nvrhi::IComputePipeline": "ComputePipelineHandle",
    "nvrhi::IMeshletPipeline": "MeshletPipelineHandle",
    "PipelineDesc": "GraphicsPipelineDescHandle",
    "nvrhi::rt::IAccelStruct": "AccelStructHandle",
    "nvrhi::rt::IOpacityMicromap": "OpacityMicromapHandle",
    "nvrhi::rt::IShaderTable": "ShaderTableHandle",
    "nvrhi::rt::IPipeline": "RtPipelineHandle",
    "nvrhi::rt::PipelineDesc": "RtPipelineDescHandle",
    "TriangleBlas": "TriangleBlasHandle",
    "SceneAccelStructs": "SceneAccelStructsHandle",
    "donut::engine::Scene": "SceneHandle",
    "donut::engine::SceneGraph": "SceneGraphHandle",
    "donut::engine::SceneGraphNode": "NodeHandle",
    "donut::engine::Light": "LightHandle",
    "donut::engine::Material": "MaterialHandle",
    "donut::engine::SceneCamera": "SceneCameraHandle",
    "donut::engine::MeshInfo": "MeshHandle",
    "donut::engine::LoadedTexture": "LoadedTextureHandle",
    "donut::app::BaseCamera": "CameraHandle",
    "donut::engine::IView": "ViewHandle",
    "SceneLoader": "SceneLoaderHandle",
    "StringList": "StringListHandle",
    "DynamicMesh": "DynamicMeshHandle",
    "CubemapTarget": "CubemapTargetHandle",
    "DrawBatch": "DrawBatchHandle",
    "GBufferTargets": "GBufferTargetsHandle",
    "TemporalTargets": "TemporalTargetsHandle",
    "SceneRenderTargets": "SceneRenderTargetsHandle",
    "ShadowMapTarget": "ShadowMapHandle",
    "LightProbeSet": "LightProbeSetHandle",
    "LightProbeCapture": "LightProbeCaptureHandle",
    "donut::render::ForwardShadingPass": "ForwardShadingPassHandle",
    "donut::render::ForwardShadingPass::Context": "ForwardShadingContextHandle",
    "donut::render::GBufferFillPass": "GBufferFillPassHandle",
    "donut::render::DeferredLightingPass": "DeferredLightingPassHandle",
    "donut::render::TemporalAntiAliasingPass": "TemporalAntiAliasingPassHandle",
    "donut::render::ToneMappingPass": "ToneMappingPassHandle",
    "donut::render::DepthPass": "DepthPassHandle",
    "donut::render::PixelReadbackPass": "PixelReadbackPassHandle",
    "donut::render::MipMapGenPass": "MipMapGenPassHandle",
    "donut::render::MaterialIDPass": "MaterialIdPassHandle",
    "donut::render::SsaoPass": "SsaoPassHandle",
    "donut::render::EnvironmentMapPass": "EnvironmentMapPassHandle",
    "donut::render::SkyPass": "SkyPassHandle",
    "donut::render::BloomPass": "BloomPassHandle",
    "donut::render::LightProbeProcessingPass": "LightProbeProcessingPassHandle",
    "donut::render::DLSS": "DlssHandle",
    "DlssNeuralRendering": "DlssNeuralRenderingHandle",
    "DlssRayReconstruction": "DlssRayReconstructionHandle",
    "JsonDocument": "JsonDocumentHandle",
    "TsImGuiPass": "ImGuiPassHandle",
    "donut::app::RegisteredFont": "ImGuiFontHandle",
    "VideoPlayer": "VideoPlayerHandle",
    "SdkMesh": "SdkMeshHandle",
    "MeshletModel": "MeshletModelHandle",
    "ObjModel": "ObjModelHandle",
    "GltfCharacter": "GltfCharacterHandle",
    "PbrtScene": "PbrtSceneHandle",
    "RtxcrScene": "RtxcrSceneHandle",
    "RtxmgDemo": "RtxmgDemoHandle",
    "RtxcrNrd": "RtxcrNrdHandle",
    "AudioOutput": "AudioOutputHandle",
    "RtxptRenderer": "RtxptRendererHandle",
    "GltfModel": "GltfModelHandle",
    "GltfMesh": "GltfMeshHandle",
    "BinaryFile": "BinaryFileHandle",
    "TranscodedTexture": "TranscodedTextureHandle",
    "FbcTexture": "FbcTextureHandle",
    "AsyncComputeLoop": "AsyncComputeLoopHandle",
    "TileMappings": "TileMappingsHandle",
    "TextureHeap": "TextureHeapHandle",
    "SharedTexture": "SharedTextureHandle",
    "D3D12WorkGraph": "D3D12WorkGraphHandle",
    "D3D12LibraryRtPipeline": "D3D12LibraryRtPipelineHandle",
    "CalibratedTimestamps": "CalibratedTimestampsHandle",
    "HostCopiedTexture": "HostCopiedTextureHandle",
    "D3D12GenericProgram": "D3D12GenericProgramHandle",
    "PushDescriptorPipeline": "PushDescriptorPipelineHandle",
    "DescriptorBuffer": "DescriptorBufferHandle",
    "DescriptorBufferPipeline": "DescriptorBufferPipelineHandle",
    "PagedImageSet": "PagedImageSetHandle",
    "OmmBaker": "OmmBakerHandle",
    "Ptlas": "PtlasHandle",
    "Clas": "ClasHandle",
    "Fsr": "FsrHandle",
    "Nrd": "NrdHandle",
    "rtxdi::ReSTIRDIContext": "RtxdiDIContextHandle",
    "RtxdiMinimalResources": "RtxdiResourcesHandle",
    "RtxdiSceneAccelStructs": "RtxdiSceneAccelStructsHandle",
    "OcclusionPredication": "OcclusionPredicationHandle",
    "PredicationBuffer": "PredicationBufferHandle",
    "MeshPipelineStatistics": "MeshPipelineStatisticsHandle",
    "RandomEngine": "RandomEngineHandle",
    "nvrhi::ITimerQuery": "TimerQueryHandle",
}

# Parameters declared narrower than their C++ type: (function, parameter) -> (C++ type, TypeScript
# type). Donut_ReleaseObject takes any object App::OwnObject registered, kept type-erased in C++.
OVERRIDES = {
    ("Donut_ReleaseObject", "object"): ("void*", "ObjectHandle"),
}

# Functions with no TypeScript declaration: called from C++ only.
CPP_ONLY = {"Donut_SetExecutablePath"}

# (function, parameter) pairs that are raw memory and stay void* under --strict; a parameter name
# of "*" stands for the return value.
RAW_MEMORY = {
    ("Donut_CopyMeshletModelData", "dst"),
    ("Donut_CopyMeshletModelVertexBuffer", "dst"),
    ("Donut_CopyBufferDeviceAddress", "dst"),
    # The app's nvrhi::IDevice, handed to modules that use NVRHI directly.
    ("Donut_GetNvrhiDevice", "*"),
    # An nvrhi::IMessageCallback implemented in tslang (core/nvrhi.ts), handed to NVRHI.
    ("Donut_SetNvrhiMessageCallback", "callback"),
    ("Donut_InitPagedImageSet", "device"),
    ("Donut_CreateOmmBaker", "device"),
    ("Donut_CreatePtlas", "device"),
    ("Donut_CreateClas", "device"),
    ("Donut_CreateFsr", "device"),
    ("Donut_CreateNrd", "device"),
    ("Donut_RtxcrCreateScene", "device"),
    ("Donut_RtxcrNrdCreate", "device"),
    ("Donut_RtxptRendererCreate", "device"),
    ("Donut_RtxmgCreate", "device"),
    ("Donut_RtxcrFillSkyParameters", "dst"),
    ("Donut_CopyPbrtMeshMaterial", "dst"),
    ("Donut_FillLightConstants", "dst"),
    ("Donut_FillPlanarViewConstants", "dst"),
    ("Donut_GetSharedTextureHandle", "*"),
    ("Donut_ReadBuffer", "dst"),
    ("Donut_ReadTextureLevel", "dst"),
    ("Donut_StoreBufferDeviceAddress", "dst"),
    ("Donut_StoreInt32", "dst"),
    ("Donut_TransferVideoFrame", "sharedHandle"),
}


class Problem(Exception):
    pass


def normalize(cpp_type):
    t = " ".join(cpp_type.split())
    t = re.sub(r"\s*\*", "*", t)
    return t


def split_params(text):
    text = " ".join(text.split())
    return [p.strip() for p in text.split(",")] if text else []


def cpp_param(text):
    """("type", "name") of a C++ parameter."""
    m = re.match(r"(.*?)(\w+)$", text)
    return normalize(m.group(1)), m.group(2)


def parse_cpp(root):
    """Donut_* functions: name -> (file, line, return type, [(type, name)]); the callback types;
    and the (file, line, name) of the functions not marked DONUT_API (core/donut_api.h), which
    donut_interop_shared.dll wouldn't export."""
    functions = {}
    callbacks = {}
    unexported = []
    for path in sorted(glob.glob(os.path.join(root, "core", "*.cpp")) +
                       glob.glob(os.path.join(root, "examples", "*", "*.cpp"))):
        with open(path, encoding="utf-8") as f:
            text = f.read()
        rel = os.path.relpath(path, root).replace("\\", "/")
        for m in re.finditer(r"^\s*using (\w+)Fn = (\w[\w:\*\s]*?)\s*\(\*\)\(([^)]*)\);", text, re.M):
            line = text[:m.start()].count("\n") + 1
            callbacks[m.group(1)] = (rel, line, normalize(m.group(2)), [cpp_param(p) for p in split_params(m.group(3))])
        for block in re.finditer(r'^extern "C"\s*\n\{\n(.*?)^\}', text, re.S | re.M):
            body = block.group(1)
            first_line = text[:block.start(1)].count("\n") + 1
            for m in re.finditer(r"^    (DONUT_API )?([A-Za-z_][\w:<>\s\*&]*?[\s\*&])((?:Donut|Streamline|Rtxdi)_\w+)\(([^)]*)\)\s*\n    \{", body, re.M):
                line = first_line + body[:m.start()].count("\n")
                functions[m.group(3)] = (rel, line, normalize(m.group(2)),
                                         [cpp_param(p) for p in split_params(m.group(4))])
                if not m.group(1):
                    unexported.append((rel, line, m.group(3)))
    return functions, callbacks, unexported


def declaration_files(root):
    """The interop's declaration files, repo-relative and each once: core/donut_handles.d.ts, then
    core/donut_interop.d.ts's `/// <reference path>`s (core/interop/*.d.ts), recursively, in order
    (a file's references before it), then core/donut_interop.d.ts itself."""
    files = []

    def visit(rel):
        if rel in files:
            return
        path = os.path.join(root, rel)
        if not os.path.exists(path):
            raise Problem(f"{rel}: referenced, but there's no such file")
        files.append(rel)  # here while its references are visited: a cycle ends at it
        with open(path, encoding="utf-8") as f:
            refs = re.findall(r'^/// <reference path="([^"]+)" />', f.read(), re.M)
        files.remove(rel)
        for ref in refs:
            visit(os.path.normpath(os.path.join(os.path.dirname(rel), ref)).replace(os.sep, "/"))
        files.append(rel)

    if os.path.exists(os.path.join(root, "core", "donut_handles.d.ts")):
        visit("core/donut_handles.d.ts")
    visit("core/donut_interop.d.ts")
    return files


def parse_ts(root):
    """Declared functions: name -> (file, line, return type, [(type, name)]); also the enums and
    callback types."""
    functions, callbacks, enums = {}, {}, set()
    for rel in declaration_files(root):
        with open(os.path.join(root, rel), encoding="utf-8") as f:
            parse_ts_file(rel, f.read().splitlines(), functions, callbacks, enums)
    return functions, callbacks, enums


def parse_ts_file(rel, lines, functions, callbacks, enums):
    """Adds one declaration file's functions, callback types and enums to the others'."""
    i = 0
    while i < len(lines):
        line = lines[i]
        # -mm=own's mark of a C function that can't call back into TypeScript
        if line.startswith("@nodrops "):
            line = line[len("@nodrops "):]
        m = re.match(r"(?:declare )?(?:const )?enum (\w+)", line)
        if m:
            enums.add(m.group(1))
        # `type ScanCode = int;`: an alias of int is as good as an enum.
        m = re.match(r"type (\w+) = int;", line)
        if m:
            enums.add(m.group(1))
        m = re.match(r"type (\w+)Callback = \(([^)]*)\) => (\w+);", line)
        if m:
            callbacks[m.group(1)] = (rel, i + 1, m.group(3), [ts_param(p) for p in split_params(m.group(2))])
        if line.startswith("declare function "):
            start = i
            text = line
            while not text.rstrip().endswith(";"):
                i += 1
                text += " " + lines[i].strip()
            m = re.match(r"declare function (\w+)\((.*)\)\s*:\s*(.+);$", text)
            if not m:
                raise Problem(f"{rel}:{start + 1}: can't parse: {text}")
            if m.group(1) in functions:
                raise Problem(f"{rel}:{start + 1}: {m.group(1)} is declared again "
                              f"(first in {functions[m.group(1)][0]})")
            functions[m.group(1)] = (rel, start + 1, " ".join(m.group(3).split()),
                                     [ts_param(p) for p in split_params(m.group(2))])
        i += 1


def ts_param(text):
    name, type_ = text.split(":", 1)
    return " ".join(type_.split()), name.strip()


def handle_classes(root):
    """Handle classes in the declaration files (core/donut_handles.d.ts; the optional modules'
    files in core/interop/ declare their own): name -> base class (or None)."""
    classes = {}
    for rel in declaration_files(root):
        with open(os.path.join(root, rel), encoding="utf-8") as f:
            text = f.read()
        classes.update({m.group(1): m.group(2) for m in
                        re.finditer(r"^(?:@cpp )?declare class (\w+)(?: extends (\w+))? \{", text, re.M)})
    return classes


def accepted(cpp_type, enums):
    """The TypeScript types a C++ type may be declared as (without `| null`)."""
    if cpp_type in TYPES:
        types = set(TYPES[cpp_type])
        if cpp_type == "int":
            types |= enums
        return types
    if cpp_type.endswith("*") and cpp_type[:-1] in HANDLES:
        return {HANDLES[cpp_type[:-1]]}
    return None


def compare(where, cpp_type, ts_type, enums, problems):
    expected = accepted(cpp_type, enums)
    if expected is None:
        problems.append(f"{where}: C++ type '{cpp_type}' has no TypeScript mapping (add it to TYPES or HANDLES)")
        return
    base = ts_type[:-len(" | null")] if ts_type.endswith(" | null") else ts_type
    if base != ts_type and not cpp_type.endswith("*"):
        problems.append(f"{where}: '{ts_type}' is nullable but C++ '{cpp_type}' isn't a pointer")
    if base not in expected:
        problems.append(f"{where}: C++ '{cpp_type}' is declared '{ts_type}', expected {' or '.join(sorted(expected))}")


def fixable(cpp_type, ts_type):
    """The handle or Ref<T> type an Opaque declaration should become, if that's the only problem."""
    base = ts_type[:-len(" | null")] if ts_type.endswith(" | null") else ts_type
    if base != "Opaque":
        return None
    if cpp_type.endswith("*") and cpp_type[:-1] in HANDLES:
        return HANDLES[cpp_type[:-1]]
    expected = TYPES.get(cpp_type, set())
    if len(expected) == 1 and next(iter(expected)).startswith("Ref<"):
        return next(iter(expected))
    return None


def collapse_callbacks(params, where, problems):
    """C++ passes a callback as (XxxFn method, void* thisVal); TypeScript as one XxxCallback."""
    out = []
    i = 0
    while i < len(params):
        type_, name = params[i]
        if type_.endswith("Fn"):
            if i + 1 >= len(params) or params[i + 1] != ("void*", "thisVal"):
                problems.append(f"{where}: callback '{name}' isn't followed by 'void* thisVal'")
            out.append((type_[:-len("Fn")] + "Callback", name))
            i += 2
            continue
        out.append(params[i])
        i += 1
    return out


def check(root, strict, fixes=None):
    """The problems found; with a `fixes` list, also appends (declaration file, line, parameter or
    None for the return value, handle type) for each Opaque declaration --fix can rewrite."""
    if fixes is None:
        fixes = []
    cpp, cpp_callbacks, unexported = parse_cpp(root)
    ts, ts_callbacks, enums = parse_ts(root)
    problems = []

    for path, line, name in unexported:
        problems.append(f"{path}:{line}: {name} isn't marked DONUT_API, so donut_interop_shared.dll doesn't export it")

    for name in sorted(set(cpp) - set(ts) - CPP_ONLY):
        path, line, _, _ = cpp[name]
        problems.append(f"{path}:{line}: {name} isn't declared in donut_interop.d.ts (or a file it references)")
    for name in sorted(set(ts) - set(cpp)):
        path, line, _, _ = ts[name]
        problems.append(f"{path}:{line}: {name} has no C++ definition")

    for name, param in sorted(RAW_MEMORY):
        if name not in cpp:
            problems.append(f"RAW_MEMORY lists {name}, which C++ doesn't define")
            continue
        cpath, cline, cret, cparams = cpp[name]
        if (cret if param == "*" else dict((n, t) for t, n in cparams).get(param)) != "void*":
            problems.append(f"{cpath}:{cline}: RAW_MEMORY lists {name} '{param}', which isn't void*")

    used = set()
    for name in sorted(set(cpp) & set(ts)):
        cpath, cline, cret, cparams = cpp[name]
        tpath, tline, tret, tparams = ts[name]
        where = f"{cpath}:{cline}: {tpath}:{tline}: {name}"
        cparams = collapse_callbacks(cparams, where, problems)
        if len(cparams) != len(tparams):
            problems.append(f"{where}: {len(cparams)} parameters in C++, {len(tparams)} in TypeScript")
            continue
        compare(f"{where}: return", cret, tret, enums, problems)
        if fixable(cret, tret):
            fixes.append((tpath, tline, None, fixable(cret, tret)))
        used.add(tret.replace(" | null", ""))
        if strict and cret == "void*" and (name, "*") not in RAW_MEMORY:
            problems.append(f"{where}: returns void* (type it, or list it in RAW_MEMORY)")
        for (ctype, cname), (ttype, tname) in zip(cparams, tparams):
            used.add(ttype.replace(" | null", ""))
            if ctype.endswith("Callback"):
                if ttype != ctype:
                    problems.append(f"{where}: parameter '{cname}' is a {ctype}, declared '{ttype}'")
                continue
            if (name, cname) in OVERRIDES:
                expected_cpp, expected_ts = OVERRIDES[(name, cname)]
                if (ctype, ttype.replace(" | null", "")) != (expected_cpp, expected_ts):
                    problems.append(f"{where}: parameter '{cname}' must be C++ '{expected_cpp}', "
                                    f"TypeScript '{expected_ts}' (OVERRIDES)")
                continue
            compare(f"{where}: parameter '{cname}'", ctype, ttype, enums, problems)
            if fixable(ctype, ttype):
                fixes.append((tpath, tline, tname, fixable(ctype, ttype)))
            if strict and ctype == "void*" and (name, cname) not in RAW_MEMORY:
                problems.append(f"{where}: parameter '{cname}' is void* (type it, or list it in RAW_MEMORY)")

    for kind in sorted(set(cpp_callbacks) | set(ts_callbacks)):
        if kind not in cpp_callbacks or kind not in ts_callbacks:
            problems.append(f"callback {kind}: defined on one side only (C++ {kind}Fn, TypeScript {kind}Callback)")
            continue
        cpath, cline, cret, cparams = cpp_callbacks[kind]
        tpath, tline, tret, tparams = ts_callbacks[kind]
        where = f"{cpath}:{cline}: {tpath}:{tline}: {kind}Callback"
        if not cparams or cparams[0] != ("void*", "thisVal"):
            problems.append(f"{where}: C++ {kind}Fn doesn't start with 'void* thisVal'")
            continue
        cparams = cparams[1:]
        if len(cparams) != len(tparams):
            problems.append(f"{where}: {len(cparams)} parameters in C++, {len(tparams)} in TypeScript")
            continue
        compare(f"{where}: return", cret, tret, enums, problems)
        for (ctype, cname), (ttype, tname) in zip(cparams, tparams):
            used.add(ttype.replace(" | null", ""))
            compare(f"{where}: parameter '{cname}'", ctype, ttype, enums, problems)
            if fixable(ctype, ttype):
                fixes.append((tpath, tline, tname, fixable(ctype, ttype)))

    classes = handle_classes(root)
    for cls in HANDLES.values():
        if cls not in classes:
            problems.append(f"HANDLES maps to '{cls}', which no declaration file declares")
    bases = {base for base in classes.values() if base}
    for cls in sorted(classes):
        if cls not in used and cls not in bases:
            problems.append(f"handle {cls} is used by no function")
    return problems


def apply_fixes(root, fixes):
    """Rewrites the Opaque declarations `fixes` lists with their handle or Ref<T> types."""
    for rel in sorted({fix[0] for fix in fixes}):
        apply_file_fixes(os.path.join(root, rel), [fix[1:] for fix in fixes if fix[0] == rel])


def apply_file_fixes(path, fixes):
    """Rewrites one declaration file's: `fixes` are (line, parameter or None, handle type)."""
    with open(path, encoding="utf-8") as f:
        lines = f.read().split("\n")
    for line, param, handle in fixes:
        # The declaration's lines: from `line` to the one ending with ';'.
        end = line - 1
        while not lines[end].rstrip().endswith(";"):
            end += 1
        if param is None:
            lines[end] = re.sub(r"\): Opaque( \| null)?;$", lambda m: f"): {handle}{m.group(1) or ''};", lines[end])
            continue
        pattern = re.compile(r"\b" + re.escape(param) + r": Opaque(?=( \| null)?[,)])")
        for i in range(line - 1, end + 1):
            if pattern.search(lines[i]):
                lines[i] = pattern.sub(f"{param}: {handle}", lines[i], count=1)
                break
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write("\n".join(lines))


def main():
    args = sys.argv[1:]
    strict = "--strict" in args
    stamp = args[args.index("--stamp") + 1] if "--stamp" in args else None
    root = args[args.index("--root") + 1] if "--root" in args else ROOT
    try:
        if "--fix" in args:
            fixes = []
            check(root, strict, fixes)
            apply_fixes(root, fixes)
            print(f"check_interop_types: rewrote {len(fixes)} declaration(s)")
        problems = check(root, strict)
    except Problem as e:
        problems = [str(e)]
    for p in problems:
        print(p)
    if problems:
        print(f"check_interop_types: {len(problems)} problem(s)")
        sys.exit(1)
    if stamp:
        with open(stamp, "w") as f:
            f.write("ok\n")


if __name__ == "__main__":
    main()
