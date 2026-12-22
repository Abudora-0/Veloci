"""Freeze the engine into app/src-tauri/engine-dist, ready for `tauri build`.

Run with: uv run python build.py

A folder rather than a single exe: nothing is unpacked into Temp on each start,
so nothing is left behind there either.
"""

import shutil
import subprocess
import sys
from pathlib import Path

import deno

ENGINE = Path(__file__).resolve().parent
DIST = ENGINE.parent / "app" / "src-tauri" / "engine-dist"


def main() -> None:
    shutil.rmtree(DIST, ignore_errors=True)
    subprocess.run(
        [
            sys.executable, "-m", "PyInstaller",
            "--noconfirm", "--onedir", "--name", "veloci-engine",
            "--distpath", str(DIST), "--workpath", str(ENGINE / "build"), "--specpath", str(ENGINE / "build"),
            "--paths", str(ENGINE / "src"),
            # Optional imports that PyInstaller follows if they happen to be installed.
            "--exclude-module", "numpy", "--exclude-module", "PIL",
            str(ENGINE / "src" / "veloci_engine" / "cli.py"),
        ],
        check=True,
    )
    shutil.copy2(deno.find_deno_bin(), DIST / "veloci-engine" / "deno.exe")


if __name__ == "__main__":
    main()
