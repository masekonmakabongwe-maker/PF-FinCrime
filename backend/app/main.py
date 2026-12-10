"""PF FinCrime product backend (FastAPI).

Platform routes (auth, cases, admin, platform) are the shared layer; the card fraud
agent routes (routers/fraud.py) are the suite's own code, unchanged.

Serves the JSON API under /api and, when a built React app is present
(frontend/dist), the UI itself, so one process can run the whole product.
"""
from __future__ import annotations

import asyncio
import logging
import os
import re
import shutil
import subprocess
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response

from .config import get_settings
from .routers import admin, assistant, auth, cases, fraud, intel, internal, mail, messages, money_trail, obligations, overview, platform
from .services import audit, db, live_runner, mailbox, pipeline
from .services.security import SESSION_COOKIE
from .deps.auth import REQUEST_LINE
from starlette.concurrency import run_in_threadpool
from .services import intel as intel_service
from .services.purple_fabric import PurpleFabricClient

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger(__name__)

CDD_REFERER = re.compile(r"^https?://[^/]+/cdd-app(/|$)")     # a page of the CDD workbench


def _start_cdd_api(settings):
    """On this PC: the CDD workbench's server routes (scripts/cdd-local-api.mjs), when it is built and Node is here."""
    root = settings.frontend_dist.resolve().parent.parent
    script = root / "scripts" / "cdd-local-api.mjs"
    if not (root / "frontend" / "cdd" / "dist" / "index.html").is_file() or not shutil.which("node"):
        return None
    if not (root / "frontend" / "cdd" / "node_modules" / "express").is_dir():
        log.warning("CDD workbench: run 'npm --prefix frontend/cdd ci' to use it locally")
        return None
    env = {**os.environ, "CDD_API_PORT": str(settings.cdd_api_port)}
    return subprocess.Popen(["node", str(script)], cwd=str(root), env=env)


def _startup_step(what: str, step) -> None:
    """Run one start-up repair. A failure is logged and never stops the server from starting."""
    try:
        done = step()
        if done:
            log.warning("startup: %s: %d", what, done)
    except Exception:  # noqa: BLE001
        log.exception("startup: %s failed", what)


def _extract_missing_parties() -> int:
    """Cases with source records but no extracted parties (Intelligence) get them now."""
    cases_without = db.query("select id, client_id, reference, currency from cases k where not exists (select 1 from case_parties p where p.case_id = k.id) "
                             "and exists (select 1 from case_sources s where s.case_id = k.id)")
    for c in cases_without:
        intel_service.extract_case(c)
    return len(cases_without)


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    async with httpx.AsyncClient(timeout=settings.http_timeout_seconds) as http:
        app.state.purple_fabric = PurpleFabricClient(
            http,
            base_url=settings.purplefabric_base_url,
            tenant=settings.purplefabric_tenant,
            poll_interval_seconds=settings.poll_interval_seconds,
            poll_max_attempts=settings.poll_max_attempts,
        )
        loops = []
        cdd_proc = None
        if not settings.on_vercel:
            cdd_proc = _start_cdd_api(settings)
            # one long-running process: the start-up repairs run now and small loops keep the live agent
            # chain and the mailbox moving. On Vercel the cron tick (routers/internal.py) and UI polling do it.
            _startup_step("agent answers read out of an error message", pipeline.repair_wrapped_outputs)
            _startup_step("agent runs of the history cases made visible in live mode", pipeline.mirror_history_runs)
            _startup_step("cases healed", pipeline.heal_all)
            _startup_step("cases given their parties", _extract_missing_parties)
            if pipeline.mode() == "live":
                loops.append(asyncio.create_task(live_runner.run_forever()))
            if "imap" in mailbox.modes():             # inbound replies: poll the mailbox in the background
                loops.append(asyncio.create_task(mailbox.poll_forever()))
        yield
        for loop in loops:
            loop.cancel()
        if cdd_proc is not None:
            cdd_proc.terminate()


# Security fix F7: what a page of the product or the landing site may load. Kept equal to vercel.json
# (tests/test_security_headers.py checks it). The two sha256 values are the only inline scripts
# allowed: the dark-theme switch in frontend/index.html and the one in landing/shield.html; if either
# script changes, its hash here and in vercel.json must change too (the test says so).
CSP_PAGES = ("default-src 'self'; "
             "script-src 'self' 'sha256-3UJM3P0Y6E8mUF35zk1xUursrgtNFp6z7xK6SL0eK3o=' 'sha256-bKElrjnCR4vdk6pXDfuRYk5iHTwASpwbiP7aCsztmtk='; "
             "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; "
             "img-src 'self' data: blob: https:; connect-src 'self'; frame-src 'self' blob:; worker-src 'self' blob:; "
             "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'")
# The CDD workbench (suite code, served as delivered) only gets the rules that cannot break a page.
CSP_BASE = "object-src 'none'; base-uri 'self'; frame-ancestors 'self'"


def create_app() -> FastAPI:
    settings = get_settings()
    # The interactive API pages (/docs, /redoc, /openapi.json) describe every route: API_DOCS=false hides them in production.
    # Security fix F11: always hidden on Vercel (the live app), whatever API_DOCS says.
    docs = {} if (settings.api_docs and not settings.on_vercel) else {"docs_url": None, "redoc_url": None, "openapi_url": None}
    app = FastAPI(title="PF FinCrime API", version="1.0.0", lifespan=lifespan, **docs)

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        REQUEST_LINE.set((request.method, request.url.path))      # F14: guard_case tells reading from changing
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if settings.secure_cookies:                                  # the product is served over HTTPS
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
        path = request.url.path
        if path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")   # case data is never kept by a browser or a proxy
            response.headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
        elif path.startswith("/cdd-app"):
            response.headers.setdefault("Content-Security-Policy", CSP_BASE)
        elif path not in ("/docs", "/redoc", "/docs/oauth2-redirect"):   # the local API pages load Swagger from a CDN
            response.headers.setdefault("Content-Security-Policy", CSP_PAGES)
        return response

    @app.middleware("http")
    async def admin_audit(request: Request, call_next):
        """Security fix F12: every successful administrator change is written to admin_audit."""
        path = request.url.path
        if request.method in ("GET", "HEAD", "OPTIONS") or not path.startswith(audit.PREFIXES):
            return await call_next(request)
        body = await request.body() if "json" in (request.headers.get("content-type") or "") else b""
        response = await call_next(request)
        if response.status_code < 400:
            await run_in_threadpool(
                audit.record, method=request.method, path=path, query=request.url.query, status=response.status_code,
                body=body, token=request.cookies.get(SESSION_COOKIE), client_header=request.headers.get("x-client-id"),
                ip=auth.client_ip(request))
        return response

    @app.middleware("http")
    async def cdd_api(request: Request, call_next):
        """/api/* calls made by a /cdd-app page belong to the CDD workbench, not the product (as in vercel.json).

        They go to its server routes (api/cdd.mjs), which run locally in scripts/cdd-local-api.mjs."""
        if not (request.url.path.startswith("/api/") and CDD_REFERER.match(request.headers.get("referer") or "")):
            return await call_next(request)
        url = f"http://127.0.0.1:{settings.cdd_api_port}{request.url.path}"
        headers = {k: v for k, v in request.headers.items() if k.lower() in ("content-type", "accept")}
        try:
            async with httpx.AsyncClient(timeout=300) as http:
                r = await http.request(request.method, url, params=request.query_params, content=await request.body(), headers=headers)
        except httpx.HTTPError as exc:
            return JSONResponse({"error": f"The CDD server is not running on port {settings.cdd_api_port}: {exc}"}, status_code=502)
        keep = {k: v for k, v in r.headers.items() if k.lower() in ("content-type", "content-disposition")}
        return Response(r.content, status_code=r.status_code, headers=keep)

    app.add_middleware(GZipMiddleware, minimum_size=1500)   # the case list is ~1 MB of JSON; gzip makes it ~100 KB
    if settings.cors_origin_list:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origin_list,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    app.include_router(auth.router)
    app.include_router(cases.router)
    app.include_router(money_trail.router)
    app.include_router(obligations.router)
    app.include_router(intel.router)
    app.include_router(mail.router)
    app.include_router(messages.router)
    app.include_router(admin.router)
    app.include_router(platform.router)
    app.include_router(overview.router)
    app.include_router(fraud.router)
    app.include_router(assistant.router)
    app.include_router(internal.router)

    @app.get("/api/health", tags=["health"])
    async def health():
        return {"status": "ok", "database": db.ping()}

    dist = settings.frontend_dist.resolve()
    cdd_dist = (dist.parent / "cdd" / "dist").resolve()
    cdd_index = cdd_dist / "index.html"
    cdd_back_link = dist.parent / "scripts" / "cdd-back-link.html"
    index_file = dist / "index.html"
    landing = settings.landing_dir.resolve()
    landing_home = landing / "index.html"
    has_landing = landing_home.is_file()

    # The CDD workbench (frontend/cdd as delivered, built with base /cdd-app/) is served at /cdd-app/,
    # as on Vercel. Without a build, the button goes to CDD_APP_URL (its own dev server) instead.
    @app.get("/cdd-app", include_in_schema=False)
    @app.get("/cdd-app/{rest:path}", include_in_schema=False)
    async def cdd_workbench(rest: str = ""):
        if not cdd_index.is_file():
            return RedirectResponse(settings.cdd_app_url.rstrip("/") + "/" + rest, status_code=307)
        candidate = (cdd_dist / rest).resolve()
        if rest and candidate.is_file() and candidate.is_relative_to(cdd_dist):
            cache = "public, max-age=31536000, immutable" if rest.startswith("assets/") else "no-cache"
            return FileResponse(candidate, headers={"Cache-Control": cache})
        page = cdd_index.read_text(encoding="utf-8")
        if cdd_back_link.is_file():                  # the way back to the product, as on Vercel (vercel-out.mjs)
            page = page.replace("</body>", cdd_back_link.read_text(encoding="utf-8") + "</body>")
        return HTMLResponse(page, headers={"Cache-Control": "no-cache"})

    if has_landing:
        # The landing site's "Sign in" buttons go to ../product-site/index.html when it is
        # opened on this machine (its own assets/app.js). That address is the product's sign-in.
        @app.get("/product-site", include_in_schema=False)
        @app.get("/product-site/{rest:path}", include_in_schema=False)
        async def product_sign_in(rest: str = ""):
            return RedirectResponse("/login", status_code=307)

    def landing_file(full_path: str):
        """A file of the landing site, served byte for byte as delivered; None when the path is not one."""
        if not has_landing:
            return None
        candidate = (landing / full_path).resolve() if full_path else landing_home
        if candidate.is_dir():
            candidate = candidate / "index.html"
        if candidate.is_file() and candidate.is_relative_to(landing) and not any(part.startswith(".") for part in candidate.relative_to(landing).parts):
            return FileResponse(candidate, headers={"X-Robots-Tag": "noindex"})    # as in the site's vercel.json
        return None

    if index_file.is_file() or has_landing:
        # Three layers, registered last so they never shadow /api routes:
        #   1. the landing site: `/` and its own pages and assets;
        #   2. the built product UI's real files (dist/assets/...);
        #   3. every other path is a product route and gets the single-page app.
        @app.get("/{full_path:path}", include_in_schema=False)
        async def site(full_path: str):
            if full_path.startswith("api/"):
                raise HTTPException(status_code=404)
            page = landing_file(full_path)
            if page is not None:
                return page
            candidate = (dist / full_path).resolve()
            if full_path and candidate.is_file() and candidate.is_relative_to(dist):
                # built files under assets/ carry a hash of their content in the name, so they can be cached for good
                cache = "public, max-age=31536000, immutable" if full_path.startswith("assets/") else "no-cache"
                return FileResponse(candidate, headers={"Cache-Control": cache})
            cdd_file = (cdd_dist / full_path).resolve()
            if full_path and "/" not in full_path and cdd_file.is_file() and cdd_file.is_relative_to(cdd_dist):
                return FileResponse(cdd_file)       # the CDD workbench's own top-level images (/logo-purple-fabric.png)
            if index_file.is_file():
                return FileResponse(index_file, headers={"Cache-Control": "no-cache"})   # always the current release
            raise HTTPException(status_code=404)

    return app


app = create_app()
