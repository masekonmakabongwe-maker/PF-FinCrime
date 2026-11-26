-- ============================================================================
-- PF FinCrime · 011: Intelligence layer (F4)
-- Milan · 25 Nov 2026 · additive, safe to re-run
--
-- case_parties        one row per party sighting in a case, pulled out of case_sources
--                     and the Funds Trace output by services/intel.py. Rebuilt per case,
--                     never edited by hand. party_key is normalised; card data is never a key.
-- intel_links_removed a person said "this case does not belong to that party" with a reason.
--                     The pair stays out of the cluster until the row is deleted.
-- intel_clusters      what a person did with a cluster: tag, assignee, status, note.
-- intel_events        audit of every human action and copilot turn on the layer.
-- ============================================================================

create table if not exists case_parties (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references clients(id),
  case_id       uuid not null references cases(id) on delete cascade,
  party_type    text not null check (party_type in ('account','merchant','device','ip','phone','wallet')),
  party_key     text not null,                          -- normalised: trimmed, upper-cased
  display       text not null,                          -- what the screen shows (masked as the source gives it)
  source_table  text not null,                          -- where it was seen
  record_id     text not null,
  seen_at       timestamptz,
  amount        numeric(14,2),                          -- disputed amount on that record, when it is a payment
  currency      text,
  extracted_by  text not null default 'rules-v1',
  created_at    timestamptz not null default now(),
  unique (case_id, party_type, party_key, source_table, record_id)
);
create index if not exists case_parties_client_key_idx on case_parties (client_id, party_type, party_key);
create index if not exists case_parties_case_idx       on case_parties (case_id);

create table if not exists intel_links_removed (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references clients(id),
  party_type  text not null,
  party_key   text not null,
  case_id     uuid not null references cases(id) on delete cascade,
  reason      text not null,
  removed_by  uuid references profiles(user_id),
  removed_at  timestamptz not null default now(),
  unique (client_id, party_type, party_key, case_id)
);

create table if not exists intel_clusters (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references clients(id),
  party_type   text not null,
  party_key    text not null,
  tag          text,
  assigned_to  uuid references profiles(user_id),
  status       text not null default 'open' check (status in ('open','watching','referred','closed')),
  note         text,
  updated_by   uuid references profiles(user_id),
  updated_at   timestamptz not null default now(),
  unique (client_id, party_type, party_key)
);

create table if not exists intel_events (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references clients(id),
  party_type  text,
  party_key   text,
  case_id     uuid references cases(id) on delete set null,
  action      text not null,                            -- extract, remove_link, restore_link, tag, assign, status, refer, chat
  detail      jsonb not null default '{}',
  by_user     uuid references profiles(user_id),
  at          timestamptz not null default now()
);
create index if not exists intel_events_client_idx on intel_events (client_id, at desc);

alter table case_parties        enable row level security;
alter table intel_links_removed enable row level security;
alter table intel_clusters      enable row level security;
alter table intel_events        enable row level security;
drop policy if exists case_parties_read on case_parties;
create policy case_parties_read on case_parties for select using (is_platform_admin() or client_id in (select my_client_ids()));
