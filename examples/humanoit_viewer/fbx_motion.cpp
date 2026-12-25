// The FBX reader of humanoit_viewer: only what moves a skeleton is read (its nodes, their curves and how they are connected),
// of binary files, as Mixamo (mixamo.com) exports them.
//
// A movement is taken over as how far each bone has turned, in the world, from its file's bind pose (a T-pose), and the
// character's bones turn as far from theirs, once its arms, legs and fingers point where those of a T-pose do. So the bones' own
// axes and lengths don't matter. The hips go as far as they do in the file, in the characters' hip heights.

#include "fbx_motion.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <map>
#include <set>
#include <stdexcept>
#include <unordered_map>
#include <utility>

#include <stb_image.h>

namespace
{
    constexpr double PI = 3.14159265358979323846;
    // FBX's units of time in a second.
    constexpr double TICKS = 46186158000.0;
    constexpr double RATE = 60.0;
    constexpr double LONGEST = 600.0;
    constexpr size_t LARGEST = size_t(1) << 29;

    using Bytes = std::vector<uint8_t>;
    using Vec = std::array<double, 3>;
    using Quat = std::array<double, 4>; // x, y, z, w

    // --- Rotations ---------------------------------------------------------------------------------------------------

    Vec operator+(const Vec& a, const Vec& b) { return { a[0] + b[0], a[1] + b[1], a[2] + b[2] }; }
    Vec operator-(const Vec& a, const Vec& b) { return { a[0] - b[0], a[1] - b[1], a[2] - b[2] }; }
    Vec operator*(const Vec& a, double s) { return { a[0] * s, a[1] * s, a[2] * s }; }
    Vec Scaled(const Vec& a, const Vec& b) { return { a[0] * b[0], a[1] * b[1], a[2] * b[2] }; }
    double Dot(const Vec& a, const Vec& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
    Vec Cross(const Vec& a, const Vec& b)
    {
        return { a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] };
    }

    // a after b.
    Quat operator*(const Quat& a, const Quat& b)
    {
        return { a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
            a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2] };
    }

    Quat Back(const Quat& q) { return { -q[0], -q[1], -q[2], q[3] }; }

    Quat Normalized(const Quat& q)
    {
        const double length = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
        return length > 1e-12 ? Quat{ q[0] / length, q[1] / length, q[2] / length, q[3] / length } : Quat{ 0, 0, 0, 1 };
    }

    Vec Rotate(const Quat& q, const Vec& v)
    {
        const Vec u = { q[0], q[1], q[2] };
        const Vec t = Cross(u, v) * 2.0;
        return v + t * q[3] + Cross(u, t);
    }

    // The shortest turn that takes a direction to another.
    Quat Arc(const Vec& from, const Vec& to)
    {
        const double size = std::sqrt(Dot(from, from) * Dot(to, to));
        if (size < 1e-12 || Dot(from, to) < -0.9999 * size)
            return { 0, 0, 0, 1 };
        const Vec axis = Cross(from, to);
        return Normalized({ axis[0], axis[1], axis[2], size + Dot(from, to) });
    }

    Quat Slerp(const Quat& a, Quat b, double t)
    {
        double along = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
        if (along < 0)
        {
            along = -along;
            b = { -b[0], -b[1], -b[2], -b[3] };
        }
        double u = 1 - t;
        double v = t;
        if (along < 0.9995)
        {
            const double angle = std::acos(along);
            u = std::sin((1 - t) * angle) / std::sin(angle);
            v = std::sin(t * angle) / std::sin(angle);
        }
        return Normalized({ u * a[0] + v * b[0], u * a[1] + v * b[1], u * a[2] + v * b[2], u * a[3] + v * b[3] });
    }

    // By angles in degrees about x, y and z, in FBX's rotation order (0: x first).
    Quat Euler(const Vec& degrees, int order)
    {
        static constexpr int ORDERS[6][3] = { { 0, 1, 2 }, { 0, 2, 1 }, { 1, 2, 0 }, { 1, 0, 2 }, { 2, 0, 1 }, { 2, 1, 0 } };
        Quat q = { 0, 0, 0, 1 };
        for (const int axis : ORDERS[order >= 0 && order < 6 ? order : 0])
        {
            const double half = degrees[size_t(axis)] * PI / 360;
            Quat turn = { 0, 0, 0, std::cos(half) };
            turn[size_t(axis)] = std::sin(half);
            q = turn * q;
        }
        return q;
    }

    // --- The file ----------------------------------------------------------------------------------------------------

    struct Reader
    {
        const uint8_t* data;
        size_t size;
        size_t at = 0;

        void Need(size_t bytes) const
        {
            if (bytes > size || at > size - bytes)
                throw std::runtime_error("the file ends early");
        }

        template<typename T> T Get()
        {
            Need(sizeof(T));
            T value;
            std::memcpy(&value, data + at, sizeof(T));
            at += sizeof(T);
            return value;
        }

        std::string Text(size_t length)
        {
            Need(length);
            std::string text(reinterpret_cast<const char*>(data + at), length);
            at += length;
            return text;
        }
    };

    struct Property
    {
        char type = 0;
        int64_t integer = 0;
        double number = 0;
        std::string text;
        std::vector<double> numbers;
    };

    struct Node
    {
        std::string name;
        std::vector<Property> properties;
        std::vector<Node> children;

        const Node* Find(const char* child) const
        {
            for (const Node& node : children)
                if (node.name == child)
                    return &node;
            return nullptr;
        }

        int64_t Integer(size_t index) const { return index < properties.size() ? properties[index].integer : 0; }
        double Number(size_t index) const { return index < properties.size() ? properties[index].number : 0; }
        const std::string& Text(size_t index) const
        {
            static const std::string none;
            return index < properties.size() ? properties[index].text : none;
        }
    };

    template<typename T> void ReadNumbers(const uint8_t* data, size_t count, std::vector<double>& dst)
    {
        dst.resize(count);
        for (size_t i = 0; i < count; ++i)
        {
            T value;
            std::memcpy(&value, data + i * sizeof(T), sizeof(T));
            dst[i] = double(value);
        }
    }

    Property ReadProperty(Reader& in)
    {
        Property p;
        p.type = char(in.Get<uint8_t>());
        const auto scalar = [&](auto value)
        {
            p.number = double(value);
            p.integer = int64_t(value);
        };
        switch (p.type)
        {
        case 'C': case 'B': scalar(in.Get<uint8_t>()); break;
        case 'Y': scalar(in.Get<int16_t>()); break;
        case 'I': scalar(in.Get<int32_t>()); break;
        case 'L': scalar(in.Get<int64_t>()); break;
        case 'F': p.number = in.Get<float>(); break;
        case 'D': p.number = in.Get<double>(); break;
        case 'S': case 'R': p.text = in.Text(in.Get<uint32_t>()); break;
        case 'f': case 'i': case 'd': case 'l': case 'b':
        {
            const size_t count = in.Get<uint32_t>();
            const uint32_t packed = in.Get<uint32_t>();
            const size_t stored = in.Get<uint32_t>();
            const size_t bytes = count * (p.type == 'd' || p.type == 'l' ? 8 : p.type == 'b' ? 1 : 4);
            in.Need(stored);
            if (bytes > LARGEST || (packed == 0 && stored < bytes))
                throw std::runtime_error("an array has a wrong size");
            const uint8_t* data = in.data + in.at;
            in.at += stored;
            Bytes unpacked;
            if (packed != 0)
            {
                unpacked.resize(bytes);
                if (stbi_zlib_decode_buffer(reinterpret_cast<char*>(unpacked.data()), int(bytes), reinterpret_cast<const char*>(data),
                    int(stored)) != int(bytes))
                    throw std::runtime_error("an array can't be unpacked");
                data = unpacked.data();
            }
            if (p.type == 'f')
                ReadNumbers<float>(data, count, p.numbers);
            else if (p.type == 'd')
                ReadNumbers<double>(data, count, p.numbers);
            else if (p.type == 'l')
                ReadNumbers<int64_t>(data, count, p.numbers);
            else if (p.type == 'i')
                ReadNumbers<int32_t>(data, count, p.numbers);
            break;
        }
        default:
            throw std::runtime_error("a property of an unknown type");
        }
        return p;
    }

    // Meshes and the like, which may be large, aren't read.
    bool IsWanted(const std::string& name, int depth)
    {
        if (depth == 0)
            return name == "GlobalSettings" || name == "Objects" || name == "Connections";
        return depth != 1 || name == "Model" || name == "AnimationCurve" || name == "AnimationCurveNode" || name == "AnimationLayer"
            || name == "Properties70" || name == "C";
    }

    // The next node of a list into dst; false at the list's end.
    bool ReadNode(Reader& in, bool wide, int depth, Node& dst, bool& wanted)
    {
        const uint64_t end = wide ? in.Get<uint64_t>() : in.Get<uint32_t>();
        const uint64_t count = wide ? in.Get<uint64_t>() : in.Get<uint32_t>();
        const uint64_t length = wide ? in.Get<uint64_t>() : in.Get<uint32_t>();
        dst.name = in.Text(in.Get<uint8_t>());
        if (end == 0)
            return false;
        if (end < in.at || end > in.size || length > end - in.at || depth > 16)
            throw std::runtime_error("its nodes are broken");
        wanted = IsWanted(dst.name, depth);
        if (wanted)
        {
            const size_t children = in.at + size_t(length);
            for (uint64_t i = 0; i < count; ++i)
                dst.properties.push_back(ReadProperty(in));
            in.at = children;
            while (in.at < end)
            {
                Node child;
                bool childWanted = false;
                if (!ReadNode(in, wide, depth + 1, child, childWanted))
                    break;
                if (childWanted)
                    dst.children.push_back(std::move(child));
            }
        }
        in.at = size_t(end);
        return true;
    }

    // A value over time, straight between its keys.
    struct Curve
    {
        std::vector<double> times;
        std::vector<double> values;

        double At(double time) const
        {
            const size_t next = size_t(std::upper_bound(times.begin(), times.end(), time) - times.begin());
            if (next == 0)
                return values.front();
            if (next == times.size())
                return values.back();
            const double span = times[next] - times[next - 1];
            return values[next - 1] + (values[next] - values[next - 1]) * (span > 0 ? (time - times[next - 1]) / span : 0);
        }
    };

    struct Bone
    {
        int64_t id = 0;
        std::string name;
        int parent = -1;
        Vec translation = { 0, 0, 0 };
        Vec rotation = { 0, 0, 0 };
        Vec scaling = { 1, 1, 1 };
        Quat before = { 0, 0, 0, 1 };
        Quat after = { 0, 0, 0, 1 };
        int order = 0;
        const Curve* moves[3] = {};
        const Curve* turns[3] = {};
        // The rotation at every time any of its curves has a key.
        std::vector<double> times;
        std::vector<Quat> rotations;

        Quat Turned(const Vec& degrees) const { return before * Euler(degrees, order) * Back(after); }

        Quat RotationAt(double time) const
        {
            if (times.empty())
                return Turned(rotation);
            const size_t next = size_t(std::upper_bound(times.begin(), times.end(), time) - times.begin());
            if (next == 0)
                return rotations.front();
            if (next == times.size())
                return rotations.back();
            return Slerp(rotations[next - 1], rotations[next], (time - times[next - 1]) / (times[next] - times[next - 1]));
        }

        Vec TranslationAt(double time) const
        {
            Vec t = translation;
            for (size_t i = 0; i < 3; ++i)
                if (moves[i])
                    t[i] = moves[i]->At(time);
            return t;
        }
    };

    // Where nodes are in the world.
    struct Placement
    {
        std::vector<Vec> places;
        std::vector<Quat> rotations;
        std::vector<Vec> scales;

        void Add(int parent, const Vec& translation, const Quat& rotation, const Vec& scale, size_t node)
        {
            if (parent < 0)
            {
                places[node] = translation;
                rotations[node] = rotation;
                scales[node] = scale;
                return;
            }
            const size_t p = size_t(parent);
            places[node] = places[p] + Rotate(rotations[p], Scaled(translation, scales[p]));
            rotations[node] = Normalized(rotations[p] * rotation);
            scales[node] = Scaled(scales[p], scale);
        }

        explicit Placement(size_t count) : places(count), rotations(count), scales(count) { }
    };

    struct Movement
    {
        std::vector<Bone> bones; // parents before their children
        std::unordered_map<int64_t, Curve> curves;
        double first = 0;
        double last = 0;

        // At a time, or as the file has it without its movement.
        Placement Place(bool atRest, double time) const
        {
            Placement at(bones.size());
            for (size_t i = 0; i < bones.size(); ++i)
            {
                const Bone& b = bones[i];
                at.Add(b.parent, atRest ? b.translation : b.TranslationAt(time), atRest ? b.Turned(b.rotation) : b.RotationAt(time),
                    b.scaling, i);
            }
            return at;
        }
    };

    Vec Three(const Node& p) { return { p.Number(4), p.Number(5), p.Number(6) }; }

    Movement ReadMovement(const Bytes& file)
    {
        static constexpr char MAGIC[] = "Kaydara FBX Binary  ";
        if (file.size() < 27 || std::memcmp(file.data(), MAGIC, sizeof(MAGIC)) != 0)
            throw std::runtime_error("not a binary FBX file");
        Reader in{ file.data(), file.size(), 23 };
        const bool wide = in.Get<uint32_t>() >= 7500;
        Node root;
        for (;;)
        {
            Node node;
            bool wanted = false;
            if (!ReadNode(in, wide, 0, node, wanted))
                break;
            if (wanted)
                root.children.push_back(std::move(node));
        }
        const Node* objects = root.Find("Objects");
        const Node* connections = root.Find("Connections");
        if (!objects || !connections)
            throw std::runtime_error("no objects in it");
        if (const Node* settings = root.Find("GlobalSettings"))
            if (const Node* all = settings->Find("Properties70"))
                for (const Node& p : all->children)
                    if (p.Text(0) == "UpAxis" && p.Integer(4) != 1)
                        throw std::runtime_error("its y axis isn't up");

        Movement movement;
        std::vector<Bone> bones;
        std::map<int64_t, size_t> boneOf;
        std::map<int64_t, char> curveNodes; // T or R
        for (const Node& object : objects->children)
        {
            if (object.name == "Model")
            {
                Bone bone;
                bone.id = object.Integer(0);
                bone.name = object.Text(1).substr(0, object.Text(1).find('\0'));
                if (const Node* all = object.Find("Properties70"))
                    for (const Node& p : all->children)
                    {
                        const std::string& name = p.Text(0);
                        if (name == "RotationOrder")
                            bone.order = int(p.Integer(4));
                        else if (name == "Lcl Translation")
                            bone.translation = Three(p);
                        else if (name == "Lcl Rotation")
                            bone.rotation = Three(p);
                        else if (name == "Lcl Scaling")
                            bone.scaling = Three(p);
                        else if (name == "PreRotation")
                            bone.before = Euler(Three(p), 0);
                        else if (name == "PostRotation")
                            bone.after = Euler(Three(p), 0);
                    }
                boneOf[bone.id] = bones.size();
                bones.push_back(std::move(bone));
            }
            else if (object.name == "AnimationCurveNode")
            {
                const std::string& name = object.Text(1);
                curveNodes[object.Integer(0)] = name.empty() ? ' ' : name[0];
            }
            else if (object.name == "AnimationCurve")
            {
                const Node* times = object.Find("KeyTime");
                const Node* values = object.Find("KeyValueFloat");
                if (!times || !values || times->properties.empty() || values->properties.empty())
                    continue;
                Curve curve;
                curve.times = times->properties[0].numbers;
                curve.values = values->properties[0].numbers;
                for (double& time : curve.times)
                    time /= TICKS;
                if (!curve.times.empty() && curve.times.size() == curve.values.size() && std::is_sorted(curve.times.begin(), curve.times.end()))
                    movement.curves[object.Integer(0)] = std::move(curve);
            }
        }

        // Which bone and which curves a curve node has; and the layer with the most of them, if there are several.
        std::map<int64_t, size_t> movedBone;
        std::map<int64_t, std::array<const Curve*, 3>> curvesOf;
        std::map<int64_t, std::set<int64_t>> layers;
        for (const Node& c : connections->children)
        {
            const int64_t child = c.Integer(1);
            const int64_t parent = c.Integer(2);
            const auto childBone = boneOf.find(child);
            const auto parentBone = boneOf.find(parent);
            if (childBone != boneOf.end() && parentBone != boneOf.end() && c.Text(0) == "OO")
                bones[childBone->second].parent = int(parentBone->second);
            else if (curveNodes.count(child) && parentBone != boneOf.end())
                movedBone[child] = parentBone->second;
            else if (curveNodes.count(child) && c.Text(0) == "OO")
                layers[parent].insert(child);
            else if (curveNodes.count(parent) && movement.curves.count(child))
            {
                const std::string& axis = c.Text(3);
                if (axis.size() == 3 && axis[2] >= 'X' && axis[2] <= 'Z')
                    curvesOf[parent][size_t(axis[2] - 'X')] = &movement.curves[child];
            }
        }
        const std::set<int64_t>* layer = nullptr;
        for (const auto& [id, nodes] : layers)
            if (!layer || nodes.size() > layer->size())
                layer = &nodes;
        if (!layer)
            throw std::runtime_error("no movement in it");
        movement.first = 1e30;
        movement.last = -1e30;
        for (const int64_t id : *layer)
        {
            const auto bone = movedBone.find(id);
            const char kind = curveNodes[id];
            if (bone == movedBone.end() || (kind != 'T' && kind != 'R'))
                continue;
            for (size_t i = 0; i < 3; ++i)
            {
                const Curve* curve = curvesOf[id][i];
                (kind == 'T' ? bones[bone->second].moves : bones[bone->second].turns)[i] = curve;
                if (curve)
                {
                    movement.first = std::min(movement.first, curve->times.front());
                    movement.last = std::max(movement.last, curve->times.back());
                }
            }
        }
        if (movement.last < movement.first)
            throw std::runtime_error("no movement in it");
        movement.last = std::min(movement.last, movement.first + LONGEST);

        for (Bone& bone : bones)
        {
            for (const Curve* curve : bone.turns)
                if (curve)
                    bone.times.insert(bone.times.end(), curve->times.begin(), curve->times.end());
            std::sort(bone.times.begin(), bone.times.end());
            bone.times.erase(std::unique(bone.times.begin(), bone.times.end()), bone.times.end());
            for (const double time : bone.times)
            {
                Vec degrees = bone.rotation;
                for (size_t i = 0; i < 3; ++i)
                    if (bone.turns[i])
                        degrees[i] = bone.turns[i]->At(time);
                bone.rotations.push_back(bone.Turned(degrees));
            }
        }

        // Parents first.
        std::vector<int> placed(bones.size(), -1);
        for (size_t pass = 0; pass < bones.size() && movement.bones.size() < bones.size(); ++pass)
            for (size_t i = 0; i < bones.size(); ++i)
            {
                if (placed[i] >= 0 || (bones[i].parent >= 0 && placed[size_t(bones[i].parent)] < 0))
                    continue;
                placed[i] = int(movement.bones.size());
                movement.bones.push_back(bones[i]);
                if (bones[i].parent >= 0)
                    movement.bones.back().parent = placed[size_t(bones[i].parent)];
            }
        if (movement.bones.size() != bones.size())
            throw std::runtime_error("its skeleton is broken");
        return movement;
    }

    // --- Fitting it --------------------------------------------------------------------------------------------------

    // A joint both skeletons have: Mixamo's name, the names Unreal's has for it, the joint its bone goes to (none: it goes on as
    // the parent's), and the joint above it.
    struct Joint
    {
        std::string name;
        std::string unreal;
        std::string next;
        std::string parent;
        // Whether the character's is to point where the file's does. Not the back and the feet, which are right as they stand.
        bool points = false;
    };

    std::vector<Joint> MakeJoints()
    {
        std::vector<Joint> joints = { { "Hips", "pelvis", "", "", false }, { "Spine", "spine_01", "", "Hips", false },
            { "Spine1", "spine_03", "", "Spine", false }, { "Spine2", "spine_05", "", "Spine1", false },
            { "Neck", "neck_01", "", "Spine2", false }, { "Head", "head", "", "Neck", false } };
        for (const char* side : { "Left", "Right" })
        {
            const std::string s = side;
            const std::string end = s == "Left" ? "_l" : "_r";
            joints.push_back({ s + "Shoulder", "clavicle" + end, "", "Spine2", false });
            joints.push_back({ s + "Arm", "upperarm" + end, s + "ForeArm", s + "Shoulder", true });
            joints.push_back({ s + "ForeArm", "lowerarm" + end, s + "Hand", s + "Arm", true });
            joints.push_back({ s + "Hand", "hand" + end, s + "HandMiddle1", s + "ForeArm", true });
            for (const auto& [finger, unreal] : { std::pair("Thumb", "thumb_0"), std::pair("Index", "index_0"),
                std::pair("Middle", "middle_0"), std::pair("Ring", "ring_0"), std::pair("Pinky", "pinky_0") })
                for (int i = 1; i < 4; ++i)
                {
                    const std::string name = s + "Hand" + finger;
                    joints.push_back({ name + std::to_string(i), unreal + std::to_string(i) + end, i < 3 ? name + std::to_string(i + 1) : "",
                        i > 1 ? name + std::to_string(i - 1) : s + "Hand", true });
                }
            joints.push_back({ s + "UpLeg", "thigh" + end, s + "Leg", "Hips", true });
            joints.push_back({ s + "Leg", "calf" + end, s + "Foot", s + "UpLeg", true });
            joints.push_back({ s + "Foot", "foot" + end, "", s + "Leg", false });
            joints.push_back({ s + "ToeBase", "ball" + end, "", s + "Foot", false });
        }
        return joints;
    }

    // Mixamo's name without what's before it: mixamorig, mixamorig:, mixamorig9:.
    std::string OwnName(const std::string& name)
    {
        static const std::string PREFIX = "mixamorig";
        if (name.compare(0, PREFIX.size(), PREFIX) != 0)
            return name;
        size_t at = PREFIX.size();
        while (at < name.size() && ((name[at] >= '0' && name[at] <= '9') || name[at] == ':'))
            ++at;
        return name.substr(at);
    }

    MotionClip Fit(const Movement& movement, const MotionSkeleton& skeleton)
    {
        const std::vector<Joint> joints = MakeJoints();
        std::map<std::string, size_t> jointOf;
        std::vector<int> source(joints.size(), -1);
        std::vector<int> target(joints.size(), -1);
        for (size_t j = 0; j < joints.size(); ++j)
        {
            jointOf[joints[j].name] = j;
            for (size_t i = 0; i < movement.bones.size() && source[j] < 0; ++i)
                if (OwnName(movement.bones[i].name) == joints[j].name)
                    source[j] = int(i);
            for (size_t i = 0; i < skeleton.names.size() && target[j] < 0; ++i)
                if (OwnName(skeleton.names[i]) == joints[j].name || skeleton.names[i] == joints[j].unreal)
                    target[j] = int(i);
        }
        for (const char* needed : { "Hips", "LeftArm", "RightArm", "LeftUpLeg", "RightUpLeg" })
        {
            if (source[jointOf[needed]] < 0)
                throw std::runtime_error("its skeleton isn't Mixamo's");
            if (target[jointOf[needed]] < 0)
                throw std::runtime_error("the character's skeleton has no such joints");
        }

        const auto local = [&](size_t node, Vec& translation, Quat& rotation, Vec& scale)
        {
            const float* t = &skeleton.transforms[node * 10];
            translation = { t[0], t[1], t[2] };
            rotation = Normalized({ t[3], t[4], t[5], t[6] });
            scale = { t[7], t[8], t[9] };
        };
        const size_t nodeCount = skeleton.names.size();
        Placement stand(nodeCount);
        for (const int node : skeleton.order)
        {
            Vec translation, scale;
            Quat rotation;
            local(size_t(node), translation, rotation, scale);
            stand.Add(skeleton.parents[size_t(node)], translation, rotation, scale, size_t(node));
        }

        // How the character's joints turn to be in the file's bind pose, and from there to how they stand: what's then left is
        // the same turn from each file's bind pose.
        const Placement bind = movement.Place(true, 0);
        std::vector<Quat> aligned(joints.size(), Quat{ 0, 0, 0, 1 });
        std::vector<Quat> stands(joints.size());
        std::vector<int> jointAt(nodeCount, -1);
        for (size_t j = 0; j < joints.size(); ++j)
        {
            if (target[j] < 0)
                continue;
            const Joint& joint = joints[j];
            if (joint.points)
            {
                aligned[j] = aligned[jointOf[joint.parent]];
                const auto next = jointOf.find(joint.next);
                if (next != jointOf.end() && source[j] >= 0 && source[next->second] >= 0 && target[next->second] >= 0)
                {
                    const Vec from = stand.places[size_t(target[next->second])] - stand.places[size_t(target[j])];
                    const Vec to = bind.places[size_t(source[next->second])] - bind.places[size_t(source[j])];
                    aligned[j] = Arc(Rotate(aligned[j], from), to) * aligned[j];
                }
            }
            if (source[j] >= 0)
            {
                stands[j] = Back(bind.rotations[size_t(source[j])]) * aligned[j] * stand.rotations[size_t(target[j])];
                jointAt[size_t(target[j])] = int(j);
            }
        }

        const size_t hips = jointOf["Hips"];
        const Vec hipsStand = stand.places[size_t(target[hips])];
        const Vec hipsBind = bind.places[size_t(source[hips])];
        const double scale = std::abs(hipsBind[1]) > 1e-6 ? hipsStand[1] / hipsBind[1] : 1.0;

        MotionClip clip;
        std::vector<int> trackOf(nodeCount, -1);
        for (const int node : skeleton.order)
            if (jointAt[size_t(node)] >= 0)
            {
                trackOf[size_t(node)] = int(clip.tracks.size());
                clip.tracks.push_back({ node, true, {} });
            }
        const size_t hipsTrack = clip.tracks.size();
        clip.tracks.push_back({ target[hips], false, {} });

        const double duration = movement.last - movement.first;
        const int samples = std::max(1, int(std::ceil(duration * RATE - 1e-6))) + 1;
        for (int s = 0; s < samples; ++s)
        {
            const double time = std::min(duration, s / RATE);
            clip.times.push_back(float(time));
            const Placement from = movement.Place(false, movement.first + time);
            Placement now(nodeCount);
            for (const int n : skeleton.order)
            {
                const size_t node = size_t(n);
                const int parent = skeleton.parents[node];
                Vec translation, size;
                Quat rotation;
                local(node, translation, rotation, size);
                const int j = jointAt[node];
                const Quat above = parent >= 0 ? now.rotations[size_t(parent)] : Quat{ 0, 0, 0, 1 };
                if (j >= 0)
                {
                    rotation = Normalized(Back(above) * from.rotations[size_t(source[size_t(j)])] * stands[size_t(j)]);
                    std::vector<float>& values = clip.tracks[size_t(trackOf[node])].values;
                    for (const double v : rotation)
                        values.push_back(float(v));
                }
                if (node == size_t(target[hips]))
                {
                    const Vec place = hipsStand + (from.places[size_t(source[hips])] - hipsBind) * scale;
                    translation = parent >= 0 ? Rotate(Back(above), place - now.places[size_t(parent)]) : place;
                    for (size_t i = 0; i < 3; ++i)
                    {
                        translation[i] /= parent >= 0 && now.scales[size_t(parent)][i] != 0 ? now.scales[size_t(parent)][i] : 1.0;
                        clip.tracks[hipsTrack].values.push_back(float(translation[i]));
                    }
                }
                now.Add(parent, translation, rotation, size, node);
            }
        }
        return clip;
    }

    // --- Where they come from ----------------------------------------------------------------------------------------

    bool IsFbx(const std::string& name)
    {
        std::string end = name.size() > 4 ? name.substr(name.size() - 4) : "";
        std::transform(end.begin(), end.end(), end.begin(), [](unsigned char c) { return char(std::tolower(c)); });
        return end == ".fbx";
    }

    // A name without its folders and its ending.
    std::string Stem(const std::string& name)
    {
        const size_t slash = name.find_last_of("/\\");
        const std::string file = slash == std::string::npos ? name : name.substr(slash + 1);
        return file.substr(0, file.find_last_of('.'));
    }

    Bytes ReadFile(const std::filesystem::path& path)
    {
        std::ifstream in(path, std::ios::binary);
        return Bytes(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
    }

    // The FBX files of an archive, by its directory at the end.
    std::map<std::string, Bytes> Unzip(const Bytes& zip)
    {
        Reader in{ zip.data(), zip.size() };
        const auto at = [&](size_t place, auto type)
        {
            in.at = place;
            return size_t(in.Get<decltype(type)>());
        };
        size_t end = zip.size() < 22 ? 0 : zip.size() - 22;
        while (end > 0 && at(end, uint32_t()) != 0x06054b50)
            --end;
        if (zip.size() < 22 || at(end, uint32_t()) != 0x06054b50)
            throw std::runtime_error("not a zip archive");
        std::map<std::string, Bytes> files;
        const size_t count = at(end + 10, uint16_t());
        size_t entry = at(end + 16, uint32_t());
        size_t total = 0;
        for (size_t i = 0; i < count; ++i)
        {
            if (at(entry, uint32_t()) != 0x02014b50)
                throw std::runtime_error("the archive's directory is broken");
            const size_t method = at(entry + 10, uint16_t());
            const size_t stored = at(entry + 20, uint32_t());
            const size_t size = at(entry + 24, uint32_t());
            const size_t nameLength = at(entry + 28, uint16_t());
            const size_t extra = at(entry + 30, uint16_t()) + at(entry + 32, uint16_t());
            const size_t local = at(entry + 42, uint32_t());
            in.at = entry + 46;
            const std::string name = in.Text(nameLength);
            entry += 46 + nameLength + extra;
            if (!IsFbx(name) || name.compare(0, 9, "__MACOSX/") == 0)
                continue;
            const size_t before = 30 + at(local + 26, uint16_t()) + at(local + 28, uint16_t());
            in.at = local + before;
            in.Need(stored);
            total += size;
            if (total > LARGEST || (method != 0 && method != 8) || (method == 0 && stored != size))
                throw std::runtime_error("the archive is too large, or packed in another way");
            Bytes file(size);
            const char* packed = reinterpret_cast<const char*>(zip.data() + in.at);
            if (method == 0)
                std::memcpy(file.data(), packed, size);
            else if (stbi_zlib_decode_noheader_buffer(reinterpret_cast<char*>(file.data()), int(size), packed, int(stored)) != int(size))
                throw std::runtime_error("the archive can't be unpacked: " + name);
            files[Stem(name)] = std::move(file);
        }
        return files;
    }
}

std::vector<MotionClip> LoadMotions(const std::string& path, const MotionSkeleton& skeleton, std::vector<std::string>& problems)
{
    std::vector<MotionClip> clips;
    try
    {
        const std::filesystem::path place(path);
        std::map<std::string, Bytes> files;
        if (std::filesystem::is_directory(place))
        {
            for (const auto& entry : std::filesystem::directory_iterator(place))
                if (entry.is_regular_file() && IsFbx(entry.path().filename().string()))
                    files[entry.path().stem().string()] = ReadFile(entry.path());
        }
        else if (IsFbx(path))
            files[place.stem().string()] = ReadFile(place);
        else
            files = Unzip(ReadFile(place));
        if (files.empty())
            problems.push_back(path + ": no FBX files");
        for (const auto& [name, file] : files)
        {
            try
            {
                clips.push_back(Fit(ReadMovement(file), skeleton));
                clips.back().name = name;
            }
            catch (const std::exception& e)
            {
                problems.push_back(name + ": " + e.what());
            }
        }
    }
    catch (const std::exception& e)
    {
        problems.push_back(path + ": " + e.what());
    }
    return clips;
}
