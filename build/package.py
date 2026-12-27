#!/usr/bin/env python3
"""Compila y empaqueta el plugin en releases/ y actualiza manifest.json.

Funciona en Windows, Linux y macOS. Requiere Node.js 20+ y .NET SDK 10.

    python build/package.py --repo usuario/repositorio
    DOTNET=/ruta/a/dotnet python build/package.py --repo usuario/repositorio

El ZIP se publica dentro del propio repositorio, así que basta con hacer push a
la rama main: Jellyfin lo descarga desde raw.githubusercontent.com.
"""

import argparse
import json
import os
import pathlib
import shutil
import subprocess
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROJECT = ROOT / "src" / "Jellyfin.Plugin.PremiumUI"


def run(*command: str, cwd: pathlib.Path = ROOT) -> None:
    executable = shutil.which(command[0])
    if not executable:
        raise SystemExit(f"error: no se encontró {command[0]}")
    subprocess.run([executable, *command[1:]], cwd=cwd, check=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", required=True, help="usuario/repositorio de GitHub")
    args = parser.parse_args()

    meta_path = ROOT / "build" / "meta.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    assembly = meta["artifacts"][0]

    if not (ROOT / "frontend" / "node_modules").is_dir():
        run("npm", "ci", "--no-audit", "--no-fund", cwd=ROOT / "frontend")
    run("npm", "run", "build", cwd=ROOT / "frontend")
    run(os.environ.get("DOTNET", "dotnet"), "build", str(PROJECT), "-c", "Release", "--nologo")

    output = ROOT / "releases" / f"Jellyfin.PremiumUI_{meta['version']}.zip"
    output.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as package:
        package.write(PROJECT / "bin" / "Release" / "net10.0" / assembly, assembly)
        package.write(meta_path, "meta.json")
        package.write(ROOT / "THIRD-PARTY-NOTICES.md", "THIRD-PARTY-NOTICES.md")

    run(sys.executable, str(ROOT / "build" / "manifest.py"), "--repo", args.repo)


if __name__ == "__main__":
    main()
