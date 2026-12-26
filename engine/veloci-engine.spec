# The engine and gallery-dl: two separate programs that share one folder of libraries.
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

engine = Path(SPECPATH)
# Optional imports that PyInstaller follows if they happen to be installed.
excludes = ["numpy", "PIL"]

veloci = Analysis(
    [str(engine / "src" / "veloci_engine" / "cli.py")], pathex=[str(engine / "src")], excludes=excludes
)
gallery = Analysis(
    [str(engine / "gallery_dl_main.py")],
    # Its site modules are imported by name at run time.
    hiddenimports=collect_submodules("gallery_dl"),
    excludes=[*excludes, "yt_dlp"],
)


def program(analysis, name):
    return EXE(PYZ(analysis.pure), analysis.scripts, [], exclude_binaries=True, name=name, console=True)


COLLECT(
    program(veloci, "veloci-engine"), veloci.binaries, veloci.datas,
    program(gallery, "gallery-dl"), gallery.binaries, gallery.datas,
    name="veloci-engine",
)
