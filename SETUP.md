# Set up on your PC (Maseko)

Everything runs locally against the shared Supabase database. Nothing to deploy.

## 1. Backend (Python 3.10+, FastAPI, port 8000)

```
cd backend
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
copy .env.example .env
```

Edit `backend\.env`:

```
DATABASE_URL=postgresql://postgres.fosghrkebvjudcacraoy:<password>@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres
AUTH_SECRET=<any 32+ random characters>
DEMO_PERSONAS=true
AGENT_MODE=mock
```

The DB password is in the group (ask Milan / Abhinandan). Use the pooler host above, not the direct host (IPv6 only).
Purple Fabric keys can stay empty while `AGENT_MODE=mock`.

```
.venv\Scripts\python -m uvicorn app.main:app --reload --port 8000
```

Check: http://localhost:8000/api/health must say `"database": true`.

## 2. Frontend (Node 18+, Vite, port 5173)

```
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. Vite proxies `/api` to port 8000.

## 3. Sign in

Seeded users: sign in through the persona picker on the login page (while `DEMO_PERSONAS=true`). Their shared password is kept out of the repo; the platform administrator always needs it, so ask the team.

| Bank | Email | Role | Suites |
|---|---|---|---|
| demo-za (SA) | handler.fraud@demo-za.test | case handler | fraud |
| demo-za | senior@demo-za.test | senior case handler | fraud |
| demo-za | head@demo-za.test | client admin | fraud |
| demo-in | handler.fraud@demo-in.test | case handler | fraud |
| demo-in | senior@demo-in.test / head@demo-in.test | senior / admin | fraud, cdd |
| demo-uk | handler.fraud@demo-uk.test | case handler | fraud |
| demo-uk | senior@demo-uk.test / head@demo-uk.test | senior / admin | fraud, cdd |

Full seed: `db/003_demo_seed.sql`.

## 4. Mock agent data: `demo_agent_runs`

`AGENT_MODE=mock` means **no agent is called**. When you start a case or pass a gate, the backend copies the
pre-built rows for that case from `demo_agent_runs` into `demo_case_runs` and the UI reads those.

Cases with mock rows today (all in **demo-za**, sign in as `handler.fraud@demo-za.test` or `senior@demo-za.test`):

| Persona | Case | Mock rows |
|---|---|---|
| SA-001 Sipho | CASE-PQR-51204 | all 6 stages, 7 obligation documents |
| SA-002 Andile | CASE-PQR-51890 | all 6 stages, money trail with counterparty replies |
| SA-003 Nomvula | CASE-PQR-52377 | stage 1 only (recognised as genuine, closed at gate 1) |
| SA-004 Thabo | CASE-PQR-53042 | all 6 stages |
| SA-005 Themba | CASE-PQR-52891 | stage 1 built from his own records |
| ZA-BF-01 to 15 | historical closed cases | full chains, settled documents, recovery correspondence (Intelligence layer) |

The IN / UK cases are seeded but have no mock rows yet, so "Start" has nothing to copy there.

Everything the screens show comes from the shared database, not from files on your PC: case sources and supplementary
logs (`case_sources`), agent outputs (`demo_agent_runs` -> `demo_case_runs`), gate decisions (`decisions`), counterparties,
requests and replies (`counterparties`, `counterparty_requests`, `counterparty_updates`), obligations and documents
(`case_obligations`, `documents`, `document_*`), and the Intelligence layer (`case_parties`, `intel_*`). Migrations
`db/001` to `db/011` are already applied, so you do not run any SQL. The only file the backend reads from disk is
`db/mock/<persona>_counterparty_replies.json` for the money-trail desk simulator, and it is in this zip.

Case-run limits are set per bank by the platform administrator (Admin console > Banks & regions > Case runs per user): new members get the bank's number, a client admin can change one person on the Users page. Since 7 Dec 2026: PQR Bank (South Africa, testing) 50, ABC and XYZ 10, Knowledge Test Bank unlimited. If "Start case" is hidden, the banner says why.

A case handler opens only their own cases (assigned to them, or unassigned in the queue), and can still read, not change, a case they worked on (decided at a gate, escalated, or started) that someone else handles now. Senior case handlers and client admins see every case of the bank. Intelligence shows every linked case of the bank with who handles it.

Because the database is shared, what you do is what Milan sees: starting, resetting or replaying a case changes it for
everyone. Use `load_personas.py --reset` to put a case back.

Useful commands (from `backend\`, venv active):

```
python scripts\load_personas.py --all            # reload all SA mocks from db\mock\ into demo_agent_runs
python scripts\load_personas.py --reset SA-001   # put the case back to "not started"
python scripts\load_personas.py --replay SA-001 --to-stage 4   # fast-forward a case to a stage
```

Mock sources: `db/mock/<persona>_stages.json` (agent outputs per stage), `_decisions.json` (gate decisions),
`_counterparty_replies.json` (money-trail desk replies). Edit those and re-run `load_personas.py` to change what the UI shows.

Rules for stages, gates and the `agent_runs` columns the live agents must write: `docs/plan/PF_Fincrime_Pipeline-Contract.md`
(in the main docs folder, not in this zip).

## 5. Landing page and CDD workbench

**Landing page.** `frontend/landing/` is the landing site exactly as delivered (no file changed). The backend serves
it at `http://localhost:8000/` with its own pages (`/cdd.html`, `/fraud-management.html`, `/shield.html`). Its
"Sign in" buttons open the product's sign-in at `/login`. The product has a link back ("About PF FinCrime" on the
sign-in page). The Vite dev server (`:5173`) does not serve the landing page; use `:8000`.

On a public host the landing site's own script keeps "Sign in" pointing at `https://fincrime-pf.vercel.app/`
(`PRODUCT_URL` in `frontend/landing/assets/app.js`). Change that one value when the product has its own address.

**CDD workbench.** `frontend/cdd/` is the CDD codebase as delivered (`fincrime_2-main`). It is a separate app with its
own server and runs on `http://localhost:3002/`. "Open CDD workbench" in the product (`/cdd-app/`) opens it.
The only additions are `src/platform-theme.css` and its one import line in `src/main.jsx`: they give the workbench
the platform's colours and font. Remove the import to get its original colours back.

`run.bat` starts it for you. By hand:

```
cd backend
.venv\Scripts\python scripts\run_cdd.py
```

The script installs and builds the workbench on first run, then starts `server.js` with the Purple Fabric settings
from `backend/.env` (no second copy of the credentials). It needs Node.js 22 or newer. Voice calls need
`ELEVENLABS_API_KEY` (environment or `frontend/cdd/.env`). If the workbench runs elsewhere, set `CDD_APP_URL`
in `backend/.env`. The workbench has no sign-in of its own.

## 6. Where to write live agent code

- `backend/app/services/pipeline.py` and `stages.py`: `AGENT_MODE=live` branch (calls the Purple Fabric agents, see `HANDOVER-AGENTS.md`).
- Live agents write to `agent_runs` with the same columns as `demo_agent_runs`; `stages.runs_table()` picks the table.
- Do not read roles in suite code; call `can()` (see README "How a request is authorised").

More detail in `README.md`.

## Email (money trail requests and replies)

Requests go out over SMTP; replies come back by IMAP polling or a provider webhook. All settings are in `backend/.env` (see `.env.example`), then restart the backend. Admin console > Email shows the state, sends a test email and lists every received email.

Quickest working setup with one Gmail or Outlook mailbox (no domain needed):

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=<the mailbox>
SMTP_PASSWORD=<an app password, not the login password>
SMTP_FROM=<the mailbox>
SMTP_SANDBOX_TO=<your own address>     # every request lands with you, not a real bank
INBOX_MODE=imap
INBOX_IMAP_HOST=imap.gmail.com
INBOX_IMAP_USER=<the mailbox>
INBOX_IMAP_PASSWORD=<the same app password>
```

Production with a provider (Resend, Postmark, SES): SMTP credentials from the provider, `MAIL_REPLY_TO` set to the provider's inbound address, `INBOX_MODE=webhook`, `INBOUND_WEBHOOK_SECRET=<random>`, and the provider's inbound webhook pointed at `https://<host>/api/inbound/email` with header `X-Inbound-Token: <secret>` (or `?token=<secret>`).

How a reply finds its case: the reply's In-Reply-To header (every mail client sets it), else the `[CASE-…/H-…]` tag in the subject, else the case reference with a single open request. Anything else waits on the Email page to be attached by hand. A reply from a sender outside the desk's trusted domains is quarantined until a person checks it.

## 7. Admin console: Bank policies and Agent settings

Both screens are for a bank's client administrator and for platform administrators.

**Bank policies** (`/admin/policies`) lists, adds, changes and deletes rows of the policy tables the agents read.
The tables are named in `POLICY_TABLES` (default `policy_rules,policy_templates`). Their columns are read from the
database itself, so the form always matches the table and no migration is needed. A bank's administrator sees and
edits only the rows of their own region when the table has a region column (`region_code`, `region`, `jurisdiction`,
`country_code`, `country` or `market`); a platform administrator sees every region. Deleting is permanent.
Code: `backend/app/services/policy_admin.py`, routes in `backend/app/routers/admin.py`.

**Agent settings** (`/admin/agent-settings`) shows whether the live or the mock agents run, and has
"Reset agent outputs": every demo case of the bank goes back to not started. It removes agent outputs (live and
mock), gate decisions, money-trail requests and replies, generated documents, obligations and customer messages
for those cases. It keeps the cases, the bank's own records, and the cases that are not demo cases: the South
Africa history cases (back-fill) and the seeded sample rows. Code: `backend/app/services/demo_reset.py`.

## 8. Going to production: checklist

The code is ready; these are settings and steps, none of them done yet. All are in `backend/.env`
(or the host's environment variables) unless stated.

| Step | Setting | Why |
|---|---|---|
| Serve over HTTPS and say so | `SECURE_COOKIES=true`, `APP_URL=https://your-address` | Session cookies are then sent over HTTPS only, and browsers are told to always use HTTPS |
| Keep sessions across restarts | `AUTH_SECRET=` 32+ random characters, kept secret | Without it a new secret is made at every start and everyone is signed out |
| Remove the demo sign-ins | `DEMO_PERSONAS=false`, then disable or delete the seeded demo users (Admin console > Users) | The login page stops showing persona cards and the shared demo password stops being useful. Left on for now on purpose |
| Hide the API description pages | `API_DOCS=false` | `/docs`, `/redoc` and `/openapi.json` list every route |
| Close cross-origin access | `CORS_ORIGINS=` empty when the UI and API share one address (the Docker image does) | Only needed when the UI is hosted somewhere else |
| New credentials | New Purple Fabric password and API key, database password, SMTP/IMAP password, Supabase service key | The values in the handover `.env` have been shared in files and chats |
| Secrets out of the code folder | Give the values to the host as environment variables; do not ship `backend/.env` | `.gitignore` and `.dockerignore` already keep it out of git and out of the image |
| Database scripts | Run `db/*.sql` in order on the production database, through `014` | The app does not create tables itself |
| Agents | `AGENT_MODE=live`; check the nine asset ids in `backend/app/services/purple_fabric.py` and `ASSISTANT_ASSET_ID`, `PURPLEFABRIC_WORKSPACE_ID` | Mock mode replays stored demo answers |
| CDD workbench address | `CDD_APP_URL=` its public address | The default points at localhost |

Build and run with the `Dockerfile` at the top of the project: it builds the UI, serves it together with
the API from one process, runs as an ordinary user, and reports its health on `/api/health`.

What the server already does by itself: security headers on every answer, no browser caching of case data,
long-lived caching of the built UI files, sign-in lockout after repeated failures, session timeouts.
