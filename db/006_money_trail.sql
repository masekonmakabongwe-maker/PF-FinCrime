-- ============================================================================
-- PF FinCrime · 006: money trail (F2) · additive, safe to re-run
-- Milan · 24 Nov 2026
--
-- counterparties         per-bank directory of the desks we talk to. Sender
--                        verification and routing are data, not code.
-- counterparty_requests  one outbound request per hop (the only way a hop
--                        becomes `requested`).
-- counterparty_updates   every inbound reply, raw and append-only, whatever
--                        the source. A person confirms before a hop changes.
-- ============================================================================

create table if not exists counterparties (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references clients(id),
  name             text not null,
  type             text not null check (type in ('bank','merchant','acquirer','casp','scheme','police','telco','registry')),
  rail             text,
  contact_email    text,
  verified_domains text[] not null default '{}',
  portal_url       text,
  region_code      text,
  notes            text,
  created_at       timestamptz not null default now(),
  unique (client_id, name)
);
create index if not exists counterparties_client_idx on counterparties (client_id, type);

create table if not exists counterparty_requests (
  id                uuid primary key default gen_random_uuid(),
  client_id         uuid not null references clients(id),
  case_id           uuid not null references cases(id) on delete cascade,
  hop_id            text not null,
  counterparty_id   uuid references counterparties(id),
  counterparty_name text,
  action            text,                       -- block, recall, hold, chargeback, letter
  channel           text not null default 'email' check (channel in ('email','portal','api','manual')),
  subject           text,
  body              text,
  status            text not null default 'draft' check (status in ('draft','sent','replied','closed')),
  thread_key        text,                       -- <case reference>/<hop id>, matched on inbound
  sent_by           uuid references profiles(user_id),
  sent_at           timestamptz,
  created_at        timestamptz not null default now()
);
create index if not exists counterparty_requests_case_idx   on counterparty_requests (case_id);
create index if not exists counterparty_requests_thread_idx on counterparty_requests (thread_key);

create table if not exists counterparty_updates (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references clients(id),
  case_id         uuid not null references cases(id) on delete cascade,
  hop_id          text not null,
  request_id      uuid references counterparty_requests(id),
  source          text not null check (source in ('email','upload','simulator','api')),
  received_at     timestamptz not null default now(),
  sender          text,
  sender_name     text,
  sender_verified boolean not null default false,
  verification    jsonb not null default '{}',
  subject         text,
  raw_text        text,
  attachment_name text,
  attachment_text text,
  parsed          jsonb not null default '{}',
  parse_model     text,
  status          text not null default 'proposed' check (status in ('proposed','confirmed','rejected','quarantined')),
  confirmed_by    uuid references profiles(user_id),
  confirmed_at    timestamptz,
  note            text,
  created_at      timestamptz not null default now()
);
create index if not exists counterparty_updates_case_idx on counterparty_updates (case_id);

-- row-level security: the same rule as case_sources (a bank sees its own rows;
-- the backend connects as owner and filters by client_id itself)
alter table counterparties enable row level security;
drop policy if exists counterparties_read on counterparties;
create policy counterparties_read on counterparties for select
  using (is_platform_admin() or client_id in (select my_client_ids()));

alter table counterparty_requests enable row level security;
drop policy if exists counterparty_requests_read on counterparty_requests;
create policy counterparty_requests_read on counterparty_requests for select
  using (is_platform_admin() or client_id in (select my_client_ids()));

alter table counterparty_updates enable row level security;
drop policy if exists counterparty_updates_read on counterparty_updates;
create policy counterparty_updates_read on counterparty_updates for select
  using (is_platform_admin() or client_id in (select my_client_ids()));

-- ----------------------------------------------------------------------------
-- directory seed for the three demo banks (inserted once, keyed by client slug + name)
-- ----------------------------------------------------------------------------
with seed (slug, name, type, rail, contact_email, verified_domains, portal_url, region_code) as (
  values
  -- PQR Bank (South Africa)
  ('demo-za', 'Counterparty Bank A', 'bank', 'interbank recall (PASA/BankservAfrica)', 'recalls@cpb-a.example', array['cpb-a.example'], null, 'AFR-SA'),
  ('demo-za', 'Counterparty Bank B', 'bank', 'interbank recall (PASA/BankservAfrica)', 'fraud@cpb-b.example', array['cpb-b.example'], null, 'AFR-SA'),
  ('demo-za', 'Licensed crypto-asset service provider (CASP)', 'casp', 'CASP hold request (FIC-registered)', 'compliance@casp-sa.example', array['casp-sa.example'], null, 'AFR-SA'),
  ('demo-za', 'Visa Resolve Online', 'scheme', 'Visa chargeback (VROL)', 'disputes@visa.example', array['visa.example'], 'https://vrol.visa.example', 'AFR-SA'),
  ('demo-za', 'SAPS cybercrime unit', 'police', 'criminal complaint', 'cybercrime@saps.example', array['saps.example'], null, 'AFR-SA'),
  ('demo-za', 'SAFPS', 'registry', 'fraud listing', 'listings@safps.example', array['safps.example'], null, 'AFR-SA'),
  ('demo-za', 'SABRIC', 'registry', 'industry intelligence desk', 'desk@sabric.example', array['sabric.example'], null, 'AFR-SA'),
  -- ABC Bank (India)
  ('demo-in', 'NPCI dispute desk', 'scheme', 'NPCI dispute (UDIR)', 'disputes@npci.example', array['npci.example'], 'https://udir.npci.example', 'APAC-IN'),
  ('demo-in', 'I4C / CFCFRMS portal', 'registry', 'citizen financial cyber fraud reporting (1930)', 'cfcfrms@i4c.example', array['i4c.example'], 'https://cybercrime.i4c.example', 'APAC-IN'),
  ('demo-in', 'Counterparty Bank A', 'bank', 'interbank recall (NPCI / IMPS)', 'recalls@cpb-a-in.example', array['cpb-a-in.example'], null, 'APAC-IN'),
  ('demo-in', 'Counterparty Bank B', 'bank', 'interbank recall (NPCI / IMPS)', 'fraud@cpb-b-in.example', array['cpb-b-in.example'], null, 'APAC-IN'),
  -- XYZ Bank (United Kingdom)
  ('demo-uk', 'Pay.UK / CoP desk', 'scheme', 'Faster Payments recall / CoP', 'recalls@payuk.example', array['payuk.example'], 'https://portal.payuk.example', 'EUR-UK'),
  ('demo-uk', 'Cifas', 'registry', 'fraud marker filing', 'filings@cifas.example', array['cifas.example'], 'https://portal.cifas.example', 'EUR-UK'),
  ('demo-uk', 'Counterparty Bank A', 'bank', 'Faster Payments recall', 'recalls@cpb-a-uk.example', array['cpb-a-uk.example'], null, 'EUR-UK'),
  ('demo-uk', 'Counterparty Bank B', 'bank', 'Faster Payments recall', 'fraud@cpb-b-uk.example', array['cpb-b-uk.example'], null, 'EUR-UK'),
  ('demo-uk', 'FCA-registered CASP', 'casp', 'CASP hold request', 'compliance@casp-uk.example', array['casp-uk.example'], null, 'EUR-UK')
)
insert into counterparties (client_id, name, type, rail, contact_email, verified_domains, portal_url, region_code)
select c.id, s.name, s.type, s.rail, s.contact_email, s.verified_domains, s.portal_url, s.region_code
  from seed s join clients c on c.slug = s.slug
 where not exists (select 1 from counterparties x where x.client_id = c.id and x.name = s.name);
