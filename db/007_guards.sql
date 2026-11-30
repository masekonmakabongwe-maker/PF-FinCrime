-- ============================================================================
-- PF FinCrime · 007: guards on the shared database
-- Milan · 24 Nov 2026 · additive, safe to re-run
--
-- On 24 Nov agent_runs was emptied twice by a TRUNCATE from outside the product
-- (pg_stat_user_tables showed inserts without matching deletes), which left every
-- started case without its agent rows. The product now heals itself from the demo
-- rows, but real agent outputs cannot be rebuilt, so TRUNCATE on the run and
-- decision tables is refused with a message. Row deletes (reset) still work.
-- ============================================================================

create or replace function refuse_truncate() returns trigger
language plpgsql as $$
begin
  raise exception 'TRUNCATE on % is refused: it wipes every bank''s case history. Use POST /api/cases/{id}/reset or scripts/load_personas.py --reset for one case. (PF FinCrime guard, Milan)', tg_table_name;
end $$;

drop trigger if exists agent_runs_no_truncate on agent_runs;
create trigger agent_runs_no_truncate before truncate on agent_runs for each statement execute function refuse_truncate();
drop trigger if exists decisions_no_truncate on decisions;
create trigger decisions_no_truncate before truncate on decisions for each statement execute function refuse_truncate();
drop trigger if exists cases_no_truncate on cases;
create trigger cases_no_truncate before truncate on cases for each statement execute function refuse_truncate();
drop trigger if exists case_sources_no_truncate on case_sources;
create trigger case_sources_no_truncate before truncate on case_sources for each statement execute function refuse_truncate();
