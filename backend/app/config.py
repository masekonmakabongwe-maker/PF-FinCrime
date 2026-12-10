"""Application settings, read from environment variables (or a local .env file).

The legacy ASP.NET names (``PurpleFabric__ApiKey`` etc.) are still accepted so
an existing deployment's environment variables keep working unchanged.

Platform additions (PF FinCrime): the Postgres connection string, the secret that
signs sessions, the Google OAuth client, and the session and sign-in policy.
Sign-in is owned by this backend (PF Uni pattern); no Supabase keys are needed.
"""
import logging
import secrets
from functools import lru_cache
from pathlib import Path

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent
log = logging.getLogger(__name__)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    purplefabric_api_key: str = Field(
        default="", validation_alias=AliasChoices("PURPLEFABRIC_API_KEY", "PurpleFabric__ApiKey")
    )
    purplefabric_username: str = Field(
        default="", validation_alias=AliasChoices("PURPLEFABRIC_USERNAME", "PurpleFabric__Username")
    )
    purplefabric_password: str = Field(
        default="", validation_alias=AliasChoices("PURPLEFABRIC_PASSWORD", "PurpleFabric__Password")
    )
    purplefabric_base_url: str = "https://api.intellectseecstag.com/"
    purplefabric_tenant: str = "idxpdemo"

    # Agent runs are polled every `poll_interval_seconds`, up to `poll_max_attempts`
    # times (90 x 3s = 270s, the same window the original service used).
    poll_interval_seconds: float = 3.0
    poll_max_attempts: int = 90
    http_timeout_seconds: float = 100.0

    evidence_dir: Path = BACKEND_DIR / "evidence"
    # Built React app. When this folder exists the API also serves the UI, so a
    # single container/process is enough to run the whole product.
    frontend_dist: Path = BACKEND_DIR.parent / "frontend" / "dist"
    # The landing site (static, served exactly as delivered): the pages a visitor sees before
    # signing in. `/` is its home page; the product starts at /login.
    landing_dir: Path = BACKEND_DIR.parent / "frontend" / "landing"
    # The policy tables the agents read, shown on Admin console > Bank policies (comma-separated).
    policy_tables: str = "policy_rules,policy_templates"
    # policy documents (Bank policies, platform admin): the original files are kept in Supabase Storage
    supabase_url: str = ""
    supabase_service_key: str = ""
    storage_bucket: str = "PF_Fincrime_Bucket"
    # Where the CDD workbench runs. It is its own app (frontend/cdd, started by
    # backend/scripts/run_cdd.py); /cdd-app/ in the product sends the browser there.
    db_pool_max: int = 20          # connections this process keeps to the session pooler (see services/db.py)
    cdd_app_url: str = "http://localhost:3002/"   # only used when frontend/cdd has no build (dist/)
    cdd_app_port: int = 3002
    cdd_api_port: int = 3003       # on this PC: the CDD workbench's server routes (scripts/cdd-local-api.mjs)
    # Optional: the asset id of a Purple Fabric *conversational* agent for the assistant (Vigil).
    # Empty = the assistant answers with its built-in engine, straight from the database.
    assistant_asset_id: str = ""
    # Conversational agents are called with the workspace id in the x-platform-workspaceid header.
    purplefabric_workspace_id: str = ""
    # The interactive API pages (/docs, /redoc, /openapi.json). Set API_DOCS=false in production.
    api_docs: bool = True
    # Comma-separated origins allowed to call the API cross-origin (only needed
    # when the UI is hosted separately from the API).
    cors_origins: str = ""

    # ---- PF FinCrime platform -------------------------------------------------
    # Postgres connection string. Today the Supabase session pooler; later any
    # Postgres. The backend is the only client of the database and filters by
    # client_id itself (deps/auth.py gives every route the caller's client_id).
    database_url: str = ""
    # Signs session state and the Google sign-in state. 32+ random characters.
    # Without one, a random secret is generated at start-up (sessions die on restart).
    auth_secret: str = ""
    # Public URL of the product, used to build the Google redirect URI.
    app_url: str = "http://localhost:5173"
    # Google sign-in (Google Cloud console, OAuth client, redirect URI
    # {APP_URL}/api/auth/google/callback). Both empty = button hidden.
    google_client_id: str = ""
    google_client_secret: str = ""
    # Session policy (minutes / hours / days), as in PF Uni.
    session_idle_minutes: int = 30
    session_absolute_hours: int = 10
    session_remember_days: int = 7
    # Security fix F17: with "remember me" a session still ends after this many hours without use
    # (it used to stay alive for the full 7 days unused).
    session_remember_idle_hours: int = 24
    # Sign-in protection: consecutive failures before a lock, and how long it lasts.
    login_max_failures: int = 5
    login_lock_minutes: int = 15
    # Security fix F8: failed sign-ins (and wrong invitation links) from one network address before
    # that address must wait, and the window they are counted in. Stops one script trying many emails.
    login_ip_max_failures: int = 20
    login_ip_window_minutes: int = 15
    password_min_length: int = 10
    temp_password_days: int = 7
    invite_days: int = 7                 # how long an invitation link works
    # Demo convenience: the login page shows persona cards that fill a seeded email
    # and the shared demo password. The password is still checked. Off in production.
    demo_personas: bool = False
    secure_cookies: bool = False
    # How a case run gets its agent outputs: "mock" copies rows from demo_agent_runs
    # (feature build without the live agents), "live" calls Purple Fabric.
    agent_mode: str = "mock"

    # ---- Money trail: outbound requests and inbound replies ------------------
    # Outbound: with SMTP_HOST set, counterparty requests are emailed; without it
    # they are recorded as sandbox deliveries (nothing leaves the machine).
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = ""
    # When set, every email goes to this mailbox instead of the counterparty (demo safety net).
    smtp_sandbox_to: str = ""
    smtp_security: str = "auto"          # auto | ssl | starttls | none
    mail_allow_to: str = ""              # comma list of real test mailboxes that are sent to directly even with the sandbox on
    customer_test_to: str = ""           # every customer-thread email goes to this address (testing); also allowed past the sandbox
    mail_reply_to: str = ""              # where replies go (the mailbox inbound reads); default SMTP_FROM
    # Inbound: off | imap | webhook. imap: a background task polls the mailbox every
    # INBOX_POLL_SECONDS. webhook: the provider posts each received email to
    # POST /api/inbound/email with the header X-Inbound-Token = INBOUND_WEBHOOK_SECRET.
    # Both may run (imap,webhook); every message is stored once by Message-ID.
    inbox_mode: str = "off"
    inbox_imap_host: str = ""
    inbox_imap_port: int = 993
    inbox_imap_user: str = ""
    inbox_imap_password: str = ""
    inbox_imap_folder: str = "INBOX"
    inbox_poll_seconds: int = 60
    inbound_webhook_secret: str = ""

    # ---- Hosting ----------------------------------------------------------------
    # Most connections one app instance keeps to Postgres. 20 suits one long-running
    # process; on Vercel (many small instances) use 2-3 with the transaction pooler (port 6543).
    # Vercel cron sends `Authorization: Bearer <CRON_SECRET>` to /api/internal/tick.
    cron_secret: str = ""
    # Set by Vercel itself on every deployment ("1"). Startup sweeps then run from the cron tick
    # instead of at boot, and no background loops are started.
    vercel: str = ""

    @property
    def on_vercel(self) -> bool:
        return bool(self.vercel.strip())

    def effective_auth_secret(self) -> str:
        return self.auth_secret

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    if len(s.auth_secret) < 32:
        log.warning("AUTH_SECRET missing or shorter than 32 characters: using a random one, sessions will not survive a restart")
        s.auth_secret = secrets.token_urlsafe(48)
    if s.app_url.startswith("https://"):
        s.secure_cookies = True
    return s
