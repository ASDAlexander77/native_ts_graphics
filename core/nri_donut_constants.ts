// Donut's renderer constants, for the NRI ports of the Donut examples that draw with its passes and shaders: the structs of
// donut/shaders/*_cb.h, filled as Donut's engine fills them (PlanarView, Material, DirectionalLight, PlanarShadowMap,
// DeferredLightingPass, ForwardShadingPass, ToneMappingPass, TemporalAntiAliasingPass), in floats with the steps of Donut's
// math, so the ports draw the same pixels.
//
// A struct is written to floats of an array (its ints as their bits), all of it: the floats it doesn't use become 0.
// Matrices are 16 floats, row-major, for row vectors. Colors and directions are 3 numbers.
//
// Imported with `import { PLANAR_VIEW_SIZE, fillPlanarViewConstants } from "../../core/nri_donut_constants";` (from
// examples/nri/), and listed in the example's add_tslang_nri_example sources.

import { NodePose, compose, invert } from "./scene_transform";

// The structs' sizes in bytes: PlanarViewConstants (and ForwardShadingViewConstants), MaterialConstants, LightConstants,
// DeferredLightingConstants, ForwardShadingLightConstants, ShadowConstants, DepthPassConstants, SkyConstants,
// ToneMappingConstants and TemporalAntiAliasingConstants.
export const PLANAR_VIEW_SIZE: int = 720;
export const MATERIAL_SIZE: int = 208;
export const LIGHT_SIZE: int = 112;
export const DEFERRED_LIGHTING_SIZE: int = 6496;
export const FORWARD_LIGHT_SIZE: int = 5696;
export const SHADOW_SIZE: int = 112;
export const DEPTH_PASS_SIZE: int = 64;
export const SKY_SIZE: int = 160;
export const TONE_MAPPING_SIZE: int = 80;
export const TAA_SIZE: int = 160;

// PlanarViewConstants' floats.
const VIEW_WORLD_TO_VIEW: int = 0;
const VIEW_VIEW_TO_CLIP: int = 16;
const VIEW_WORLD_TO_CLIP: int = 32;
const VIEW_CLIP_TO_VIEW: int = 48;
const VIEW_VIEW_TO_WORLD: int = 64;
const VIEW_CLIP_TO_WORLD: int = 80;
// (The last four without the pixel offset: there's none here.)
const VIEW_NO_OFFSET: int = 96;
const VIEW_VIEWPORT_SIZE: int = 162;
const VIEW_VIEWPORT_SIZE_INV: int = 164;
const VIEW_CLIP_TO_WINDOW_SCALE: int = 168;
const VIEW_CLIP_TO_WINDOW_BIAS: int = 170;
const VIEW_WINDOW_TO_CLIP_SCALE: int = 172;
const VIEW_WINDOW_TO_CLIP_BIAS: int = 174;
const VIEW_CAMERA: int = 176;

// LightConstants' floats.
const LIGHT_FLOATS: int = 28;
const LIGHT_DIRECTION: int = 0;
const LIGHT_TYPE: int = 3;
const LIGHT_COLOR: int = 8;
const LIGHT_INTENSITY: int = 11;
const LIGHT_ANGULAR_SIZE: int = 12;
const LIGHT_OUT_OF_BOUNDS_SHADOW: int = 15;
// (Then its shadows' numbers: 4 cascades, 4 objects', 4 channels.)
const LIGHT_SHADOW_CASCADES: int = 16;
const LIGHT_TYPE_DIRECTIONAL: int = 1;

// ShadowConstants' floats.
const SHADOW_FADE_SCALE: int = 16;
const SHADOW_FADE_BIAS: int = 18;
const SHADOW_CENTER_UV: int = 20;
const SHADOW_FALLOFF_DISTANCE: int = 22;
const SHADOW_MAP_SIZE: int = 24;
const SHADOW_MAP_SIZE_INV: int = 26;

// DeferredLightingConstants' floats, after its PlanarViewConstants.
const DEFERRED_AMBIENT_TOP: int = 184;
const DEFERRED_AMBIENT_BOTTOM: int = 188;
const DEFERRED_LIGHT_COUNT: int = 192;
const DEFERRED_DIFFUSE_SCALE: int = 194;
const DEFERRED_SPECULAR_SCALE: int = 195;
const DEFERRED_NOISE: int = 200;
const DEFERRED_LIGHTS: int = 216;
const DEFERRED_MAX_LIGHTS: int = 16;
const NOISE: f32[] = [
    0.059, 0.529, 0.176, 0.647,
    0.765, 0.294, 0.882, 0.412,
    0.235, 0.706, 0.118, 0.588,
    0.941, 0.471, 0.824, 0.353
];

// ForwardShadingLightConstants' floats.
const FORWARD_SHADOW_MAP_SIZE: int = 0;
const FORWARD_SHADOW_MAP_SIZE_INV: int = 2;
const FORWARD_AMBIENT_TOP: int = 4;
const FORWARD_AMBIENT_BOTTOM: int = 8;
const FORWARD_LIGHT_COUNT: int = 14;
const FORWARD_LIGHTS: int = 16;
const FORWARD_SHADOWS: int = 464;

// The turns of a cube map's faces, by rows (Donut's g_CubemapViewMatrices).
const FACE_TURNS: f32[] = [
    0.0, 0.0, 1.0, 0.0, 1.0, 0.0, -1.0, 0.0, 0.0,
    0.0, 0.0, -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0,
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -1.0, 0.0,
    1.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 1.0, 0.0,
    1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0,
    -1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, -1.0
];

const ZERO = <f32>0.0;
const HALF = <f32>0.5;
const ONE = <f32>1.0;
const TWO = <f32>2.0;
const EPSILON = <f32>1e-6;
const PI = <f32>3.141592654;

function clear(dst: f32[], at: int, count: int) {
    for (let i = 0; i < count; i++) {
        dst[at + i] = ZERO;
    }
}

function storeInt(dst: f32[], at: int, value: int) {
    Deref(<Ref<int>><Opaque>Ref(dst[at])) = value;
}

function storeAll(dst: f32[], at: int, values: f32[]) {
    for (let i = 0; i < values.length; i++) {
        dst[at + i] = values[i];
    }
}

function storeColor(dst: f32[], at: int, color: number[]) {
    for (let k = 0; k < 3; k++) {
        dst[at + k] = <f32>color[k];
    }
}

// a, then b (4 x 4).
function multiply(a: f32[], b: f32[]): f32[] {
    const result: f32[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            result.push(a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + a[i * 4 + 3] * b[12 + j]);
        }
    }
    return result;
}

function magnitude(x: f32): f32 {
    return x < ZERO ? -x : x;
}

function swapRows(m: f32[], n: int, a: int, b: int) {
    for (let k = 0; k < n; k++) {
        const value = m[a * n + k];
        m[a * n + k] = m[b * n + k];
        m[b * n + k] = value;
    }
}

// The inverse of an n x n matrix (by Gaussian elimination); all NaN if there's none.
function inverse(m: f32[], n: int): f32[] {
    const a: f32[] = [];
    const b: f32[] = [];
    for (let i = 0; i < n * n; i++) {
        a.push(m[i]);
        b.push(i % (n + 1) == 0 ? ONE : ZERO);
    }
    for (let j = 0; j < n; j++) {
        let pivot: int = j;
        for (let i = j + 1; i < n; i++) {
            if (magnitude(a[i * n + j]) > magnitude(a[pivot * n + j])) {
                pivot = i;
            }
        }
        if (magnitude(a[pivot * n + j]) < EPSILON) {
            for (let i = 0; i < n * n; i++) {
                b[i] = <f32>NaN;
            }
            return b;
        }
        if (pivot != j) {
            swapRows(a, n, j, pivot);
            swapRows(b, n, j, pivot);
        }
        const divisor = a[j * n + j];
        if (divisor != ONE) {
            for (let k = 0; k < n; k++) {
                a[j * n + k] = <f32>(a[j * n + k] / divisor);
                b[j * n + k] = <f32>(b[j * n + k] / divisor);
            }
        }
        for (let i = 0; i < n; i++) {
            if (i != j && magnitude(a[i * n + j]) > EPSILON) {
                const scale = -a[i * n + j];
                for (let k = 0; k < n; k++) {
                    a[i * n + k] += a[j * n + k] * scale;
                    b[i * n + k] += b[j * n + k] * scale;
                }
            }
        }
    }
    return b;
}

// An affine transform's 4 x 4 matrix: m's, its last column made exact.
function affine(m: f32[]): f32[] {
    const result: f32[] = [];
    for (let i = 0; i < 16; i++) {
        result.push(i == 15 ? ONE : i % 4 == 3 ? ZERO : m[i]);
    }
    return result;
}

// The inverse of an affine transform: its turn's, then its translation taken back.
function inverseAffine(m: f32[]): f32[] {
    const turn = inverse([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]], 3);
    const result: f32[] = [];
    for (let i = 0; i < 3; i++) {
        result.push(turn[i * 3]);
        result.push(turn[i * 3 + 1]);
        result.push(turn[i * 3 + 2]);
        result.push(ZERO);
    }
    for (let j = 0; j < 3; j++) {
        result.push(-m[12] * turn[j] + -m[13] * turn[3 + j] + -m[14] * turn[6 + j]);
    }
    result.push(ONE);
    return result;
}

// A planar view's PlanarViewConstants, from dst[at], for a viewport of width x height pixels.
export function fillPlanarViewConstants(viewMatrix: f32[], projection: f32[], width: int, height: int, dst: f32[], at: int) {
    const view = affine(viewMatrix);
    const viewInv = inverseAffine(view);
    const projectionInv = inverse(projection, 4);
    const viewProjection = multiply(view, projection);
    const viewProjectionInv = multiply(projectionInv, viewInv);

    clear(dst, at, PLANAR_VIEW_SIZE / 4);
    storeAll(dst, at + VIEW_WORLD_TO_VIEW, view);
    storeAll(dst, at + VIEW_VIEW_TO_WORLD, viewInv);
    for (let i = 0; i < 16; i++) {
        dst[at + VIEW_VIEW_TO_CLIP + i] = projection[i];
        dst[at + VIEW_WORLD_TO_CLIP + i] = viewProjection[i];
        dst[at + VIEW_CLIP_TO_VIEW + i] = projectionInv[i];
        dst[at + VIEW_CLIP_TO_WORLD + i] = viewProjectionInv[i];
        dst[at + VIEW_NO_OFFSET + i] = projection[i];
        dst[at + VIEW_NO_OFFSET + 16 + i] = viewProjection[i];
        dst[at + VIEW_NO_OFFSET + 32 + i] = projectionInv[i];
        dst[at + VIEW_NO_OFFSET + 48 + i] = viewProjectionInv[i];
    }

    for (let k = 0; k < 2; k++) {
        const size = <f32>(k == 0 ? width : height);
        const scale = k == 0 ? HALF * size : -HALF * size;
        const bias = size * HALF;
        const scaleInv = <f32>(ONE / scale);
        dst[at + VIEW_VIEWPORT_SIZE + k] = size;
        dst[at + VIEW_VIEWPORT_SIZE_INV + k] = <f32>(ONE / size);
        dst[at + VIEW_CLIP_TO_WINDOW_SCALE + k] = scale;
        dst[at + VIEW_CLIP_TO_WINDOW_BIAS + k] = bias;
        dst[at + VIEW_WINDOW_TO_CLIP_SCALE + k] = scaleInv;
        dst[at + VIEW_WINDOW_TO_CLIP_BIAS + k] = -bias * scaleInv;
    }

    // The camera's direction for an orthographic projection, else its position.
    const orthographic = projection[11] == ZERO;
    const row = orthographic ? 8 : 12;
    for (let k = 0; k < 3; k++) {
        dst[at + VIEW_CAMERA + k] = viewInv[row + k];
    }
    dst[at + VIEW_CAMERA + 3] = orthographic ? ZERO : ONE;
}

// The PlanarViewConstants (ForwardShadingViewConstants) of one face (0 to 5) of a Donut CubemapView around the camera of
// viewMatrix: its reverse infinite projection from zNear, resolution x resolution pixels.
export function fillCubemapFaceViewConstants(viewMatrix: f32[], zNear: number, resolution: int, face: int, dst: f32[]) {
    const turn: f32[] = [];
    for (let i = 0; i < 16; i++) {
        turn.push(i == 15 ? ONE : i % 4 == 3 || i > 11 ? ZERO : FACE_TURNS[face * 9 + Math.floor(i / 4) * 3 + i % 4]);
    }
    const projection: f32[] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0];
    projection[14] = <f32>zNear;
    fillPlanarViewConstants(multiply(affine(viewMatrix), turn), projection, resolution, resolution, dst, 0);
}

// The MaterialConstants of a Donut material with a base or diffuse texture and default parameters.
export function fillTexturedMaterialConstants(specularGloss: boolean, dst: f32[]) {
    const useSpecularGlossModel: int = 1;
    const useBaseOrDiffuseTexture: int = 8;
    clear(dst, 0, MATERIAL_SIZE / 4);
    // The base or diffuse color, the flags; no specular nor emissive color.
    dst[0] = ONE;
    dst[1] = ONE;
    dst[2] = ONE;
    storeInt(dst, 3, specularGloss ? useBaseOrDiffuseTexture + useSpecularGlossModel : useBaseOrDiffuseTexture);
    // The opacity, the normal texture's scale, the occlusion's strength, the alpha cutoff.
    dst[12] = ONE;
    dst[15] = ONE;
    dst[16] = ONE;
    dst[17] = -ONE;
    // The textures' bindless descriptors: none.
    for (let i = 19; i < 26; i++) {
        storeInt(dst, i, -1);
    }
    // The normal texture's transform.
    dst[26] = ONE;
    dst[27] = ONE;
}

function normalize(v: number[]): number[] {
    const length = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    return [v[0] / length, v[1] / length, v[2] / length];
}

function cross(a: number[], b: number[]): number[] {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

// The transform of a Donut DirectionalLight's node shining along direction, under an untransformed node: Light.SetDirection
// takes the look-at transform apart into the node's rotation and scale, and the node puts it together again.
function directionalLightTransform(direction: number[]): number[] {
    const look = normalize(direction);
    const left = normalize(Math.abs(look[0]) > Math.abs(look[2]) ? [-look[1], look[0], 0.0] : [0.0, -look[2], look[1]]);
    const up = cross(look, left);
    const pose = new NodePose();
    pose.setTransform(invert([-left[0], up[0], -look[0], -left[1], up[1], -look[1], -left[2], up[2], -look[2], 0.0, 0.0, 0.0]));
    return pose.transform();
}

// The LightConstants, from dst[at], of a white Donut DirectionalLight shining along direction, angularSize in degrees, without
// shadows.
export function fillDirectionalLightConstants(direction: number[], angularSize: number, irradiance: number, dst: f32[], at: int) {
    const transform = directionalLightTransform(direction);
    const back = normalize([transform[6], transform[7], transform[8]]);
    const shining = normalize([-back[0], -back[1], -back[2]]);
    clear(dst, at, LIGHT_FLOATS);
    storeColor(dst, at + LIGHT_DIRECTION, shining);
    storeInt(dst, at + LIGHT_TYPE, LIGHT_TYPE_DIRECTIONAL);
    storeColor(dst, at + LIGHT_COLOR, [1.0, 1.0, 1.0]);
    dst[at + LIGHT_INTENSITY] = <f32>irradiance;
    const degree = <f32>(PI / <f32>180.0);
    dst[at + LIGHT_ANGULAR_SIZE] = <f32>(angularSize < 0.0 ? 0.0 : angularSize > 90.0 ? 90.0 : angularSize) * degree;
    dst[at + LIGHT_OUT_OF_BOUNDS_SHADOW] = ONE;
    for (let i = 0; i < 12; i++) {
        storeInt(dst, at + LIGHT_SHADOW_CASCADES + i, -1);
    }
}

// The DeferredLightingConstants DeferredLightingPass::Render writes for a planar view (fillPlanarViewConstants' arguments), the
// lights (their LightConstants), ambient colors from above and below; no shadows, light probes or ambient occlusion.
export function fillDeferredLightingConstants(viewMatrix: f32[], projection: f32[], width: int, height: int, lights: f32[],
    ambientTop: number[], ambientBottom: number[], dst: f32[]) {
    clear(dst, 0, DEFERRED_LIGHTING_SIZE / 4);
    fillPlanarViewConstants(viewMatrix, projection, width, height, dst, 0);
    storeColor(dst, DEFERRED_AMBIENT_TOP, ambientTop);
    storeColor(dst, DEFERRED_AMBIENT_BOTTOM, ambientBottom);
    dst[DEFERRED_DIFFUSE_SCALE] = ONE;
    dst[DEFERRED_SPECULAR_SCALE] = ONE;
    for (let i = 0; i < 16; i++) {
        dst[DEFERRED_NOISE + i] = NOISE[i];
    }
    const lightCount = Math.floor(lights.length / LIGHT_FLOATS);
    const count: int = lightCount < DEFERRED_MAX_LIGHTS ? lightCount : DEFERRED_MAX_LIGHTS;
    storeInt(dst, DEFERRED_LIGHT_COUNT, count);
    for (let i = 0; i < count * LIGHT_FLOATS; i++) {
        dst[DEFERRED_LIGHTS + i] = lights[i];
    }
}

// The ForwardShadingLightConstants ForwardShadingPass::PrepareLights writes for ambient colors from above and below alone: no
// lights, light probes or shadow map.
export function fillForwardLightConstants(ambientTop: number[], ambientBottom: number[], dst: f32[]) {
    clear(dst, 0, FORWARD_LIGHT_SIZE / 4);
    fillForwardShadowMapSize(0, dst);
    storeColor(dst, FORWARD_AMBIENT_TOP, ambientTop);
    storeColor(dst, FORWARD_AMBIENT_BOTTOM, ambientBottom);
}

// (1 / 0, infinity, without a shadow map: as Donut's.)
function fillForwardShadowMapSize(resolution: int, dst: f32[]) {
    const size = <f32>resolution;
    for (let k = 0; k < 2; k++) {
        dst[FORWARD_SHADOW_MAP_SIZE + k] = size;
        dst[FORWARD_SHADOW_MAP_SIZE_INV + k] = <f32>(ONE / size);
    }
}

// Those for a directional light too (fillDirectionalLightConstants' arguments), with the shadow map of shadowMapResolution
// (its ShadowConstants: setupPlanarShadowMap's) or none (0: shadow isn't used).
export function fillForwardSunLightConstants(direction: number[], angularSize: number, irradiance: number, shadow: f32[],
    shadowMapResolution: int, ambientTop: number[], ambientBottom: number[], dst: f32[]) {
    fillForwardLightConstants(ambientTop, ambientBottom, dst);
    fillForwardShadowMapSize(shadowMapResolution, dst);
    storeInt(dst, FORWARD_LIGHT_COUNT, 1);
    fillDirectionalLightConstants(direction, angularSize, irradiance, dst, FORWARD_LIGHTS);
    if (shadowMapResolution > 0) {
        storeAll(dst, FORWARD_SHADOWS, shadow);
        storeInt(dst, FORWARD_LIGHTS + LIGHT_SHADOW_CASCADES, 0);
        dst[FORWARD_LIGHTS + LIGHT_OUT_OF_BOUNDS_SHADOW] = ZERO;
    }
}

// A Donut PlanarShadowMap (one orthographic view; a D24S8 texture array of one resolution x resolution slice, depth cleared to
// 1) for a directional light shining along direction, fitted to world-space bounds (min x, y, z, max x, y, z; grown by 1% of
// their diagonal) as PlanarShadowMap::SetupWholeSceneDirectionalLightView fits it (with
// patches/Donut-planar-shadow-map-whole-scene-depth-range.patch), its shadows fading out over fadeRange (in the world) at its
// edges: the DepthPassConstants and the ShadowConstants. Whether its view is mirrored (the depth pass's front faces
// counterclockwise).
export function setupPlanarShadowMap(direction: number[], bounds: f32[], resolution: int, fadeRange: number,
    depthConstants: f32[], shadowConstants: f32[]): boolean {
    const flip = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0];
    const worldToLight = invert(compose(flip, directionalLightTransform(direction)));
    const view: f32[] = [];
    for (let i = 0; i < 4; i++) {
        for (let k = 0; k < 3; k++) {
            view.push(<f32>worldToLight[i * 3 + k]);
        }
        view.push(i == 3 ? ONE : ZERO);
    }

    // The bounds, grown, then in the light's space.
    const dx = bounds[3] - bounds[0];
    const dy = bounds[4] - bounds[1];
    const dz = bounds[5] - bounds[2];
    const margin = <f32>0.01 * <f32>Math.sqrt(dx * dx + dy * dy + dz * dz);
    const least: f32[] = [];
    const most: f32[] = [];
    for (let k = 0; k < 3; k++) {
        let low = view[12 + k];
        let high = view[12 + k];
        for (let i = 0; i < 3; i++) {
            const e = (bounds[i] - margin) * view[i * 4 + k];
            const f = (bounds[3 + i] + margin) * view[i * 4 + k];
            low += e < f ? e : f;
            high += e < f ? f : e;
        }
        least.push(low);
        most.push(high);
    }
    // A square across the light, for square texels.
    const across = most[0] - least[0];
    const along = most[1] - least[1];
    const widest = across < along ? along : across;
    for (let k = 0; k < 2; k++) {
        const grown = HALF * (widest - (k == 0 ? across : along));
        least[k] -= grown;
        most[k] += grown;
    }

    // Donut's orthoProjD3DStyle.
    const projection: f32[] = [];
    for (let i = 0; i < 16; i++) {
        projection.push(i == 15 ? ONE : ZERO);
    }
    for (let k = 0; k < 3; k++) {
        const scale = <f32>(ONE / (most[k] - least[k]));
        projection[k * 5] = k < 2 ? TWO * scale : scale;
        projection[12 + k] = k < 2 ? -(least[k] + most[k]) * scale : -least[k] * scale;
    }

    const viewProjection = multiply(view, projection);
    storeAll(depthConstants, 0, viewProjection);

    clear(shadowConstants, 0, SHADOW_SIZE / 4);
    const clipToTexture: f32[] = [0.5, 0.0, 0.0, 0.0, 0.0, -0.5, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.5, 0.5, 0.0, 1.0];
    storeAll(shadowConstants, 0, multiply(viewProjection, clipToTexture));
    const size = <f32>resolution;
    const first = <f32>(ONE / size);
    const last = <f32>((size - ONE) / size);
    for (let k = 0; k < 2; k++) {
        const texels = <f32>(<f32>fadeRange * size / (most[k] - least[k]));
        const fade = <f32>((texels < ONE ? ONE : texels < size * HALF ? texels : size * HALF) / size);
        shadowConstants[SHADOW_FADE_SCALE + k] = <f32>(-ONE / fade);
        shadowConstants[SHADOW_FADE_BIAS + k] = <f32>((last - first) / (TWO * fade));
        shadowConstants[SHADOW_CENTER_UV + k] = first + (last - first) * HALF;
        shadowConstants[SHADOW_MAP_SIZE + k] = size;
        shadowConstants[SHADOW_MAP_SIZE_INV + k] = first;
    }
    shadowConstants[SHADOW_FALLOFF_DISTANCE] = ONE;

    const determinant = view[0] * view[5] * view[10] + view[1] * view[6] * view[8] + view[2] * view[4] * view[9]
        - (view[8] * view[5] * view[2] + view[9] * view[6] * view[0] + view[10] * view[4] * view[1]);
    return determinant < ZERO;
}

// The SkyConstants EnvironmentMapPass::Render writes for a planar view: from clip space to the world around the camera.
export function fillSkyConstants(viewMatrix: f32[], projection: f32[], dst: f32[]) {
    const viewInv = inverseAffine(affine(viewMatrix));
    const toCamera: f32[] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    for (let k = 12; k < 15; k++) {
        toCamera[k] = -viewInv[k];
    }
    clear(dst, 0, SKY_SIZE / 4);
    storeAll(dst, 0, multiply(multiply(inverse(projection, 4), viewInv), toCamera));
}

// ToneMappingParameters' defaults, and ToneMappingPass's range of luminance (logarithms).
const LEAST_LOG_LUMINANCE = <f32>-10.0;
const MOST_LOG_LUMINANCE = <f32>4.0;
const LEAST_ADAPTED_LUMINANCE = <f32>0.02;
const MOST_ADAPTED_LUMINANCE = <f32>0.5;
const EXPOSURE_BIAS = -0.5;
const WHITE_POINT = <f32>3.0;

// The ToneMappingConstants ToneMappingPass writes with its default parameters: for the histogram of a view of width x height
// pixels,
export function fillHistogramConstants(width: int, height: int, dst: f32[]) {
    clear(dst, 0, TONE_MAPPING_SIZE / 4);
    const scale = <f32>(ONE / (MOST_LOG_LUMINANCE - LEAST_LOG_LUMINANCE));
    storeInt(dst, 2, width);
    storeInt(dst, 3, height);
    dst[4] = scale;
    dst[5] = -LEAST_LOG_LUMINANCE * scale;
}

// for the exposure, adapting over frameTime seconds (0 keeps it),
export function fillExposureConstants(frameTime: number, dst: f32[]) {
    clear(dst, 0, TONE_MAPPING_SIZE / 4);
    dst[4] = MOST_LOG_LUMINANCE - LEAST_LOG_LUMINANCE;
    dst[5] = LEAST_LOG_LUMINANCE;
    // The histogram's part that counts, the speeds of adapting up and down.
    dst[6] = <f32>0.8;
    dst[7] = <f32>0.95;
    dst[8] = ONE;
    dst[9] = HALF;
    dst[10] = LEAST_ADAPTED_LUMINANCE;
    dst[11] = MOST_ADAPTED_LUMINANCE;
    dst[12] = <f32>frameTime;
}

// and for the tone mapping, without a color lookup table.
export function fillToneMappingConstants(dst: f32[]) {
    clear(dst, 0, TONE_MAPPING_SIZE / 4);
    dst[10] = LEAST_ADAPTED_LUMINANCE;
    dst[11] = MOST_ADAPTED_LUMINANCE;
    dst[13] = <f32>Math.pow(2.0, EXPOSURE_BIAS);
    dst[14] = <f32>(ONE / (WHITE_POINT * WHITE_POINT));
}

// The TemporalAntiAliasingConstants TemporalAntiAliasingPass::RenderMotionVectors writes for a planar view and the previous
// frame's, both of width x height pixels, and a stencil mask: the reprojection into the previous view.
export function fillMotionVectorConstants(viewMatrix: f32[], projection: f32[], previousViewMatrix: f32[],
    previousProjection: f32[], width: int, height: int, stencilMask: int, dst: f32[]) {
    const reprojection = multiply(inverseAffine(affine(viewMatrix)), affine(previousViewMatrix));
    clear(dst, 0, TAA_SIZE / 4);
    storeAll(dst, 0, multiply(multiply(inverse(projection, 4), reprojection), previousProjection));
    dst[18] = <f32>width;
    dst[19] = <f32>height;
    storeInt(dst, 36, stencilMask);
}

// Those TemporalAntiAliasingPass::TemporalResolve writes with its default parameters for a view and a resolved color of
// width x height pixels; the new frame alone without a history (the first frame).
export function fillTemporalResolveConstants(width: int, height: int, hasHistory: boolean, dst: f32[]) {
    const most = <f32>10000.0;
    clear(dst, 0, TAA_SIZE / 4);
    for (let k = 0; k < 2; k++) {
        const size = <f32>(k == 0 ? width : height);
        // The input's size, the output's, its inverse, one over the other and back.
        dst[18 + k] = size;
        dst[22 + k] = size;
        dst[26 + k] = <f32>(ONE / size);
        dst[28 + k] = ONE;
        dst[30 + k] = ONE;
    }
    // The history's clamping factor, the new frame's weight, the most radiance and its inverse.
    dst[32] = ONE;
    dst[33] = hasHistory ? <f32>0.1 : ONE;
    dst[34] = most;
    dst[35] = <f32>(ONE / most);
}
