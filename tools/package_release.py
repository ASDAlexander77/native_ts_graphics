"""Packages a build's bin/ folder as a release archive.

    python tools/package_release.py --build build-release --name native_ts_graphics-v1.0-windows-x64-gc \
        [--checkout RTXCR=external/RTXCR ...] --out dist

Copies bin/ without what only a debugger or a linker reads (.pdb, .ilk, .lib, .exp...), adds the
license files of every SDK the configure fetched (build/_deps/*-src) and of each --checkout (the RTX
SDKs, which are built in place and never copied into this repository) under licenses/, and writes
<out>/<name>.zip on Windows or <out>/<name>.tar.gz elsewhere (keeps the executables' mode bits).
"""

import argparse
import fnmatch
import os
import shutil
import sys
import tarfile
import zipfile
from pathlib import Path

# Files a run never reads.
EXCLUDE = ["*.pdb", "*.ilk", "*.lib", "*.exp", "*.obj", "*.o", "*.a", "*.iobj", "*.ipdb", "*.log"]
# A file whose name starts with one of these (case-insensitive) is a license or notice.
LICENSE_PREFIXES = ("license", "licence", "copying", "notice", "third-party", "thirdparty", "3rdparty")


def excluded(name: str) -> bool:
    return any(fnmatch.fnmatch(name.lower(), pattern) for pattern in EXCLUDE)


def copy_bin(bin_dir: Path, stage: Path) -> int:
    count = 0
    for root, dirs, files in os.walk(bin_dir):
        rel = Path(root).relative_to(bin_dir)
        for f in files:
            if excluded(f):
                continue
            dst = stage / rel / f
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(Path(root) / f, dst)
            count += 1
    return count


def license_files(folder: Path):
    if not folder.is_dir():
        return []
    return [p for p in sorted(folder.iterdir()) if p.is_file() and p.name.lower().startswith(LICENSE_PREFIXES)]


def copy_licenses(build: Path, repo: Path, checkouts, stage: Path) -> None:
    dst_root = stage / "licenses"
    sources = [("native_ts_graphics", repo)]
    sources += [(name, Path(path)) for name, path in checkouts]
    # FetchContent's checkouts: the main build's and nri_interop's (its own build folder, build/nri).
    for deps in (build / "_deps", build / "nri" / "_deps"):
        if deps.is_dir():
            sources += [(d.name[: -len("-src")], d) for d in sorted(deps.iterdir()) if d.name.endswith("-src")]
    # tslang's runtime (default library) is linked into every executable.
    sources.append(("tslang", repo / "tools" / "tslang"))
    # Donut and its third-party libraries (submodules).
    donut = repo / "external" / "Donut"
    sources.append(("Donut", donut))
    thirdparty = donut / "thirdparty"
    if thirdparty.is_dir():
        sources += [(f"Donut-{d.name}", d) for d in sorted(thirdparty.iterdir()) if d.is_dir()]
    sources.append(("NVRHI", donut / "nvrhi"))
    for name, folder in sources:
        for f in license_files(folder):
            target = dst_root / name / f.name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(f, target)


def write_archive(stage: Path, out: Path, name: str) -> Path:
    out.mkdir(parents=True, exist_ok=True)
    if sys.platform == "win32":
        archive = out / f"{name}.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            for p in sorted(stage.rglob("*")):
                if p.is_file():
                    z.write(p, Path(name) / p.relative_to(stage))
    else:
        archive = out / f"{name}.tar.gz"
        with tarfile.open(archive, "w:gz") as t:
            t.add(stage, arcname=name)
    return archive


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--build", required=True, type=Path, help="CMake build folder (its bin/ is packaged)")
    ap.add_argument("--name", required=True, help="archive name, also its top folder")
    ap.add_argument("--out", required=True, type=Path, help="folder to write the archive to")
    ap.add_argument("--checkout", action="append", default=[], metavar="NAME=PATH",
                    help="an external checkout built in place whose license files go with the archive")
    ap.add_argument("--notice", type=Path, help="a file to put at the archive's top as NOTICE.txt")
    args = ap.parse_args()

    repo = Path(__file__).resolve().parent.parent
    bin_dir = args.build / "bin"
    if not bin_dir.is_dir():
        print(f"no {bin_dir}", file=sys.stderr)
        return 1
    checkouts = []
    for item in args.checkout:
        name, _, path = item.partition("=")
        if not path or not Path(path).is_dir():
            print(f"--checkout {item}: not NAME=<existing folder>", file=sys.stderr)
            return 1
        checkouts.append((name, path))

    stage = args.out / "_stage" / args.name
    if stage.exists():
        shutil.rmtree(stage)
    stage.mkdir(parents=True)
    files = copy_bin(bin_dir, stage / "bin")
    if files == 0:
        print(f"{bin_dir} has nothing to package", file=sys.stderr)
        return 1
    copy_licenses(args.build, repo, checkouts, stage)
    if args.notice:
        shutil.copy2(args.notice, stage / "NOTICE.txt")
    archive = write_archive(stage, args.out, args.name)
    shutil.rmtree(args.out / "_stage")
    print(f"{archive}: {files} files, {archive.stat().st_size / 2**20:.1f} MiB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
