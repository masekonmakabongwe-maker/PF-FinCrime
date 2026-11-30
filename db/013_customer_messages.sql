-- ============================================================================
-- PF FinCrime · 013: the customer thread, by email
-- Milan · 26 Nov 2026 · additive, safe to re-run
--
-- customer_messages  every message to and from the customer on a case. Outgoing ones are
--                    drafted by the system at case milestones (trigger), edited and sent by a
--                    person; incoming ones are the customer's email replies. One row per
--                    milestone draft (unique case_id + trigger).
-- inbound_messages   + customer_message_id: an inbound email can be a customer reply
--                    instead of a counterparty reply.
-- ============================================================================

create table if not exists customer_messages (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references clients(id),
  case_id          uuid not null references cases(id) on delete cascade,
  direction        text not null check (direction in ('out','in')),
  trigger          text,                         -- acknowledgement, investigating, recognised, provisional-credit, manual
  status           text not null check (status in ('draft','sent','failed','received')),
  subject          text,
  body             text not null,
  to_address       text,
  from_address     text,
  from_name        text,
  message_id       text,
  in_reply_to      text,
  delivery_mode    text,                         -- smtp | recorded
  delivery_error   text,
  checks           jsonb not null default '{}',  -- tipping-off result at send time
  created_by       uuid references profiles(user_id),
  edited_by        uuid references profiles(user_id),
  sent_by          uuid references profiles(user_id),
  sent_at          timestamptz,
  received_at      timestamptz,
  read_at          timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index if not exists customer_messages_trigger_uidx on customer_messages (case_id, trigger) where direction = 'out' and trigger is not null and trigger <> 'manual';
create index if not exists customer_messages_case_idx on customer_messages (case_id, created_at);
create index if not exists customer_messages_msgid_idx on customer_messages (message_id);
alter table customer_messages enable row level security;   -- backend only

alter table inbound_messages add column if not exists customer_message_id uuid references customer_messages(id) on delete set null;
