-- ============================================================================
-- PF FinCrime · 008: the mock runner's own runs table
-- Milan · 24 Nov 2026 · additive, safe to re-run
--
-- agent_runs belongs to the live agents (the suite owner writes it and clears it
-- while testing). The mock chain (AGENT_MODE=mock) keeps its attempts in
-- demo_case_runs, same columns, so a demo can never be wiped by a live test and
-- a live test never sees demo rows. Every reader picks the table from AGENT_MODE
-- (backend/app/services/stages.py: runs_table()). Dropped with demo_agent_runs
-- when the live agents are the only runner.
-- ============================================================================

create table if not exists demo_case_runs (like agent_runs including defaults including constraints);
alter table demo_case_runs drop constraint if exists demo_case_runs_pkey;
alter table demo_case_runs add primary key (id);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'demo_case_runs_case_fk') then
    alter table demo_case_runs add constraint demo_case_runs_case_fk foreign key (case_id) references cases(id) on delete cascade;
  end if;
end $$;
create index if not exists demo_case_runs_case_idx on demo_case_runs (case_id, screen_key, started_at desc);
create index if not exists demo_case_runs_stage_idx on demo_case_runs (case_id, stage);

-- move the mock rows written so far out of agent_runs (they carry input.mode = 'mock')
insert into demo_case_runs select * from agent_runs where input->>'mode' = 'mock' on conflict (id) do nothing;
delete from agent_runs where input->>'mode' = 'mock';
