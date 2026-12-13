# Deploying to Vercel

Checked on 11 Dec 2026 against this code drop: the full Vercel build (product UI, CDD workbench,
`vercel-out`) completes, and the 107 backend tests pass.

## How it is deployed

One Vercel project, repository root as the Root Directory. `vercel.json` sets everything else
(no framework preset, build command, output folder, region `hnd1` next to the database), so the
project's own Build settings can stay as they are.

| Address | Served by |
| --- | --- |
| `/`, `/cdd.html`, `/fraud-management.html`, `/shield.html` | Landing site, static |
| `/login`, `/home`, `/fraud/...`, `/admin/...` | Product UI, static (`app.html`) |
| `/api/*` | FastAPI backend, `api/index.py` |
| `/cdd-app/` and its `/api/*` calls | CDD workbench, static, plus `api/cdd.mjs` |

## Environment variables

Keep the ones already on the project. Check these four:

| Variable | Value | Why |
| --- | --- | --- |
| `CRON_SECRET` | 32+ random characters | New. Without it the nightly housekeeping call is refused. |
| `AUTH_SECRET` | 32+ random characters | Without it every function instance signs sessions with its own key and users are signed out at random. |
| `APP_URL` | The site's `https://` address | Turns on secure cookies and builds the Google sign-in redirect. |
| `PURPLEFABRIC_PASSWORD` | Typed into the single-variable box | It contains a `#`; the ".env paste" import cuts it off there. |

Optional: `ELEVENLABS_API_KEY` (the CDD workbench's customer call), `DEMO_PERSONAS=true` (persona
cards on the sign-in page), `DB_POOL_MAX` and `DB_SESSION_POOLER` (see below).

## Database

- Run `db/015_lock_auth_tables.sql`, `db/016_admin_audit.sql` and `db/017_policy_per_bank.sql` on the
  database if they have not been run yet. They are new since the 30 Nov deployment and the app does
  not create tables itself.
- On Vercel the app keeps at most 3 connections per instance and connects through Supabase's
  transaction pooler (port 6543), whatever port `DATABASE_URL` names. This leaves the session
  pooler's 15 clients to the digital experts' database tool. `DB_POOL_MAX` changes the 3;
  `DB_SESSION_POOLER=true` keeps the address as given.

## What behaves differently from a PC

- No background loops. A running case moves forward while someone has it open (the screen polls),
  and once a night from the cron call. The mailbox is read on the same nightly call.
- A stage has 300 seconds per call (the Hobby plan's limit).
- The money trail's desk simulator uses the replies stored with the case, not the `db/mock` scripts,
  because `db/` is not uploaded.
