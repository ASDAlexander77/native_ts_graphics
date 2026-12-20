#!/usr/bin/env python3
"""Checks that shader binaries were left byte-identical by a shader change.

    python tools/shader_bytecheck.py <baseline folder> <current folder>

Every file under the baseline folder must exist under the current folder with the same bytes.
Files only in the current folder are new permutations and are listed as "added", not failures.
Exit code 0 when nothing changed or went missing, 1 otherwise.
"""
import os
import sys


def files_under(root):
    found = {}
    for folder, _, names in os.walk(root):
        for name in names:
            path = os.path.join(folder, name)
            found[os.path.relpath(path, root).replace("\\", "/")] = path
    return found


def main():
    if len(sys.argv) != 3:
        print(__doc__.strip())
        return 2
    baseline = files_under(sys.argv[1])
    current = files_under(sys.argv[2])
    changed = []
    missing = []
    for name, path in sorted(baseline.items()):
        if name not in current:
            missing.append(name)
            continue
        with open(path, "rb") as a, open(current[name], "rb") as b:
            if a.read() != b.read():
                changed.append(name)
    added = sorted(set(current) - set(baseline))
    for name in changed:
        print(f"changed: {name}")
    for name in missing:
        print(f"missing: {name}")
    print(f"{len(baseline)} baseline files: {len(changed)} changed, {len(missing)} missing; {len(added)} added")
    return 1 if changed or missing else 0


if __name__ == "__main__":
    sys.exit(main())
