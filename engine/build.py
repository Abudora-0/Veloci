"""Freeze the engine into app/src-tauri/engine-dist, ready for `tauri build`.

Run with: uv run python build.py

A folder rather than a single exe: nothing is unpacked into Temp on each start,
so nothing is left behind there either.
"""

import shutil
import subprocess
import sys
from importlib.metadata import distribution
from pathlib import Path

import deno

ENGINE = Path(__file__).resolve().parent
DIST = ENGINE.parent / "app" / "src-tauri" / "engine-dist"


def main() -> None:
    shutil.rmtree(DIST, ignore_errors=True)
    subprocess.run(
        [
            sys.executable, "-m", "PyInstaller", "--noconfirm",
            "--distpath", str(DIST), "--workpath", str(ENGINE / "build"),
            str(ENGINE / "veloci-engine.spec"),
        ],
        check=True,
    )
    shutil.copy2(deno.find_deno_bin(), DIST / "veloci-engine" / "deno.exe")
    # gallery-dl is GPL, so its license travels with it.
    license_file = next(f for f in distribution("gallery-dl").files if f.name == "LICENSE")
    shutil.copy2(license_file.locate(), DIST / "veloci-engine" / "gallery-dl-LICENSE.txt")


if __name__ == "__main__":
    main()
