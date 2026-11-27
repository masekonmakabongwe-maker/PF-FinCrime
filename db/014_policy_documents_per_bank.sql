-- 014: policy documents belong to a bank, not only to a region (27 Nov 2026).
-- Two banks in one region can each keep their own version of a document, and a bank in a new
-- country can have its own region code. Rules and templates hang off the document: unchanged.
-- Undo (only while each region has one bank and only the 3 old region codes are used):
--   alter table policy_documents drop constraint policy_documents_client_code_version_key;
--   alter table policy_documents add constraint policy_documents_region_code_document_code_version_key unique (region_code, document_code, version);
--   alter table policy_documents drop constraint policy_documents_region_code_check;
--   alter table policy_documents add constraint policy_documents_region_code_check check (region_code in ('APAC-IN','EUR-UK','AFR-SA'));
--   alter table policy_documents alter column client_id drop not null;
begin;
alter table policy_documents alter column client_id set not null;
alter table policy_documents drop constraint if exists policy_documents_region_code_document_code_version_key;
alter table policy_documents add constraint policy_documents_client_code_version_key unique (client_id, document_code, version);
alter table policy_documents drop constraint if exists policy_documents_region_code_check;
alter table policy_documents add constraint policy_documents_region_code_check check (region_code ~ '^[A-Z]{2,5}-[A-Z]{2}$');
commit;
