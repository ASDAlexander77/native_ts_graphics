// The Golden Line's RTX showcase (-rtx; not part of the original page): the hit material's records, decoded from the
// buffers the rays' hits read them from (examples/golden_line/golden_line_rtxterrain.ts, golden_line_rtx.ts). No
// bindings of its own: golden_line_rtxhit.hlsli (the lit shaders') and golden_line_rtxprobe.hlsl (-test's probe) pass
// the buffers. No position fetch: D3D12's needs shader model 6.10, whose rays miss the cluster terrain on the preview
// runtime, so the records are looked up by instance, geometry and primitive on both APIs.

#ifndef GOLDEN_LINE_RTXHITDATA_HLSLI
#define GOLDEN_LINE_RTXHITDATA_HLSLI

// What a ray's closest hit is made of (object space normal, until the caller turns it).
struct RtxSurface
{
    float3 albedo;
    float3 normal;
    float roughness;
    float metal;
};

// An octahedral unit vector, 16 bits a component (golden_line_rtx.ts's octEncode).
float3 rtxOctDecode(uint packed)
{
    float2 e = float2(packed & 0xFFFF, packed >> 16) / 65535.0 * 2 - 1;
    float3 n = float3(e, 1 - abs(e.x) - abs(e.y));
    if (n.z < 0)
    {
        float2 s = float2(n.x >= 0 ? 1.0 : -1.0, n.y >= 0 ? 1.0 : -1.0);
        n.xy = (1 - abs(n.yx)) * s;
    }
    return normalize(n);
}

float3 rtxUnpackRGB8(uint c)
{
    return float3(c & 0xFF, (c >> 8) & 0xFF, (c >> 16) & 0xFF) / 255.0;
}

// The terrain's hit records (RtxTerrain): a header (slot bytes, the triangles' and the vertices' offsets in a slot), then
// per streamed chunk a slot: per cluster (its geometry index) its first vertex and first triangle (uint2), per triangle
// its 3 local vertex indices (8 bits each), per vertex its albedo (RGB8) and normal (octahedral).
RtxSurface rtxTerrainSurface(ByteAddressBuffer pool, uint slot, uint cluster, uint primitive, float2 barycentrics)
{
    uint3 header = pool.Load3(0);
    uint base = 16 + slot * header.x;
    uint2 first = pool.Load2(base + cluster * 8);
    uint tri = pool.Load(base + header.y + (first.y + primitive) * 4);
    uint3 v = uint3(tri & 0xFF, (tri >> 8) & 0xFF, (tri >> 16) & 0xFF) + first.x;
    uint at = base + header.z;
    uint2 r0 = pool.Load2(at + v.x * 8);
    uint2 r1 = pool.Load2(at + v.y * 8);
    uint2 r2 = pool.Load2(at + v.z * 8);
    float3 w = float3(1 - barycentrics.x - barycentrics.y, barycentrics.x, barycentrics.y);
    RtxSurface s;
    s.albedo = rtxUnpackRGB8(r0.x) * w.x + rtxUnpackRGB8(r1.x) * w.y + rtxUnpackRGB8(r2.x) * w.z;
    s.normal = normalize(rtxOctDecode(r0.y) * w.x + rtxOctDecode(r1.y) * w.y + rtxOctDecode(r2.y) * w.z);
    s.roughness = 0.9;
    s.metal = 0;
    return s;
}

// The structures' hit records (RtxStructures): a table (per entry, uint4: a mesh's vertex records' and indices' byte
// offsets), then per mesh placed alone its range: per vertex its albedo (RGB8) and normal (octahedral), then its indices.
RtxSurface rtxStructureSurface(ByteAddressBuffer pool, uint slot, uint primitive, float2 barycentrics)
{
    uint2 entry = pool.Load2(slot * 16);
    uint3 v = pool.Load3(entry.y + primitive * 12);
    uint2 r0 = pool.Load2(entry.x + v.x * 8);
    uint2 r1 = pool.Load2(entry.x + v.y * 8);
    uint2 r2 = pool.Load2(entry.x + v.z * 8);
    float3 w = float3(1 - barycentrics.x - barycentrics.y, barycentrics.x, barycentrics.y);
    RtxSurface s;
    s.albedo = rtxUnpackRGB8(r0.x) * w.x + rtxUnpackRGB8(r1.x) * w.y + rtxUnpackRGB8(r2.x) * w.z;
    s.normal = normalize(rtxOctDecode(r0.y) * w.x + rtxOctDecode(r1.y) * w.y + rtxOctDecode(r2.y) * w.z);
    s.roughness = 0.8;
    s.metal = 0;
    return s;
}

// The train's hit records (RtxScene.addTrain): a header (the indices' and the vertices' offsets), per range (its
// instance's payload) its first index in the combined indices (uint4), the indices (uint, combined vertex numbers), per
// vertex its normal (octahedral), albedo (RGB8), roughness and metalness (8 bits each).
RtxSurface rtxMeshSurface(ByteAddressBuffer table, uint range, uint primitive, float2 barycentrics)
{
    uint2 header = table.Load2(0);
    uint first = table.Load(16 + range * 16);
    uint3 v = table.Load3(header.x + (first + primitive * 3) * 4);
    uint4 r0 = table.Load4(header.y + v.x * 16);
    uint4 r1 = table.Load4(header.y + v.y * 16);
    uint4 r2 = table.Load4(header.y + v.z * 16);
    float3 w = float3(1 - barycentrics.x - barycentrics.y, barycentrics.x, barycentrics.y);
    RtxSurface s;
    s.normal = normalize(rtxOctDecode(r0.x) * w.x + rtxOctDecode(r1.x) * w.y + rtxOctDecode(r2.x) * w.z);
    s.albedo = rtxUnpackRGB8(r0.y) * w.x + rtxUnpackRGB8(r1.y) * w.y + rtxUnpackRGB8(r2.y) * w.z;
    float2 rm = (float2(r0.z & 0xFF, (r0.z >> 8) & 0xFF) * w.x + float2(r1.z & 0xFF, (r1.z >> 8) & 0xFF) * w.y
        + float2(r2.z & 0xFF, (r2.z >> 8) & 0xFF) * w.z) / 255.0;
    s.roughness = rm.x;
    s.metal = rm.y;
    return s;
}

#endif
