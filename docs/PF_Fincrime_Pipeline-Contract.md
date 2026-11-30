# PF FinCrime · Card Fraud pipeline contract (mock now, live later)

Milan · 24 Nov 2026 · the one page the backend, the mock data and the screens are built against.

The product runs the six-stage card-fraud chain from the database. In `AGENT_MODE=mock` every agent output
comes from `demo_agent_runs` and each attempt is written to **`demo_case_runs`** (same columns as `agent_runs`);
in `AGENT_MODE=live` Purple Fabric writes `agent_runs`. `agent_runs` belongs to the live agents and their owner's
tests; the mock chain never touches it. Every reader picks the table from `stages.runs_table()`, so screens never
know the difference: they read `cases`, the runs table, `decisions` and the feature tables only.

**Self-healing (mock mode).** A started case whose rows are missing (backend restarted mid-stage, table cleared) is
repaired from `demo_agent_runs` when the queue loads, when the case is opened and in a startup sweep: earlier stages
are restored as succeeded, the current stage is queued again. Decisions are never rebuilt; they are the human record.

## 1. Stages, screens, agents, gates

| Stage | `screen_key` | `agent_key` (DB, kebab) | Suite key (camel) | Gate decided by |
|---|---|---|---|---|
| 1 Case Summary | `gate-1-confirm-intake` | `case-intake`, `recognition-check` | caseIntake, recognitionCheck | case handler |
| 2 Fraud Assessment | `gate-2-confirm-fraud-assessment` | `fraud-assessment` | fraudAssessment | case handler |
| 3 Recovery Assessment | `gate-3-confirm-recovery-routes` | `transaction-classification`, `funds-trace` | transactionClassification, fundsTrace | case handler |
| 4 Customer Position | `gate-4-customer-position` | `shadow-credit` | shadowCredit | handler up to `handler_limit`, senior up to `senior_limit`, client admin any |
| 5 Recovery Actions | `gate-5-send-recovery-actions` | `chargeback-preparation`, `recall-and-repatriation` | chargebackPreparation, recallRepatriation | case handler |
| 6 Obligations and Closure | `gate-6-confirm-obligations-and-documents` | `obligation-check`, `document-generator` | obligationCheck, documentGenerator | senior case handler or client admin |

`message-composer` is UI only (customer drafts after a gate). Camel to kebab: `caseIntake` ↔ `case-intake`,
`recallRepatriation` ↔ `recall-and-repatriation`; everything else is a plain case change.

**Case columns driven by the chain:** `stage` (0 = not started, 1..6), `stage_status` in
`idle | running | awaiting_gate | escalated | stopped | closed`, `status` (`open` → `in_progress` on start →
`decided` at the last gate, `closed` when a recognised case is deflected at gate 1), `classification`
(`genuine` when deflected, `fraud` after gate 2), `recommended_refund` (from Shadow Credit),
`decided_refund` (gate 4), `escalated_to`, `closed_at`.

**Gate rules (backend, `pipeline.gate`):**

1. The case must be `awaiting_gate` at that stage (or `escalated` and the caller may take escalations).
2. One `decisions` row is inserted: `decision_type` = `approve_screen | override_screen | escalate`,
   `screen_key`, `recommended` = the stage agents' `recommendation` objects, `decided` = `{action, stage, decided_refund?}`,
   `rationale` (mandatory), `decided_role`.
3. `escalate` → `stage_status = 'escalated'`. `take` (senior+) → `assigned_to = me`, back to `awaiting_gate`.
4. Approve or override at stage 1 of a recognised case (`recognition-check.earlyExit = true`) → `status='closed'`,
   `classification='genuine'`, `stage_status='closed'`.
5. Otherwise stage < 6 → queue the next stage's rows (`pipeline.queue_stage`), run them in the background,
   then `awaiting_gate`. Stage 6 → `status='decided'`, `stage_status='closed'`, `closed_at=now()`.
6. Facts copied to columns when a stage finishes: stage 2 `classification='fraud'`; stage 4
   `recommended_refund = shadow-credit.recommendation.refundAmount`; gate 4 `decided_refund`.

**Other actions:** `start` (spends one case run, stage 1), `rerun/{agent_key}` (one new `agent_runs` row,
attempt + 1, from the same demo row), `stop` (queued/running rows → `cancelled`, `stage_status='stopped'`),
`reset` (deletes the case's `agent_runs`, `decisions`, counterparty requests and updates; stage 0 idle;
does not give the case run back).

## 2. Mock rows (`db/mock/<persona>_stages.json`)

A list of run dicts, one per agent, all six stages:

```json
{"persona_id": "SA-002", "case_reference": "CASE-PQR-51890", "stage": 3, "screen_key": "gate-3-confirm-recovery-routes",
 "agent_key": "funds-trace", "attempt": 1, "status": "succeeded", "output": { ... }, "output_text": "one paragraph",
 "citations": [{"claim": "...", "source": "counterparty_chain", "location": "A"}], "model": "mock (rules over the bundle)", "seconds": 5}
```

Every `output` carries the envelope the suite already renders: `agent` (kebab key), `status: "completed"`,
`caseRef`, `regionCode`, `applicability: "applicable" | "not-applicable"`, `recommendation: {action, reason}`,
`materialGaps: []`, `humanGate: {gateId: <screen_key>, status: "awaiting-review", required: true, requiredRole}`.
When `applicability` is `not-applicable` (Chargeback Preparation on a non-recoverable case) add `reason` and
`blocked: true`; the suite shows "Gate closed".

Agent-specific fields. The first group is what Maseko's renderers read today (`frontend/src/lib/agentReports.js`),
the second group (bold) is what the V2 features read.

| Agent | Renderer fields | Feature fields |
|---|---|---|
| case-intake | `customer{fullName, cardEnding, verifiedContact}`, `reportedEvent{reportedTotal{amount,currency}, reportedCount, customerPosition, compromiseDisclosure{...}, knownTimeline[]}`, `caseScope{includedItems[{transactionRef, amount}], excludedItems[{transactionRef, reason}]}`, `containmentAlreadyCompleted[]`, `urgency{level, reason}`, `vulnerability{flagged, indicators[]}` | **`keyEvents[{at, sourceTable, recordId, lane, title, reason}]`** (F1) |
| recognition-check | `recognitionResult: match | no-match | human-review-required`, `confidence{basis}`, `historyWindow{from, to, transactionRowsReviewed}`, `merchantChecks[{transactionRef, merchant, reason, valueComparedWithPriorMaximum{...}}]` | **`items[{transactionRef, recognised, result, checks[], evidence[{sourceTable, recordId, fact}]}]`, `earlyExit`, `baseline{...}`** |
| fraud-assessment | `classification{fraudType, channel}`, `compromiseExtent{label, plainEnglish}`, `containment{recommendedActions[{action, status}]}`, `bankControlAssessment` | **`keyEvents[]`** (same shape; the moments that prove the method, e.g. SIM swap before reset), **`criminalReportIndicator`**, **`containmentTier`** |
| transaction-classification | `rail`, `summary{schemeCondition, route: recoverable | not-recoverable | mixed}`, `items[{transactionRef, merchant, eciPresented, threeDSStatus, cavvPresent, plainEnglish, recoverability{route, filingDeadline}}]` | same `items[]` (F2 chargeback windows) |
| funds-trace | `recoveryPosition{potentiallyRecoverable, currency}`, `items[{transactionRef, arn, amount, movementPath[]}]`, `counterparties[{name, type}]`, `timeCriticalityRanking[{counterpartyRef, rank, reason}]` | **`hops[{hopId, fromNode, toNode, toType: merchant | bank | casp | wallet | mule, amount, currency, at, authRefs[], institution, accountRef, knownSoFar: true/false, recommendedAction: block | recall | hold | chargeback | letter, windowClosesAt, sourceTable, recordId}]`**, **`nodes[{id, label, type, institution}]`** (F2) |
| shadow-credit | `recommendation{decision, refundAmount, action, reason}`, `eligibilityAssessment{eligible, grossNegligenceExclusionEngaged, grossNegligenceReason}`, `counterArgument{position, response}`, `valueAndAuthority{policyBand, approvalRole}` | `exclusions[]` |
| chargeback-preparation | `summary{chargebackCount, chargebackTotal{amount}}`, `chargebacks[{chargebackRef, merchant, amount, scheme, condition, packStatus, filingDeadline, daysRemainingAtPreparation, evidencePack[]}]` | same |
| recall-and-repatriation | `recoveryPosition{potentiallyRecoverable, currency}`, `routeOwner`, `recallItems[{transactionRef, status}]`, `caspHoldRequests[{provider, amount, status}]`, `counterpartyBankRequests[{bank, amount, status}]`, `blockingActionsOnFNB[]` | **`requests[{hopId, action, counterparty, channel: email | portal | api, status: draft | requested | held | returned | declined | moved-on, windowClosesAt, replyRef}]`**, **`replies[{replyId, hopId, senderVerified, quarantined, parsedStatus, note}]`** (F2) |
| obligation-check | `summary{owed, verifyFirst, notOwed, notInForce}`, `obligations[{instrument, status: owed | not-owed | verify-first | not-in-force, reason, owner, deadline}]`, `communicationRestriction{tippingOff, reason}`, `voluntaryCriminalComplaint{status, reason, humanDecisionRequired}`, `openEscalations[]` | **`instruments[{code, name, owed: yes | no | verify, deadlineAt, reason, signerRole, tippingOffRisk}]`** (F3) |
| document-generator | `summary{documentCount, readyCount, blockedCount}`, `documents[{documentRef, template{id, name}, title, status: ready-for-human-review | blocked | approved-confirmed, bindings[], blockReasons[]}]` | **`documents[].instrumentCode`, `documents[].bodyMarkdown`, `documents[].facts[{placeholder, sourceTable, recordId}]`, `documents[].missingFields[]`, `documents[].deadlineAt`** (F3) |

Rule for the mock: every amount, reference, time and merchant comes from the bundle. Narrative text may be
written by hand per archetype, never numbers.

### 2.1 Demo decisions (`db/mock/<persona>_decisions.json`)

What a handler would decide at each gate, used by `load_personas.py --replay <persona>` to fast-forward a
case to a chosen stage (for F3/F4 demos and for screenshots):

```json
[{"stage": 1, "action": "approve", "rationale": "Scope confirmed from the call note; containment done.", "decided_role": "case_handler"}, ...]
```

### 2.2 Counterparty replies (`db/mock/<persona>_counterparty_replies.json`)

Canned replies the desk simulator returns per hop, in the order a real desk would send them:

```json
[{"hopId": "H-A", "delaySeconds": 8, "sender": "recalls@cpb-a.example", "senderName": "Counterparty Bank A recalls desk",
  "subject": "RE: Recall request CASE-PQR-51890", "body": "... we have placed a hold on ZAR 46,500 ...", "attachment": null}]
```

The bundle's own `counterparty_replies` rows (including the prompt-injection one in SA-002 and SA-004) are
always included, with their real sender address so verification fails as it should.

## 3. Tables added (`db/006_money_trail.sql`)

| Table | Purpose | Columns |
|---|---|---|
| `counterparties` | per-bank directory of desks we talk to; verification and routing are data | `id, client_id, name, type (bank, merchant, acquirer, casp, scheme, police, telco, registry), rail, contact_email, verified_domains text[], portal_url, region_code, notes, created_at` |
| `counterparty_requests` | one outbound request per hop (the only way money-trail status becomes `requested`) | `id, client_id, case_id, hop_id, counterparty_id, counterparty_name, action, channel (email, portal, api, manual), subject, body, status (draft, sent, replied, closed), thread_key, sent_by, sent_at, created_at` |
| `counterparty_updates` | every inbound reply, raw and append-only, whatever the source | `id, client_id, case_id, hop_id, request_id, source (email, upload, simulator, api), received_at, sender, sender_name, sender_verified bool, verification jsonb, subject, raw_text, attachment_name, attachment_text, parsed jsonb, parse_model, status (proposed, confirmed, rejected, quarantined), confirmed_by, confirmed_at, note, created_at` |

`parsed` = `{status: held | returned | declined | moved-on | no-funds | unclear, amountHeld, amountReturned, onwardTo, onwardAmount, reference, confidence, summary}`.
A hop's live status = latest **confirmed** update, else `requested` when a request was sent, else the
recommended action from Funds Trace with status `identified`.

RLS: same policy as `case_sources` (bank sees its own rows).

## 4. API

All under `/api/cases/{id}` where `{id}` is the uuid or the reference. Permission checks use `deps.auth.can`.

| Method, path | Does | Returns |
|---|---|---|
| `GET /api/cases?suite=fraud&include=state` | list, plus per case the latest run per agent (`runs[]` with `output`) and `decisions[]` | `{cases:[{...case, customer_name, persona_id, archetype, runs, decisions, allowed}]}` |
| `GET /{id}` | one case, runs, decisions, pipeline, allowed | unchanged plus `customer_name`, `persona_id`, `archetype` |
| `POST /{id}/start` | spend a case run, stage 1 | `{stage, runs, case_runs_left}` |
| `POST /{id}/gate` `{screen_key, action, rationale, decided_refund?}` | section 1 rules | `{stage, stage_status, status, decision_id, next_runs[]}` |
| `POST /{id}/take` | senior takes an escalated case | `{stage_status}` |
| `POST /{id}/rerun/{agent_key}` | one more attempt of one agent | `{run_id}` |
| `POST /{id}/stop` | cancel the running stage | `{stage_status}` |
| `POST /{id}/reset` | back to not started | `{stage: 0}` |
| `GET /{id}/timeline` | F1: `headline{main, rest, span_label}`, `lane_counts`, `gaps[]` with `from_short`/`to_short`, events with `source_system`, `evidence_id`, `short` and `relied_on_by[]` on key events | |
| `GET /{id}/money-trail` | F2: `nodes[]`, `hops[]` (each with `status`, `statusSource`, `request`, `updates[]`, `window{closesAt, hoursLeft, closing}`), `totals{disputed, secured, recoverable, unlikely, currency}`, `alerts[]`, `directory[]` | |
| `POST /{id}/money-trail/hops/{hop}/request` `{channel, subject, body, counterparty_id?}` | a person sends the request; stored, emailed when SMTP is configured, else sandbox | request row |
| `POST /{id}/money-trail/hops/{hop}/upload` `{sender, received_at, subject, text, attachment_name?, attachment_text?}` | manual upload of a reply (pasted email or file text) → parsed → `proposed` | update row |
| `POST /{id}/money-trail/hops/{hop}/simulate` | demo desk: next canned reply for the hop, through the same inbound path | update row |
| `POST /{id}/money-trail/updates/{uid}/confirm` `{note?}` / `.../reject` | the human confirms the parsed status, or rejects it | update row |

Inbound path, one function for every source (`services/inbox.py: ingest(...)`): verify sender against the
directory (`sender_verified`, with the reason in `verification`), parse (rule-based today, the Recall and
Repatriation agent later), store as `proposed`, or `quarantined` when the sender fails verification or the
text asks for card data or instructions. Nothing changes a hop until a person confirms.

### 4.1 Money trail, recovery layer (24 Nov)

`GET /{id}/money-trail` also returns `race` (recoverable_now, in_6h, in_24h, in_72h, curve[13], secured, biggest_drop), `actions[]` (rank, hopId, action, kind send | chase | file, amount_open, expected_now, hours_left, due_by, reason, counterparty_name, done), `exposure` (bank, customer, undecided, rule) and `pack` (ready[], drafts[]); each hop carries `likelihood_now`, `expected_now`, `curve`, `exposure{bearer, share_bank, share_customer, rule, basis}`, `hours_since_left`. `POST /{id}/money-trail/pack {rationale, hops?}` sends every ready request under one pack id and records one `approve_screen` decision on `gate-5-send-recovery-actions`. Rules live in `backend/app/services/recovery.py` and are the demo stand-in for curves learned from recall outcomes.

### 4.2 Obligations documents (F3, 24 Nov)

Tables `case_obligations`, `documents`, `document_versions`, `document_comments`, `document_events` (`db/010_documents.sql`), filled from the Obligation Check `instruments[]` and Document Generator `documents[]` outputs when stage 6 finishes. `GET /{id}/obligations` (provisional statutory clocks before stage 6, instruments and documents after), `GET/PUT /api/documents/{doc}`, `POST .../comments`, `POST .../review {action: submit | approve | return | reject | send, note}` (signer role from the instrument; customer and counterparty letters must pass the tipping-off check before approval), `GET /api/obligations` (bank-wide centre). Deadlines count business days on the region's calendar (`services/calendar.py`).

## 5. What the suite store does with it (`frontend/src/store/caseStore.js`)

The store no longer runs agents. It mirrors the database:

| Store field | From |
|---|---|
| persona `id` | `cases.reference`; `customer` from `customer_name`; `tag` from region; `amount`, `channel` from the case row until Case Intake says otherwise |
| `p.a[camelKey]` | latest run per agent → `formatAgentData(camelKey, output)` plus `rawText`, `completedAt`, `elapsedSeconds`, `isFallback`, `filesUsed = citations sources` |
| `agentStatus[camelKey]` | run status: queued/running → `running`; succeeded → `done`, or `blocked` when `output.blocked`; failed/cancelled → `done` with `isFallback` |
| `screenIdx` | `max(stage - 1, 0)` |
| `gates[i]`, `gateApprover[i]`, `gateDecidedAt[i]`, `gateReason[i]` | decisions by `screen_key` (approve_screen → approve, override_screen → override, escalate → escalate) |
| `closed`, `escalated`, `escalatedAt`, `stopped` | `status in (decided, closed)`, `stage_status = escalated`, `stage_status = stopped` |
| `p.recognised`, `p.classification`, `p.mule`, `p.casp`, `p.str`, `p.vulnerable` | derived from outputs (recognition-check.earlyExit, transaction-classification.summary.route, funds-trace.hops toType, obligation-check instruments owed, case-intake vulnerability) |
| `allowed` | from the API; GatePanel uses `allowed.gates[n]` instead of `user.rank` |

Actions call the API and reload: `startCaseIfNew` → start; `handleGate` → gate; `rerunAgent` → rerun;
`stopCase` → stop; `rerunEntireCase` → reset then start. While any case has queued or running rows the store
polls the list every 3 s, otherwise every 30 s. Customer-message drafts stay in the browser (Message Composer
is UI only) until the messages table lands.
