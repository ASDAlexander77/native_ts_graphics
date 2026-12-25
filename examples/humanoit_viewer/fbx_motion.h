// Skeleton movements from FBX files, as Mixamo's, for a character with another skeleton (gltf_character.cpp has them play as
// clips of its own).
#pragma once

#include <string>
#include <vector>

// The character's nodes: names, parents (-1 for none), an order with parents before their children, and 10 floats each:
// translation, rotation and scale.
struct MotionSkeleton
{
    const std::vector<std::string>& names;
    const std::vector<int>& parents;
    const std::vector<int>& order;
    const std::vector<float>& transforms;
};

// A node's rotations (4 floats) or translations (3) at a clip's times.
struct MotionTrack
{
    int node = 0;
    bool rotates = true;
    std::vector<float> values;
};

struct MotionClip
{
    std::string name;
    std::vector<float> times;
    std::vector<MotionTrack> tracks;
};

// Reads the movements of a binary .fbx file, or of all of them in a folder or a .zip archive, by name, and fits them to the
// skeleton. What can't be used is left out; problems has why.
std::vector<MotionClip> LoadMotions(const std::string& path, const MotionSkeleton& skeleton, std::vector<std::string>& problems);
