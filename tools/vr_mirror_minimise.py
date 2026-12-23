#!/usr/bin/env python3
"""Checks golden_line_nri_vr's mirror while its window is minimised: the headset's frames go on without it.

    python tools/vr_mirror_minimise.py <exe>

Runs `<exe> -vk -vr -nosound -vrPoseDump -hiddenWindow 400` (on the stub runtime, by the caller's environment) and
tells its hidden window it's minimised at frame 100 and restored at frame 200, by posting it the WM_SIZE that
Windows would send, so nothing is shown. Asserts that the headset's frames went on to the end, and that about the
100 frames between weren't presented in the window while the others were, after the restoring too. Windows only.
Run from the folder the example runs in (its bin/).
"""

import ctypes
import re
import subprocess
import sys
import threading
import time
from ctypes import wintypes

WM_SIZE = 0x0005
SIZE_RESTORED = 0
SIZE_MINIMIZED = 1
TITLE = "Golden Line"

user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]


def window_of(process_id):
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def each(window, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(window, ctypes.byref(owner))
        name = ctypes.create_unicode_buffer(256)
        user32.GetWindowTextW(window, name, 256)
        if owner.value == process_id and TITLE in name.value:
            found.append(window)
        return True

    user32.EnumWindows(each, 0)
    return found[0] if found else None


def main():
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    process = subprocess.Popen([sys.argv[1], "-vk", "-vr", "-nosound", "-vrPoseDump", "-hiddenWindow", "400"],
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    frames = [0]
    lines = []

    def read():
        for line in process.stdout:
            if line.startswith("POSE "):
                frames[0] += 1
            else:
                lines.append(line.rstrip())

    reader = threading.Thread(target=read)
    reader.start()

    def wait_for(frame):
        while frames[0] < frame and process.poll() is None:
            time.sleep(0.005)

    wait_for(100)
    window = window_of(process.pid)
    minimised = restored = 0
    if window:
        rect = wintypes.RECT()
        user32.GetClientRect(window, ctypes.byref(rect))
        user32.PostMessageW(window, WM_SIZE, SIZE_MINIMIZED, 0)
        minimised = frames[0]
        wait_for(200)
        user32.PostMessageW(window, WM_SIZE, SIZE_RESTORED, rect.bottom << 16 | rect.right)
        restored = frames[0]
    try:
        process.wait(timeout=200)
    except subprocess.TimeoutExpired:
        process.kill()
        print("Test FAILED: the example didn't end")
        reader.join()
        return 1
    reader.join()

    text = "\n".join(lines)
    match = re.search(r"Mirror: (\d+) frames presented", text)
    presented = int(match.group(1)) if match else -1
    print(f"{frames[0]} frames, minimised at {minimised}, restored at {restored}, {presented} presented")
    failures = []
    if not window:
        failures.append("no window found")
    if process.returncode != 0 or "misuse:" in text:
        failures.append(f"exit {process.returncode}")
    if frames[0] < 300:
        failures.append("the headset's frames stopped")
    missing = frames[0] - presented
    if presented < 0 or abs(missing - (restored - minimised)) > 40:
        failures.append(f"{missing} frames weren't presented, {restored - minimised} were minimised")
    if failures:
        print(text[-4000:])
        print("Test FAILED: " + "; ".join(failures))
        return 1
    print("Test PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
