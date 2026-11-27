"""PF FinCrime product backend (FastAPI).

Platform routes (auth, cases, admin, platform) are the shared layer; the card fraud
agent routes (routers/fraud.py) are the suite's own code, unchanged.

Serves the JSON API under /api and, when a built React app is present
(frontend/dist), the UI itself, so one process can run the whole product.
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager

import asyncio
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse

from .config import get_settings
from .routers import admin, assistant, auth, cases, fraud, intel, mail, messages, money_trail, obligations, overview, platform
from .services import db, pipeline
from .services.purple_fabric import PurpleFabricClient

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)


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
        try:
            repaired = pipeline.repair_wrapped_outputs()
            if repaired:
                logging.getLogger(__name__).warning("startup: %d agent answer(s) read out of an error message", repaired)
        except Exception:  # noqa: BLE001
            logging.getLogger(__name__).exception("startup: wrapped agent answers could not be repaired")
        try:
            copied = pipeline.mirror_history_runs()
            if copied:
                logging.getLogger(__name__).warning("startup: %d agent run(s) of the history cases made visible in live mode", copied)
        except Exception:  # noqa: BLE001
            logging.getLogger(__name__).exception("startup: history runs could not be copied")
        try:
            healed = pipeline.heal_all()
            if healed:
                logging.getLogger(__name__).warning("startup: %d case(s) healed", healed)
        except Exception:  # noqa: BLE001
            logging.getLogger(__name__).exception("startup heal failed")
        try:
            from .services import db, intel as intel_service
            for c in db.query("select id, client_id, reference, currency from cases k where not exists (select 1 from case_parties p where p.case_id = k.id) and exists (select 1 from case_sources s where s.case_id = k.id)"):
                intel_service.extract_case(c)
        except Exception:  # noqa: BLE001
            logging.getLogger(__name__).exception("startup party extraction failed")
        poller = None
        from .services import mailbox
        if "imap" in mailbox.modes():                     # inbound replies: poll the mailbox in the background
            poller = asyncio.create_task(mailbox.poll_forever())
        yield
        if poller:
            poller.cancel()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="Card Fraud Dispute Management API", version="1.0.0", lifespan=lifespan)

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
                return FileResponse(candidate)
            if index_file.is_file():
                return FileResponse(index_file)
            raise HTTPException(status_code=404)

    return app


app = create_app()
