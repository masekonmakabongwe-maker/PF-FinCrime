"""PF FinCrime product backend (FastAPI).

Platform routes (auth, cases, admin, platform) are the shared layer; the card fraud
agent routes (routers/fraud.py) are the suite's own code, unchanged.

Serves the JSON API under /api and, when a built React app is present
(frontend/dist), the UI itself, so one process can run the whole product.
"""
from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, RedirectResponse

from .config import get_settings
from .routers import admin, assistant, auth, cases, fraud, intel, mail, messages, money_trail, obligations, overview, platform
from .services import db, mailbox, pipeline
from .services import intel as intel_service
from .services.purple_fabric import PurpleFabricClient

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger(__name__)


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
        repairs = settings.startup_repairs if settings.startup_repairs is not None else not settings.serverless
        if repairs:
            _startup_step("agent answers read out of an error message", pipeline.repair_wrapped_outputs)
            _startup_step("agent runs of the history cases made visible in live mode", pipeline.mirror_history_runs)
            _startup_step("cases healed", pipeline.heal_all)
            _startup_step("cases given their parties", _extract_missing_parties)
        # inbound replies: a long-running server polls the mailbox in the background. A Vercel Function has no
        # background between requests: there the mailbox is read when an administrator presses "Check the mailbox now"
        # (Admin console > Email), by a scheduled call to /api/cron/mail-poll, or pushed in by the inbound webhook.
        poller = None
        if "imap" in mailbox.modes():
            if settings.serverless:
                log.warning("the IMAP poller is not started on Vercel: see 'Inbound email' in DEPLOY-VERCEL.md")
            else:
                poller = asyncio.create_task(mailbox.poll_forever())
        yield
        if poller:
            poller.cancel()


def create_app() -> FastAPI:
    settings = get_settings()
    # The interactive API pages (/docs, /redoc, /openapi.json) describe every route: API_DOCS=false hides them in production.
    docs = {} if settings.api_docs else {"docs_url": None, "redoc_url": None, "openapi_url": None}
    app = FastAPI(title="PF FinCrime API", version="1.0.0", lifespan=lifespan, **docs)

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if settings.secure_cookies:                                  # the product is served over HTTPS
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")   # case data is never kept by a browser or a proxy
        return response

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

    @app.get("/api/health", tags=["health"])
    async def health():
        return {"status": "ok", "database": db.ping()}

    dist = settings.frontend_dist.resolve()
    index_file = dist / "index.html"
    landing = settings.landing_dir.resolve()
    landing_home = landing / "index.html"
    has_landing = landing_home.is_file()

    # The CDD workbench is its own app on its own address; the product's
    # "Open CDD workbench" button points here.
    @app.get("/cdd-app", include_in_schema=False)
    @app.get("/cdd-app/{rest:path}", include_in_schema=False)
    async def cdd_workbench(rest: str = ""):
        return RedirectResponse(settings.cdd_app_url.rstrip("/") + "/" + rest, status_code=307)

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
                # built files under assets/ carry a hash of their content in the name, so the browser and a CDN in front (s-maxage) can keep them for good
                cache = "public, max-age=31536000, s-maxage=31536000, immutable" if full_path.startswith("assets/") else "no-cache"
                return FileResponse(candidate, headers={"Cache-Control": cache})
            if index_file.is_file():
                return FileResponse(index_file, headers={"Cache-Control": "no-cache"})   # always the current release
            raise HTTPException(status_code=404)

    return app


app = create_app()
