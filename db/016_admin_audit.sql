-- 016: a record of every administrator change (security fix F12, 4 Dec 2026).
-- The backend writes one row for each successful change made through /api/admin/* or /api/platform/*
-- (invite, grant or change a role, disable, case-run limit, password reset, bank policies, new bank ...):
-- who, when, which bank, what, and the request's fields with passwords and tokens blanked out.
-- Rows can be added, never changed or deleted (a trigger refuses it, also for the table owner), and
-- Supabase's public roles cannot see the table at all.
-- Undo:
--   drop table admin_audit; drop function admin_audit_append_only();
begin;
create table if not exists admin_audit (
    id         bigserial primary key,
    at         timestamptz not null default now(),
    user_id    uuid,
    email      text,
    client_id  uuid,
    method     text not null,
    path       text not null,
    query      text,
    status     int  not null,
    detail     jsonb,
    ip         text
);
create index if not exists admin_audit_client_at on admin_audit (client_id, at desc);
create index if not exists admin_audit_at on admin_audit (at desc);

create or replace function admin_audit_append_only() returns trigger language plpgsql as $$
begin
    raise exception 'admin_audit is append-only: rows cannot be changed or deleted';
end $$;
drop trigger if exists admin_audit_no_change on admin_audit;
create trigger admin_audit_no_change before update or delete on admin_audit
    for each row execute function admin_audit_append_only();
drop trigger if exists admin_audit_no_truncate on admin_audit;
create trigger admin_audit_no_truncate before truncate on admin_audit
    for each statement execute function admin_audit_append_only();

alter table admin_audit enable row level security;
revoke all on table admin_audit from anon, authenticated;
revoke all on sequence admin_audit_id_seq from anon, authenticated;
commit;
