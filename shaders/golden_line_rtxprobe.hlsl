// The Golden Line's RTX showcase (-rtx; not part of the original page), -test's probe of the ray-tracing scene: rays
// straight down onto the terrain around the camera and down at a slant from it, against the terrain's instances only (examples/golden_line/
// golden_line_rtx.ts's RTX_MASK_TERRAIN), so a terrain the TLAS holds but rays can't hit fails the test.

#if !defined(TARGET_D3D11)
struct ProbeConstants
{
    float4 origin;   // xyz: the centre, render space, above the ground; w: the rays' reach (m)
    float4 spacing;  // x: the grid's spacing (m)
    float4 eye;      // xyz: the camera (render space): the second ray set's origin
};

cbuffer c_Probe : register(b0)
{
    ProbeConstants probe;
};

RaytracingAccelerationStructure t_rtxScene : register(t0);
// per ray: 1 if it hit, its distance (asuint)
RWByteAddressBuffer u_probe : register(u0);

static const uint RTX_PROBE_SIDE = 3;
static const uint RTX_MASK_TERRAIN = 1;

[numthreads(RTX_PROBE_SIDE * RTX_PROBE_SIDE * 2, 1, 1)]
void rtx_probe_cs(uint id : SV_GroupThreadID)
{
    uint k = id % (RTX_PROBE_SIDE * RTX_PROBE_SIDE);
    float2 cell = float2(k % RTX_PROBE_SIDE, k / RTX_PROBE_SIDE) - (RTX_PROBE_SIDE - 1) * 0.5;
    RayDesc ray;
    if (id < RTX_PROBE_SIDE * RTX_PROBE_SIDE)
    {
        // straight down from above
        ray.Origin = probe.origin.xyz + float3(cell.x, 0, cell.y) * probe.spacing.x;
        ray.Direction = float3(0, -1, 0);
    }
    else
    {
        // from the camera, down at a shallow slant
        ray.Origin = probe.eye.xyz;
        ray.Direction = normalize(float3(cell.x, -0.35, cell.y + 0.01));
    }
    ray.TMin = 0;
    ray.TMax = probe.origin.w;
    RayQuery<RAY_FLAG_FORCE_OPAQUE | RAY_FLAG_SKIP_PROCEDURAL_PRIMITIVES> q;
    q.TraceRayInline(t_rtxScene, RAY_FLAG_NONE, RTX_MASK_TERRAIN, ray);
    q.Proceed();
    bool hit = q.CommittedStatus() == COMMITTED_TRIANGLE_HIT;
    u_probe.Store2(id * 8, uint2(hit ? 1 : 0, asuint(hit ? q.CommittedRayT() : -1.0)));
}
#else
// (D3D11 has no ray tracing: -rtx throws there)
[numthreads(1, 1, 1)]
void rtx_probe_cs()
{
}
#endif
