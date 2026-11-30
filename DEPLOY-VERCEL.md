# Deploying PF FinCrime on Vercel

The project is set up so that **one Vercel project runs the whole product**: the landing site, the
sign-in and product UI, and the API. The CDD workbench is a separate Node app and gets its own
Vercel project (step 5).

Checked before handover: `vercel build` (the Vercel CLI's own build) completes on this project and
produces one Python function that holds the API, the built UI and the landing site. It has not been deployed to a Vercel
account from here, so the first real deployment is the test of the live settings.

## What was added for Vercel

| File | What it does |
|---|---|
| `pyproject.toml` | Tells Vercel where the FastAPI app is (`backend.app.main:app`), which Python packages to install, and to run the UI build |
| `vercel_build.py` | Build step: `npm ci` + `npm run build` in `frontend/`, so the function has the built UI to serve |
| `vercel.json` | Function settings: the 300 s limit and what to leave out of the function |
| `backend/tests/test_deploy_vercel.py` | Keeps these files in step with the app |

Nothing in `backend/.env`, the `Dockerfile` or `run.bat` changed. Local runs and Docker work as before.

## Steps

### 1. Put the code where Vercel can read it

Push the project folder (the one that holds `pyproject.toml`) to a Git repository, or deploy from
that folder with the Vercel CLI (`npx vercel`). `.gitignore` already keeps `backend/.env`,
`node_modules`, `.venv` and build output out of both.

### 2. Create the Vercel project

- **Root Directory:** the folder that holds `pyproject.toml` (leave empty if that is the repository root).
- **Framework Preset:** FastAPI (Vercel detects it).
- **Build, Output and Install settings:** leave all of them empty. An override in the dashboard would replace the build step in `pyproject.toml`.
- **Fluid compute:** on (the default for new projects; `vercel.json` also asks for it).

### 3. Environment variables

Vercel does not read `backend/.env`. That file is not uploaded, on purpose: it holds secrets.
Enter the same names and values under **Project > Settings > Environment Variables** (the page accepts
the pasted contents of a `.env` file).

Use the values from your `.env`, with these differences for Vercel:

| Name | On Vercel |
|---|---|
| `APP_URL` | The site's public address, for example `https://your-project.vercel.app`. With `https://` the session cookies become HTTPS-only by themselves |
| `AUTH_SECRET` | **Required.** 32 or more random characters. Without it each function instance makes its own, and Google sign-in and Vigil's conversations break at random |
| `CORS_ORIGINS` | Leave empty: the UI and the API share one address |
| `DATABASE_URL` | The Supabase **session pooler** address, as in `.env` |
| `CDD_APP_URL` | The address of the CDD project from step 5 |
| `API_DOCS` | `false` to hide `/docs` |
| `DEMO_PERSONAS` | Leave as it is until you remove the demo sign-ins |

All the others (`PURPLEFABRIC_*`, `AGENT_MODE`, `ASSISTANT_ASSET_ID`, `SMTP_*`, `INBOX_*`, `MAIL_*`,
`CUSTOMER_TEST_TO`, `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `STORAGE_BUCKET`) go in unchanged.
Do not set `EVIDENCE_DIR` or `FRONTEND_DIST`.

Optional, Vercel only:

| Name | Use |
|---|---|
| `DB_POOL_MAX` | Database connections per function instance. Defaults to 4 on Vercel (20 elsewhere) |
| `STARTUP_REPAIRS` | `true` runs the start-up repairs on Vercel too (off there by default, see below) |
| `CRON_SECRET` | Switches on `/api/cron/mail-poll` (see Inbound email) |

### 4. Deploy and check

Deploy, then open:

1. `/api/health` : should report the database as reachable.
2. `/` : the landing site. `/login` : the sign-in page.
3. Sign in, open a case, let a stage run, decide a gate.
4. Ask Vigil a question and a follow-up.

### 5. The CDD workbench (separate project)

Create a second Vercel project from the same repository with **Root Directory** `frontend/cdd`.
It has its own `vercel.json` and needs Node 22. Give it its own environment variables (see
`frontend/cdd/README.md`), then put its address in `CDD_APP_URL` on the main project and redeploy.

## How it behaves differently on Vercel

A server keeps running; a Vercel Function runs while it has requests to answer, and several copies
can run at once. Four things follow from that.

**Digital experts and the time limit.** A stage's digital experts run after the page gets its answer,
inside the same function call, one after another. The call may last **300 seconds** (`maxDuration` in
`vercel.json`), which is the most a Hobby project allows. Each expert is polled for up to 270 seconds
(`POLL_INTERVAL_SECONDS` x `POLL_MAX_ATTEMPTS`), so a two-expert stage where both are slow can be cut
off. When that happens the unfinished expert shows as lost after 15 minutes and is rerun from its card.
On a Pro or Enterprise plan raise `maxDuration` to `800` in `vercel.json` to remove the risk in practice.
Setting it above 300 on Hobby makes the deployment fail.

**Start-up repairs are off.** On a server, start-up recovers wrapped answers, heals cases and extracts
parties. A function starts often, so on Vercel these do not run at start-up. Opening a case still heals
that case. To run the full sweep once, set `STARTUP_REPAIRS=true`, redeploy, open the site, then remove it.

**Inbound email.** With `INBOX_MODE=imap` a server checks the mailbox every minute. On Vercel that
poller is not started. Replies are read when an administrator presses **Check the mailbox now**
(Admin console > Email), or on a schedule: set `CRON_SECRET` and add this to `vercel.json`

```json
"crons": [{ "path": "/api/cron/mail-poll", "schedule": "*/5 * * * *" }]
```

Hobby projects may run a cron job once a day only, and a more frequent schedule makes the deployment
fail there, which is why it is not in `vercel.json` already. The inbound webhook (`INBOX_MODE=webhook`)
needs no schedule.

**Database connections.** Each function instance keeps its own small pool (4). If the Supabase pooler
reports too many clients under load, lower `DB_POOL_MAX` or raise the pooler's limit.

## Good to know

- **Region.** Vercel runs functions in Washington, D.C. (`iad1`) unless told otherwise. If the database
  is elsewhere, add `"regions": ["<region id>"]` to `vercel.json` so the API sits next to it.
- **Uploads.** Policy documents go to Supabase Storage, so nothing depends on the function's disk.
  A request body on Vercel can be at most 4.5 MB; the app already limits policy uploads to 4 MB.
- **Hobby plan.** Vercel's Hobby plan is for personal, non-commercial use. A deployment for a bank or
  a client demo belongs on Pro.
- **Before real users:** the production checklist is section 8 of `SETUP.md`.
