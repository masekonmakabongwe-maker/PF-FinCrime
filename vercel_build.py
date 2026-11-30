"""Vercel build step (pyproject.toml, [tool.vercel.scripts]): build the UI so the function can serve it.

`npm ci` and `npm run build` in frontend/ produce frontend/dist, which backend/app/main.py serves together
with the API. The built scripts and styles carry a hash of their content in their names and are answered
with a year-long cache life, so Vercel's CDN and the browser keep them after the first request.

Run it by hand from the project root to check it: `python vercel_build.py`.
"""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

FRONTEND = Path(__file__).resolve().parent / "frontend"
DIST = FRONTEND / "dist"


def run(*command: str) -> None:
    print("+", " ".join(command), flush=True)
    subprocess.run(command, cwd=FRONTEND, check=True, shell=(sys.platform == "win32"))


def main() -> int:
    if shutil.which("npm"):
        run("npm", "ci", "--no-audit", "--no-fund")
        run("npm", "run", "build")
    elif (DIST / "index.html").is_file():
        print("npm was not found: using the frontend/dist that is already there", flush=True)
    else:
        print("npm was not found and frontend/dist does not exist: the UI cannot be built", file=sys.stderr)
        return 1
    if not (DIST / "index.html").is_file():
        print("the build did not produce frontend/dist/index.html", file=sys.stderr)
        return 1
    print(f"UI built: {sum(1 for p in DIST.rglob('*') if p.is_file())} files in frontend/dist", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
