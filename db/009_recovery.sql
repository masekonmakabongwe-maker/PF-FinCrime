-- ============================================================================
-- PF FinCrime · 009: recovery pack (F2) · additive, safe to re-run
-- Milan · 24 Nov 2026
--
-- counterparty_requests.pack_id         requests sent together in one approved
--                                       pack share an id (POST money-trail/pack)
-- counterparty_requests.pack_rationale  the human's reason for approving the pack
-- counterparties.typical_reply_hours    how long this desk usually takes to
--                                       answer; drives the "chase" action
-- ============================================================================

alter table counterparty_requests add column if not exists pack_id        uuid;
alter table counterparty_requests add column if not exists pack_rationale text;
create index if not exists counterparty_requests_pack_idx on counterparty_requests (pack_id);

alter table counterparties add column if not exists typical_reply_hours numeric;

update counterparties set typical_reply_hours = 4  where typical_reply_hours is null and type = 'bank';
update counterparties set typical_reply_hours = 48 where typical_reply_hours is null and type = 'casp';
update counterparties set typical_reply_hours = 24 where typical_reply_hours is null and type = 'scheme';

-- recipient address of each request, shown back on the screen
alter table counterparty_requests add column if not exists to_address text;
