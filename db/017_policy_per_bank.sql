-- 017: policy rules and templates know their bank, plus "policy in force" views per bank (7 Dec 2026).
--
-- Why: two banks can share a region (ABC Bank and Knowledge Test Bank are both APAC-IN). The rules
-- and templates only carried region_code, so a query by region mixed both banks' policies, and
-- "newest document in the region" could pick the other bank's upload.
--
-- What it adds (nothing existing changes, every current query keeps working):
--   policy_rules.client_id, policy_templates.client_id   the bank, filled from the policy document
--                                                       (backfilled now, kept right by a trigger)
--   policy_documents_current   per bank and document code, the one document in force:
--                              the approved version if there is one, else the newest draft
--                              (only uploads that finished reading), with bank_name
--   policy_rules_current       the rules of those documents, with bank_name and document_code
--   policy_templates_current   the templates of those documents, with bank_name and document_code
-- Agents filter by the bank_name input: ... from policy_rules_current where bank_name = 'ABC Bank Ltd'
-- The views run with the caller's rights (security_invoker) and are closed to Supabase's public roles.
--
-- Undo:
--   drop view policy_templates_current; drop view policy_rules_current; drop view policy_documents_current;
--   drop trigger policy_rules_bank on policy_rules; drop trigger policy_templates_bank on policy_templates;
--   drop function policy_part_bank(); alter table policy_rules drop column client_id; alter table policy_templates drop column client_id;
begin;

alter table policy_rules     add column if not exists client_id uuid references clients(id);
alter table policy_templates add column if not exists client_id uuid references clients(id);

update policy_rules r     set client_id = d.client_id from policy_documents d where d.id = r.document_id and r.client_id is distinct from d.client_id;
update policy_templates t set client_id = d.client_id from policy_documents d where d.id = t.document_id and t.client_id is distinct from d.client_id;

create index if not exists policy_rules_client_doc     on policy_rules (client_id, document_id);
create index if not exists policy_templates_client_doc on policy_templates (client_id, document_id);

-- every new or moved rule/template takes its bank from its document
create or replace function policy_part_bank() returns trigger language plpgsql as $$
begin
    new.client_id := (select d.client_id from policy_documents d where d.id = new.document_id);
    return new;
end $$;
drop trigger if exists policy_rules_bank on policy_rules;
create trigger policy_rules_bank before insert or update of document_id on policy_rules
    for each row execute function policy_part_bank();
drop trigger if exists policy_templates_bank on policy_templates;
create trigger policy_templates_bank before insert or update of document_id on policy_templates
    for each row execute function policy_part_bank();

create or replace view policy_documents_current with (security_invoker = true) as
select distinct on (d.client_id, d.document_code)
       d.id, d.client_id, c.name as bank_name, d.region_code, d.document_code, d.document_type, d.title, d.version,
       d.status, d.approved_at, d.created_at
  from policy_documents d join clients c on c.id = d.client_id
 where d.ingestion_status = 'succeeded' and d.status in ('approved', 'draft')
 order by d.client_id, d.document_code, (d.status = 'approved') desc, d.created_at desc;

create or replace view policy_rules_current with (security_invoker = true) as
select r.*, cd.bank_name, cd.document_code, cd.version as document_version, cd.status as document_status
  from policy_rules r join policy_documents_current cd on cd.id = r.document_id;

create or replace view policy_templates_current with (security_invoker = true) as
select t.*, cd.bank_name, cd.document_code, cd.version as document_version, cd.status as document_status
  from policy_templates t join policy_documents_current cd on cd.id = t.document_id;

revoke all on policy_documents_current, policy_rules_current, policy_templates_current from anon, authenticated;

commit;
