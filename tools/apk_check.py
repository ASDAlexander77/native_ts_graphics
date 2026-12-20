#!/usr/bin/env python3
"""Checks what an APK holds: its libraries and its manifest.

    apk_check.py <apk> [--has-lib NAME]... [--manifest-has TEXT]... [--manifest-lacks TEXT]... [--sdk DIR]

--has-lib NAME: lib/<abi>/NAME is in the APK (for any ABI). --manifest-has / --manifest-lacks TEXT: the
compiled manifest, as aapt2 dumps it (`aapt2 dump xmltree --file AndroidManifest.xml`), contains TEXT or
doesn't. The SDK (its build tools' aapt2) is found as tools/android.py finds it (--sdk, ANDROID_HOME,
ANDROID_SDK_ROOT, an Android build folder's ANDROID_SDK_DIR, ...).

Prints each check's result and exits 0 when they all pass, 1 otherwise.
"""

import argparse
import glob
import os
import re
import subprocess
import sys
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from android import find_ndk, find_sdk  # noqa: E402


def version_key(path):
    return [int(part) if part.isdigit() else 0 for part in re.split(r"[.\-]", os.path.basename(path))]


def find_aapt2(sdk):
    for folder in sorted(glob.glob(os.path.join(sdk, "build-tools", "*")), key=version_key, reverse=True):
        for name in ("aapt2.exe", "aapt2"):
            path = os.path.join(folder, name)
            if os.path.isfile(path):
                return path
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("apk")
    parser.add_argument("--has-lib", action="append", default=[], metavar="NAME")
    parser.add_argument("--manifest-has", action="append", default=[], metavar="TEXT")
    parser.add_argument("--manifest-lacks", action="append", default=[], metavar="TEXT")
    parser.add_argument("--sdk", help="the Android SDK")
    args = parser.parse_args()

    if not os.path.isfile(args.apk):
        print(f"FAIL: no APK at {args.apk}")
        return 1
    failures = 0
    with zipfile.ZipFile(args.apk) as apk:
        names = apk.namelist()
    for lib in args.has_lib:
        found = [name for name in names if name.startswith("lib/") and name.endswith("/" + lib)]
        print(f"{'ok' if found else 'FAIL'}: lib {lib}{' (' + ', '.join(found) + ')' if found else ' missing'}")
        failures += 0 if found else 1

    if args.manifest_has or args.manifest_lacks:
        sdk = find_sdk(args.sdk, find_ndk(None))
        aapt2 = find_aapt2(sdk) if sdk else None
        if not aapt2:
            print("FAIL: no aapt2 (the SDK's build tools): pass --sdk or set ANDROID_HOME")
            return 1
        dump = subprocess.run([aapt2, "dump", "xmltree", "--file", "AndroidManifest.xml", args.apk],
                              capture_output=True, text=True)
        if dump.returncode != 0:
            print(f"FAIL: aapt2 dump: {dump.stderr.strip()}")
            return 1
        manifest = dump.stdout
        for text in args.manifest_has:
            ok = text in manifest
            print(f"{'ok' if ok else 'FAIL'}: manifest {'has' if ok else 'lacks'} {text}")
            failures += 0 if ok else 1
        for text in args.manifest_lacks:
            ok = text not in manifest
            print(f"{'ok' if ok else 'FAIL'}: manifest {'lacks' if ok else 'has'} {text}")
            failures += 0 if ok else 1

    print("PASS" if failures == 0 else f"FAILED: {failures} check(s)")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
