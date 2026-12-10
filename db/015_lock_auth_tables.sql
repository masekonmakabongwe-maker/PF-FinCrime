-- 015: lock the sign-in tables away from Supabase's public roles (security fix F3, 4 Dec 2026).
-- accounts holds password hashes, sessions the session hashes, password_resets the invitation
-- links, login_attempts who tried to sign in. Only the product backend reads them, and it connects
-- as the table owner (postgres), which is not affected by any of this.
-- On the shared database row level security was already on with no policies (so the anon key read
-- nothing); this makes it explicit in the repo for any new database and removes the grants as well,
-- so a policy added by mistake later still cannot expose these tables.
-- Undo:
--   grant select, insert, update, delete on accounts, sessions, login_attempts, password_resets to anon, authenticated;
begin;
alter table accounts        enable row level security;
alter table sessions        enable row level security;
alter table login_attempts  enable row level security;
alter table password_resets enable row level security;
revoke all on table accounts, sessions, login_attempts, password_resets from anon, authenticated;
commit;
