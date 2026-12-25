"""Generates donut.ts, the class wrappers over donut_interop.d.ts (the declarations of the files it
references, core/interop/*.d.ts, in its order).

Every Donut_* function whose first parameter is a C++ object handle (`app: Opaque`,
`frame: Opaque`, ...) becomes a method of the class for that object (App, Frame, ...), which holds
the handle. Handle-less functions returning such an object become static methods of its class
(App.create, BindingSetDesc.create, ...); the other handle-less functions (ImGui, command line
helpers, ...) become the static methods of the classes of STATIC_ONLY (ImGui, Program, CommandLine, ...:
classes of static methods, holding no handle).

    python tools/generate_donut_wrappers.py

The classes of objects that an optional C++ file defines (one some examples link, as
core/sdkmesh.cpp) go to a module of their own instead (MODULES), which those examples import:
donut.ts is linked into every example.

Run it after changing the declarations, and commit donut.ts, donut_globals.d.ts and the
modules with it.
"""

import os
import posixpath
import re
import sys
import textwrap

from check_interop_types import declaration_files

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUTPUT = os.path.join(ROOT, "core", "donut.ts")
GLOBALS = os.path.join(ROOT, "core", "donut_globals.d.ts")

# Handle parameter name -> wrapper class, in the order the classes are emitted. A function goes to
# the class of its first parameter; any other parameter with one of these names takes the class too.
CLASSES = {
    "app": "App",
    "pass": "Pass",
    "frame": "Frame",
    "commandList": "CommandList",
    "adapterList": "AdapterList",
    "inputLayoutDesc": "InputLayoutDesc",
    "bindingSetDesc": "BindingSetDesc",
    "bindingSet": "BindingSet",
    "bindingLayoutDesc": "BindingLayoutDesc",
    "bindlessLayoutDesc": "BindlessLayoutDesc",
    "descriptorTableManager": "DescriptorTableManager",
    "pipelineDesc": "RtPipelineDesc",
    "graphicsPipelineDesc": "GraphicsPipelineDesc",
    "shaderTable": "ShaderTable",
    "asyncComputeLoop": "AsyncComputeLoop",
    "imguiPass": "ImGuiPass",
    "font": "ImGuiFont",
    "sceneLoader": "SceneLoader",
    "stringList": "StringList",
    "scene": "Scene",
    "sceneGraph": "SceneGraph",
    "node": "Node",
    "light": "Light",
    "material": "Material",
    "sceneCamera": "SceneCamera",
    "sceneAccelStructs": "SceneAccelStructs",
    "loadedTexture": "LoadedTexture",
    "camera": "Camera",
    "view": "View",
    "cubemapTarget": "CubemapTarget",
    "drawBatch": "DrawBatch",
    "gbufferTargets": "GBufferTargets",
    "temporalTargets": "TemporalTargets",
    "sceneRenderTargets": "SceneRenderTargets",
    "shadowMap": "ShadowMap",
    "depthPass": "DepthPass",
    "forwardShadingPass": "ForwardShadingPass",
    "gbufferFillPass": "GBufferFillPass",
    "deferredLightingPass": "DeferredLightingPass",
    "temporalAntiAliasingPass": "TemporalAntiAliasingPass",
    "toneMappingPass": "ToneMappingPass",
    "pixelReadbackPass": "PixelReadbackPass",
    "dlss": "Dlss",
    "dlssNeuralRendering": "DlssNeuralRendering",
    "dlssRayReconstruction": "DlssRayReconstruction",
    "json": "JsonDocument",
    "lightProbeSet": "LightProbeSet",
    "lightProbeCapture": "LightProbeCapture",
    "lightProbeProcessingPass": "LightProbeProcessingPass",
    "gltfMesh": "GltfMesh",
    "gltfModel": "GltfModel",
    "triangleBlas": "TriangleBlas",
    "tileMappings": "TileMappings",
    "libraryRtPipeline": "D3D12LibraryRtPipeline",
    "calibratedTimestamps": "CalibratedTimestamps",
    "pushDescriptorPipeline": "PushDescriptorPipeline",
    "descriptorBuffer": "DescriptorBuffer",
    "descriptorBufferPipeline": "DescriptorBufferPipeline",
    "meshPipelineStatistics": "MeshPipelineStatistics",
    "predicationBuffer": "PredicationBuffer",
    "binaryFile": "BinaryFile",
    "pbrtScene": "PbrtScene",
    "rtxcrScene": "RtxcrScene",
    "rtxcrNrd": "RtxcrNrd",
    "rtxmgDemo": "RtxmgDemo",
    "rtxptRenderer": "RtxptRenderer",
    "sdkMesh": "SdkMesh",
    "meshletModel": "MeshletModel",
    "objModel": "ObjModel",
    "gltfFile": "GltfFile",
    "pagedImageSet": "PagedImageSet",
    "ommBaker": "OmmBaker",
    "ptlas": "Ptlas",
    "clas": "Clas",
    "fsr": "Fsr",
    "nrd": "Nrd",
    "fbcTexture": "FbcTexture",
    "transcodedTexture": "TranscodedTexture",
    "videoPlayer": "VideoPlayer",
    "sharedTexture": "SharedTexture",
    "stagingTexture": "StagingTexture",
    "randomEngine": "RandomEngine",
    "hostCopiedTexture": "HostCopiedTexture",
    "audioOutput": "AudioOutput",
}

# Classes whose functions an optional C++ file defines -> (module in core/, that file): emitted into
# the module rather than donut.ts, for the examples linking the file to import.
MODULES = {
    "PbrtScene": ("pbrt_scene", "examples/denoised_rtao/denoised_rtao.cpp"),
    "RtxcrScene": ("rtxcr_scene", "core/rtxcr.cpp"),
    "RtxcrNrd": ("rtxcr_scene", "core/rtxcr.cpp"),
    "RtxmgDemo": ("rtxmg", "examples/rtxmg_demo/rtxmg.cpp"),
    "RtxptRenderer": ("rtxpt_renderer", "examples/rtxpt/rtxpt.cpp"),
    "SdkMesh": ("sdk_mesh", "core/sdkmesh.cpp"),
    "MeshletModel": ("meshlet_model", "core/meshlet_model.cpp"),
    "ObjModel": ("obj_model", "examples/sakura_forest_ser/obj_model.cpp"),
    "GltfFile": ("gltf_file", "examples/humanoit_viewer/gltf_file.cpp"),
    "GltfTools": ("gltf_file", "examples/humanoit_viewer/gltf_file.cpp"),
    "PagedImageSet": ("paged_images", "examples/memory_management/paged_images.cpp"),
    "OmmBaker": ("omm_bake", "examples/opacity_micromaps/omm_bake.cpp"),
    "Ptlas": ("ptlas", "core/ptlas.cpp"),
    "AudioOutput": ("audio_output", "examples/golden_line/audio_output.cpp"),
    "Clas": ("clas", "core/clas.cpp"),
    "Fsr": ("fsr", "core/fsr.cpp"),
    "Nrd": ("nrd", "core/nrd.cpp"),
    "FbcTexture": ("fbc_texture", "examples/fast_block_compress/fast_block_compress.cpp"),
    "TranscodedTexture": ("transcoded_texture", "core/basis_transcoder.cpp"),
    "VideoPlayer": ("video_player", "examples/video_texture/video_player.cpp"),
    "DirectXCollision": ("directx_collision", "core/directx_collision.cpp"),
    "Rotation": ("directx_collision", "core/directx_collision.cpp"),
    "Rtao": ("pbrt_scene", "examples/denoised_rtao/denoised_rtao.cpp"),
    "Images": ("pbrt_scene", "examples/denoised_rtao/denoised_rtao.cpp"),
}

# Further parameter names that hold one of those objects.
PARAMETER_ALIASES = {
    "srcView": "View",
    "dstView": "View",
    "previousView": "View",
    "parentNode": "Node",
    "meshNode": "Node",
    "localBindingSet": "BindingSet",
    "previousToneMappingPass": "ToneMappingPass",
}

# Classes of static methods only, holding no handle: the handle-less functions whose names start with
# the prefix go to them (Donut_ImGuiBegin -> ImGui.begin).
STATIC_ONLY = {
    "ImGui": ("Donut_ImGui",),
    # The command line and the process: what a program does before it has an App.
    "CommandLine": ("Donut_GetArg", "Donut_GetGraphicsAPIFromCommandLine", "Donut_ParseTestArgs"),
    "Program": ("Donut_SetAppName", "Donut_SetTestMode", "Donut_SetLogMinSeverity", "Donut_GraphicsAPIToString",
                "Donut_GetExecutableDirectory", "Donut_SleepMilliseconds", "Donut_FileDialog",
                "Donut_WriteBinaryFile"),
    # Raw memory for the constants and push constants a program fills by hand.
    "RawMemory": ("Donut_StoreInt32", "Donut_StoreBufferDeviceAddress", "Donut_CopyBufferDeviceAddress"),
    # The sizes of Donut's constant structures, and its list of texture formats.
    "ConstantSizes": ("Donut_GetLightConstantsSize", "Donut_GetPlanarViewConstantsSize"),
    "Formats": ("Donut_GetFormatCount", "Donut_GetFormatName"),
    # Calls NVRHI makes through Donut's device, for the programs using NVRHI's classes directly.
    "NvrhiInterop": ("Donut_CanCallNvrhiDirectly", "Donut_SetNvrhiMessageCallback", "Donut_LogNvrhiMessage",
                     "Donut_GetNvrhiStructSize"),
    # DirectXCollision's shapes and frustums, as float arrays.
    "DirectXCollision": ("Donut_Collision",),
    "Rotation": ("Donut_QuaternionRotation", "Donut_MatrixRotation"),
    "Images": ("Donut_DecodeWicImage",),
    "Rtao": ("Donut_GenerateRtao",),
    "GltfTools": ("Donut_FreeGltfImage", "Donut_FindGltfPath", "Donut_InflateGltfData", "Donut_HasRtxcrHair"),
}

# Words dropped from a function's name to make its method's name, besides the class name itself
# (Donut_GetShadowMapTexture -> shadowMap.getTexture).
NOUNS = {
    "BindlessLayoutDesc": ["BindlessLayout"],
    "RtPipelineDesc": ["RtPipeline"],
    "GraphicsPipelineDesc": ["GraphicsPipeline"],
    "ImGui": ["ImGui"],
    "GltfTools": ["Gltf"],
    "ImGuiPass": ["ImGui"],
    "ImGuiFont": ["ImGui"],
    "CubemapTarget": ["Cubemap"],
    "GBufferTargets": ["GBuffer"],
    "LightProbeSet": ["LightProbe"],
    "LoadedTexture": ["Texture"],
    "ForwardShadingPass": ["ForwardShading"],
    "GBufferFillPass": ["GBufferFill"],
    "DeferredLightingPass": ["DeferredLighting"],
    "TemporalAntiAliasingPass": ["Temporal"],
    "ToneMappingPass": ["ToneMapping"],
    "LightProbeProcessingPass": ["LightProbeProcessing"],
    "AdapterList": ["Adapters", "Adapter"],
    "AsyncComputeLoop": ["AsyncCompute"],
    "BindingLayoutDesc": ["BindingLayout"],
    "PbrtScene": ["Pbrt"],
    "RtxcrScene": ["Rtxcr"],
    "RtxmgDemo": ["Rtxmg"],
    "RtxptRenderer": ["RtxptRenderer"],
    "FbcTexture": ["Fbc"],
    "TranscodedTexture": ["Transcoded"],
    "VideoPlayer": ["Video"],
    "D3D12LibraryRtPipeline": ["D3D12LibraryRt"],
    "RandomEngine": ["Random"],
    "NvrhiInterop": ["Nvrhi", "NvrhiDirectly"],
    "DirectXCollision": ["Collision"],
    "PagedImageSet": ["PagedImages", "PagedImage"],
    # Views are planar or stereo: keep "PlanarView" / "StereoView" in the names.
    "View": [],
}

# Method names that the rules above get wrong.
METHOD_NAMES = {
    "Donut_SetViewVariableRateShading": "setVariableRateShading",
    "Donut_RtxcrCreateScene": "create",
    "Donut_RtxcrDestroyScene": "destroy",
    "Donut_RtxcrNrdCreate": "create",
    "Donut_RtxmgCreate": "create",
    "Donut_RtxmgDestroy": "destroy",
    "Donut_RtxptRendererCreate": "create",
    "Donut_RtxptRendererDestroy": "destroy",
    "Donut_CreateRayTracingPipelineDesc": "create",
    "Donut_CreateGraphicsPipelineDesc": "create",
    "Donut_CreateMeshletPipelineDesc": "createMeshlet",
    "Donut_CreateTileMappings": "create",
    "Donut_GetCalibratedTimeDomainCount": "getDomainCount",
    "Donut_GetCalibratedTimeDomain": "getDomain",
    "Donut_SampleCalibratedTimestamps": "sample",
    "Donut_AddPushDescriptorBinding": "addBinding",
    "Donut_BuildPushDescriptorPipeline": "build",
    "Donut_BeginPushDescriptorPass": "begin",
    "Donut_PushDescriptorBuffer": "pushBuffer",
    "Donut_PushDescriptorTexture": "pushTexture",
    "Donut_PushDescriptorDrawIndexed": "drawIndexed",
    "Donut_EndPushDescriptorPass": "end",
    "Donut_AddDescriptorBufferSet": "addSet",
    "Donut_BuildDescriptorBufferPipeline": "build",
    "Donut_GetDescriptorBufferSetSize": "getSetSize",
    "Donut_WriteDescriptorBufferConstantBuffer": "writeConstantBuffer",
    "Donut_WriteDescriptorBufferTexture": "writeTexture",
    "Donut_BeginDescriptorBufferPass": "begin",
    "Donut_BindDescriptorBuffer": "bindBuffer",
    "Donut_SetDescriptorBufferOffset": "setOffset",
    "Donut_DescriptorBufferDrawIndexed": "drawIndexed",
    "Donut_EndDescriptorBufferPass": "end",
    "Donut_InitPagedImageSet": "init",
    "Donut_BeginPagedImageFrame": "beginFrame",
    "Donut_SetPagedImageMips": "setMips",
    "Donut_ReferencePagedImage": "reference",
    "Donut_WaitForPagedImagesIdle": "waitIdle",
    "Donut_GetCalibratedTimestamp": "getTimestamp",
    "Donut_GetCalibratedTimestampsMaxDeviation": "getMaxDeviation",
    "Donut_GetMeshPipelineStatistic": "get",
    "Donut_SetPredicationValue": "setValue",
    "Donut_ImGuiPushFont": "push",
    "Donut_GetGraphicsAPIFromCommandLine": "getGraphicsAPI",
    "Donut_GetLightConstantsSize": "light",
    "Donut_GetPlanarViewConstantsSize": "planarView",
    "Donut_GetFormatCount": "count",
    "Donut_GetFormatName": "name",
    "Donut_DecodeWicImageRGBA8": "decodeWicRgba8",
    "Donut_CanCallNvrhiDirectly": "canCallDirectly",
    "Donut_GetHostCopiedTexture": "getTexture",
    "Donut_GetSceneTopLevelAS": "getTopLevelAS",
    "Donut_AddSceneTopLevelASInstances": "addSceneInstances",
    "Donut_AddTopLevelASInstance": "addInstance",
    "Donut_AddTopLevelASInstanceWithTransform": "addInstanceWithTransform",
    "Donut_AddTopLevelASInstanceWithHitGroup": "addInstanceWithHitGroup",
}

# Functions returning an object with a wrapper class, beyond those named <verb><Class> (AddPass,
# LoadScene, CreateBindingSetForLayout, ...).
RETURNS = {
    "Donut_EnumerateAdapters": "AdapterList",
    "Donut_CreateHeadlessApp": "App",
    "Donut_CreateHeadlessAppWithOptions": "App",
    "Donut_CreateDeferredCommandList": "CommandList",
    "Donut_CreateComputeQueueCommandList": "CommandList",
    "Donut_GetFrameCommandList": "CommandList",
    "Donut_GetCachedBindingSet": "BindingSet",
    "Donut_CreateRayTracingPipelineDesc": "RtPipelineDesc",
    "Donut_CreateMeshletPipelineDesc": "GraphicsPipelineDesc",
    "Donut_CreateMeshPipelineStatistics": "MeshPipelineStatistics",
    "Donut_CreatePredicationBuffer": "PredicationBuffer",
    "Donut_LoadBinaryFile": "BinaryFile",
    "Donut_CreateEmptyShaderTable": "ShaderTable",
    "Donut_CreateCachedShaderTable": "ShaderTable",
    "Donut_ImGuiCreateFont": "ImGuiFont",
    "Donut_FindScenes": "StringList",
    "Donut_GetLoadedScene": "Scene",
    "Donut_GetRootNode": "Node",
    "Donut_AddMeshNode": "Node",
    "Donut_GetMeshInstanceNode": "Node",
    "Donut_GetSceneGraphLight": "Light",
    "Donut_AddDirectionalLight": "Light",
    "Donut_GetSceneGraphMaterial": "Material",
    "Donut_CreateTexturedMaterial": "Material",
    "Donut_GetSceneGraphCamera": "SceneCamera",
    "Donut_BuildSceneAccelStructs": "SceneAccelStructs",
    "Donut_CreateAnimatedSceneAccelStructs": "SceneAccelStructs",
    "Donut_CreateTopLevelAS": "SceneAccelStructs",
    "Donut_CreateTopLevelASWithFlags": "SceneAccelStructs",
    "Donut_CreateEmptyTriangleBlas": "TriangleBlas",
    "Donut_LoadBindlessTexture": "LoadedTexture",
    "Donut_CreateFirstPersonCamera": "Camera",
    "Donut_CreateThirdPersonCamera": "Camera",
    "Donut_CreatePlanarView": "View",
    "Donut_CreateStereoView": "View",
    "Donut_GetStereoLeftView": "View",
    "Donut_GetLightProbeCaptureView": "View",
    "Donut_CreateCascadedShadowMap": "ShadowMap",
    "Donut_CreatePlanarShadowMap": "ShadowMap",
    "Donut_CreateShadowDepthPass": "DepthPass",
    "Donut_CreateSceneTemporalAntiAliasingPass": "TemporalAntiAliasingPass",
}

VERBS = ("Create", "Get", "Load", "Add", "Build", "Enumerate")
VARIANT_SUFFIX = re.compile(r"(With|For|From)[A-Z]\w*$")
# A name ending in one of these before the class noun keeps the noun (CopyTextureToFrame).
PREPOSITIONS = ("To", "From", "For", "With", "Of", "Into")

HEADER = """\
// Generated by tools/generate_donut_wrappers.py from donut_interop.d.ts: don't edit, regenerate.
//
// Classes over the Donut_* functions, one per kind of C++ object: each holds the object's handle
// and has the functions taking it first as methods (Donut_SetRenderCallback(pass, handler) ->
// pass.setRenderCallback(handler)). Other parameters and return values holding such objects take
// and return the classes too; other objects stay typed handles (TextureHandle, ShaderHandle, ...,
// declared in donut_handles.d.ts).
//
// - Functions that can fail return an object whose handle is null: check it with isNull().
// - A handle from somewhere else, e.g. the frame a render callback gets, is wrapped with
//   `new Frame(frame)`; that allocates, so a render callback wraps its frame once.
// - Wrapping a handle doesn't own it: the objects are owned as the functions' comments say.
//
// Import the classes used by name: `import { App, Frame } from "../core/donut";` (from examples/),
// which gives the importer their declarations only; the code is linked in from this file's object
// or, under the JIT, comes from input_pass.dll.

/// <reference path="donut_interop.d.ts" />
"""


def wrapper_class(type_, name=None):
    """The wrapper class for a declared type: XxxHandle (or `XxxHandle | null`) for a class Xxx;
    an Opaque handle goes by its parameter's name (functions not converted to typed handles yet)."""
    base = type_[:-len(" | null")] if type_.endswith(" | null") else type_
    if base.endswith("Handle") and base[:-len("Handle")] in CLASSES.values():
        return base[:-len("Handle")]
    if base == "Opaque" and name:
        return CLASSES.get(name) or PARAMETER_ALIASES.get(name)
    return None


class Param:
    def __init__(self, text):
        name, type_ = text.split(":", 1)
        self.name = name.strip()
        self.type = " ".join(type_.split())
        self.nullable = self.type.endswith(" | null")
        # A method of a TypeScript object (RenderCallback, KeyboardCallback, ...), which Donut keeps
        self.is_callback = self.type.endswith("Callback")
        self.cls = wrapper_class(self.type, self.name)

    def declaration(self):
        if self.cls:
            return f"{self.name}: {self.cls}{' | null' if self.nullable else ''}"
        return f"{self.name}: {self.type}"

    def argument(self):
        if not self.cls:
            return self.name
        if self.nullable:
            # tslang doesn't narrow `x` inside `x ? x.handle : null`; the cast does.
            return f"{self.name} ? ({self.name} as {self.cls}).handle : null"
        return f"{self.name}.handle"


class Function:
    def __init__(self, name, params, returns, comments):
        self.name = name
        self.params = [Param(p) for p in split_params(params)]
        self.returns = " ".join(returns.split())
        self.comments = comments
        self.returns_class = wrapper_class(self.returns)
        if self.returns in ("Opaque", "Opaque | null"):
            self.returns_class = RETURNS.get(name) or returned_class(name)
        # The class it goes to (None: a free function only), as a method of the object passed
        # first or as a static method making one.
        first = self.params[0] if self.params else None
        self.is_method = bool(first and first.cls and not first.nullable)
        self.target = first.cls if self.is_method else self.returns_class
        if not self.target:
            for cls, prefixes in STATIC_ONLY.items():
                if name.startswith(prefixes):
                    self.target = cls
        # A module is compiled apart from donut.ts, which it can't import (tslang would load it
        # twice): its functions take and return other classes' objects as the raw handles.
        if self.target in MODULES:
            for param in self.params[1 if self.is_method else 0:]:
                if param.cls and param.cls != self.target:
                    param.cls = None
            if self.is_method and self.returns_class and self.returns_class != self.target:
                self.returns_class = None
        # The function declared before it.
        self.previous = None


# The functions of the STATIC_ONLY classes by name, for the comments that refer to each other.
STATIC_FUNCTIONS = {}


def split_params(text):
    text = " ".join(text.split())
    return [p.strip() for p in text.split(",")] if text else []


def returned_class(function_name):
    base = VARIANT_SUFFIX.sub("", function_name[len("Donut_"):])
    for verb in VERBS:
        if base.startswith(verb) and base[len(verb):] in CLASSES.values():
            return base[len(verb):]
    return None


def parse(source):
    """The declared functions, with the comment lines right above each."""
    functions = []
    comments = []
    lines = source.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        # -mm=own's mark of a C function that can't call back into TypeScript
        if line.startswith("@nodrops "):
            line = line[len("@nodrops "):]
        if line.startswith("declare function "):
            text = line
            while not text.rstrip().endswith(";"):
                i += 1
                text += " " + lines[i].strip()
            match = re.match(r"declare function (\w+)\((.*)\)\s*:\s*(.+);$", text)
            if not match:
                sys.exit(f"can't parse: {text}")
            # Only the Donut_* functions are wrapped: others (examples/streamline_demo/streamline.cpp's Streamline_*) stay
            # free functions.
            if not match.group(1).startswith("Donut_"):
                comments = []
                i += 1
                continue
            function = Function(match.group(1), match.group(2), match.group(3), comments)
            function.previous = functions[-1] if functions else None
            if function.target in STATIC_ONLY:
                STATIC_FUNCTIONS[function.name] = function
            functions.append(function)
            comments = []
        elif line.startswith("//"):
            comments.append(line)
        else:
            comments = []
        i += 1
    return functions


def lower_first(name):
    return name[0].lower() + name[1:]


def method_name(function, cls):
    if function.name in METHOD_NAMES:
        return METHOD_NAMES[function.name]
    base = function.name[len("Donut_"):]
    longer = [c for c in CLASSES.values() if c != cls]
    # An empty NOUNS entry keeps the names whole.
    nouns = [] if NOUNS.get(cls) == [] else [cls] + NOUNS.get(cls, [])
    for noun in nouns:
        for match in re.finditer(noun, base):
            start, end = match.start(), match.end()
            # A whole word: the noun ends the name or the next word starts there.
            if end < len(base) and not (base[end].isupper() or base[end].isdigit()):
                continue
            # Part of another class's name (Scene in GetSceneGraph).
            if any(len(c) > len(noun) and base.startswith(c, start) for c in longer):
                continue
            rest = base[:start] + base[end:]
            if not rest or (end == len(base) and rest.endswith(PREPOSITIONS)):
                continue
            return lower_first(rest)
    return lower_first(base)


# "null" said of a function's result, when the result is a wrapper: "Returns null on failure",
# "Null if ...", "or null;"; not "if parentNode is null" or "(or null)", said of parameters.
NULL_RESULT = re.compile(r"\b([Nn])ull\b(?= \(after logging why\)| on failure| if | when |;)")


def comments_for(function, previous):
    comments = list(function.comments)
    # "Same, ..." refers to the function declared before, which may be in another class now.
    if comments and comments[0].startswith("// Same,") and previous and previous.target != function.target:
        comments[0] = comments[0].replace("// Same,", f"// Same as {previous.name},", 1)
    if function.target in STATIC_ONLY:
        # "Pair with Donut_ImGuiEnd" -> "Pair with ImGui.end"
        comments = [re.sub(r"Donut_\w+", lambda m: (lambda f: f"{f.target}.{method_name(f, f.target)}")(STATIC_FUNCTIONS[m.group(0)])
                           if m.group(0) in STATIC_FUNCTIONS else m.group(0), c)
                    for c in comments]
    if function.returns_class:
        comments = [NULL_RESULT.sub(lambda m: ("A" if m.group(1) == "N" else "a") + " null handle", c)
                    for c in comments]
    if comments != function.comments:
        # Rewrapped to the width of the rest (100 columns, indented by 4).
        text = " ".join(c[len("// "):] for c in comments)
        comments = ["// " + line for line in textwrap.wrap(text, 100 - 4 - len("// "))]
    return comments


PREDICATE_NAME = re.compile(r"(has|is)[A-Z]")

# Methods whose int result is a success flag (0 on failure); they return boolean too.
SUCCESS_FLAGS = {"Donut_SaveBackBufferToFile", "Donut_SaveFrameToFile", "Donut_ReadBuffer",
                 "Donut_SetSwapChainColorSpace", "Donut_SetSwapChainFormat"}


def emit_method(out, function, cls, is_static):
    params = function.params if is_static else function.params[1:]
    args = [p.argument() for p in function.params]
    if not is_static:
        args[0] = "this.handle"
    call = f"{function.name}({', '.join(args)})"
    if function.returns_class:
        returns = function.returns_class
        body = [f"return new {returns}({call});"]
    else:
        returns = function.returns
        body = [f"{call};" if returns == "void" else f"return {call};"]
    # The has*/is* predicates and success flags return int (0 or 1) over the C ABI; the methods return boolean.
    is_predicate = not is_static and returns == "int" and (
        PREDICATE_NAME.match(method_name(function, cls)) or function.name in SUCCESS_FLAGS)
    if is_predicate:
        returns = "boolean"
        body = [f"return {call} != 0;"]
    # The callbacks are kept in their retained arrays for good (see RETAINED_COMMENT), which the
    # method says with @immortalizes: under -mm=own its callers make what they pass immortal.
    kept = [p for p in params if p.is_callback]
    if kept:
        body = [f"{retained_array(p.type)}.push({p.name});" for p in kept] + [""] + body
    name = method_name(function, cls)
    signature = f"{'static ' if is_static else ''}{name}({', '.join(p.declaration() for p in params)}): {returns}"

    out.append("")
    for comment in comments_for(function, function.previous):
        if is_predicate:
            comment = comment.replace("// Non-zero if ", "// True if ").replace("// Non-zero for ", "// True for ")
        out.append(f"    {comment}")
    if kept:
        out.append(f"    @immortalizes({', '.join(repr(p.name).replace(chr(39), chr(34)) for p in kept)})")
    out.append(f"    {signature} {{")
    for line in body:
        out.append(f"        {line}" if line else "")
    out.append("    }")
    return name


def retained_array(callback_type):
    return f"retained{callback_type}s"


RETAINED_COMMENT = """\
// The callbacks handed to Donut, kept for as long as the program runs: a callback is a method of
// an object (an InputPass, a render pass) that Donut's C++ memory may be the only one to reference
// once it is set, and the collector doesn't scan that memory on Linux or Android (on Windows it
// scans all writable memory, so it found them there). Only ever pushed onto, so under -mm=own what
// they keep - the object a callback is a method of, a closure's box and what it captures - is made
// immortal where it is registered (tslang's docs/superpowers/specs/2026-10-25-own-immortal-keepers-
// design.md)."""


def handle_type(cls, handles):
    """The type of a wrapper's handle: XxxHandle once donut_handles.d.ts declares it."""
    return f"{cls}Handle" if f"{cls}Handle" in handles else "Opaque"


# The folder of a module only one example imports: that example's (examples/<example>/, beside its
# main source). The others are in core/.
MODULE_DIRS = {
    "pbrt_scene": "examples/denoised_rtao",
    "rtxmg": "examples/rtxmg_demo",
    "rtxpt_renderer": "examples/rtxpt",
    "obj_model": "examples/sakura_forest_ser",
    "gltf_file": "examples/humanoit_viewer",
    "paged_images": "examples/memory_management",
    "omm_bake": "examples/opacity_micromaps",
    "audio_output": "examples/golden_line",
    "fbc_texture": "examples/fast_block_compress",
    "video_player": "examples/video_texture",
}


def module_dir(module):
    return MODULE_DIRS.get(module, "core")


MODULE_HEADER = (
    "{classes}, as in donut.ts, over the Donut_* functions {source} defines, kept out of donut.ts "
    "(which every example links) for the examples that link {source}: import with "
    "`import {{ {names} }} from \"{import_path}\";` (from {importer}) and list {dir}/{module}.ts with "
    "{source} in the example's add_tslang_example sources."
)


# Hand-written methods appended to a generated class: TS logic on top of the interop functions.
EXTRA_METHODS = {
    "App": [
        "",
        "    // releaseResource for each of the handles, skipping the null ones (the resources a pass",
        "    // recreates on a resize, say).",
        "    releaseResources(resources: (ResourceHandle | null)[]): void {",
        "        for (const resource of resources) {",
        "            if (resource) {",
        "                Donut_ReleaseResource(this.handle, resource);",
        "            }",
        "        }",
        "    }",
        "",
        "    // The same for binding sets, skipping the null ones.",
        "    releaseBindingSets(bindingSets: BindingSet[]): void {",
        "        for (const bindingSet of bindingSets) {",
        "            if (!bindingSet.isNull()) {",
        "                Donut_ReleaseResource(this.handle, bindingSet.handle);",
        "            }",
        "        }",
        "    }",
    ],
}


def generate(functions, handles, module=None):
    all_classes = list(CLASSES.values()) + list(STATIC_ONLY)
    methods = {cls: [] for cls in all_classes}
    statics = {cls: [] for cls in all_classes}
    for function in functions:
        if function.target and function.is_method:
            methods[function.target].append(function)
        elif function.target:
            statics[function.target].append(function)

    if module:
        classes = [cls for cls in all_classes if MODULES.get(cls, (None,))[0] == module]
        source = MODULES[classes[0]][1]
        folder = module_dir(module)
        local = folder != "core"
        text = MODULE_HEADER.format(
            classes=("The " + classes[0] + " class" if len(classes) == 1 else "The classes " + ", ".join(classes)),
            source=source, names=", ".join(classes), module=module, dir=folder,
            import_path=("./" if local else "../core/") + module, importer=(folder + "/" if local else "examples/"))
        interop = posixpath.relpath("core/donut_interop.d.ts", folder)
        out = ["// Generated by tools/generate_donut_wrappers.py from donut_interop.d.ts: don't edit, regenerate.", "//"]
        out += ["// " + line for line in textwrap.wrap(text, 100 - len("// "), break_on_hyphens=False)]
        out += ["", f'/// <reference path="{interop}" />']
    else:
        classes = [cls for cls in all_classes if cls not in MODULES]
        out = [HEADER.rstrip("\n")]

    callback_types = sorted({p.type for f in functions if f.target in classes for p in f.params if p.is_callback})
    if callback_types:
        out.append("")
        out.append(RETAINED_COMMENT)
        for callback_type in callback_types:
            out.append(f"let {retained_array(callback_type)}: {callback_type}[] = [];")

    for cls in classes:
        if not methods[cls] and not statics[cls]:
            continue
        out.append("")
        if cls in STATIC_ONLY:
            out.append(f"export class {cls} {{")
            first = len(out)
            names = set()
            for function in statics[cls]:
                name = emit_method(out, function, cls, True)
                if name in names:
                    sys.exit(f"{cls}.{name} twice ({function.name})")
                names.add(name)
            del out[first]
            out.append("}")
            continue
        handle = handle_type(cls, handles)
        # @value: a wrapper is its handle and nothing else, copied rather than referenced, so
        # -mm=own has no ownership to prove when one is kept in a field (this.app.f() would
        # otherwise borrow the field) and -mm=rc no count to keep.
        out.append("@value")
        out.append(f"export class {cls} {{")
        out.append(f"    readonly handle: {handle};")
        out.append("")
        out.append(f"    constructor(handle: {handle} | null) {{")
        out.append(f"        this.handle = handle as {handle};")
        out.append("    }")
        out.append("")
        out.append("    // True if the function that returned it failed.")
        out.append("    isNull(): boolean {")
        out.append("        return !this.handle;")
        out.append("    }")
        names = set()
        for function in statics[cls]:
            name = emit_method(out, function, cls, True)
            if name in names:
                sys.exit(f"{cls}.{name} twice ({function.name})")
            names.add(name)
        for function in methods[cls]:
            name = emit_method(out, function, cls, False)
            if name in names:
                sys.exit(f"{cls}.{name} twice ({function.name})")
            names.add(name)
        out += EXTRA_METHODS.get(cls, [])
        out.append("}")
    return "\n".join(out) + "\n"


GLOBALS_HEADER = """// Generated by tools/generate_donut_wrappers.py with donut.ts: don't edit, regenerate.
//
// For the editor (tsc, through tsconfig.json) only; tslang never reads it, as nothing references
// it. It declares donut.ts's classes as globals, so the editor accepts a class that a file does not
// import; tslang does not: import it from donut.ts.

import * as Donut from "./donut";

declare global {"""


def generate_globals(classes):
    out = [GLOBALS_HEADER]
    for cls in classes:
        out.append(f"    type {cls} = Donut.{cls};")
        out.append(f"    var {cls}: typeof Donut.{cls};")
    out.append("}")
    return "\n".join(out) + "\n"


def report(functions):
    """Prints what stays a free function only, and the handles returned as Opaque."""
    for function in functions:
        if not function.target:
            print(f"free function only: {function.name}")
    for function in functions:
        if function.returns in ("Opaque", "Opaque | null") and not function.returns_class:
            print(f"returns Opaque: {function.name}")


def main():
    # The declaration files as tools/check_interop_types.py reads them: donut_handles.d.ts, the
    # files donut_interop.d.ts references, then donut_interop.d.ts.
    texts = []
    for rel in declaration_files(ROOT):
        with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
            texts.append(f.read())
    source = "\n".join(texts)
    functions = parse(source)
    handles = set(re.findall(r"^(?:@cpp )?declare class (\w+)", source, re.M))
    if "--report" in sys.argv:
        report(functions)
    text = generate(functions, handles)
    with open(OUTPUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    classes = re.findall(r"^export class (\w+)", text, re.M)
    with open(GLOBALS, "w", encoding="utf-8", newline="\n") as f:
        f.write(generate_globals(classes))
    for module in sorted({m for m, _ in MODULES.values()}):
        with open(os.path.join(ROOT, module_dir(module), module + ".ts"), "w", encoding="utf-8", newline="\n") as f:
            f.write(generate(functions, handles, module))


if __name__ == "__main__":
    main()
