-- ============================================================================
-- PF FinCrime · 005: feature tables for the V2 priority features (F1 first)
-- Milan · 24 Nov 2026 · additive, safe to re-run
--
-- case_sources     every raw record of a case from the bank systems (today: the
--                  persona bundles in reference/Mock Data). The Forensic Timeline
--                  reads time-stamped rows; agents cite rows by (source_table, record_id).
-- demo_agent_runs  mock agent outputs, one row per persona × agent × attempt.
--                  AGENT_MODE=mock copies the stage's rows into agent_runs when a
--                  case starts or a gate advances. Dropped once the live agents run.
-- ============================================================================

create table if not exists case_sources (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references clients(id),
  case_id       uuid not null references cases(id) on delete cascade,
  persona_id    text,                                   -- SA-001 … while the data is mock
  source_table  text not null,                          -- card_authorisations, profile_events, contact_notes …
  record_id     text not null,                          -- AUTH-51204-01, PE-016, CALL-51204-20261102 …
  occurred_at   timestamptz,                            -- null for records without a time (customer, mandates)
  record        jsonb not null,
  created_at    timestamptz not null default now(),
  unique (case_id, source_table, record_id)
);
create index if not exists case_sources_case_time_idx on case_sources (case_id, occurred_at);
create index if not exists case_sources_client_idx    on case_sources (client_id, source_table);

create table if not exists demo_agent_runs (
  id             uuid primary key default gen_random_uuid(),
  persona_id     text not null,                         -- SA-001
  case_reference text not null,                         -- CASE-PQR-51204 (cases.reference)
  stage          int  not null,                         -- 1 … 6
  screen_key     text not null,                         -- gate-1-confirm-intake (Maseko's ids)
  agent_key      text not null,                         -- case-intake, recognition-check …
  attempt        int  not null default 1,
  status         text not null default 'succeeded',
  output         jsonb not null,
  output_text    text,
  citations      jsonb not null default '[]',
  model          text,
  seconds        int  not null default 4,               -- how long the mock run pretends to take
  created_at     timestamptz not null default now(),
  unique (persona_id, agent_key, attempt)
);

-- row-level security: these tables are read by the backend only (database owner),
-- the same way as agent_runs. Policies mirror the launch rules so a future
-- direct client sees only its own bank.
alter table case_sources enable row level security;
drop policy if exists case_sources_read on case_sources;
create policy case_sources_read on case_sources for select
  using (is_platform_admin() or client_id in (select my_client_ids()));

alter table demo_agent_runs enable row level security;   -- no policies: backend only
