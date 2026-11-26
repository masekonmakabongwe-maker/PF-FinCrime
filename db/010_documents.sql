-- ============================================================================
-- PF FinCrime · 010: obligations and documents (F3) · additive, safe to re-run
-- Milan · 24 Nov 2026
--
-- case_obligations   one row per statutory or scheme instrument the Obligation
--                    Check assessed for a case: owed / not owed / verify, with
--                    the deadline and who signs. Linked to its document.
-- documents          the drafts the Document Generator built from the case
--                    facts, and their life after that: edit, review, approve,
--                    return, reject, send.
-- document_versions  every saved body, so changes can be tracked.
-- document_comments  review comments.
-- document_events    the audit trail: who did what, as which role, when.
-- ============================================================================

create table if not exists case_obligations (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references clients(id),
  case_id          uuid not null references cases(id) on delete cascade,
  code             text not null,
  name             text,
  owed             text check (owed in ('yes','no','verify')),
  status           text not null default 'open' check (status in ('open','done','not_owed','not_in_force','verify')),
  deadline_at      timestamptz,
  reason           text,
  signer_role      text,
  tipping_off_risk boolean not null default false,
  document_id      uuid,
  source           jsonb not null default '{}',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (case_id, code)
);
create index if not exists case_obligations_client_idx on case_obligations (client_id, status, deadline_at);

create table if not exists documents (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references clients(id),
  case_id          uuid not null references cases(id) on delete cascade,
  document_ref     text not null,
  instrument_code  text,
  template_id      text,
  template_name    text,
  title            text,
  audience         text not null default 'internal' check (audience in ('customer','authority','internal','counterparty')),
  status           text not null default 'draft' check (status in ('draft','in_review','approved','returned','rejected','sent','blocked')),
  owed             text,
  reason           text,
  deadline_at      timestamptz,
  signer_role      text,
  tipping_off_risk boolean not null default false,
  body             text,
  facts            jsonb not null default '[]',
  missing_fields   jsonb not null default '[]',
  bindings         jsonb not null default '[]',
  block_reasons    jsonb not null default '[]',
  checks           jsonb not null default '{}',
  version          int not null default 1,
  assigned_role    text,
  submitted_by     uuid references profiles(user_id),
  approved_by      uuid references profiles(user_id),
  approved_at      timestamptz,
  sent_at          timestamptz,
  sent_via         text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (case_id, document_ref)
);
create index if not exists documents_client_idx on documents (client_id, status, deadline_at);
create index if not exists documents_case_idx   on documents (case_id);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'case_obligations_document_fk') then
    alter table case_obligations add constraint case_obligations_document_fk foreign key (document_id) references documents(id) on delete set null;
  end if;
end $$;

create table if not exists document_versions (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  version     int not null,
  body        text,
  edited_by   uuid references profiles(user_id),
  note        text,
  created_at  timestamptz not null default now(),
  unique (document_id, version)
);

create table if not exists document_comments (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  author      uuid references profiles(user_id),
  author_name text,
  body        text not null,
  resolved    boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists document_comments_doc_idx on document_comments (document_id, created_at);

create table if not exists document_events (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  case_id     uuid not null references cases(id) on delete cascade,
  client_id   uuid not null references clients(id),
  action      text not null check (action in ('created','edited','commented','submitted','approved','returned','rejected','sent','check_failed')),
  by_user     uuid references profiles(user_id),
  by_name     text,
  role        text,
  note        text,
  detail      jsonb not null default '{}',
  at          timestamptz not null default now()
);
create index if not exists document_events_doc_idx    on document_events (document_id, at);
create index if not exists document_events_client_idx on document_events (client_id, at desc);

-- row-level security: the same rule as case_sources (a bank sees its own rows;
-- the backend connects as owner and filters by client_id itself)
alter table case_obligations enable row level security;
drop policy if exists case_obligations_read on case_obligations;
create policy case_obligations_read on case_obligations for select
  using (is_platform_admin() or client_id in (select my_client_ids()));

alter table documents enable row level security;
drop policy if exists documents_read on documents;
create policy documents_read on documents for select
  using (is_platform_admin() or client_id in (select my_client_ids()));

alter table document_versions enable row level security;
drop policy if exists document_versions_read on document_versions;
create policy document_versions_read on document_versions for select
  using (exists (select 1 from documents d where d.id = document_versions.document_id
                   and (is_platform_admin() or d.client_id in (select my_client_ids()))));

alter table document_comments enable row level security;
drop policy if exists document_comments_read on document_comments;
create policy document_comments_read on document_comments for select
  using (exists (select 1 from documents d where d.id = document_comments.document_id
                   and (is_platform_admin() or d.client_id in (select my_client_ids()))));

alter table document_events enable row level security;
drop policy if exists document_events_read on document_events;
create policy document_events_read on document_events for select
  using (is_platform_admin() or client_id in (select my_client_ids()));
