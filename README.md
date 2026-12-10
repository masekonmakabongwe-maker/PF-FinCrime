# pf-fincrime (the product)

The product codebase, started on 20 Nov 2026. Our side (sign-in, shell, command centre, roles, bank context, admin console, the case API contract) is built on the UI mock's design (`../../product-site/`, live at https://fincrime-pf.vercel.app/) and runs against the live Supabase database. The two suites are copied from the existing apps and are not changed; their owners build on the contract described here. The screens to build towards are the UI mock in `../../product-site/` (live at https://fincrime-pf.vercel.app/).

## Run it

```
# backend (FastAPI, port 8000)
cd backend
python -m venv .venv && .venv\Scripts\pip install -r requirements.txt
copy .env.example .env      # fill DATABASE_URL (pooler) and AUTH_SECRET; DEMO_PERSONAS=true for the demo
.venv\Scripts\python -m uvicorn app.main:app --reload --port 8000

# frontend (Vite, port 5173, proxies /api to 8000)
cd frontend
npm install
npm run dev
```
Open http://localhost:5173 → pick a demo persona on the login page (shown while DEMO_PERSONAS is on); the platform administrator signs in with its own password, which is kept out of the repo. `GET /api/health` reports `database: true` when the pooler connection works.

### Sign-in (owned by this backend, PF Uni pattern)

No vendor identity service. Credentials, sessions and sign-in attempts are ordinary tables (`accounts`, `sessions`, `login_attempts`, `password_resets`, migration `db/004_auth.sql`) next to `profiles`, so the whole thing moves with a `pg_dump` to any Postgres (AWS later).

- Email + password: PBKDF2-SHA256 hashes, checked by `POST /api/auth/login`; the browser gets an HttpOnly cookie (30 min idle, 10 h absolute, 7 days with "keep me signed in"). 5 failures lock the email for 15 minutes.
- Google: `GET /api/auth/google/start` → Google → `/api/auth/google/callback`; the verified email must already be a profile (created by an administrator). Needs `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (Google Cloud console, OAuth client, redirect URI `{APP_URL}/api/auth/google/callback`). The button appears only when both are set.
- Administrators create people on the Users page (**Invite user**: temporary password, valid 7 days, must be changed at first sign-in) and can **Reset password**. Disabling a person's last membership ends their sessions.
- `AUTH_SECRET` (32+ chars) signs the Google state; without it a random one is used per start.
- Demo: `DEMO_PERSONAS=true` shows a persona picker on the login page that signs in the seeded demo-bank people through `POST /api/auth/demo` (no password in the browser; never the platform administrator). Turn it off before a client sees the product.

Supabase Auth is no longer used; its `auth.users` rows and trigger stay unused until Abhinandan removes them.

## What is where

| Path | Status |
|---|---|
| `backend/app/deps/auth.py` | **Ours.** Cookie session lookup, `current_user`, `current_actor`, `current_membership(suite, min_role)`, and `can(actor, action, …)`: the permission table from build guide §4.1 in one function. Suite code calls `can()` instead of reading roles. |
| `backend/app/services/db.py` | **Ours.** Postgres pool (session pooler). Connects as the DB owner, so every query filters by `client_id` from the actor. |
| `backend/app/routers/auth.py` | **Ours.** Login, logout, me, config, password change, Google start and callback. `services/security.py`: hashing, tokens, signed state. |
| `backend/app/routers/admin.py` | **Ours.** Users of my bank, grant, disable, case-run limit, bank policy. |
| `backend/app/routers/platform.py` | **Ours.** Banks, create bank + first admin, all users. |
| `backend/app/routers/cases.py` | **Ours.** List (with `include=state`: latest run per agent and the decisions of every case), get, start, gate, take, rerun, stop, reset, timeline, sources. Every action applies the bank, suite, role and gate-authority checks first. Rules in `docs/plan/PF_Fincrime_Pipeline-Contract.md`. |
| `backend/app/routers/obligations.py`, `services/obligations.py`, `services/calendar.py`, `services/recovery.py` | **Ours.** F3 Obligations documents (instrument clocks on a business-day calendar, drafts with versions, comments, review by signer role, tipping-off check, audit events, bank-wide centre) and the money-trail recovery layer (likelihood curves, next actions, dispatch pack, exposure). |
| `backend/app/routers/money_trail.py`, `services/money_trail.py`, `services/inbox.py`, `services/outbox.py` | **Ours.** F2 Money trail: hops from Funds Trace, requests out (SMTP or sandbox), replies in through one `inbox.ingest()` path (mailbox worker, manual upload, demo desk simulator), sender verification against the bank's `counterparties` directory, safety scan, rule-based parse, human confirm. |
| `backend/app/routers/fraud.py`, `services/purple_fabric.py`, `services/evidence.py`, `evidence/` | **Suite (card fraud), unchanged.** |
| `frontend/src/styles/pf.css` | **Ours.** The product design system, generated from the UI mock (`product-site/assets/css/platform/pf.css`) and scoped under `.pf`. Regenerate with the scratch script if the mock changes. |
| `frontend/src/shell/` | **Ours.** The shell as in the mock: global bar, sidebar, module switcher (Command centre · Card Fraud Management · Customer Due Diligence · Admin console), tenant, account menu, theme. `modules.js` decides modules, sidebar and landing from the session. |
| `frontend/src/auth/` | **Ours.** `api()` fetch wrapper (cookie session, `X-Client-Id`), `SessionProvider` (session, active bank, idle timeout), route guards incl. forced password change. |
| `frontend/src/pages/` | **Ours.** Login (mock layout: brand panel + form + demo personas in dev mode), Pending, Command centre, Agent registry, Governance & audit, CDD dashboard, and the admin console (Overview, Users & access with the edit-access drawer, Roles & permissions, Modules & bank settings, Single sign-on, Banks & regions). All on real data. |
| `frontend/src/App.jsx` | **Ours.** Router: `/login`, `/pending`, `/home`, `/agents`, `/gov`, `/fraud/:page`, `/cdd/home`, `/admin/*`. |
| `frontend/src/suites/fraud/FraudSuite.jsx` | The Card Fraud suite inside the shell: the suite's own Dashboard, Cases, Case workspace, Live and Settings components; the old top bar, sidebar, footer and mock login are replaced by the shell. Sidebar items with a lock (Recovery desk, Obligations, Intelligence, Performance, Policy) are in the design but have no code yet. |
| `frontend/src/store/caseStore.js` | **Ours (rewritten).** The store no longer runs agents in the browser: it mirrors `cases`, `agent_runs` and `decisions` from `GET /api/cases?suite=fraud&include=state` (3 s while agents run, 30 s otherwise) and calls start / gate / rerun / stop / reset / take. Same exported names, so the suite's components are unchanged except `AgentsTab` (gate buttons follow `allowed.gates`). |
| `frontend/src/components/`, `data/`, `lib/` | **Suite (card fraud).** Unchanged apart from `AgentsTab.jsx` (allowed gates, take over), `CaseWorkspace.jsx` (new tabs, region), `CasesPage.jsx` (region tag). |
| `frontend/cdd/` | **Suite (CDD), unchanged.** Its own Vite app and `api/` functions, served under `/cdd-app/` (dev proxy to port 5174). The CDD dashboard inside the shell lists the bank's CDD cases and opens the workbench. |
| `db/001_launch.sql` | Launch schema (applied). `db/003_demo_seed.sql`: the seed (applied: 3 banks, 13 users, 12 memberships, 15 cases). `db/005_features.sql`: `case_sources` and `demo_agent_runs` (applied). `db/006_money_trail.sql`: `counterparties` directory per bank, `counterparty_requests`, `counterparty_updates` (applied, idempotent). `db/007_guards.sql`: refuses TRUNCATE on the case tables (apply by hand). `db/008_demo_case_runs.sql`: `demo_case_runs`, the mock runner's own attempts table, so `agent_runs` stays the live agents' (applied). `db/mock/<persona>_stages.json`, `_decisions.json`, `_counterparty_replies.json`: mock agent outputs for all six stages, demo gate decisions and canned desk replies (SA-001 to SA-004). |
| `backend/scripts/` | **Ours.** `make_mock_stages.py <persona>|--all [--check]` builds every stage's mock outputs from the persona bundle, validates them, and writes the review page `docs/plan/mock/<persona>_Mock-Chain.html`; `load_personas.py <persona>|--all` loads a bundle into `case_sources` and its mocks into `demo_agent_runs`; `--replay <persona> --to-stage N` fast-forwards a case; `--reset <persona>` puts it back to not started. |
| `backend/app/services/timeline.py`, `pipeline.py`, `stages.py` | **Ours.** F1 timeline builder (sources + runs + decisions + counterparty replies, key events from Case Intake and Fraud Assessment, gaps). Stage runner: the six stages and gate rules; `AGENT_MODE=mock` copies `demo_agent_runs` into `demo_case_runs` on start and at every gate (recovery windows rebased to the start time) and heals a case whose rows went missing; `live` is the suite owner's Purple Fabric orchestration writing `agent_runs`. `stages.runs_table()` picks the table for every reader. |
| `frontend/src/components/workspace/ObligationsTab.jsx`, `DocumentDrawer.jsx`, `pages/fraud/ObligationsCentre.jsx` | **Ours.** F3 screens: Obligations tab, document drawer (draft, review, comments, history), Obligations centre at /fraud/obligations. |
| `frontend/src/components/workspace/TimelineTab.jsx`, `MoneyTrailTab.jsx` | **Ours.** Forensic timeline tab (summary strip, key-moments ribbon with gaps, lane filters, vertical rail, record drawer, CSV export) and Money trail tab (totals, SVG graph of hops, hop table, send request, upload a reply, demo desk reply, confirm or reject parsed replies). |

## How a request is authorised

1. The browser sends the session cookie (set by `POST /api/auth/login` or the Google callback) and, when the user belongs to more than one bank, `X-Client-Id`.
2. `current_user` looks the cookie up in `sessions` (idle and absolute limits), loads `profiles` and the active `memberships` with the bank's `settings.policy`.
3. `current_actor` picks the bank: the only membership, the `X-Client-Id` one, or for a platform admin any bank read-only.
4. `current_membership('fraud')` rejects a user whose membership lacks the suite; `min_role='senior_case_handler'` rejects a lower role.
5. `can(actor, 'gate', gate=4, amount=…)` applies the bank's `handler_limit` / `senior_limit`; gate 6 needs senior or above; `start_case` needs case runs left.

`GET /api/auth/me` returns the same flags under `active.permissions` so the UI hides what the server would refuse.

## API

| Method | Path | Who | State |
|---|---|---|---|
| POST | `/api/auth/login` `{email, password, remember}` | anyone | done (cookie session) |
| POST | `/api/auth/logout` | signed in | done |
| GET | `/api/auth/me` | signed in | done |
| GET | `/api/auth/config` | anyone | done (google on/off, demo personas) |
| POST | `/api/auth/password` `{current, new}` | signed in | done |
| GET | `/api/auth/google/start`, `/api/auth/google/callback` | anyone | done (needs Google client) |
| GET | `/api/cases?suite=fraud\|cdd&status=&queue=mine\|escalated\|all&include=state` | suite on membership | done (`include=state` adds runs, decisions and `allowed` per case) |
| GET | `/api/cases/{id}` | suite on membership | done (case, latest run per screen/agent, decisions, `allowed`) |
| GET | `/api/cases/{id}/timeline` | suite on membership | done (F1: events, lanes, key events, gaps; `{id}` may be the reference) |
| GET | `/api/cases/{id}/sources/{table}/{record}` | suite on membership | done (one raw record) |
| POST | `/api/cases/{id}/start` | handler+ with runs left | done in mock mode (spends a run, queues stage 1 from `demo_agent_runs`); live mode 501 (suite owner) |
| POST | `/api/cases/{id}/gate` `{screen_key, action, rationale, decided_refund}` | per §4.1 | done: decision row, next stage queued (mock) or case closed; 403 above authority, 409 not awaiting that gate, 422 no reason |
| POST | `/api/cases/{id}/take` | senior+ | done (escalated → awaiting_gate, assigned to me) |
| POST | `/api/cases/{id}/rerun/{agent_key}` | handler+ | done (one more attempt from the demo row) |
| POST | `/api/cases/{id}/stop`, `/reset` | handler+ | done (cancel the running stage; back to not started, the case run is not refunded) |
| GET | `/api/cases/{id}/money-trail` | suite on membership | done (F2: nodes, hops with status, windows, requests, replies; totals; alerts) |
| POST | `/api/cases/{id}/money-trail/hops/{hop}/request` `{channel, subject, body}` | handler+, stage ≥ 3 | done (SMTP when configured, sandbox otherwise) |
| POST | `/api/cases/{id}/money-trail/hops/{hop}/upload` `{sender, received_at, subject, text, attachment_text}` | handler+ | done (manual reply → verify, scan, parse → proposed or quarantined) |
| POST | `/api/cases/{id}/money-trail/hops/{hop}/simulate` | handler+ | done (demo desk: next canned reply for the hop, 404 when none left) |
| POST | `/api/cases/{id}/money-trail/updates/{uid}/confirm` / `reject` `{note}` | handler+ | done (a quarantined reply needs a note to confirm) |
| GET | `/api/admin/users` | client admin (platform admin read) | done |
| POST | `/api/admin/users/{user_id}/grant` `{role, suites, case_run_limit}` | client admin | done |
| POST | `/api/admin/users/invite` `{email, display_name, password, role, suites, case_run_limit}` | client admin | done |
| POST | `/api/admin/users/{user_id}/reset-password` `{password}` | client admin | done |
| POST | `/api/admin/users/{user_id}/disable` | client admin | done |
| POST | `/api/admin/users/{user_id}/limit` `{case_run_limit, reset}` | client admin, platform admin | done |
| GET / PUT | `/api/admin/client` | client admin | done |
| GET / POST | `/api/platform/clients` | platform admin | done |
| GET | `/api/platform/users` | platform admin | done |
| POST | `/api/fraud/run-agent` | suite internal | unchanged |

## For the suite owners

- Card fraud: replace the in-memory `caseStore.js` reads with `GET /api/cases` and `GET /api/cases/{id}`; implement the bodies of `start`, `gate`, `take` in `routers/cases.py` (or a new `services/pipeline.py`) and call `consume_case_run()` in `start`. The role and limit checks are already in front of you; keep calling `can()`.
- CDD: keep the app as it is under `frontend/cdd/`. To gate it, either serve it from the same FastAPI process behind `current_membership('cdd')` or keep it separate and have it call `GET /api/auth/me` with the same Supabase session (same Supabase project, same cookie storage key `pf-fincrime-auth`).
- Do not read roles in the suites. Ask `can()` on the server and `active.permissions` in the browser.

## Division of work

- **Milan:** everything marked "Ours" above, plus deployment of the product (one container: FastAPI serving the built frontend and `/cdd`).
- **Suite owners:** the fraud and CDD code and the 501 bodies in `routers/cases.py`.
- **Database:** Supabase project `fosghrkebvjudcacraoy`, Tokyo, session pooler `aws-1-ap-northeast-1.pooler.supabase.com:5432` (the direct host is IPv6-only).
