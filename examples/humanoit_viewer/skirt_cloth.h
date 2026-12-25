// The skirts of a character's clothes as cloth: what skirt_motion.ts moves, and how the file's vertices follow it.
#pragma once

#include <array>
#include <cstdint>
#include <string>
#include <vector>

// A draw's triangles as the file has them. joints are places in the rig's palette.
struct ClothPart
{
    struct Vertex
    {
        std::array<float, 3> position;
        std::array<float, 3> normal;
        int joints[4];
        float weights[4];
        uint32_t fileVertex;
    };
    std::vector<Vertex> vertices;
    std::vector<uint32_t> indices; // of vertices
};

// A joint of the rig's palette: its node's name, and where it is in the file's pose.
struct ClothJoint
{
    std::string name;
    std::array<float, 3> place;
};

class SkirtCloth
{
public:
    static constexpr int NEIGHBORS = 8;
    static constexpr int LONGITUDES = 24;
    static constexpr int HEIGHTS = 16;
    static constexpr int BONE_FLOATS = 14 + LONGITUDES * HEIGHTS;

    // Finds the skirts among the parts and lays a net of points over them; false if there are none.
    bool Build(const std::vector<ClothPart>& parts, const std::vector<ClothJoint>& joints);

    // How high the hip joints are in the file.
    float HipHeight() const { return m_hip; }
    // How much room there is under the skirts in the file, from a place of the body's along its normal: at most 2 cm.
    float Room(const std::array<float, 3>& place, const std::array<float, 3>& normal) const;
    // Whether a joint of this name is one of the hips, the spine, the thighs or the calves.
    static bool IsTrunkOrLeg(const std::string& name);
    // The joint all the vertices that are cloth are to be skinned by, for Deform to do the rest; and those vertices.
    int HipJoint() const { return m_bones[0].joint; }
    const std::vector<uint32_t>& FileVertices() const { return m_fileVertices; }

    // A point of the net: how free it is of the bones (0 to 1), and the pinned point it hangs from, how far away at most.
    struct Point
    {
        float freedom;
        int anchor;
        float reach;
    };
    struct Link
    {
        int a, b;
        float length;
        float stiffness;
    };
    // A place on the net: points and how much of each, and how far off the net it is, along its normal.
    struct Place
    {
        std::array<int, NEIGHBORS> points{};
        std::array<float, NEIGHBORS> weights{};
        float height = 0;
    };
    // A point that is sewn to another layer.
    struct Seam
    {
        int point;
        Place place;
    };
    // A point, one of the layer over or under it, and on which side of that and how far away it is.
    struct Layer
    {
        int point, other;
        float side;
    };
    // A part of the body the cloth stays off: how far it's out from an axis, by longitude and height.
    struct Bone
    {
        int joint = -1;
        std::array<float, 3> origin, axis, side, front;
        float low = 0;
        float high = 0;
        std::array<float, LONGITUDES * HEIGHTS> radii{};
    };
    const std::vector<Point>& Points() const { return m_points; }
    const std::vector<Link>& Links() const { return m_links; }
    const std::vector<Seam>& Seams() const { return m_seams; }
    const std::vector<Layer>& Layers() const { return m_layers; }
    const std::vector<std::array<int, 3>>& Triangles() const { return m_triangles; }
    const std::vector<Bone>& Bones() const { return m_bones; }
    // How far each point is outside each bone in the file, 0 if it isn't beside it.
    const std::vector<float>& Gaps() const { return m_gaps; }

    // Where the character's pose has the points, 3 floats each.
    void Targets(const float* palette, float* dst) const;
    // What to add to the file's vertices, 6 floats each by their place in the file, for them to be where the net is: with an
    // amount of 0, where their bones have them.
    void Deform(const float* palette, const float* points, float amount, float* morphs);

private:
    // One of the file's places of a garment (its vertices there are one).
    struct Spot
    {
        std::array<float, 3> position;
        std::array<float, 3> normal; // by the triangles
        int joints[4];
        float weights[4];
        float freedom = 0;
        Place place;
        std::array<float, 3> rest; // what place misses position by
    };
    struct Corner
    {
        uint32_t fileVertex;
        int spot;
        std::array<float, 3> normal;
    };

    float m_hip = 0;
    std::vector<Point> m_points;
    std::vector<int> m_pointSpots;
    std::vector<Link> m_links;
    std::vector<Seam> m_seams;
    std::vector<Layer> m_layers;
    std::vector<std::array<int, 3>> m_triangles;
    std::vector<Bone> m_bones;
    std::vector<float> m_gaps;
    std::vector<Spot> m_spots;
    std::vector<Corner> m_corners;
    std::vector<std::array<int, 3>> m_faces; // of spots
    std::vector<uint32_t> m_fileVertices;
    // Deform's.
    std::vector<std::array<float, 3>> m_places, m_normals, m_netNormals;
};
