// A garment is a skirt if it goes around both legs together. It gets a net of points about SPACING apart, on the surface, that
// skirt_motion.ts moves; its vertices, and the trims on it, go where the net does. A layer that ends below the waist is sewn to
// the one it's closest to there.

#include "skirt_cloth.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <limits>
#include <map>
#include <numeric>
#include <queue>
#include <set>
#include <unordered_map>

namespace
{
    using Vec = std::array<float, 3>;

    constexpr float PI = 3.14159265f;
    constexpr float SPACING = 0.022f;
    // How far around a place the points it follows are, in SPACINGs.
    constexpr float AROUND = 2.1f;
    // The heights over and under the hip joints that a skirt is held at and free from.
    constexpr float HELD = 0.09f;
    constexpr float FREE = -0.05f;
    // Trims no further from a skirt than this are on it.
    constexpr float TRIM = 0.012f;
    // How far apart two layers are at most to be kept in order.
    constexpr float LAYERS = 0.03f;
    // The stiffness of the net's links along it, and across two of its triangles, where the cloth bends.
    constexpr float STRETCH = 0.85f;
    constexpr float BEND = 0.12f;

    Vec operator+(const Vec& a, const Vec& b) { return { a[0] + b[0], a[1] + b[1], a[2] + b[2] }; }
    Vec operator-(const Vec& a, const Vec& b) { return { a[0] - b[0], a[1] - b[1], a[2] - b[2] }; }
    Vec operator*(const Vec& a, float s) { return { a[0] * s, a[1] * s, a[2] * s }; }
    float Dot(const Vec& a, const Vec& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
    Vec Cross(const Vec& a, const Vec& b)
    {
        return { a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] };
    }
    float Length(const Vec& a) { return std::sqrt(Dot(a, a)); }
    Vec Unit(const Vec& a)
    {
        const float length = Length(a);
        return length > 1e-12f ? a * (1 / length) : Vec{ 0, 1, 0 };
    }
    float Smooth(float t)
    {
        t = std::clamp(t, 0.f, 1.f);
        return t * t * (3 - 2 * t);
    }

    Vec Turn(const float* m, const Vec& v)
    {
        return { m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
            m[2] * v[0] + m[6] * v[1] + m[10] * v[2] };
    }
    Vec Move(const float* m, const Vec& v) { return Turn(m, v) + Vec{ m[12], m[13], m[14] }; }
    // The inverse of Turn, for a rotation and a scale the same along all axes.
    Vec TurnBack(const float* m, const Vec& v)
    {
        const float scale = 1 / (m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
        return Vec{ m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[4] * v[0] + m[5] * v[1] + m[6] * v[2],
            m[8] * v[0] + m[9] * v[1] + m[10] * v[2] } * scale;
    }

    Vec Skinned(const float* palette, const int* joints, const float* weights, const Vec& v, bool place)
    {
        Vec out = { 0, 0, 0 };
        for (int j = 0; j < 4; ++j)
            if (weights[j] != 0)
            {
                const float* m = palette + size_t(joints[j]) * 16;
                out = out + (place ? Move(m, v) : Turn(m, v)) * weights[j];
            }
        return out;
    }

    // v turned as the shortest way from one unit direction to another.
    Vec Arc(const Vec& from, const Vec& to, const Vec& v)
    {
        const float c = Dot(from, to);
        if (c < -0.9999f)
            return v * -1.f;
        const Vec axis = Cross(from, to);
        return v * c + Cross(axis, v) + axis * (Dot(axis, v) / (1 + c));
    }

    // Which of the bones a joint moves with: the hips, three of the spine, the thighs and the calves; -1 for the rest.
    int BoneOf(std::string name)
    {
        for (const char* prefix : { "mixamorig:", "mixamorig" })
            if (name.rfind(prefix, 0) == 0)
            {
                name = name.substr(std::string(prefix).size());
                break;
            }
        static const std::map<std::string, int> MIXAMO = { { "Hips", 0 }, { "Spine", 1 }, { "Spine1", 2 }, { "Spine2", 3 },
            { "LeftUpLeg", 4 }, { "RightUpLeg", 5 }, { "LeftLeg", 6 }, { "RightLeg", 7 }, { "pelvis", 0 }, { "spine_01", 1 },
            { "spine_02", 1 }, { "spine_03", 2 }, { "spine_04", 2 }, { "spine_05", 3 } };
        const auto found = MIXAMO.find(name);
        if (found != MIXAMO.end())
            return found->second;
        const int side = name.size() > 2 && name.substr(name.size() - 2) == "_r" ? 1 : 0;
        return name.rfind("thigh", 0) == 0 ? 4 + side : name.rfind("calf", 0) == 0 ? 6 + side : -1;
    }

    // Where a joint is, by its name in either skeleton; -1 for none.
    int FindJoint(const std::vector<ClothJoint>& joints, const char* mixamo, const char* unreal)
    {
        for (size_t i = 0; i < joints.size(); ++i)
            if (joints[i].name == unreal || joints[i].name == std::string("mixamorig") + mixamo
                || joints[i].name == std::string("mixamorig:") + mixamo)
                return int(i);
        return -1;
    }

    struct Radius
    {
        bool beside;
        float out;    // of the place from the axis
        float radius; // of the bone there, 0 for none
    };

    Radius At(const SkirtCloth::Bone& bone, const Vec& p)
    {
        constexpr int AROUND_IT = SkirtCloth::LONGITUDES;
        const Vec d = p - bone.origin;
        const float along = (Dot(d, bone.axis) - bone.low) / (bone.high - bone.low) * (SkirtCloth::HEIGHTS - 1);
        const float x = Dot(d, bone.side);
        const float z = Dot(d, bone.front);
        const float out = std::hypot(x, z);
        if (along < 0 || along > SkirtCloth::HEIGHTS - 1)
            return { false, out, 0 };
        const float around = (std::atan2(x, z) / (2 * PI) + 1) * AROUND_IT;
        const int u = int(around);
        const int v = std::min(int(along), SkirtCloth::HEIGHTS - 2);
        const float fu = around - float(u);
        const float fv = along - float(v);
        const auto at = [&](int i, int j) { return bone.radii[size_t((v + j) * AROUND_IT + (u + i) % AROUND_IT)]; };
        return { true, out, (at(0, 0) * (1 - fu) + at(1, 0) * fu) * (1 - fv) + (at(0, 1) * (1 - fu) + at(1, 1) * fu) * fv };
    }
}

bool SkirtCloth::IsTrunkOrLeg(const std::string& name)
{
    return BoneOf(name) >= 0;
}

bool SkirtCloth::Build(const std::vector<ClothPart>& parts, const std::vector<ClothJoint>& joints)
{
    static constexpr const char* NAMES[8][2] = { { "Hips", "pelvis" }, { "Spine", "spine_01" }, { "Spine1", "spine_03" },
        { "Spine2", "spine_05" }, { "LeftUpLeg", "thigh_l" }, { "RightUpLeg", "thigh_r" }, { "LeftLeg", "calf_l" },
        { "RightLeg", "calf_r" } };
    int found[8];
    for (int b = 0; b < 8; ++b)
        if ((found[b] = FindJoint(joints, NAMES[b][0], NAMES[b][1])) < 0)
            return false;
    const int ends[8] = { found[1], found[2], found[3], FindJoint(joints, "Neck", "neck_01"), found[6], found[7],
        FindJoint(joints, "LeftFoot", "foot_l"), FindJoint(joints, "RightFoot", "foot_r") };
    if (ends[3] < 0 || ends[6] < 0 || ends[7] < 0)
        return false;
    const Vec thigh = (joints[size_t(found[4])].place + joints[size_t(found[5])].place) * 0.5f;
    const float hip = m_hip = thigh[1];

    // The garments' places, the pieces they are joined to, and the skirts among those.
    struct Sheet
    {
        std::vector<int> spots;
        float low = std::numeric_limits<float>::max();
        float high = -std::numeric_limits<float>::max();
        bool skirt = false;
        bool trim = false;
        size_t part = 0;
    };
    std::vector<Spot> spots;
    std::vector<int> sheetOf;
    std::vector<Sheet> sheets;
    std::vector<std::vector<int>> spotOf(parts.size());
    std::vector<std::vector<int>> neighbors; // of a spot, along the triangles' edges
    for (size_t p = 0; p < parts.size(); ++p)
    {
        const ClothPart& part = parts[p];
        // Whether it may be a skirt, or on one, by how high it is.
        float low = std::numeric_limits<float>::max();
        float high = -low;
        for (const ClothPart::Vertex& v : part.vertices)
        {
            low = std::min(low, v.position[1]);
            high = std::max(high, v.position[1]);
        }
        if (low > hip + HELD || high < hip - 0.3f)
            continue;
        const size_t first = spots.size();
        std::map<std::array<int, 3>, int> welded;
        for (const ClothPart::Vertex& v : part.vertices)
        {
            std::array<int, 3> key;
            for (size_t d = 0; d < 3; ++d)
                key[d] = int(std::lround(v.position[d] * 1e5f));
            const auto [at, added] = welded.try_emplace(key, int(spots.size()));
            if (added)
            {
                Spot spot{};
                spot.position = v.position;
                std::copy_n(v.joints, 4, spot.joints);
                std::copy_n(v.weights, 4, spot.weights);
                spots.push_back(spot);
            }
            spotOf[p].push_back(at->second);
        }
        std::vector<int> root(spots.size() - first);
        std::iota(root.begin(), root.end(), 0);
        const auto top = [&](int i)
        {
            while (root[size_t(i)] != i)
                i = root[size_t(i)] = root[size_t(root[size_t(i)])];
            return i;
        };
        neighbors.resize(spots.size());
        for (size_t t = 0; t + 2 < part.indices.size(); t += 3)
            for (size_t k = 0; k < 3; ++k)
            {
                const int a = spotOf[p][part.indices[t + k]];
                const int b = spotOf[p][part.indices[t + (k + 1) % 3]];
                root[size_t(top(a - int(first)))] = top(b - int(first));
                neighbors[size_t(a)].push_back(b);
                neighbors[size_t(b)].push_back(a);
            }
        std::map<int, int> sheetAt;
        sheetOf.resize(spots.size());
        for (size_t i = first; i < spots.size(); ++i)
        {
            const auto [at, added] = sheetAt.try_emplace(top(int(i - first)), int(sheets.size()));
            if (added)
            {
                sheets.emplace_back();
                sheets.back().part = p;
            }
            Sheet& sheet = sheets[size_t(at->second)];
            sheet.spots.push_back(int(i));
            sheet.low = std::min(sheet.low, spots[i].position[1]);
            sheet.high = std::max(sheet.high, spots[i].position[1]);
            sheetOf[i] = at->second;
        }
    }
    bool any = false;
    for (Sheet& sheet : sheets)
    {
        // Goes from side to side ahead of and behind where the legs meet: trousers have nothing there, or, if they're tight and the
        // legs touch, a surface for each leg. Loose ones, as pyjamas, may meet lower, so what's long is looked at lower.
        const bool isLong = sheet.low < hip - 0.3f;
        const float from = isLong ? -0.17f : -0.1f;
        const float to = isLong ? -0.3f : -0.2f;
        bool ahead = false;
        bool behind = false;
        for (const int i : sheet.spots)
        {
            const Vec d = spots[size_t(i)].position - thigh;
            if (d[1] > from || d[1] < to || d[0] > 0)
                continue;
            const bool crosses = std::any_of(neighbors[size_t(i)].begin(), neighbors[size_t(i)].end(),
                [&](int n) { return spots[size_t(n)].position[0] > thigh[0]; });
            ahead = ahead || (crosses && d[2] > 0.05f);
            behind = behind || (crosses && d[2] < -0.05f);
        }
        sheet.skirt = ahead && behind && sheet.high > hip - 0.12f && sheet.low > joints[size_t(ends[6])].place[1];
        any = any || sheet.skirt;
    }
    if (!any)
        return false;

    // Points over the skirts, no two closer than SPACING along the surface; the edges first, to have their shape. around
    // has, by spot, the points close to it and how far away they are.
    std::vector<std::vector<std::pair<float, int>>> around(spots.size());
    std::vector<float> away(spots.size(), std::numeric_limits<float>::max());
    std::vector<int> owner(spots.size(), -1);
    std::vector<int> pointSheet;
    std::unordered_map<int, float> reached;
    const auto addPoint = [&](int from)
    {
        const int point = int(m_points.size());
        m_points.push_back({ 0, -1, 0 });
        m_pointSpots.push_back(from);
        pointSheet.push_back(sheetOf[size_t(from)]);
        reached.clear();
        std::priority_queue<std::pair<float, int>, std::vector<std::pair<float, int>>, std::greater<>> queue;
        queue.push({ 0.f, from });
        reached[from] = 0;
        while (!queue.empty())
        {
            const auto [distance, i] = queue.top();
            queue.pop();
            if (distance > reached[i])
                continue;
            around[size_t(i)].push_back({ distance, point });
            if (distance < away[size_t(i)])
            {
                away[size_t(i)] = distance;
                owner[size_t(i)] = point;
            }
            for (const int n : neighbors[size_t(i)])
            {
                const float next = distance + Length(spots[size_t(n)].position - spots[size_t(i)].position);
                const auto at = reached.find(n);
                if (next < AROUND * SPACING && (at == reached.end() || next < at->second))
                {
                    reached[n] = next;
                    queue.push({ next, n });
                }
            }
        }
    };
    for (const Sheet& sheet : sheets)
    {
        if (!sheet.skirt)
            continue;
        std::map<std::pair<int, int>, int> uses;
        const ClothPart& part = parts[sheet.part];
        const int own = sheetOf[size_t(sheet.spots[0])];
        for (size_t t = 0; t + 2 < part.indices.size(); t += 3)
            for (size_t k = 0; k < 3; ++k)
            {
                const int a = spotOf[sheet.part][part.indices[t + k]];
                const int b = spotOf[sheet.part][part.indices[t + (k + 1) % 3]];
                if (a != b && sheetOf[size_t(a)] == own)
                    ++uses[{ std::min(a, b), std::max(a, b) }];
            }
        for (const auto& [edge, count] : uses)
            if (count == 1)
                for (const int i : { edge.first, edge.second })
                    if (away[size_t(i)] >= SPACING)
                        addPoint(i);
        for (const int i : sheet.spots)
            if (away[size_t(i)] >= SPACING)
                addPoint(i);
    }

    // The net's triangles are those of the surface that have three points closest to their corners.
    std::map<std::array<int, 3>, std::array<int, 3>> net;
    for (size_t p = 0; p < parts.size(); ++p)
        for (size_t t = 0; t + 2 < parts[p].indices.size() && !spotOf[p].empty(); t += 3)
        {
            std::array<int, 3> face;
            for (size_t k = 0; k < 3; ++k)
                face[k] = owner[size_t(spotOf[p][parts[p].indices[t + k]])];
            if (face[0] < 0 || face[1] < 0 || face[2] < 0 || face[0] == face[1] || face[1] == face[2] || face[2] == face[0])
                continue;
            std::array<int, 3> key = face;
            std::sort(key.begin(), key.end());
            net.try_emplace(key, face);
        }
    std::map<std::pair<int, int>, std::vector<int>> edges; // and what's across them
    for (const auto& [key, face] : net)
    {
        m_triangles.push_back(face);
        for (size_t k = 0; k < 3; ++k)
            edges[{ std::min(face[k], face[(k + 1) % 3]), std::max(face[k], face[(k + 1) % 3]) }].push_back(face[(k + 2) % 3]);
    }
    const auto place = [&](int point) -> const Vec& { return spots[size_t(m_pointSpots[size_t(point)])].position; };
    std::set<std::pair<int, int>> bends;
    for (const auto& [edge, across] : edges)
        m_links.push_back({ edge.first, edge.second, Length(place(edge.first) - place(edge.second)), STRETCH });
    for (const auto& [edge, across] : edges)
        if (across.size() == 2 && across[0] != across[1])
        {
            const std::pair<int, int> bend = { std::min(across[0], across[1]), std::max(across[0], across[1]) };
            if (!edges.count(bend) && bends.insert(bend).second)
                m_links.push_back({ bend.first, bend.second, Length(place(bend.first) - place(bend.second)), BEND });
        }

    // Their normals, and where a place is among the points close to it.
    const auto netNormals = [&](const std::function<Vec(int)>& at, std::vector<Vec>& normals)
    {
        normals.assign(m_points.size(), Vec{ 0, 0, 0 });
        for (const auto& face : m_triangles)
        {
            const Vec n = Cross(at(face[1]) - at(face[0]), at(face[2]) - at(face[0]));
            for (const int i : face)
                normals[size_t(i)] = normals[size_t(i)] + n;
        }
        for (Vec& n : normals)
            n = Unit(n);
    };
    std::vector<Vec> normals;
    netNormals(place, normals);
    const auto locate = [&](const Vec& at, const std::vector<std::pair<float, int>>& candidates)
    {
        // The weights with which the points' own places make up the closest place to this one in the net: moving least
        // squares of the first degree, so a net that's turned or stretched takes the cloth along as it is.
        std::vector<std::pair<float, int>> sorted = candidates;
        std::sort(sorted.begin(), sorted.end());
        if (sorted.size() > size_t(NEIGHBORS))
            sorted.resize(size_t(NEIGHBORS));
        Vec normal = { 0, 0, 0 };
        std::vector<float> kernel;
        for (const auto& [distance, point] : sorted)
        {
            const float t = std::min(distance / (AROUND * SPACING), 0.999f);
            kernel.push_back((1 - t * t) * (1 - t * t));
            normal = normal + normals[size_t(point)] * kernel.back();
        }
        normal = Unit(normal);
        const Vec side = Unit(Cross(normal, std::abs(normal[1]) < 0.9f ? Vec{ 0, 1, 0 } : Vec{ 1, 0, 0 }));
        const Vec other = Cross(normal, side);
        double m[3][4] = { { 0, 0, 0, 1 }, { 0, 0, 0, 0 }, { 0, 0, 0, 0 } };
        std::vector<std::array<double, 3>> rows;
        for (size_t i = 0; i < sorted.size(); ++i)
        {
            const Vec d = place(sorted[i].second) - at;
            rows.push_back({ 1, Dot(d, side) / SPACING, Dot(d, other) / SPACING });
            for (size_t r = 0; r < 3; ++r)
                for (size_t c = 0; c < 3; ++c)
                    m[r][c] += double(kernel[i]) * rows[i][r] * rows[i][c];
        }
        for (size_t r = 1; r < 3; ++r)
            m[r][r] += 0.01;
        for (size_t r = 0; r < 3; ++r)
            for (size_t o = 0; o < 3; ++o)
                if (o != r && std::abs(m[r][r]) > 1e-12)
                {
                    const double f = m[o][r] / m[r][r];
                    for (size_t c = 0; c < 4; ++c)
                        m[o][c] -= f * m[r][c];
                }
        Place out;
        float sum = 0;
        for (size_t i = 0; i < sorted.size(); ++i)
        {
            double weight = 0;
            for (size_t r = 0; r < 3; ++r)
                weight += std::abs(m[r][r]) > 1e-12 ? m[r][3] / m[r][r] * rows[i][r] : 0;
            out.points[i] = sorted[i].second;
            out.weights[i] = float(weight * double(kernel[i]));
            sum += out.weights[i];
        }
        Vec middle = { 0, 0, 0 };
        Vec raised = { 0, 0, 0 };
        for (size_t i = 0; i < sorted.size(); ++i)
        {
            out.weights[i] /= sum;
            middle = middle + place(out.points[i]) * out.weights[i];
            raised = raised + normals[size_t(out.points[i])] * out.weights[i];
        }
        out.height = Dot(at - middle, Unit(raised));
        return out;
    };

    // Trims: a piece that is all close to a skirt goes with it. The closest of a skirt's places, by a grid.
    std::unordered_map<int64_t, std::vector<int>> cells;
    const auto cell = [](const Vec& at, int x, int y, int z)
    {
        const auto index = [](float v, int d) { return int64_t(std::floor(v / LAYERS)) + d + 4096; };
        return (index(at[0], x) << 40) | (index(at[1], y) << 20) | index(at[2], z);
    };
    for (size_t i = 0; i < spots.size(); ++i)
        if (sheets[size_t(sheetOf[i])].skirt)
            cells[cell(spots[i].position, 0, 0, 0)].push_back(int(i));
    const auto closest = [&](const Vec& at, int notSheet, float reach)
    {
        int best = -1;
        for (int x = -1; x <= 1; ++x)
            for (int y = -1; y <= 1; ++y)
                for (int z = -1; z <= 1; ++z)
                {
                    const auto found = cells.find(cell(at, x, y, z));
                    if (found == cells.end())
                        continue;
                    for (const int i : found->second)
                        if (sheetOf[size_t(i)] != notSheet)
                        {
                            const float distance = Length(spots[size_t(i)].position - at);
                            if (distance < reach)
                            {
                                reach = distance;
                                best = i;
                            }
                        }
                }
        return best;
    };
    const auto freedom = [&](float height) { return Smooth((hip + HELD - height) / (HELD - FREE)); };
    std::vector<int> onSkirt(spots.size(), -1);
    for (size_t s = 0; s < sheets.size(); ++s)
    {
        Sheet& sheet = sheets[s];
        if (sheet.skirt || sheet.low > hip + HELD)
            continue;
        sheet.trim = true;
        for (const int i : sheet.spots)
            if ((onSkirt[size_t(i)] = closest(spots[size_t(i)].position, -1, TRIM)) < 0)
            {
                sheet.trim = false;
                break;
            }
    }

    // What's cloth from here on.
    std::vector<int> kept(spots.size(), -1);
    for (size_t i = 0; i < spots.size(); ++i)
    {
        const Sheet& sheet = sheets[size_t(sheetOf[i])];
        if (!sheet.skirt && !sheet.trim)
            continue;
        Spot spot = spots[i];
        spot.freedom = freedom(spot.position[1]);
        spot.place = locate(spot.position, around[sheet.trim ? size_t(onSkirt[i]) : i]);
        Vec at = { 0, 0, 0 };
        Vec raised = { 0, 0, 0 };
        for (size_t k = 0; k < size_t(NEIGHBORS); ++k)
        {
            at = at + place(spot.place.points[k]) * spot.place.weights[k];
            raised = raised + normals[size_t(spot.place.points[k])] * spot.place.weights[k];
        }
        spot.rest = spot.position - at - Unit(raised) * spot.place.height;
        spot.normal = { 0, 0, 0 };
        kept[i] = int(m_spots.size());
        m_spots.push_back(spot);
    }
    for (size_t p = 0; p < parts.size(); ++p)
    {
        if (spotOf[p].empty())
            continue;
        for (size_t v = 0; v < parts[p].vertices.size(); ++v)
            if (const int spot = kept[size_t(spotOf[p][v])]; spot >= 0)
            {
                m_corners.push_back({ parts[p].vertices[v].fileVertex, spot, Unit(parts[p].vertices[v].normal) });
                m_fileVertices.push_back(parts[p].vertices[v].fileVertex);
            }
        for (size_t t = 0; t + 2 < parts[p].indices.size(); t += 3)
        {
            std::array<int, 3> face;
            for (size_t k = 0; k < 3; ++k)
                face[k] = kept[size_t(spotOf[p][parts[p].indices[t + k]])];
            if (face[0] >= 0 && face[1] >= 0 && face[2] >= 0)
                m_faces.push_back(face);
        }
    }
    for (const auto& face : m_faces)
    {
        const Vec n = Cross(m_spots[size_t(face[1])].position - m_spots[size_t(face[0])].position,
            m_spots[size_t(face[2])].position - m_spots[size_t(face[0])].position);
        for (const int i : face)
            m_spots[size_t(i)].normal = m_spots[size_t(i)].normal + n;
    }
    for (Spot& spot : m_spots)
        spot.normal = Unit(spot.normal);

    // What holds the points: the bones at the waist, the seams of a layer that ends below it, and the way along the cloth there.
    std::vector<bool> held(m_points.size());
    for (size_t i = 0; i < m_points.size(); ++i)
    {
        const int spot = m_pointSpots[i];
        const Sheet& sheet = sheets[size_t(sheetOf[size_t(spot)])];
        const Vec& at = spots[size_t(spot)].position;
        m_points[i].freedom = freedom(at[1]);
        const int other = closest(at, sheetOf[size_t(spot)], LAYERS);
        if (sheet.high < hip + HELD && at[1] > sheet.high - 1.5f * SPACING && other >= 0)
        {
            m_seams.push_back({ int(i), locate(at, around[size_t(other)]) });
            held[i] = true;
        }
        else if (m_points[i].freedom <= 0)
            held[i] = true;
        else if (other >= 0)
        {
            const int point = owner[size_t(other)];
            m_layers.push_back({ int(i), point, Dot(at - place(point), normals[size_t(point)]) });
        }
    }
    std::vector<std::vector<std::pair<int, float>>> ways(m_points.size());
    for (const Link& link : m_links)
        if (link.stiffness == STRETCH)
        {
            ways[size_t(link.a)].push_back({ link.b, link.length });
            ways[size_t(link.b)].push_back({ link.a, link.length });
        }
    std::priority_queue<std::pair<float, int>, std::vector<std::pair<float, int>>, std::greater<>> queue;
    std::vector<float> reach(m_points.size(), std::numeric_limits<float>::max());
    for (size_t i = 0; i < m_points.size(); ++i)
        if (held[i])
        {
            reach[i] = 0;
            m_points[i].anchor = int(i);
            queue.push({ 0.f, int(i) });
        }
    while (!queue.empty())
    {
        const auto [distance, i] = queue.top();
        queue.pop();
        if (distance > reach[size_t(i)])
            continue;
        for (const auto& [n, length] : ways[size_t(i)])
            if (distance + length < reach[size_t(n)])
            {
                reach[size_t(n)] = distance + length;
                m_points[size_t(n)].anchor = m_points[size_t(i)].anchor;
                queue.push({ distance + length, n });
            }
    }
    for (size_t i = 0; i < m_points.size(); ++i)
    {
        Point& point = m_points[i];
        point.reach = held[i] || point.anchor < 0 ? 0 : reach[i];
        if (held[i])
            point.anchor = -1;
        m_pointSpots[i] = kept[size_t(m_pointSpots[i])];
    }

    // The body and what's worn on it, by the bones, as far out as they go.
    m_bones.resize(8);
    for (size_t b = 0; b < 8; ++b)
    {
        Bone& bone = m_bones[b];
        bone.joint = found[b];
        bone.origin = joints[size_t(found[b])].place;
        const Vec way = joints[size_t(ends[b])].place - bone.origin;
        bone.axis = b < 4 ? Vec{ 0, 1, 0 } : Unit(way);
        bone.side = Unit(Cross(bone.axis, { 0, 0, 1 }));
        bone.front = Cross(bone.side, bone.axis);
        bone.low = b == 0 ? hip - 0.09f - bone.origin[1] : b < 4 ? -0.03f : -0.02f;
        bone.high = Dot(way, bone.axis) + 0.03f;
    }
    for (size_t p = 0; p < parts.size(); ++p)
        for (size_t v = 0; v < parts[p].vertices.size(); ++v)
        {
            const ClothPart::Vertex& vertex = parts[p].vertices[v];
            if (!spotOf[p].empty() && kept[size_t(spotOf[p][v])] >= 0)
                continue;
            float share[8] = {};
            for (int j = 0; j < 4; ++j)
                if (const int bone = vertex.weights[j] > 0 ? BoneOf(joints[size_t(vertex.joints[j])].name) : -1; bone >= 0)
                    share[bone] += vertex.weights[j];
            for (size_t b = 0; b < 8; ++b)
            {
                if (share[b] < 0.35f)
                    continue;
                Bone& bone = m_bones[b];
                const Vec d = vertex.position - bone.origin;
                const float along = (Dot(d, bone.axis) - bone.low) / (bone.high - bone.low) * (HEIGHTS - 1);
                if (along < -0.5f || along > HEIGHTS - 0.5f)
                    continue;
                const float x = Dot(d, bone.side);
                const float z = Dot(d, bone.front);
                const int u = int(std::lround((std::atan2(x, z) / (2 * PI) + 1) * LONGITUDES)) % LONGITUDES;
                float& radius = bone.radii[size_t(std::lround(along) * LONGITUDES + u)];
                radius = std::max(radius, std::hypot(x, z));
            }
        }
    // What no vertex was close to, from around it.
    for (Bone& bone : m_bones)
        for (int pass = 0; pass < 4; ++pass)
        {
            const auto before = bone.radii;
            for (int v = 0; v < HEIGHTS; ++v)
                for (int u = 0; u < LONGITUDES; ++u)
                {
                    if (before[size_t(v * LONGITUDES + u)] > 0)
                        continue;
                    float sum = 0;
                    int count = 0;
                    for (const auto& [x, y] : { std::pair(1, 0), std::pair(LONGITUDES - 1, 0), std::pair(0, 1), std::pair(0, -1) })
                        if (v + y >= 0 && v + y < HEIGHTS)
                            if (const float r = before[size_t((v + y) * LONGITUDES + (u + x) % LONGITUDES)]; r > 0)
                            {
                                sum += r;
                                ++count;
                            }
                    if (count > 0)
                        bone.radii[size_t(v * LONGITUDES + u)] = sum / float(count);
                }
        }
    for (size_t i = 0; i < m_points.size(); ++i)
        for (const Bone& bone : m_bones)
        {
            const Radius r = At(bone, m_spots[size_t(m_pointSpots[i])].position);
            m_gaps.push_back(r.beside && r.radius > 0 ? r.out - r.radius : 1.f);
        }
    return true;
}

float SkirtCloth::Room(const std::array<float, 3>& place, const std::array<float, 3>& normal) const
{
    constexpr float MOST = 0.02f;
    constexpr float BESIDE = 0.009f;
    float room = MOST;
    for (const Spot& spot : m_spots)
    {
        const Vec d = spot.position - place;
        if (std::abs(d[0]) > MOST || std::abs(d[1]) > MOST || std::abs(d[2]) > MOST)
            continue;
        const float along = Dot(d, normal);
        if (along > -0.004f && along < room && Dot(d, d) - along * along < BESIDE * BESIDE)
            room = std::max(along, 0.f);
    }
    return room;
}

void SkirtCloth::Targets(const float* palette, float* dst) const
{
    for (size_t i = 0; i < m_points.size(); ++i)
    {
        const Spot& spot = m_spots[size_t(m_pointSpots[i])];
        const Vec at = Skinned(palette, spot.joints, spot.weights, spot.position, true);
        std::copy_n(at.data(), 3, dst + i * 3);
    }
}

void SkirtCloth::Deform(const float* palette, const float* points, float amount, float* morphs)
{
    const float* hips = palette + size_t(HipJoint()) * 16;
    const auto point = [&](int i) { return Vec{ points[i * 3], points[i * 3 + 1], points[i * 3 + 2] }; };
    m_netNormals.assign(m_points.size(), Vec{ 0, 0, 0 });
    for (const auto& face : m_triangles)
    {
        const Vec n = Cross(point(face[1]) - point(face[0]), point(face[2]) - point(face[0]));
        for (const int i : face)
            m_netNormals[size_t(i)] = m_netNormals[size_t(i)] + n;
    }
    for (Vec& n : m_netNormals)
        n = Unit(n);

    m_places.resize(m_spots.size());
    m_normals.assign(m_spots.size(), Vec{ 0, 0, 0 });
    for (size_t i = 0; i < m_spots.size(); ++i)
    {
        const Spot& spot = m_spots[i];
        Vec at = Skinned(palette, spot.joints, spot.weights, spot.position, true);
        const float share = spot.freedom * amount;
        if (share > 0)
        {
            Vec moved = Turn(hips, spot.rest);
            Vec raised = { 0, 0, 0 };
            for (size_t k = 0; k < size_t(NEIGHBORS); ++k)
            {
                moved = moved + point(spot.place.points[k]) * spot.place.weights[k];
                raised = raised + m_netNormals[size_t(spot.place.points[k])] * spot.place.weights[k];
            }
            moved = moved + Unit(raised) * spot.place.height;
            at = at + (moved - at) * share;
        }
        m_places[i] = at;
    }
    for (const auto& face : m_faces)
    {
        const Vec n = Cross(m_places[size_t(face[1])] - m_places[size_t(face[0])], m_places[size_t(face[2])] - m_places[size_t(face[0])]);
        for (const int i : face)
            m_normals[size_t(i)] = m_normals[size_t(i)] + n;
    }
    for (Vec& n : m_normals)
        n = Unit(n);
    for (const Corner& corner : m_corners)
    {
        const Spot& spot = m_spots[size_t(corner.spot)];
        Vec normal = Unit(Skinned(palette, spot.joints, spot.weights, corner.normal, false));
        const float share = spot.freedom * amount;
        if (share > 0)
        {
            const Vec turned = Arc(Unit(Turn(hips, spot.normal)), m_normals[size_t(corner.spot)], Unit(Turn(hips, corner.normal)));
            normal = Unit(normal + (turned - normal) * share);
        }
        const Vec place = TurnBack(hips, m_places[size_t(corner.spot)] - Vec{ hips[12], hips[13], hips[14] }) - spot.position;
        const Vec turn = Unit(TurnBack(hips, normal)) - corner.normal;
        float* dst = morphs + size_t(corner.fileVertex) * 6;
        std::copy_n(place.data(), 3, dst);
        std::copy_n(turn.data(), 3, dst + 3);
    }
}
