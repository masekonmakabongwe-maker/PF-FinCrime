"""Start the CDD workbench (frontend/cdd) next to the product.

The workbench is its own app with its own small server (frontend/cdd/server.js). This
script starts that server, unchanged, on CDD_APP_PORT (3002) and hands it the Purple
Fabric settings the product already has in backend/.env, so the credentials live in one
place. The product's "Open CDD workbench" button (/cdd-app/) opens it.

    python scripts/run_cdd.py            start it (builds the UI first when there is no build)
    python scripts/run_cdd.py --build    rebuild the UI, then start it

Needs Node.js 22 or newer. ELEVENLABS_API_KEY (voice calls) is optional: set it in the
environment or in frontend/cdd/.env. Values already set in the environment are kept.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))

from app.config import get_settings  # noqa: E402

CDD = BACKEND.parent / "frontend" / "cdd"


def main() -> int:
    npm, node = shutil.which("npm"), shutil.which("node")
    if not (npm and node):
        print("Node.js was not found. Install Node.js 22 or newer to run the CDD workbench.")
        return 1
    if not CDD.is_dir():
        print(f"The CDD workbench is not in {CDD}.")
        return 1
    if not (CDD / "node_modules").is_dir():
        print("CDD workbench: installing packages (first run only)...")
        subprocess.run([npm, "install", "--no-audit", "--no-fund"], cwd=CDD, check=True)
    if "--build" in sys.argv or not (CDD / "dist" / "index.html").is_file():
        print("CDD workbench: building the UI...")
        subprocess.run([npm, "run", "build"], cwd=CDD, check=True)

    s = get_settings()
    env = dict(os.environ)
    env.setdefault("NODE_ENV", "production")              # server.js then serves the built UI itself
    env.setdefault("PORT", str(s.cdd_app_port))
    env.setdefault("PF_API_BASE", s.purplefabric_base_url.rstrip("/"))
    for name, value in (("PF_API_KEY", s.purplefabric_api_key), ("PF_USERNAME", s.purplefabric_username), ("PF_PASSWORD", s.purplefabric_password)):
        if value:
            env.setdefault(name, value)
    print(f"CDD workbench: http://localhost:{env['PORT']}/")
    return subprocess.call([node, "server.js"], cwd=CDD, env=env)


if __name__ == "__main__":
    raise SystemExit(main())
