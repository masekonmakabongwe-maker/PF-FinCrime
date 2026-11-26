-- PF FinCrime · launch schema · 6 tables
create extension if not exists pgcrypto;

-- 1. clients ---------------------------------------------------------------
create table clients (
  id             uuid primary key default gen_random_uuid(),
  slug           text not null unique,
  name           text not null,
  country_code   char(2) not null,
  currency       char(3) not null,
  suites         text[] not null default '{}' check (suites >'full_name', new.raw_user_meta_data->>'name'))
  on conflict (user_id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- 3. memberships -----------------------------------------------------------
create table memberships (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references profiles(user_id) on delete cascade,
  client_id    uuid not null references clients(id) on delete cascade,
  role         text not null check (role in ('case_handler','senior_case_handler','client_admin')),
  suites       text[] not null default '{}' check (suites <@ array['fraud','cdd']),
  status       text not null default 'pending' check (status in ('pending','active','disabled')),
  approved_by  uuid references profiles(user_id),
  approved_at  timestamptz,
  created_at   timestamptz not null default now(),
  unique (user_id, client_id)
);
create index memberships_client_idx on memberships (client_id, status);

-- a membership may not grant a suite the client is not licensed for
create or replace function check_membership_suites() returns trigger
language plpgsql as $$
begin
  if not (new.suites <@ (select suites from clients where id = new.client_id)) then
    raise exception 'membership grants a suite the client does not have';
  end if;
  return new;
end $$;
create trigger memberships_suites before insert or update of suites, client_id on memberships
  for each row execute function check_membership_suites();

-- first approved membership makes the profile active
create or replace function activate_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'active' then
    update profiles set status = 'active' where user_id = new.user_id and status = 'pending';
  end if;
  return new;
end $$;
create trigger memberships_activate after insert or update of status on memberships
  for each row execute function activate_profile();

-- 4. cases -----------------------------------------------------------------
create table cases (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null references clients(id),
  reference          text not null,
  suite              text not null check (suite in ('fraud','cdd')),
  status             text not null default 'open'
                     check (status in ('open','in_progress','awaiting_decision','decided','closed','reopened')),
  classification     text check (classification in ('fraud','scam','genuine','undetermined')),
  disputed_total     numeric(18,2),
  currency           char(3),
  recommended_refund numeric(18,2),
  decided_refund     numeric(18,2),
  country_code       char(2) not null,
  assigned_to        uuid references profiles(user_id),
  created_via        text not null default 'manual' check (created_via in ('manual','import','connector','sample')),
  is_sample          boolean not null default false,
  details            jsonb not null default '{}',
  summary            text,
  opened_at          timestamptz not null default now(),
  closed_at          timestamptz,
  created_by         uuid references profiles(user_id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (client_id, reference)
);
create index cases_client_status_idx on cases (client_id, status);
create index cases_assigned_idx on cases (assigned_to);

create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger cases_touch before update on cases for each row execute function touch_updated_at();

-- 5. agent_runs ------------------------------------------------------------
create table agent_runs (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references clients(id),
  case_id        uuid not null references cases(id) on delete cascade,
  screen_key     text not null,
  agent_key      text not null,
  agent_version  int not null default 1,
  triggered_by   uuid not null references profiles(user_id),
  status         text not null default 'queued'
                 check (status in ('queued','running','succeeded','failed','cancelled')),
  started_at     timestamptz not null default now(),
  ended_at       timestamptz,
  input          jsonb not null default '{}',
  output         jsonb,
  output_text    text,
  citations      jsonb not null default '[]',
  error          text,
  model          text,
  tokens_in      int,
  tokens_out     int
);
create index agent_runs_case_idx   on agent_runs (case_id, screen_key, started_at desc);
create index agent_runs_client_idx on agent_runs (client_id, started_at desc);

-- 6. decisions -------------------------------------------------------------
create table decisions (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references clients(id),
  case_id        uuid not null references cases(id) on delete cascade,
  screen_key     text,
  decision_type  text not null check (decision_type in
                 ('approve_screen','reject_screen','confirm_refund','change_refund','decline_refund',
                  'close_case','reopen_case','block_card','escalate')),
  recommended    jsonb,
  decided        jsonb not null,
  rationale      text,
  agent_run_id   uuid references agent_runs(id),
  decided_by     uuid not null references profiles(user_id),
  decided_role   text not null,
  decided_at     timestamptz not null default now()
);
create index decisions_case_idx on decisions (case_id, decided_at);

-- helpers ------------------------------------------------------------------
create or replace function my_client_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select client_id from memberships where user_id = auth.uid() and status = 'active'
$$;

create or replace function my_role(p_client uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from memberships where user_id = auth.uid() and client_id = p_client and status = 'active'
$$;

create or replace function my_suites(p_client uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce((select suites from memberships
                   where user_id = auth.uid() and client_id = p_client and status = 'active'), '{}')
$$;

create or replace function is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select platform_admin from profiles where user_id = auth.uid()), false)
$$;

-- row-level security ---------------------------------------------------------
alter table clients     enable row level security;
alter table profiles    enable row level security;
alter table memberships enable row level security;
alter table cases       enable row level security;
alter table agent_runs  enable row level security;
alter table decisions   enable row level security;

-- clients: members read their own; platform admin reads and writes all
create policy clients_read  on clients for select using (is_platform_admin() or id in (select my_client_ids()));
create policy clients_write on clients for all    using (is_platform_admin()) with check (is_platform_admin());
create policy clients_settings on clients for update
  using (my_role(id) = 'client_admin') with check (my_role(id) = 'client_admin');

-- profiles: self, same-client admins, platform admin
create policy profiles_self  on profiles for select using (user_id = auth.uid() or is_platform_admin());
create policy profiles_admin on profiles for select using (
  exists (select 1 from memberships m where m.user_id = profiles.user_id and my_role(m.client_id) = 'client_admin')
);
create policy profiles_self_update on profiles for update using (user_id = auth.uid()) with check (user_id = auth.uid());
-- a user may edit only their display name, never platform_admin or status
revoke update on profiles from authenticated;
grant  update (display_name) on profiles to authenticated;

-- memberships: see own; client admins manage own client; platform admin all
create policy memberships_read on memberships for select using (
  user_id = auth.uid() or is_platform_admin() or my_role(client_id) = 'client_admin'
);
create policy memberships_write on memberships for all using (
  is_platform_admin() or my_role(client_id) = 'client_admin'
) with check (
  is_platform_admin() or my_role(client_id) = 'client_admin'
);

-- cases: own client only; admins read only
create policy cases_read   on cases for select using (is_platform_admin() or suite = any(my_suites(client_id)) or my_role(client_id) = 'client_admin');
create policy cases_insert on cases for insert with check (my_role(client_id) in ('case_handler','senior_case_handler') and suite = any(my_suites(client_id)));
create policy cases_update on cases for update using (my_role(client_id) in ('case_handler','senior_case_handler') and suite = any(my_suites(client_id)))
                                                with check (my_role(client_id) in ('case_handler','senior_case_handler') and suite = any(my_suites(client_id)));

-- agent_runs: insert + read only; readable when the case is readable (the cases policy applies inside the subquery)
create policy runs_read   on agent_runs for select using (is_platform_admin() or exists (select 1 from cases c where c.id = case_id));
create policy runs_insert on agent_runs for insert with check (my_role(client_id) in ('case_handler','senior_case_handler'));
create policy runs_finish on agent_runs for update using (status in ('queued','running') and client_id in (select my_client_ids()));

-- decisions: insert + read only; money and closure decisions need a senior
create policy decisions_read   on decisions for select using (is_platform_admin() or exists (select 1 from cases c where c.id = case_id));
create policy decisions_insert on decisions for insert with check (
  (decision_type in ('approve_screen','reject_screen','escalate','block_card')
     and my_role(client_id) in ('case_handler','senior_case_handler'))
  or
  (decision_type in ('confirm_refund','change_refund','decline_refund','close_case','reopen_case')
     and my_role(client_id) = 'senior_case_handler')
);
