-- ============================================================================
-- PF FinCrime · 004 · backend-owned sign-in (PF Uni pattern)
-- Milan · 20 Nov 2026
--
-- The product backend owns identity: credentials, sessions and sign-in attempts
-- live in ordinary tables next to profiles, so the whole thing moves with a
-- pg_dump to any Postgres (AWS later). Supabase Auth is no longer used; its
-- auth.users rows and trigger stay in place, unused, until Abhinandan removes them.
-- Additive, safe to re-run.
-- ============================================================================

-- profiles becomes our own users table: ids are generated here, not by auth.users
alter table profiles alter column user_id set default gen_random_uuid();
alter table profiles drop constraint if exists profiles_user_id_fkey;

-- credentials: one row per sign-in method per user
create table if not exists accounts (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references profiles(user_id) on delete cascade,
  provider             text not null check (provider in ('password', 'google')),
  provider_id          text not null,                 -- password: the email; google: the Google subject id
  password_hash        text,                          -- pbkdf2_sha256$iterations$salt$hash, password provider only
  must_change_password boolean not null default false,
  password_expires_at  timestamptz,                   -- temporary passwords expire
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (provider, provider_id)
);
create index if not exists accounts_user_idx on accounts(user_id);

-- sessions: the HttpOnly cookie carries a random token; only its hash is stored
create table if not exists sessions (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references profiles(user_id) on delete cascade,
  token_hash    text not null unique,
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  expires_at    timestamptz not null,                 -- absolute lifetime
  idle_minutes  integer not null default 30,
  remember      boolean not null default false,
  ip            text,
  user_agent    text,
  revoked_at    timestamptz
);
create index if not exists sessions_user_idx on sessions(user_id);

-- sign-in attempts: lockouts and the access log
create table if not exists login_attempts (
  id         uuid primary key default gen_random_uuid(),
  at         timestamptz not null default now(),
  email      text,
  ip         text,
  succeeded  boolean not null,
  reason     text                                     -- password | google | locked | disabled | unknown | expired
);
create index if not exists login_attempts_email_idx on login_attempts(email, at desc);
create index if not exists login_attempts_ip_idx on login_attempts(ip, at desc);

-- password resets (link sent by an administrator or by email later)
create table if not exists password_resets (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references profiles(user_id) on delete cascade,
  token_hash  text not null unique,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_by  uuid references profiles(user_id),
  created_at  timestamptz not null default now()
);
