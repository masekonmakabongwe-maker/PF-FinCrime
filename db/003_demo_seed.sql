-- ============================================================================
-- PF FinCrime · demo seed for the FinCrime product build
-- Milan · 19 Nov 2026 · companion to PF_Fincrime_Product-Build-Guide.md
--
-- HOW TO RUN
--   1. Create the 13 auth users first (Supabase Dashboard → Authentication → Users
--      → "Add user", or the Admin API). Use the emails in section B. The existing
--      trigger handle_new_user() creates the matching profiles rows.
--   2. Run section A (banks). Safe to re-run.
--   3. Run section B (memberships / platform admin). Users that do not exist yet
--      are skipped with a NOTICE, so you can run it again later.
--   4. Run section C (9 cases). Safe to re-run (deletes sample cases first).
--   5. Run section D only after db/002_product.sql has been applied (stage columns).
--   6. Section E (case-run limits) also needs 002_product.sql.
-- Everything here is sample data: cases.is_sample = true, created_via = 'sample'.
-- ============================================================================

-- ---------------------------------------------------------------- A. banks --
insert into clients (slug, name, country_code, currency, suites, settings, is_active) values
('demo-za', 'Demo Bank South Africa', 'ZA', 'ZAR', '{fraud}',
 '{"policy":{"framework":"NCA Section 29 + ECI/3DS evidence","regulator":"SARB / PASA","escalation_body":"OBSSA",
   "provisional_credit_days":10,"resolution_days":45,"handler_limit":25000,"senior_limit":150000,
   "card_networks":["visa"],"document":null},"smtp":{"sandbox_mailbox":"fraud-sandbox@demo-za.test"}}', true),
('demo-in', 'Demo Bank India', 'IN', 'INR', '{fraud,cdd}',
 '{"policy":{"framework":"RBI 2017 circular, 3-tier liability, OTP log as key evidence","regulator":"RBI","escalation_body":"RBI Ombudsman",
   "provisional_credit_days":10,"resolution_days":90,"handler_limit":25000,"senior_limit":100000,
   "card_networks":["visa"],"document":null},"smtp":{"sandbox_mailbox":"fraud-sandbox@demo-in.test"}}', true),
('demo-uk', 'Demo Bank UK', 'GB', 'GBP', '{fraud,cdd}',
 '{"policy":{"framework":"PSR 2017 Reg 77, SCA evidence, Section 75 for credit cards","regulator":"FCA / PSR","escalation_body":"FOS",
   "provisional_credit_days":1,"resolution_days":15,"handler_limit":1000,"senior_limit":10000,
   "card_networks":["visa"],"document":null},"smtp":{"sandbox_mailbox":"fraud-sandbox@demo-uk.test"}}', true)
on conflict (slug) do update
  set name = excluded.name, country_code = excluded.country_code, currency = excluded.currency,
      suites = excluded.suites, settings = excluded.settings, is_active = true;

-- ---------------------------------------------- B. people and memberships --
-- (email, display name, bank slug, role, suites). Platform admin has no bank.
do $$
declare
  r record;
  v_user uuid;
  v_client uuid;
  v_head uuid;
begin
  for r in select * from (values
    ('handler.fraud@demo-za.test', 'Lerato Mokoena',    'demo-za', 'case_handler',        '{fraud}'::text[]),
    ('handler.cdd@demo-za.test',   'Pieter van Wyk',    'demo-za', 'case_handler',        '{}'::text[]),      -- demo-za has no cdd suite: shows grant validation
    ('senior@demo-za.test',        'Naledi Dube',       'demo-za', 'senior_case_handler', '{fraud}'::text[]),
    ('head@demo-za.test',          'Kwame Adebayo',     'demo-za', 'client_admin',        '{fraud}'::text[]),
    ('handler.fraud@demo-in.test', 'Arjun Mehta',       'demo-in', 'case_handler',        '{fraud}'::text[]),
    ('handler.cdd@demo-in.test',   'Kavya Nair',        'demo-in', 'case_handler',        '{cdd}'::text[]),
    ('senior@demo-in.test',        'Rohan Desai',       'demo-in', 'senior_case_handler', '{fraud,cdd}'::text[]),
    ('head@demo-in.test',          'Meera Krishnan',    'demo-in', 'client_admin',        '{fraud,cdd}'::text[]),
    ('handler.fraud@demo-uk.test', 'Emily Carter',      'demo-uk', 'case_handler',        '{fraud}'::text[]),
    ('handler.cdd@demo-uk.test',   'Tom Reynolds',      'demo-uk', 'case_handler',        '{cdd}'::text[]),
    ('senior@demo-uk.test',        'Priya Patel',       'demo-uk', 'senior_case_handler', '{fraud,cdd}'::text[]),
    ('head@demo-uk.test',          'James Whitfield',   'demo-uk', 'client_admin',        '{fraud,cdd}'::text[])
  ) as t(email, display_name, slug, role, suites)
  loop
    select user_id into v_user from profiles where email = r.email;
    if v_user is null then
      raise notice 'skip % (no auth user yet)', r.email;
      continue;
    end if;
    select id into v_client from clients where slug = r.slug;
    update profiles set display_name = r.display_name, status = 'active' where user_id = v_user;
    insert into memberships (user_id, client_id, role, suites, status, approved_at)
    values (v_user, v_client, r.role, r.suites, 'active', now())
    on conflict (user_id, client_id) do update
      set role = excluded.role, suites = excluded.suites, status = 'active', approved_at = now();
  end loop;

  -- approved_by = the bank head, where the head exists
  for r in select c.id as client_id, p.user_id as head_id
           from clients c join memberships m on m.client_id = c.id and m.role = 'client_admin'
           join profiles p on p.user_id = m.user_id
  loop
    update memberships set approved_by = r.head_id where client_id = r.client_id and approved_by is null;
  end loop;

  -- platform admin: flag only, no membership
  update profiles set platform_admin = true, status = 'active', display_name = 'PF Platform Admin'
   where email = 'platform@intellect.test';
end $$;

-- -------------------------------------------------------------- C. cases --
delete from decisions  where case_id in (select id from cases where is_sample);
delete from agent_runs where case_id in (select id from cases where is_sample);
delete from cases where is_sample;

with b as (select id, slug, currency, country_code from clients),
     u as (select user_id, email from profiles)
insert into cases (client_id, reference, suite, status, classification, disputed_total, currency, recommended_refund, decided_refund,
                   country_code, assigned_to, created_via, is_sample, details, summary, opened_at, closed_at)
select b.id, x.reference, 'fraud', x.status, x.classification, x.disputed_total, b.currency, x.recommended_refund, x.decided_refund,
       b.country_code, (select user_id from u where email = x.assignee), 'sample', true, x.details::jsonb, x.summary,
       now() - x.age, case when x.status = 'closed' then now() - x.age + interval '2 days' end
from (values
-- ---------------------------------------------------------------- demo-za
('demo-za','ZA-51204','open',null,6390.00,null,null,'handler.fraud@demo-za.test', interval '1 day',
 'Sipho Ndlovu reports three online purchases he did not make after entering his card details on a phishing site that copied the bank SMS. Card blocked. ECI 07: 3DS attempted, not completed.',
 '{"persona":"P1","region_code":"AFR-SA","customer":{"ref":"CUST-ZA-8841","name":"Sipho Ndlovu","segment":"retail","tenure_months":38,"vulnerable":false,"contact":{"phone":"+27 82 000 0001"}},
   "card":{"last4":"4421","type":"debit","network":"visa","product":"Gold Cheque Account · Visa Gold Debit","status":"blocked"},
   "fraud":{"type":"card-not-present","channel":"phishing site","urgency":"Medium","recognised":false,"eci":"07","three_ds":"attempted, not completed","expected":"chargeback; Section 29 NCA: bank owes customer"},
   "transactions":[{"id":"t1","at":"2026-11-15T21:14:00Z","amount":2400.00,"merchant":"SoftStore Online (US)","channel":"ecom","disputed":true},
                   {"id":"t2","at":"2026-11-15T21:21:00Z","amount":890.00,"merchant":"SoftStore Online (US)","channel":"ecom","disputed":true},
                   {"id":"t3","at":"2026-11-15T21:40:00Z","amount":3100.00,"merchant":"GameKeys EU","channel":"ecom","disputed":true}],
   "timeline":[{"at":"2026-11-15T20:50:00Z","kind":"sms_phishing","title":"Customer taps link in SMS with spoofed sender id"},
               {"at":"2026-11-16T07:30:00Z","kind":"report","title":"Customer reports by phone next morning"}],
   "report":{"via":"call","reported_at":"2026-11-16T07:30:00Z","authorised_by_customer":false,"notes":"Customer entered card number and CVV on a site that looked like the bank."}}'),
('demo-za','ZA-51890','in_progress','fraud',135500.00,135500.00,null,'senior@demo-za.test', interval '3 days',
 'Andile Khumalo installed a trojanised banking app from a link; attacker took remote control and made high-value purchases with the card. Amount above the handler limit; escalated at the Customer Position gate.',
 '{"persona":"P2","region_code":"AFR-SA","customer":{"ref":"CUST-ZA-9120","name":"Andile Khumalo","segment":"premier","tenure_months":72,"vulnerable":false,"contact":{"phone":"+27 82 000 0002"}},
   "card":{"last4":"7733","type":"debit","network":"visa","product":"Premier Cheque Account · Visa Platinum Debit","status":"blocked"},
   "fraud":{"type":"remote-access malware","channel":"trojanised app","urgency":"High","recognised":false,"eci":"05","three_ds":"completed from compromised device","expected":"recoverable; refund above handler limit → senior"},
   "transactions":[{"id":"t1","at":"2026-11-13T11:02:00Z","amount":48500.00,"merchant":"LuxWatch Online","channel":"ecom","disputed":true},
                   {"id":"t2","at":"2026-11-13T11:19:00Z","amount":87000.00,"merchant":"Crypto Exchange ZA","channel":"ecom","disputed":true}],
   "timeline":[{"at":"2026-11-12T19:00:00Z","kind":"app_install","title":"Side-loaded app from WhatsApp link"},
               {"at":"2026-11-13T12:10:00Z","kind":"report","title":"Customer reports after push notification"}],
   "report":{"via":"branch","reported_at":"2026-11-13T12:10:00Z","authorised_by_customer":false,"notes":"Phone screen moved on its own during the purchases."}}'),
('demo-za','ZA-52377','closed','genuine',429.00,0.00,0.00,'handler.fraud@demo-za.test', interval '6 days',
 'Nomvula Dlamini disputed a R429 debit that turned out to be the annual renewal of a streaming mandate she set up last year. Recognised at the Case Summary stage; closed as genuine.',
 '{"persona":"P3","region_code":"AFR-SA","customer":{"ref":"CUST-ZA-7310","name":"Nomvula Dlamini","segment":"retail","tenure_months":15,"vulnerable":false,"contact":{"phone":"+27 82 000 0003"}},
   "card":{"last4":"1098","type":"debit","network":"visa","product":"Easy Cheque Account · Visa Debit","status":"active"},
   "fraud":{"type":"recurring mandate","channel":"subscription renewal","urgency":"Low","recognised":true,"eci":null,"three_ds":"n/a (merchant-initiated)","expected":"deflected: customer recognises the mandate"},
   "transactions":[{"id":"t1","at":"2026-11-09T03:00:00Z","amount":429.00,"merchant":"StreamBox annual","channel":"recurring","disputed":true}],
   "timeline":[{"at":"2025-11-09T10:00:00Z","kind":"mandate","title":"Annual mandate set up by customer"},{"at":"2026-11-10T08:00:00Z","kind":"report","title":"Customer reports via app"}],
   "report":{"via":"app","reported_at":"2026-11-10T08:00:00Z","authorised_by_customer":true,"notes":"Did not remember the subscription."}}'),
-- ---------------------------------------------------------------- demo-in
('demo-in','IN-70311','open',null,42700.00,null,null,'handler.fraud@demo-in.test', interval '1 day',
 'Priya Sharma received a call from someone posing as an RBI officer and shared the OTP under pressure. Two card transactions followed. Reported the same day, inside the RBI 3-working-day window.',
 '{"persona":"P1","region_code":"APAC-IN","customer":{"ref":"CUST-IN-5521","name":"Priya Sharma","segment":"retail","tenure_months":44,"vulnerable":false,"contact":{"phone":"+91 98 0000 0001"}},
   "card":{"last4":"6612","type":"debit","network":"visa","product":"Savings Account · Visa Classic Debit","status":"blocked"},
   "fraud":{"type":"vishing","channel":"phone call, OTP shared","urgency":"High","recognised":false,"was_otp_completed":true,"mobile_registered":true,"reported_within_days":0,"expected":"RBI tier: same-day report; liability capped (₹10,000) or zero depending on negligence finding"},
   "transactions":[{"id":"t1","at":"2026-11-17T14:05:00Z","amount":18500.00,"merchant":"MobiRecharge Wallet","channel":"ecom","disputed":true},
                   {"id":"t2","at":"2026-11-17T14:11:00Z","amount":24200.00,"merchant":"GiftCards India","channel":"ecom","disputed":true}],
   "timeline":[{"at":"2026-11-17T13:50:00Z","kind":"vishing_call","title":"Caller claims RBI KYC check, asks for OTP"},{"at":"2026-11-17T16:30:00Z","kind":"report","title":"Customer reports at branch same day"}],
   "report":{"via":"branch","reported_at":"2026-11-17T16:30:00Z","authorised_by_customer":false,"notes":"Caller knew her name and last 4 digits."}}'),
('demo-in','IN-70588','in_progress','fraud',96300.00,96300.00,null,'senior@demo-in.test', interval '4 days',
 'Rahul Verma''s card was cloned at a compromised ATM and used abroad without OTP. Zero-liability case under RBI rules; refund above the handler limit, escalated at the Customer Position gate.',
 '{"persona":"P2","region_code":"APAC-IN","customer":{"ref":"CUST-IN-6190","name":"Rahul Verma","segment":"salaried","tenure_months":60,"vulnerable":false,"contact":{"phone":"+91 98 0000 0002"}},
   "card":{"last4":"3307","type":"debit","network":"visa","product":"Salary Account · Visa Platinum Debit","status":"blocked"},
   "fraud":{"type":"card cloning","channel":"skimmed card used overseas","urgency":"High","recognised":false,"was_otp_completed":false,"mobile_registered":true,"reported_within_days":1,"expected":"zero liability (no customer involvement); chargeback; refund above handler limit → senior"},
   "transactions":[{"id":"t1","at":"2026-11-14T02:10:00Z","amount":41300.00,"merchant":"Electronics Mall (Dubai)","channel":"pos","disputed":true},
                   {"id":"t2","at":"2026-11-14T02:35:00Z","amount":55000.00,"merchant":"Gold Souk Jewellers (Dubai)","channel":"pos","disputed":true}],
   "timeline":[{"at":"2026-11-10T18:00:00Z","kind":"atm_use","title":"Customer used a third-party ATM later found skimmed"},{"at":"2026-11-14T09:00:00Z","kind":"report","title":"Customer reports after SMS alerts"}],
   "report":{"via":"call","reported_at":"2026-11-14T09:00:00Z","authorised_by_customer":false,"notes":"Card physically with customer in Pune during the transactions."}}'),
('demo-in','IN-70742','closed','genuine',1299.00,0.00,0.00,'handler.fraud@demo-in.test', interval '7 days',
 'Ananya Iyer disputed a ₹1,299 subscription renewal. OTP log shows she approved the original mandate; recognised, closed as genuine.',
 '{"persona":"P3","region_code":"APAC-IN","customer":{"ref":"CUST-IN-7044","name":"Ananya Iyer","segment":"retail","tenure_months":22,"vulnerable":false,"contact":{"phone":"+91 98 0000 0003"}},
   "card":{"last4":"8851","type":"credit","network":"visa","product":"Visa Signature Credit Card","status":"active"},
   "fraud":{"type":"recurring mandate","channel":"subscription renewal","urgency":"Low","recognised":true,"was_otp_completed":true,"mobile_registered":true,"reported_within_days":2,"expected":"deflected: customer recognises the mandate"},
   "transactions":[{"id":"t1","at":"2026-11-08T05:00:00Z","amount":1299.00,"merchant":"FitApp Premium (annual)","channel":"recurring","disputed":true}],
   "timeline":[{"at":"2025-11-08T10:00:00Z","kind":"mandate","title":"e-mandate approved with OTP"},{"at":"2026-11-10T11:00:00Z","kind":"report","title":"Customer reports via app"}],
   "report":{"via":"app","reported_at":"2026-11-10T11:00:00Z","authorised_by_customer":true,"notes":"Thought the app was uninstalled."}}'),
-- ---------------------------------------------------------------- demo-uk
('demo-uk','UK-30115','open',null,785.00,null,null,'handler.fraud@demo-uk.test', interval '1 day',
 'James Mitchell lost his card; four contactless purchases were made the same afternoon, none with SCA. Reported the next day. PSR 2017 Reg 77: bank liable beyond the £35 cap unless gross negligence.',
 '{"persona":"P1","region_code":"EUR-UK","customer":{"ref":"CUST-UK-2210","name":"James Mitchell","segment":"retail","tenure_months":96,"vulnerable":false,"contact":{"phone":"+44 7700 000001"}},
   "card":{"last4":"5540","type":"debit","network":"visa","product":"Current Account · Visa Debit","status":"blocked"},
   "fraud":{"type":"lost or stolen card","channel":"contactless","urgency":"Medium","recognised":false,"sca_applied":false,"section_75_eligible":false,"expected":"bank liable (no SCA); customer liability £35 at most"},
   "transactions":[{"id":"t1","at":"2026-11-16T14:05:00Z","amount":85.00,"merchant":"Corner Shop","channel":"contactless","disputed":true},
                   {"id":"t2","at":"2026-11-16T14:40:00Z","amount":120.00,"merchant":"Sports Direct","channel":"contactless","disputed":true},
                   {"id":"t3","at":"2026-11-16T15:10:00Z","amount":240.00,"merchant":"Currys","channel":"pos","disputed":true},
                   {"id":"t4","at":"2026-11-16T15:55:00Z","amount":340.00,"merchant":"Argos","channel":"pos","disputed":true}],
   "timeline":[{"at":"2026-11-16T13:00:00Z","kind":"card_lost","title":"Card lost on train"},{"at":"2026-11-17T09:15:00Z","kind":"report","title":"Customer reports after seeing statement"}],
   "report":{"via":"app","reported_at":"2026-11-17T09:15:00Z","authorised_by_customer":false,"notes":"PIN never shared; two purchases above contactless limit were PIN-less."}}'),
('demo-uk','UK-30298','in_progress','fraud',2450.00,2450.00,null,'senior@demo-uk.test', interval '3 days',
 'Sarah Thompson entered credit-card details on a phishing site; a £2,450 online purchase followed with ECI 07 and no SCA. Section 75 eligible. Above the handler limit; escalated at the Customer Position gate.',
 '{"persona":"P2","region_code":"EUR-UK","customer":{"ref":"CUST-UK-3388","name":"Sarah Thompson","segment":"retail","tenure_months":50,"vulnerable":false,"contact":{"phone":"+44 7700 000002"}},
   "card":{"last4":"9021","type":"credit","network":"visa","product":"Visa Rewards Credit Card","status":"blocked"},
   "fraud":{"type":"card-not-present","channel":"phishing site","urgency":"High","recognised":false,"eci":"07","sca_applied":false,"section_75_eligible":true,"expected":"chargeback + Section 75; refund above handler limit → senior"},
   "transactions":[{"id":"t1","at":"2026-11-14T20:30:00Z","amount":2450.00,"merchant":"TechDeals Outlet","channel":"ecom","disputed":true}],
   "timeline":[{"at":"2026-11-14T20:05:00Z","kind":"phishing","title":"Customer enters details on a fake parcel-fee page"},{"at":"2026-11-15T08:00:00Z","kind":"report","title":"Customer reports by phone"}],
   "report":{"via":"call","reported_at":"2026-11-15T08:00:00Z","authorised_by_customer":false,"notes":"Thought she was paying a £1.99 redelivery fee."}}'),
('demo-uk','UK-30406','closed','genuine',160.00,0.00,0.00,'handler.fraud@demo-uk.test', interval '8 days',
 'David Okafor was charged twice by a restaurant. SCA was applied to the first payment; the second was a merchant duplicate. Recognised as own purchase, merchant refund requested, closed as genuine.',
 '{"persona":"P3","region_code":"EUR-UK","customer":{"ref":"CUST-UK-4475","name":"David Okafor","segment":"retail","tenure_months":30,"vulnerable":false,"contact":{"phone":"+44 7700 000003"}},
   "card":{"last4":"1174","type":"debit","network":"visa","product":"Current Account · Visa Debit","status":"active"},
   "fraud":{"type":"duplicate charge","channel":"pos","urgency":"Low","recognised":true,"sca_applied":true,"section_75_eligible":false,"expected":"deflected: merchant dispute, not fraud"},
   "transactions":[{"id":"t1","at":"2026-11-08T20:10:00Z","amount":80.00,"merchant":"The Olive Tree","channel":"pos","disputed":false},
                   {"id":"t2","at":"2026-11-08T20:11:00Z","amount":80.00,"merchant":"The Olive Tree","channel":"pos","disputed":true}],
   "timeline":[{"at":"2026-11-09T10:00:00Z","kind":"report","title":"Customer reports via app"}],
   "report":{"via":"app","reported_at":"2026-11-09T10:00:00Z","authorised_by_customer":true,"notes":"Only one meal."}}')
) as x(slug, reference, status, classification, disputed_total, recommended_refund, decided_refund, assignee, age, summary, details)
join b on b.slug = x.slug;

-- ------------------------------------------------ D. after 002_product.sql --
-- Stage columns for the seeded states. Run only once cases.stage exists.
update cases set stage = 0, stage_status = 'idle',      region_code = details->>'region_code', channel = details->'fraud'->>'channel', urgency = details->'fraud'->>'urgency', reported_at = (details->'report'->>'reported_at')::timestamptz where is_sample and status = 'open';
update cases set stage = 4, stage_status = 'escalated', region_code = details->>'region_code', channel = details->'fraud'->>'channel', urgency = details->'fraud'->>'urgency', reported_at = (details->'report'->>'reported_at')::timestamptz where is_sample and status = 'in_progress';
update cases set stage = 2, stage_status = 'closed',    region_code = details->>'region_code', channel = details->'fraud'->>'channel', urgency = details->'fraud'->>'urgency', reported_at = (details->'report'->>'reported_at')::timestamptz where is_sample and status = 'closed';

-- Decisions that explain the seeded states (gates 1-3 approved by the handler, gate 4 escalated).
insert into decisions (client_id, case_id, screen_key, decision_type, recommended, decided, rationale, decided_by, decided_role, decided_at)
select c.client_id, c.id, s.screen_key, 'approve_screen', '{}'::jsonb, '{}'::jsonb, 'Approved (seed)', c.assigned_to, 'case_handler', now() - interval '2 days' + (s.n || ' hours')::interval
from cases c cross join (values (1,'case_summary'),(2,'fraud_assessment'),(3,'recovery_assessment')) as s(n, screen_key)
where c.is_sample and c.status = 'in_progress';

insert into decisions (client_id, case_id, screen_key, decision_type, recommended, decided, rationale, decided_by, decided_role, decided_at)
select c.client_id, c.id, 'customer_position', 'escalate',
       jsonb_build_object('refund', c.recommended_refund), '{}'::jsonb,
       'Refund above my authority limit; escalated to senior', p.user_id, 'case_handler', now() - interval '1 day'
from cases c
join clients cl on cl.id = c.client_id
join memberships m on m.client_id = cl.id and m.role = 'case_handler' and 'fraud' = any(m.suites)
join profiles p on p.user_id = m.user_id
where c.is_sample and c.status = 'in_progress';

insert into decisions (client_id, case_id, screen_key, decision_type, recommended, decided, rationale, decided_by, decided_role, decided_at)
select c.client_id, c.id, 'fraud_assessment', 'approve_screen',
       jsonb_build_object('classification','genuine'), jsonb_build_object('classification','genuine','refund',0),
       'Customer recognised the transaction; closed as genuine', c.assigned_to, 'case_handler', c.closed_at
from cases c where c.is_sample and c.status = 'closed';

-- --------------------------------------- E. case-run limits (needs 002) --
-- handlers 2 runs, seniors 5, heads unlimited; counts start at 0.
update memberships m
   set case_run_limit = case m.role when 'case_handler' then 2 when 'senior_case_handler' then 5 else null end,
       case_runs_used = 0
 where m.client_id in (select id from clients where slug in ('demo-za','demo-in','demo-uk'));
