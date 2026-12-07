// The Golden Line's HUD shapes (examples/golden_line/golden_line_hud.ts): the soft shades behind the corners, the rules,
// the approach line and the gauge, the buttons and their icons, the toast and the tips, laid over the
// finished frame in one full-screen pass that takes the blit's place. Each shape gives a coverage and a
// colour; they are laid over one another in order (strokes marked to join make one shape, so an icon's
// corners don't darken) in the frame's sRGB-encoded values, as the page blends, and the result goes into
// the (SRGBA8) back buffer: where no shape covers, the frame comes through unchanged.

#pragma pack_matrix(row_major)

#define HUD_MAX_SHAPES 96

cbuffer HudShapes : register(b0)
{
    float4 header;                          // x: the number of shapes
    float4 shapes[HUD_MAX_SHAPES * 5];      // per shape: geometry; kind and parameters; colour; clip box; bounds
};

Texture2D<float4> t_frame : register(t0);   // the finished frame (LDR, SRGBA8: read as linear)

float3 linearToSrgb(float3 c)
{
    return lerp(1.055 * pow(c, 1.0 / 2.4) - 0.055, c * 12.92, step(c, 0.0031308));
}

float3 srgbToLinear(float3 c)
{
    return lerp(pow((c + 0.055) / 1.055, 2.4), c / 12.92, step(c, 0.04045));
}

void hud_vs(uint id : SV_VertexID, out float4 position : SV_Position)
{
    float2 uv = float2((id << 1) & 2, id & 2);
    position = float4(uv.x * 2 - 1, 1 - uv.y * 2, 0, 1);
}

// the gradients' stops (examples/golden_line/golden_line_hud.ts's HG_*): alpha at a position 0..1
float stopsAt(int set, float t)
{
    t = saturate(t);
    if (set == 0)   // the corners: #120b0680, 3d at 46%, 12 at 74%, 00
    {
        return t < 0.46 ? lerp(0.50196, 0.23922, t / 0.46)
             : t < 0.74 ? lerp(0.23922, 0.07059, (t - 0.46) / 0.28)
             : lerp(0.07059, 0.0, (t - 0.74) / 0.26);
    }
    if (set == 1)   // the station's corner: a8, 85 at 34%, 42 at 60%, 12 at 82%, 00
    {
        return t < 0.34 ? lerp(0.65882, 0.52157, t / 0.34)
             : t < 0.60 ? lerp(0.52157, 0.25882, (t - 0.34) / 0.26)
             : t < 0.82 ? lerp(0.25882, 0.07059, (t - 0.60) / 0.22)
             : lerp(0.07059, 0.0, (t - 0.82) / 0.18);
    }
    if (set == 2)   // the label: 80, 4d at 55%, 00
    {
        return t < 0.55 ? lerp(0.50196, 0.30196, t / 0.55) : lerp(0.30196, 0.0, (t - 0.55) / 0.45);
    }
    if (set == 3)   // the cab key: b8, 75 at 56%, 00
    {
        return t < 0.56 ? lerp(0.72157, 0.45882, t / 0.56) : lerp(0.45882, 0.0, (t - 0.56) / 0.44);
    }
    if (set == 4)   // the hour's rule, downwards: clear, full at 22% to 78%, clear
    {
        return t < 0.22 ? t / 0.22 : t < 0.78 ? 1.0 : (1.0 - t) / 0.22;
    }
    // the approach line, rightwards: clear, #f6ecda6b from 30%
    return t < 0.3 ? lerp(0.0, 0.41961, t / 0.3) : 0.41961;
}

float boxDistance(float2 p, float4 rect, float r)
{
    float2 c = (rect.xy + rect.zw) * 0.5;
    float2 h = (rect.zw - rect.xy) * 0.5;
    float2 q = abs(p - c) - h + r;
    return length(max(q, 0)) + min(max(q.x, q.y), 0) - r;
}

float segmentDistance(float2 p, float2 a, float2 b)
{
    float2 ab = b - a;
    float t = saturate(dot(p - a, ab) / max(dot(ab, ab), 1e-6));
    return length(p - a - ab * t);
}

// coverage of a shape whose edge is at distance 0 (negative inside), softened over `soft` pixels
float coverage(float d, float soft)
{
    return saturate(0.5 - d / max(soft, 1e-3));
}

float4 hud_ps(float4 position : SV_Position) : SV_Target
{
    float2 p = position.xy;
    float3 sum = linearToSrgb(t_frame.Load(int3(p, 0)).rgb);
    float joined = 1e9;                 // the distance to a run of joined strokes so far
    int count = min(int(header.x), HUD_MAX_SHAPES);
    for (int i = 0; i < count; i++)
    {
        // Outside its bounds a shape covers nothing, and laying nothing over the sum leaves it as it is: skipped
        // (a run of joined strokes shares one box, so the run is skipped whole, `joined` untouched)
        float4 bounds = shapes[i * 5 + 4];
        if (any(p < bounds.xy) || any(p > bounds.zw))
        {
            continue;
        }
        float4 g = shapes[i * 5];
        float4 k = shapes[i * 5 + 1];
        float4 colour = shapes[i * 5 + 2];
        float4 clip = shapes[i * 5 + 3];
        int kind = int(k.x);
        float cover = 0;
        if (kind == 2 || kind == 3)
        {
            // strokes: k.y half width, k.z softness, k.w joins the next
            float d = kind == 2 ? segmentDistance(p, g.xy, g.zw) : abs(length(p - g.xy) - g.z);
            joined = min(joined, d - k.y);
            if (k.w > 0.5)
            {
                continue;
            }
            cover = coverage(joined, k.z);
            joined = 1e9;
        }
        else if (kind == 1)
        {
            // a box: k.y radius, k.z softness, k.w stroke width (0: filled)
            float d = boxDistance(p, g, k.y);
            cover = k.w > 0 ? coverage(abs(d + k.w * 0.5) - k.w * 0.5, k.z) : coverage(d, k.z);
        }
        else if (kind == 4)
        {
            // a radial shade: centre g.xy, radii g.zw, stops k.y; only inside the clip box
            if (any(p < clip.xy) || any(p >= clip.zw))
            {
                continue;
            }
            float t = length((p - g.xy) / g.zw);
            cover = t >= 1 ? 0 : stopsAt(int(k.y), t);
        }
        else if (kind == 5)
        {
            // a box along a gradient: stops k.y (4: down the box, else across it), softness k.z
            float inside = coverage(boxDistance(p, g, 0), k.z);
            int set = int(k.y);
            float t = set == 4 ? (p.y - g.y) / max(g.w - g.y, 1e-3) : (p.x - g.x) / max(g.z - g.x, 1e-3);
            cover = inside * stopsAt(set, t);
        }
        else if (kind == 6)
        {
            // a diamond about g.xy, half diagonal g.z
            float2 q = abs(p - g.xy);
            cover = coverage((q.x + q.y - g.z) * 0.70711, k.z);
        }
        float a = colour.a * cover;
        sum = lerp(sum, colour.rgb, a);
    }
    return float4(srgbToLinear(saturate(sum)), 1);
}
