-- ============================================================================
-- PF FinCrime · 012: real email for the money trail (outbound requests, inbound replies)
-- Milan · 26 Nov 2026 · additive, safe to re-run
--
-- counterparty_requests  + what happened to the email: its Message-ID (replies quote it in
--                        In-Reply-To, which is how a reply finds its request), the delivery
--                        outcome, the error when it failed, attempts. status gains 'failed'.
-- inbound_messages       every email that reached the reply mailbox, matched or not, once
--                        (unique Message-ID): IMAP poll and provider webhook both land here.
--                        Matched ones point at the counterparty_updates row they created;
--                        unmatched ones wait for a person to assign them to a case and hop.
-- ============================================================================

alter table counterparty_requests add column if not exists message_id      text;
alter table counterparty_requests add column if not exists delivery_mode   text;     -- smtp | sandbox | portal | api | manual
alter table counterparty_requests add column if not exists delivery_status text;     -- delivered | recorded | failed
alter table counterparty_requests add column if not exists delivery_error  text;
alter table counterparty_requests add column if not exists delivered_at    timestamptz;
alter table counterparty_requests add column if not exists attempts        int not null default 1;
create index if not exists counterparty_requests_message_idx on counterparty_requests (message_id);

do $$ begin
  alter table counterparty_requests drop constraint if exists counterparty_requests_status_check;
  alter table counterparty_requests add constraint counterparty_requests_status_check check (status in ('draft','sent','replied','closed','failed'));
end $$;

create table if not exists inbound_messages (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid references clients(id),
  received_at         timestamptz not null default now(),
  source              text not null check (source in ('imap','webhook','manual')),
  message_id          text,
  in_reply_to         text,
  references_ids      text,
  sender              text,
  sender_name         text,
  recipient           text,
  subject             text,
  body                text,
  attachment_name     text,
  attachment_text     text,
  status              text not null default 'unmatched' check (status in ('ingested','unmatched','ignored')),
  reason              text,                    -- how it was matched, or why not
  case_id             uuid references cases(id) on delete set null,
  request_id          uuid references counterparty_requests(id) on delete set null,
  update_id           uuid references counterparty_updates(id) on delete set null,
  handled_by          uuid references profiles(user_id),
  handled_at          timestamptz,
  created_at          timestamptz not null default now()
);
create unique index if not exists inbound_messages_message_uidx on inbound_messages (message_id) where message_id is not null;
create index if not exists inbound_messages_status_idx on inbound_messages (status, received_at desc);

alter table inbound_messages enable row level security;   -- backend only
