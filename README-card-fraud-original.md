# Card Fraud Dispute Management

Agentic card-fraud case workflow on Purple Fabric: ten agents work a case
across six screens, and a person confirms every decision at a gate.

| Layer | Stack | Folder |
|---|---|---|
| Backend (all server components) | Python · FastAPI | `backend/` |
| UI (all UI components) | React 18 · Vite | `frontend/` |

This replaces the earlier ASP.NET Core 8 Razor Pages app. Behaviour and API
contract are unchanged; see "What moved where" below.

## Run locally

Requires Python 3.10+ and Node 18+.

```bash
# 1. Backend  ->  http://localhost:8000
cd backend
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env                                   # then fill in the Purple Fabric credentials
uvicorn app.main:app --reload --port 8000

# 2. UI  ->  http://localhost:5173   (proxies /api to :8000)
cd frontend
npm install
npm run dev
```

Tests and checks:

```bash
cd backend  && pip install -r requirements-dev.txt && pytest
cd frontend && npm run lint && npm run build
```

## Configuration

Set as environment variables (or in `backend/.env` for local development).

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `PURPLEFABRIC_API_KEY` | yes | | Purple Fabric API key |
| `PURPLEFABRIC_USERNAME` | yes | | Purple Fabric username |
| `PURPLEFABRIC_PASSWORD` | yes | | Purple Fabric password |
| `PURPLEFABRIC_BASE_URL` | no | `https://api.intellectseecstag.com/` | Purple Fabric API root |
| `PURPLEFABRIC_TENANT` | no | `idxpdemo` | Tenant segment of the access-token URL |
| `EVIDENCE_DIR` | no | `backend/evidence` | Folder of case evidence files |
| `FRONTEND_DIST` | no | `frontend/dist` | Built UI served by the backend |
| `CORS_ORIGINS` | no | | Comma-separated origins, only if the UI is hosted on a different origin |
| `VITE_API_BASE_URL` | no | same origin | Build-time: API origin, only if the UI is hosted separately |

The old ASP.NET names (`PurpleFabric__ApiKey`, `PurpleFabric__Username`,
`PurpleFabric__Password`) are still accepted, so an existing environment keeps
working. Credentials are never stored in the repository.

## Deploy

**Single container (simplest).** The root `Dockerfile` builds the UI and
serves it from the FastAPI process, so UI and API share one origin:

```bash
docker build -t card-fraud-dispute .
docker run -p 8000:8000 \
  -e PURPLEFABRIC_API_KEY=... -e PURPLEFABRIC_USERNAME=... -e PURPLEFABRIC_PASSWORD=... \
  card-fraud-dispute
```

The container listens on `PORT` (default 8000). An agent run holds its HTTP
request open while the backend polls Purple Fabric (up to 270 seconds), so set
any gateway / load-balancer timeout in front of it to at least 300 seconds.

**Without Docker.** `cd frontend && npm ci && npm run build`, then run
`uvicorn app.main:app --host 0.0.0.0 --port 8000` from `backend/`. The backend
serves `frontend/dist` automatically when it exists.

**UI and API hosted separately.** Build the UI with
`VITE_API_BASE_URL=https://<api-host>`, host `frontend/dist` on any static
host, and set `CORS_ORIGINS=https://<ui-host>` on the backend.

## API

| Method | Path | Notes |
|---|---|---|
| `POST` | `/api/fraud/run-agent` | Body `{ caseId, agentKey, upstreamOutputs }`. Returns `{ success, outputText?, message?, filesUsed }`. Same contract as before. |
| `GET` | `/api/health` | Liveness check (new). |
| `GET` | `/docs` | OpenAPI / Swagger UI (provided by FastAPI). |

## Project layout

```
backend/
  app/main.py                    app factory, CORS, serves the built UI
  app/config.py                  settings from environment / .env
  app/routers/fraud.py           POST /api/fraud/run-agent
  app/services/evidence.py       which evidence files each agent gets for a case
  app/services/purple_fabric.py  token -> invoke asset -> poll -> extract output
  evidence/                      case evidence files (see evidence/README.md)
  tests/                         pytest suite
frontend/
  src/App.jsx                    shell: session, navigation, overlays
  src/store/caseStore.js         case workflow state + agent pipeline
  src/store/toastStore.js        toast notifications
  src/api/fraudApi.js            backend client
  src/data/                      screens, agents, personas, reference case
  src/lib/                       selectors, draft builders, exports, agent report formatters
  src/components/                pages, case workspace, thread drawer, modals
  src/styles/site.css            stylesheet (carried over unchanged)
```

## What moved where

| ASP.NET Core (before) | Now |
|---|---|
| `Program.cs` | `backend/app/main.py` |
| `appsettings.json` → `PurpleFabric:*` | environment variables / `backend/.env` |
| `Controllers/FraudApiController.cs` | `backend/app/routers/fraud.py`, `backend/app/services/evidence.py` |
| `Services/FraudApiIntegrationService.cs` | `backend/app/services/purple_fabric.py` |
| `wwwroot/evidence/` | `backend/evidence/` (no longer downloadable over HTTP) |
| `Pages/Index.cshtml`, `Pages/Shared/_Layout.cshtml` | `frontend/index.html`, `frontend/src/App.jsx`, `frontend/src/components/` |
| `wwwroot/js/site.js` | `frontend/src/` (components, store, lib, data) |
| `wwwroot/css/site.css` | `frontend/src/styles/site.css` |
| `Dockerfile.vercel` | `Dockerfile` |

Not carried over, because nothing used them: the Privacy and Error pages, the
bundled jQuery/Bootstrap libraries, `Models/*.cs`, the role list in
`Index.cshtml.cs`, and the policy-clause pop-up that no button opened.

## Deliberate differences from the old app

- **Credentials** are read from the environment only. `appsettings.json` held
  real values; they were not copied here.
- **Evidence files** were publicly downloadable under `/evidence/...` (they sat
  in `wwwroot`). They are now read by the backend only.
- **Logging**: full Purple Fabric poll payloads (which contain case data) are
  logged at DEBUG rather than INFO.
- **Rerun on the reference case** (`FNB-51204-REF`) restores its built-in data.
  Before, it cleared the data and left the case blocked.
- **Rerun while an agent is in flight**: the late response from the discarded
  run is now ignored instead of writing into the fresh case.
