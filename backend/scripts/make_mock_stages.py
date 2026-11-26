"""Build the mock agent outputs for every stage of one persona, plus the review page.

    python scripts/make_mock_stages.py SA-002          one persona
    python scripts/make_mock_stages.py --all           SA-001 .. SA-005
    python scripts/make_mock_stages.py --all --check   build, then run the consistency checks

Reads  ../../reference/Mock Data/Mock-Data_15-Personas/mock-data/<persona>.json
       db/mock/<persona>_case-intake_real.json        (a real Case Intake output, if present)
       db/mock/<persona>_extra_logs.json              (supplementary device/OTP/SCA/SMS logs from make_extra_logs.py, if present)
Writes db/mock/<persona>_stages.json                  (one run dict per agent per stage, contract section 2)
       db/mock/<persona>_decisions.json               (contract 2.1)
       db/mock/<persona>_counterparty_replies.json    (contract 2.2)
       ../../docs/plan/mock/<persona>_Mock-Chain.html (review page)

Rules, not invention: every amount, reference, time and merchant comes from the bundle.
Narrative sentences are written per archetype; the numbers inside them are formatted
from the bundle records. Recognised cases (recognition-check.earlyExit) stop after
stage 1, the way the gate rules stop them.
"""
from __future__ import annotations

import html
import json
import re
import sys
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from load_personas import extra_records, records  # noqa: E402  (same flattening the loader uses for case_sources)

REPO = HERE.parent.parent                                   # code/pf-fincrime
ROOT = REPO.parent.parent                                   # d:/Milan/FinCrime
BUNDLES = ROOT / "reference" / "Mock Data" / "Mock-Data_15-Personas" / "mock-data"
MOCK_DIR = REPO / "db" / "mock"
DOC_DIR = ROOT / "docs" / "plan" / "mock"

SCREENS = {1: "gate-1-confirm-intake", 2: "gate-2-confirm-fraud-assessment", 3: "gate-3-confirm-recovery-routes",
           4: "gate-4-customer-position", 5: "gate-5-send-recovery-actions", 6: "gate-6-confirm-obligations-and-documents"}
AGENTS = {1: ["case-intake", "recognition-check"], 2: ["fraud-assessment"], 3: ["transaction-classification", "funds-trace"],
          4: ["shadow-credit"], 5: ["chargeback-preparation", "recall-and-repatriation"], 6: ["obligation-check", "document-generator"]}
READS = {"case-intake": ["cases", "contact_notes", "customers", "accounts_cards", "card_authorisations", "non_card_payments", "profile_events", "mno_feed_log"],
         "recognition-check": ["cases", "contact_notes", "card_authorisations", "non_card_payments", "statement_history_12m", "recurring_mandates", "mandate_register", "merchant_descriptor_map"],
         "fraud-assessment": ["contact_notes", "card_authorisations", "non_card_payments", "profile_events", "mno_feed_log", "customers"],
         "transaction-classification": ["card_authorisations", "non_card_payments", "cases"],
         "funds-trace": ["card_authorisations", "non_card_payments", "counterparty_chain", "visa_fraud_reports"],
         "shadow-credit": ["cases", "contact_notes", "customers", "card_authorisations", "non_card_payments"],
         "chargeback-preparation": ["card_authorisations", "contact_notes", "visa_fraud_reports"],
         "recall-and-repatriation": ["counterparty_chain", "counterparty_replies", "non_card_payments"],
         "obligation-check": ["cases", "counterparty_chain", "contact_notes", "customers"],
         "document-generator": ["cases", "customers", "contact_notes", "card_authorisations", "non_card_payments", "counterparty_chain"]}
HANDLER_LIMIT = 25000
TZ = "+02:00"

# Obligation instruments for South Africa (code, name). Status rules are in obligation_check().
INSTRUMENTS = [
    ("FIC-S29", "FIC Act section 29 suspicious and unusual transaction report"),
    ("CYBER-S54", "Cybercrimes Act section 54 reporting duty"),
    ("JS2-2024", "Joint Standard 2 of 2024 material cyber incident notification"),
    ("NFO", "National Financial Ombud Scheme Rules complaint handling"),
    ("POPIA-S71", "POPIA section 71 automated decision-making"),
    ("SAPS-VOL", "Voluntary SAPS criminal complaint"),
]


# ----------------------------------------------------------------------------- helpers
def bundle_path(persona: str) -> Path:
    """Persona bundles live in reference/Mock Data; the ZA back-fill bundles (ZA-BF-nn) in db/mock/backfill."""
    p = BUNDLES / f"{persona}.json"
    return p if p.exists() else MOCK_DIR / "backfill" / f"{persona}.json"


def load(persona: str) -> dict:
    return json.loads(bundle_path(persona).read_text(encoding="utf-8"))


def iso(ts: str) -> datetime:
    return datetime.fromisoformat(ts)


def shift(ts: str, **kw) -> str:
    return (iso(ts) + timedelta(**kw)).isoformat()


def day(ts: str) -> str:
    return ts[:10]


def plus_days_date(ts: str, days: int) -> str:
    return (iso(ts) + timedelta(days=days)).date().isoformat()


def business_days(ts: str, n: int) -> str:
    d = iso(ts)
    while n > 0:
        d += timedelta(days=1)
        if d.weekday() < 5:
            n -= 1
    return d.isoformat()


def money(amount, cur="ZAR") -> str:
    return f"{cur} {amount:,.0f}" if float(amount).is_integer() else f"{cur} {amount:,.2f}"


def hhmm(ts: str) -> str:
    return ts[11:16]


def hhmmss(ts: str) -> str:
    return ts[11:19]


class Ctx:
    """Everything the agents read, resolved once per persona."""

    def __init__(self, persona: str, b: dict):
        self.persona, self.b = persona, b
        # narrative branches are written per archetype persona (SA-001 phishing, SA-002 malware, SA-003 recognised, SA-004 SIM swap);
        # a back-fill bundle names the persona whose story it follows in _meta.template
        self.template = b["_meta"].get("template", persona)
        self.c, self.note, self.cust, self.acct = b["cases"], b["contact_notes"], b["customers"], b["accounts_cards"]
        self.case_ref, self.region, self.cur = self.c["case_id"], self.c["region_code"], b["_meta"]["currency"]
        self.auths = {a["auth_ref"]: a for a in b.get("card_authorisations", [])}
        self.ncp = {p["ref"]: p for p in b.get("non_card_payments", [])}
        self.events = {e["event_id"]: e for e in b.get("profile_events", {}).get("events", [])}
        self.chain = b.get("counterparty_chain", [])
        self.items = []
        for i in self.c["reported_items"]:
            if i["ref"] in self.auths:
                a = self.auths[i["ref"]]
                self.items.append({"ref": i["ref"], "kind": "card", "rec": a, "disputed": i["disputed"], "amount": i["amount"], "currency": i["currency"],
                                   "merchant": a["merchant"], "at": a["timestamp"], "table": "card_authorisations", "context": i.get("context")})
            else:
                p = self.ncp[i["ref"]]
                self.items.append({"ref": i["ref"], "kind": "eft", "rec": p, "disputed": i["disputed"], "amount": i["amount"], "currency": i["currency"],
                                   "merchant": p["beneficiary_name"], "at": p["timestamp"], "table": "non_card_payments", "context": i.get("context")})
        self.disputed = [i for i in self.items if i["disputed"]]
        self.total = sum(i["amount"] for i in self.disputed)
        self.first_disputed_at = min(i["at"] for i in self.disputed)
        # record ids exactly as the loader writes them to case_sources
        self.rids: set[tuple[str, str]] = set()
        self.rid_by_obj: dict[int, tuple[str, str]] = {}
        for t, rid, _at, rec in records(b):
            self.rids.add((t, rid))
            self.rid_by_obj[id(rec)] = (t, rid)
        # supplementary logs (db/mock/<persona>_extra_logs.json) land in case_sources too, so key events may cite them
        self.extra: dict[str, list[dict]] = {}
        for t, rid, _at, rec in extra_records(persona):
            self.rids.add((t, rid))
            self.rid_by_obj[id(rec)] = (t, rid)
            self.extra.setdefault(t, []).append(rec)

    def extra_row(self, table: str, **match) -> dict | None:
        """First supplementary row of a table whose fields equal the given values."""
        for r in self.extra.get(table, []):
            if all(r.get(k) == v for k, v in match.items()):
                return r
        return None

    def rid(self, rec: dict) -> tuple[str, str]:
        return self.rid_by_obj[id(rec)]

    def note_rid(self, n: int) -> str:
        return f"{self.note['contact_id']}#{n}"

    def note_at(self, n: int) -> str:
        return f"{day(self.note['start'])}T{self.note['running_note'][n - 1]['time']}:00{TZ}"

    def event(self, event_type: str, note_contains: str | None = None) -> dict | None:
        for e in self.events.values():
            if e["event_type"] == event_type and (note_contains is None or note_contains in (e.get("note") or "")):
                return e
        return None

    def statement_answer(self, fragment: str) -> str | None:
        for s in self.note["customer_statements"]:
            if fragment.lower() in s["question"].lower():
                return s["answer"]
        return None

    def filing_deadline(self, item: dict) -> str | None:
        return plus_days_date(item["at"], 120) if item["kind"] == "card" else None

    def route(self, item: dict) -> str:
        """Visa 10.4 is available for ECI 07 or for ECI 05 without a CAVV; an EFT has no scheme route."""
        if item["kind"] != "card":
            return "recall"
        a = item["rec"]
        if a["eci_presented"] == "05" and a.get("cavv"):
            return "not-recoverable"
        return "recoverable"


def gate(ctx: Ctx, stage: int, role: str = "case-handler") -> dict:
    return {"gateId": SCREENS[stage], "status": "awaiting-review", "required": True, "requiredRole": role}


def envelope(ctx: Ctx, agent: str, stage: int, rec: dict, role: str = "case-handler", applicability: str = "applicable") -> dict:
    return {"agent": agent, "status": "completed", "caseRef": ctx.case_ref, "regionCode": ctx.region, "customerRef": ctx.cust["customer_id"],
            "applicability": applicability, "recommendation": rec, "materialGaps": [], "humanGate": gate(ctx, stage, role)}


def key_event(at: str, table: str, rid: str, lane: str, title: str, reason: str) -> dict:
    return {"at": at, "sourceTable": table, "recordId": rid, "lane": lane, "title": title, "reason": reason}


# ----------------------------------------------------------------------------- stage 1 · Case Intake
def intake_key_events(ctx: Ctx, real: dict | None) -> list[dict]:
    p, b, note = ctx.template, ctx.b, ctx.note
    key: list[dict] = []
    if p == "SA-001":
        disc = (real or {}).get("reportedEvent", {}).get("compromiseDisclosure", {})
        if disc.get("firstContactAt"):
            key.append(key_event(disc["firstContactAt"], "contact_notes.running_note", ctx.note_rid(2), "Contact", "Phishing SMS received, posing as the bank",
                                 "First contact with the fraudster; it sets the start of the compromise window."))
        if disc.get("customerActionAt"):
            key.append(key_event(disc["customerActionAt"], "contact_notes.running_note", ctx.note_rid(3), "Contact", "Card number, expiry and CVV entered on the fake page",
                                 "The moment the card data left the customer; no app credentials, PIN or OTP were given."))
    if p == "SA-002":
        key.append(key_event(f"2026-11-03T18:40:00{TZ}", "contact_notes.running_note", ctx.note_rid(2), "Contact", "Banking app installed from a search advert on the new handset",
                             "The customer's own account of where the app came from; the entry point for the compromise (note line 08:23, 'at about 18:40')."))
        e = ctx.event("Login", None)
        e = next(x for x in ctx.events.values() if x.get("note", "").startswith("Handset replaced"))
        key.append(key_event(e["timestamp"], "profile_events", e["event_id"], "Profile", f"First login from the new handset {e['device_id']}",
                             "The device that later approved every disputed payment was bound to the profile here."))
    if p == "SA-003":
        m = b["mandate_register"][0]
        key.append(key_event(f"{m['created']}T00:00:00{TZ}", "mandate_register", ctx.rid(m)[1], "Mandate", f"Mandate {m['mandate_id']} created with {m['aggregator']} for {m['underlying_merchant']}",
                             "An active credential-on-file mandate exists for the descriptor the customer did not recognise."))
        key.append(key_event(f"{m['rate_change_notice']['sent']}T00:00:00{TZ}", "mandate_register", ctx.rid(m)[1], "Mandate",
                             f"Rate change notice sent: {money(m['amount_history'][0]['amount'])} to {money(m['amount_history'][-1]['amount'])}",
                             "Explains why the amount differs from the eleven earlier debits."))
    if p == "SA-004":
        f = b["mno_feed_log"][0]
        t, rid = ctx.rid(f)
        key.append(key_event(f["executed_at"], t, rid, "Telco", f"SIM change executed at a {f['executed_channel'].lower()} ({f['operator']})",
                             f"The registered number was taken over here; the ID presented was {f['id_document_presented']}."))
        e = ctx.event("SIM-swap check")
        key.append(key_event(e["timestamp"], "profile_events", e["event_id"], "Profile", "Bank SIM-swap check returned clear",
                             "The check ran before the reset but the operator feed had not yet published the swap."))
        e = ctx.event("Password reset")
        key.append(key_event(e["timestamp"], "profile_events", e["event_id"], "Profile", f"Password reset from unknown device {e['device_id']} with OTP to the registered mobile",
                             "The OTP went to the swapped SIM; from here the profile is in the fraudster's hands."))
        e = ctx.event("Beneficiary added")
        key.append(key_event(e["timestamp"], "profile_events", e["event_id"], "Profile", f"New beneficiary {e['beneficiary_ref']} added from {e['device_id']}",
                             "Set up five minutes before the disputed EFT; the customer says he never created it."))
        key.append(key_event(f["published_to_bank_feed_at"], t, rid, "Telco", f"Operator publishes the SIM change to the bank feed ({f['publication_latency_minutes']} minutes late)",
                             "By then the password reset, the card payment and the EFT had all gone through."))
    if p == "SA-005":
        key.append(key_event(f"{day(note['start'][:10].replace('16', '14', 1))}T16:10:00{TZ}" if False else f"2026-11-14T16:10:00{TZ}", "contact_notes.running_note", ctx.note_rid(2), "Contact", "Customer reports a call from someone posing as the bank's fraud team",
                             "The customer's account of how his card details left him; no bank outbound call exists for that time (outbound_call_log)."))
        for e in ctx.events.values():
            if e["event_type"] == "Payment approval (3DS)":
                key.append(key_event(e["timestamp"], "profile_events", e["event_id"], "Device", f"In-app biometric approval on the customer's registered device {e['device_id']}",
                                     "Each disputed purchase was authenticated on the customer's own known handset; the customer says he approved no prompt."))
        for d in b.get("delivery_confirmations", []):
            t, rid = ctx.rid(d)
            key.append(key_event(d["delivered_at"], t, rid, "Courier", f"{d['merchant']} order delivered to the registered home address, signed {d['received_by'].split('initials ')[-1].rstrip(')')}",
                                 "Goods from a disputed purchase reached the customer's own address and were signed for."))
        for cl in b.get("claim_history_12m", []):
            t, rid = ctx.rid(cl)
            key.append(key_event(f"{cl['closed']}T00:00:00{TZ}", t, rid, "Case", f"Earlier claim {cl['claim_ref']} ({money(cl['amount'])}, {cl['merchant']}) closed as unsupported",
                                 cl["closure_note"] + "."))
    # the moments every case has
    for i in ctx.disputed:
        if i["kind"] == "card":
            a = i["rec"]
            key.append(key_event(a["timestamp"], "card_authorisations", a["auth_ref"], "Payment", f"Disputed authorisation {a['auth_ref']} · {a['merchant']} · {money(a['amount'], a['currency'])}",
                                 f"ECI {a['eci_presented']}, 3DS {a['three_ds_status'].lower()}{', CAVV present' if a.get('cavv') else ', no CAVV'}: liability turns on this authentication data."))
        else:
            pmt = i["rec"]
            key.append(key_event(pmt["timestamp"], "non_card_payments", pmt["ref"], "Payment", f"Disputed EFT {pmt['ref']} · {pmt['beneficiary_name']} at {pmt['beneficiary_bank']} · {money(pmt['amount'], pmt['currency'])}",
                                 f"{pmt['rail']} initiated via {pmt['initiated_via'].lower()}; recall window runs from this moment."))
    alert = ctx.event("Transaction alert dispatch")
    if alert:
        key.append(key_event(alert["timestamp"], "profile_events", alert["event_id"], "Profile", f"Bank sends transaction alerts ({alert['auth_method']}) · {alert['outcome']}",
                             "The bank's first notice to the customer; the gap to the report measures the customer's response."))
    key.append(key_event(note["start"], "contact_notes", note["contact_id"], "Contact", f"Customer calls the {note['channel'].lower().replace('inbound ', '')}",
                         "Report time: the regulatory clocks and the 'reported promptly' test start here."))
    for x in ctx.c["containment_at_intake"]:
        if x["action"] == "card-block":
            e = next((v for v in ctx.events.values() if v.get("profile_change") == "Card blocked"), None)
            key.append(key_event(x["completed_at"], "profile_events" if e else "cases", e["event_id"] if e else ctx.case_ref, "Card", "Card blocked during the call",
                                 "Containment done at intake; later authorisations cannot succeed."))
    if p == "SA-003":
        key.append(key_event(ctx.note_at(3), "contact_notes.running_note", ctx.note_rid(3), "Contact", "Customer recognised the gym membership when shown the finding",
                             "Ends the dispute; the customer asked for the recurring payment to be cancelled instead."))
    key.sort(key=lambda e: e["at"])
    return key


INTAKE_TEXT = {
    "SA-001": {"hyp": None, "urgency": None, "gaps": None},
    "SA-005": {
        "hyp": "Customer says a caller posing as the bank's fraud team obtained his card number, expiry and CVV on the Saturday afternoon and three online purchases followed. The bank's own records show each purchase approved by in-app biometric on his registered handset from his home broadband, and all three orders delivered to his registered address and signed for.",
        "urgency": "Three approved online purchases of moderate value reported two days later; card blocked on the call; no compromise of the profile, device or SIM is described; a similar claim was closed as unsupported seven months ago.",
        "gaps": ["The customer's call-log screenshot (offered on the call) has not been received.",
                 "The bank placed no outbound call to the customer on 14 Nov; the number the caller used is not in the file.",
                 "Posting and settlement of the three authorisations are not confirmed in the intake records."],
        "lead": "The customer stated that he did not make or authorise the three purchases, that he gave his card details to a caller claiming to be the bank, and that he approved no prompt in the app."},
    "SA-002": {
        "hyp": "Customer installed the banking app on a new handset from a search advert the evening before; three card payments were then approved in-app on that handset without the customer seeing a prompt.",
        "urgency": "Three approved disputed card payments of high value within 13 hours of the report, in-app approvals the customer did not see, and no profile containment yet beyond the card block.",
        "gaps": ["Posting and settlement of the three approved authorisations are not confirmed in the intake records.",
                 "The app package the customer installed from the advert has not been captured; the device DEV-AK-5107 has not been examined.",
                 "Profile containment beyond the card block (device de-registration, credential reset) is not evidenced as done.",
                 "Counterparty destination and onward movement are not part of the intake file set."],
        "lead": "The customer stated that he did not make or authorise any of the three payments and saw no approval prompt or alert on his phone."},
    "SA-003": {
        "hyp": "Customer did not recognise a recurring debit descriptor; an active fitness-membership mandate with the same aggregator exists on the card.",
        "urgency": "Single low-value recurring debit; the card is in the customer's possession, no block requested and no compromise described.",
        "gaps": [],
        "lead": "The customer stated that she did not recognise the descriptor, that her card is in her possession and that she does not want it blocked."},
    "SA-004": {
        "hyp": "Customer's handset lost signal in the morning; a password reset, a new-device login, a card payment and a new-beneficiary EFT followed on an unknown device.",
        "urgency": "An EFT of high value to a newly created beneficiary and an approved card payment within two hours of the report, a customer with no working mobile, and disclosed vulnerability.",
        "gaps": ["The operator's SIM-change record was published to the bank feed 87 minutes after execution; the operator's own incident reference is not in the file.",
                 "Posting and settlement of the card authorisation are not confirmed; the EFT shows Completed.",
                 "Profile containment beyond the card block (profile lock, credential reset, beneficiary removal, device de-registration) is not evidenced as done.",
                 "The customer's registered mobile cannot currently receive OTPs; an alternative verified contact route is needed."],
        "lead": "The customer stated that he did not make or authorise the card payment or the EFT, never set up the beneficiary, did not reset his password and was not contacted by anyone."},
}


def case_intake(ctx: Ctx, real: dict | None) -> dict:
    p, c, note, cust = ctx.template, ctx.c, ctx.note, ctx.cust
    key = intake_key_events(ctx, real)
    if real:
        out = dict(real)
        out.setdefault("applicability", "applicable")
        out["humanGate"] = {**real.get("humanGate", {}), **gate(ctx, 1)}
        out["keyEvents"] = key
        return out
    t = INTAKE_TEXT[p]
    vuln = list(note.get("vulnerability_disclosed_on_contact", []))
    if cust["age"] >= 65:
        vuln.append(f"Age {cust['age']} (customers record)")
    position = t["lead"] + " " + " ".join(f"Asked '{s['question']}': {s['answer']}." for s in note["customer_statements"])
    rails = sorted({"scheme-card" if i["kind"] == "card" else "eft" for i in ctx.disputed})
    disc = {"otpMentioned": False, "inAppApprovalMade": False, "phoneWorkingNormally": not (ctx.statement_answer("phone/SIM") or "yes").lower().startswith("no"),
            "informationEntered": [], "informationNotProvided": ["PIN", "password", "OTP"], "firstContactChannel": None, "firstContactAt": None, "customerActionAt": None}
    if p == "SA-002":
        disc.update({"firstContactChannel": "search advert (app install)", "firstContactAt": f"2026-11-03T18:40:00{TZ}",
                     "customerActionAt": next(x for x in ctx.events.values() if x.get("note", "").startswith("Handset replaced"))["timestamp"]})
    if p == "SA-003":
        disc = {"otpMentioned": False, "inAppApprovalMade": False, "phoneWorkingNormally": True, "informationEntered": [], "informationNotProvided": [], "firstContactChannel": None,
                "firstContactAt": None, "customerActionAt": None}
    timeline = [f"{e['at']}: {e['title']}. [source: {e['sourceTable']}]" for e in key]
    out = {
        "agent": "case-intake", "status": "completed", "caseRef": c["case_id"], "regionCode": c["region_code"], "customerRef": cust["customer_id"],
        "bankName": ctx.b["_meta"]["bank"], "queue": c["queue"], "channel": c["channel"], "caseCreatedAt": c["created_at"], "applicability": "applicable",
        "alert": {"model": c["alert_model"], "score": c["alert_score"]},
        "customer": {"fullName": cust["name"], "preferredName": cust["name"].split()[0], "cardEnding": ctx.acct["card_last4"], "cardType": ctx.acct["card_type"],
                     "cardToken": ctx.acct["card_token"], "verifiedContact": note["registered_mobile"], "language": cust["language"]},
        "reportedEvent": {"reportType": "unauthorised-card-payments" if all(i["kind"] == "card" for i in ctx.disputed) else "unauthorised-card-and-eft-payments" if p != "SA-003" else "unrecognised-recurring-debit",
                          "reportedTotal": {"amount": ctx.total, "currency": ctx.cur}, "reportedCount": len(ctx.disputed), "customerPosition": position,
                          "compromiseDisclosure": disc, "knownTimeline": timeline, "provisionalHypothesis": t["hyp"]},
        "caseScope": {"includedItems": [{"transactionRef": i["ref"], "amount": i["amount"], "currency": i["currency"], "rail": "scheme-card" if i["kind"] == "card" else "eft",
                                         "railName": ctx.acct["network"] if i["kind"] == "card" else i["rec"]["rail"], "sourceRef": i["table"]} for i in ctx.disputed],
                      "excludedItems": [{"transactionRef": i["ref"], "reason": f"{i['context'] or 'not disputed'}; the customer does not dispute it."} for i in ctx.items if not i["disputed"]],
                      "scopeTotal": {"amount": ctx.total, "currency": ctx.cur}, "railsPresent": rails},
        "containmentAlreadyCompleted": [{"action": x["action"], "completedAt": x["completed_at"], "sourceRef": note["contact_id"]} for x in c["containment_at_intake"]],
        "urgency": {"level": "low" if p == "SA-003" else "medium" if p == "SA-005" else "high", "reason": t["urgency"]},
        "vulnerability": {"flagged": bool(vuln), "indicators": vuln, "humanAcknowledgementRequired": bool(vuln)},
        "customerNeeds": {"updateRequirement": note.get("update_requested"), "contactRequirement": f"{cust['language']}; primary channel Mobile voice; {note['registered_mobile']}."
                          + (" Registered mobile has no signal: use the neighbour's landline or the app over WiFi." if p == "SA-004" else "")},
        "materialGaps": t["gaps"], "contradictions": [], "completenessScore": "high",
        "recommendation": {"action": "confirm-case-scope-and-continue",
                           "reason": f"{len(ctx.disputed)} disputed item{'s' if len(ctx.disputed) != 1 else ''} totalling {money(ctx.total)} on {' and '.join(rails)} are identified from the call note and the payment records; "
                                     + ("the recognition check should run before any fraud handling." if p == "SA-003" else "containment at intake is evidenced and the remaining gaps are downstream.")},
        "humanGate": gate(ctx, 1), "keyEvents": key,
    }
    return out


# ----------------------------------------------------------------------------- stage 1 · Recognition Check
def recognition_check_first_party(ctx: Ctx) -> dict:
    """SA-005: every disputed purchase carries the customer's own fingerprints, so the check hands the case back to a person with the facts."""
    b, note = ctx.b, ctx.note
    st = b["statement_history_12m"]
    rows = st["rows"]
    card_rows = [r for r in rows if r["direction"] == "Debit" and "card" in r["channel"].lower()]
    ecom = [r for r in card_rows if "pos" not in r["channel"].lower()]
    max_card = max((r["amount"] for r in card_rows), default=0)
    channels = Counter(r["channel"] for r in card_rows)
    dips = {d["ref"]: d for d in b.get("device_ip_log", [])}
    deliveries = {d["auth_ref"]: d for d in b.get("delivery_confirmations", [])}
    claims = b.get("claim_history_12m", [])
    approvals = {e.get("auth_ref") or e.get("ref"): e for e in ctx.events.values() if e["event_type"] == "Payment approval (3DS)"}
    outbound = b.get("outbound_call_log", {})
    items, merchant_checks = [], []
    for i in ctx.disputed:
        a, name, descriptor = i["rec"], i["merchant"], i["rec"].get("descriptor")
        seen = [r for r in rows if r["counterparty"].lower() in name.lower()]
        d, dl = dips.get(i["ref"]), deliveries.get(i["ref"])
        answer = ctx.statement_answer(name.split()[0])
        checks = [
            {"check": "device that approved the payment", "result": f"{d['device_id']} ({d['device_trust'].lower()}, {d['auth_method'].lower()})" if d else "no record", "ok": not (d and d["device_trust"] == "Known")},
            {"check": "network the payment came from", "result": f"{d['ip_address']} · {d['ip_type']}" if d else "no record", "ok": not (d and "matches address" in d["ip_type"])},
            {"check": "3-D Secure", "result": f"{a['three_ds_status']}, ECI {a['eci_presented']}" + (", CAVV present" if a.get("cavv") else ""), "ok": a["three_ds_status"] != "Authenticated"},
            {"check": "delivery of the goods", "result": f"{dl['delivery_address']}, signed {dl['received_by']}, {dl['delivered_at'][:10]}" if dl else "no courier record", "ok": not (dl and dl["address_matches_customer_record"])},
            {"check": "counterparty in 12-month statement", "result": f"{len(seen)} prior purchase(s)" if seen else "never seen", "ok": not seen},
            {"check": "amount against largest prior card purchase", "result": f"{money(i['amount'])} vs {money(max_card)}", "ok": i["amount"] > max_card},
            {"check": "customer statement on the call", "result": answer or "not asked", "ok": (answer or "").lower().startswith("no")},
        ]
        evidence = [{"sourceTable": i["table"], "recordId": i["ref"], "fact": f"{descriptor} · {a['channel']} · 3DS {a['three_ds_status'].lower()}"}]
        if d:
            evidence.append({"sourceTable": "device_ip_log", "recordId": ctx.rid(d)[1], "fact": f"{d['device_id']} {d['device_trust'].lower()} device, {d['ip_address']} ({d['ip_type']}), {d['auth_method'].lower()}"})
        if i["ref"] in approvals:
            e = approvals[i["ref"]]
            evidence.append({"sourceTable": "profile_events", "recordId": e["event_id"], "fact": f"{e['event_type']} on {e['device_id']} at {hhmm(e['timestamp'])}"})
        if dl:
            evidence.append({"sourceTable": "delivery_confirmations", "recordId": ctx.rid(dl)[1], "fact": f"{dl['order_ref']} delivered {dl['delivered_at'][:16]} to {dl['delivery_address']}, received by {dl['received_by']}"})
        if seen:
            evidence.append({"sourceTable": "statement_history_12m", "recordId": st["card_token"], "fact": f"{len(seen)} earlier purchase(s) at {name}: " + ", ".join(f"{r['booking_date']} {money(r['amount'])}" for r in seen[:3])})
        evidence.append({"sourceTable": "contact_notes", "recordId": note["contact_id"], "fact": f"customer statement: {answer}"})
        reason = (f"Approved by {d['auth_method'].lower() if d else 'in-app approval'} on the customer's registered device {d['device_id'] if d else ''} from his home broadband, "
                  f"3-D Secure authenticated, delivered to his registered address and signed for" + (f"; {len(seen)} earlier purchase(s) at the same merchant" if seen else "") + ". The customer denies it.")
        items.append({"transactionRef": i["ref"], "amount": i["amount"], "currency": i["currency"], "merchant": name, "descriptor": descriptor, "result": "customer-indicators",
                      "recognised": True, "reason": reason, "checks": checks, "evidence": evidence})
        merchant_checks.append({"transactionRef": i["ref"], "merchant": name, "descriptor": descriptor, "priorRelationship": bool(seen), "mandate": None,
                                "customerDenies": (answer or "").lower().startswith("no"), "reason": reason,
                                "valueComparedWithPriorMaximum": {"disputedAmount": i["amount"], "priorMaximum": max_card, "currency": i["currency"], "exceedsPriorMaximum": i["amount"] > max_card,
                                                                  "basis": "largest card debit in the 12-month statement"}})
    prior = claims[0] if claims else None
    rec = {"action": "deflect-first-party-indicators",
           "reason": "All three purchases were approved by biometric on the customer's own registered handset from his home broadband, passed 3-D Secure, and were delivered to his registered address and signed for. "
                     "The bank made no outbound call on 14 Nov. " + (f"An earlier claim ({prior['claim_ref']}, {money(prior['amount'])}) was closed as unsupported on the same courier evidence. " if prior else "")
                     + "No third-party compromise is evidenced: the handler should put these findings to the customer before any fraud handling, and decline the claim unless new evidence arrives."}
    basis = f"{len(items)} of {len(items)} disputed purchases carry the customer's device, network, authentication, delivery address and signature; {len(rows)} statement rows reviewed; " \
            f"outbound call log: {outbound.get('result', 'no record').lower()}."
    return {
        **envelope(ctx, "recognition-check", 1, rec),
        "recognitionResult": "match", "confidence": {"level": "high", "basis": basis},
        "historyWindow": {"from": st["window_start"], "to": st["window_end"], "transactionRowsReviewed": len(rows)},
        "merchantChecks": merchant_checks,
        "baseline": {"statementRows": len(rows), "windowStart": st["window_start"], "windowEnd": st["window_end"], "largestCardPurchase": max_card,
                     "largestEftDebit": max((r["amount"] for r in rows if r["direction"] == "Debit" and r["channel"] == "EFT"), default=0),
                     "largestOnlinePurchase": max((r["amount"] for r in ecom), default=0), "activeMandates": len(b.get("recurring_mandates", [])), "usualChannels": [k for k, _ in channels.most_common(4)],
                     "priorFraudDisputes12m": ctx.cust["prior_fraud_disputes_12m"]},
        "priorClaims": [{"claimRef": c["claim_ref"], "opened": c["opened"], "amount": c["amount"], "merchant": c["merchant"], "status": c["status"], "closureNote": c["closure_note"]} for c in claims],
        "bankOutboundCalls": outbound.get("result"),
        "items": items, "recognisedCount": len(items), "notRecognisedCount": 0,
        "earlyExit": True, "earlyExitReason": "customer-own-device-delivery-and-signature", "completenessScore": "high",
    }


def recognition_check(ctx: Ctx) -> dict:
    b, c, note, p = ctx.b, ctx.c, ctx.note, ctx.template
    if p == "SA-005":
        return recognition_check_first_party(ctx)
    st = b["statement_history_12m"]
    rows = st["rows"]
    mandates = b.get("recurring_mandates", [])
    register = {m["mandate_id"]: m for m in b.get("mandate_register", [])}
    desc_map = {d["descriptor"]: d for d in b.get("merchant_descriptor_map", [])}
    card_rows = [r for r in rows if r["direction"] == "Debit" and "card" in r["channel"].lower()]
    ecom = [r for r in card_rows if "pos" not in r["channel"].lower()]
    max_card = max((r["amount"] for r in card_rows), default=0)
    max_eft = max((r["amount"] for r in rows if r["direction"] == "Debit" and r["channel"] == "EFT"), default=0)
    channels = Counter(r["channel"] for r in card_rows)
    items, merchant_checks = [], []
    for i in ctx.items:
        name, descriptor = i["merchant"], i["rec"].get("descriptor") or i["rec"].get("payment_reference")
        if not i["disputed"]:
            items.append({"transactionRef": i["ref"], "amount": i["amount"], "currency": i["currency"], "merchant": name, "result": "excluded", "recognised": None,
                          "reason": f"{(i['context'] or 'not disputed').capitalize()}, never debited; the customer does not dispute it.", "checks": [],
                          "evidence": [{"sourceTable": i["table"], "recordId": i["ref"], "fact": f"status {i['rec']['status']}, response {i['rec'].get('response_code')}"}]})
            continue
        seen = [r for r in rows if r["counterparty"].lower() in name.lower() or (descriptor and r["descriptor"] == descriptor)]
        mandate = next((m for m in mandates if m["counterparty"].lower() in name.lower()), None)
        reg = register.get(mandate["mandate_id"]) if mandate else None
        dmap = desc_map.get(descriptor)
        answer = ctx.statement_answer(name.split()[0]) or ctx.statement_answer(descriptor or "~")
        prior_max = max_card if i["kind"] == "card" else max_eft
        prev_amounts = sorted({r["amount"] for r in seen})
        checks = [
            {"check": "counterparty in 12-month statement", "result": f"{len(seen)} occurrences" if seen else "never seen", "ok": not seen},
            {"check": "recurring mandate with this counterparty", "result": mandate["mandate_id"] if mandate else "none", "ok": mandate is None},
            {"check": "amount against largest prior debit on the same channel", "result": f"{money(i['amount'])} vs {money(prior_max)}", "ok": i["amount"] > prior_max},
            {"check": "channel against the customer's pattern",
             "result": f"{i['rec'].get('channel') or i['rec'].get('rail')} · customer's card channels: {', '.join(k for k, _ in channels.most_common(3))} · online card purchases in 12 months: {len([r for r in ecom if 'recurring' not in r['channel'].lower()])}",
             "ok": mandate is None and (i["kind"] != "card" or ("CNP" in i["rec"]["channel"] and not ecom))},
            {"check": "customer statement on the call", "result": answer or "not asked", "ok": (answer or "").lower().startswith("no")},
        ]
        evidence = [{"sourceTable": i["table"], "recordId": i["ref"], "fact": f"{descriptor} · {i['rec'].get('channel') or i['rec'].get('rail')}"},
                    {"sourceTable": "statement_history_12m", "recordId": st["card_token"], "fact": f"{len(rows)} rows, {len(seen)} with {name}, largest card purchase {money(max_card)}"},
                    {"sourceTable": "contact_notes", "recordId": note["contact_id"], "fact": f"customer statement: {answer}"}]
        if i["kind"] == "eft":
            e = ctx.event("Beneficiary added")
            checks.append({"check": "beneficiary age", "result": f"added {e['timestamp']} from {e['device_id']} ({e['device_trust']})" if e else "no record", "ok": e is not None})
            if e:
                evidence.append({"sourceTable": "profile_events", "recordId": e["event_id"], "fact": f"beneficiary {e['beneficiary_ref']} created {hhmm(e['timestamp'])} on {e['device_id']}"})
        recognised = bool(mandate and seen)
        if recognised:
            if reg:
                evidence.append({"sourceTable": "mandate_register", "recordId": ctx.rid(reg)[1], "fact": f"{reg['mandate_id']} {reg['underlying_merchant']} via {reg['aggregator']}, {reg['frequency'].lower()} on day {reg['billing_day']}, amount {money(reg['amount_history'][0]['amount'])} to {money(reg['amount_history'][-1]['amount'])} from {reg['amount_history'][-1]['from_date']}, notice sent {reg['rate_change_notice']['sent']}"})
                checks.append({"check": "amount change explained by the mandate register", "result": f"{money(reg['amount_history'][-1]['amount'])} from {reg['amount_history'][-1]['from_date']}; notice {reg['rate_change_notice']['sent']} by {reg['rate_change_notice']['channel']}", "ok": True})
            if dmap:
                evidence.append({"sourceTable": "merchant_descriptor_map", "recordId": ctx.rid(dmap)[1], "fact": f"{dmap['descriptor']} = {dmap['underlying_merchant']} ({dmap['aggregator']}), MCC {dmap['mcc']}, {dmap['source'].lower()}"})
            evidence.append({"sourceTable": "recurring_mandates", "recordId": mandate["mandate_id"], "fact": f"{mandate['purpose']}, {mandate['frequency'].lower()}, day {mandate['expected_day']}, {mandate['occurrences']} occurrences, {mandate['status'].lower()}"})
            reason = (f"Active mandate {mandate['mandate_id']} with {mandate['counterparty']} for {mandate['purpose'].lower()}; {len(seen)} prior debits under the same descriptor at "
                      f"{', '.join(money(x) for x in prev_amounts[:-1])} and now {money(prev_amounts[-1])}; the customer recognised the membership when the finding was shown.")
            result = "recognised"
        else:
            reason = ("No history with the counterparty, no mandate, amount far above the customer's normal spend on that channel, and the customer denies it."
                      if i["kind"] == "card" else "Beneficiary created minutes before the payment from an unknown device, never paid before, name mimics the customer's own, and the customer denies it.")
            result = "not-recognised"
        items.append({"transactionRef": i["ref"], "amount": i["amount"], "currency": i["currency"], "merchant": name, "descriptor": descriptor, "result": result,
                      "recognised": recognised, "reason": reason, "checks": checks, "evidence": evidence})
        merchant_checks.append({"transactionRef": i["ref"], "merchant": name, "descriptor": descriptor, "priorRelationship": bool(seen), "mandate": mandate["mandate_id"] if mandate else None,
                                "customerDenies": (answer or "").lower().startswith("no"), "reason": reason,
                                "valueComparedWithPriorMaximum": {"disputedAmount": i["amount"], "priorMaximum": prior_max, "currency": i["currency"], "exceedsPriorMaximum": i["amount"] > prior_max,
                                                                  "basis": "largest card debit in the 12-month statement" if i["kind"] == "card" else "largest EFT debit in the 12-month statement"}})
    disputed = [i for i in items if i["result"] != "excluded"]
    n_rec = sum(1 for i in disputed if i["recognised"])
    early = n_rec == len(disputed)
    result = "match" if early else "no-match" if n_rec == 0 else "human-review-required"
    if early:
        rec = {"action": "deflect-recognised-recurring-payment",
               "reason": f"The disputed debit is the customer's own {b['mandate_register'][0]['underlying_merchant']} membership billed through {b['mandate_register'][0]['aggregator']}; the customer confirmed it on the call and asked for the mandate to be cancelled. No fraud handling is needed."}
        basis = f"Active mandate plus {len(disputed[0]['evidence'])} corroborating records; descriptor resolved through the acquirer registry; customer confirmation on the call."
    else:
        rec = {"action": "continue-to-fraud-assessment", "reason": "Every disputed item is outside the customer's own pattern and denied on the call; nothing is the customer's own spend."}
        basis = f"{len(rows)} statement rows, {len(mandates)} active mandates and the merchant descriptors were compared with each disputed item; no prior relationship was found for any of them."
    return {
        **envelope(ctx, "recognition-check", 1, rec),
        "recognitionResult": result, "confidence": {"level": "high", "basis": basis},
        "historyWindow": {"from": st["window_start"], "to": st["window_end"], "transactionRowsReviewed": len(rows)},
        "merchantChecks": merchant_checks,
        "baseline": {"statementRows": len(rows), "windowStart": st["window_start"], "windowEnd": st["window_end"], "largestCardPurchase": max_card, "largestEftDebit": max_eft,
                     "largestOnlinePurchase": max((r["amount"] for r in ecom), default=0), "activeMandates": len(mandates), "usualChannels": [k for k, _ in channels.most_common(4)],
                     "priorFraudDisputes12m": ctx.cust["prior_fraud_disputes_12m"]},
        "items": items, "recognisedCount": n_rec, "notRecognisedCount": len(disputed) - n_rec,
        "earlyExit": early, "earlyExitReason": "recognised-recurring-mandate" if early else None, "completenessScore": "high",
    }


# ----------------------------------------------------------------------------- stage 2 · Fraud Assessment
def fraud_assessment(ctx: Ctx) -> dict:
    p, b, note = ctx.template, ctx.b, ctx.note
    key: list[dict] = []
    if p == "SA-001":
        a1 = ctx.disputed[0]["rec"]
        entered = f"2026-11-02T19:51:00{TZ}"
        gap_min = int((iso(a1["timestamp"]) - iso(entered)).total_seconds() // 60)
        alert_e = ctx.event("Transaction alert dispatch")
        block = next(x for x in ctx.c["containment_at_intake"] if x["action"] == "card-block")
        key.append(key_event(f"2026-11-02T19:42:00{TZ}", "contact_notes.running_note", ctx.note_rid(2), "Contact", "SMS posing as the bank arrives in the genuine alert thread",
                             "The lure; the customer describes it as looking genuine because of the thread it appeared in."))
        key.append(key_event(f"2026-11-02T19:51:00{TZ}", "contact_notes.running_note", ctx.note_rid(3), "Contact", "Card number, expiry and CVV entered on the fake page",
                             "Only card data was given; no app credentials, PIN or OTP, which bounds the compromise to the card."))
        key.append(key_event(a1["timestamp"], "card_authorisations", a1["auth_ref"], "Payment", f"First card-not-present use {a1['auth_ref']} {hhmm(a1['timestamp'])}, {gap_min} minutes after the data was entered",
                             "Keyed e-commerce with ECI 07: consistent with stolen card data, not with a compromised device."))
        d = ctx.extra_row("device_ip_log", ref=a1["auth_ref"])
        if d:
            key.append(key_event(d["timestamp"], "device_ip_log", ctx.rid(d)[1], "Device", f"Payment keyed from an unknown browser ({d['browser']}, {d['ip_country']})",
                                 f"Not the customer's device: his only registered device is {ctx.event('Login')['device_id']} and the log shows no OTP or 3DS challenge for the payment."))
        e = ctx.event("Transaction alert dispatch")
        key.append(key_event(e["timestamp"], "profile_events", e["event_id"], "Profile", "Alerts delivered to the customer's own device",
                             f"The profile log shows {b['profile_events']['event_summary']['new_or_unknown_device_events']} unknown-device events and {b['profile_events']['event_summary']['password_reset_events']} password resets: the profile was not touched."))
        cls = {"fraudType": "phishing-card-details-compromise", "channel": "e-commerce-card-not-present", "method": "SMS phishing link to a cloned bank page"}
        extent = {"label": "card credentials", "plainEnglish": "The card number, expiry and CVV were captured on a phishing page. There is no sign that the banking profile, the registered device, the mobile number or any beneficiary or limit was touched.",
                  "basis": f"Contact note statements; profile log {b['profile_events']['window_start'][:10]} to {b['profile_events']['window_end'][:10]} shows only known-device logins."}
        actions = [{"action": "card-block", "status": "already-completed"}, {"action": "card-reissue", "status": "already-completed"},
                   {"action": "customer-advice-keep-sms-do-not-revisit-link", "status": "already-completed"}, {"action": "phishing-domain-takedown-request", "status": "recommended"}]
        control = (f"No bank control failure is evidenced. The alerts went out at {hhmm(alert_e['timestamp'])} for payments at {' and '.join(hhmm(i['at']) for i in ctx.disputed)} and the customer called at {hhmm(ctx.note['start'])}; the card was blocked at {hhmm(block['completed_at'])}. "
                   "The spoofed SMS landing in the genuine alert thread is a telco-side sender-ID weakness, not a bank control.")
        tier, crim = "card-only", {"indicated": False, "reason": "Phishing with card-only use through merchants; no mule account or organised movement is evidenced at this stage."}
        rec = {"action": "confirm-fraud-classification-and-card-only-containment",
               "reason": "The evidence supports a phishing-led card-details compromise followed by unauthorised card-not-present use, bounded to the card; profile containment is not needed."}
    elif p == "SA-002":
        es = b["profile_events"]["event_summary"]
        login = next(x for x in ctx.events.values() if x.get("note", "").startswith("Handset replaced"))
        key.append(key_event(f"2026-11-03T18:40:00{TZ}", "contact_notes.running_note", ctx.note_rid(2), "Contact", "App installed from the top search result marked as an advert",
                             "A trojanised app distributed through a search advert is the method; the customer's statement is the only record of the install."))
        key.append(key_event(login["timestamp"], "profile_events", login["event_id"], "Profile", f"Login and device binding of {login['device_id']} (biometric + device binding)",
                             "The malicious app was bound as a trusted device; every later approval came from it."))
        for i in ctx.disputed:
            a = i["rec"]
            e = ctx.event("Payment approval (3DS)", a["auth_ref"])
            key.append(key_event(e["timestamp"], "profile_events", e["event_id"], "Profile", f"In-app 3DS approval for {a['auth_ref']} on {e['device_id']} ({money(a['amount'])} {a['merchant']})",
                                 "Approval recorded on the compromised handset while the customer says he saw no prompt; the CAVV is real but the approval is not the customer's."))
        d = ctx.extra_row("device_ip_log", ref=ctx.disputed[0]["ref"])
        if d:
            key.append(key_event(d["timestamp"], "device_ip_log", ctx.rid(d)[1], "Device", f"Approval session on the compromised handset {d['device_id']}",
                                 "The device log shows the approval session with an accessibility service active on the one-day-old handset: the push was answered by the malware, not by the customer."))
        e = ctx.event("Transaction alert dispatch", ctx.disputed[0]["ref"])
        key.append(key_event(e["timestamp"], "profile_events", e["event_id"], "Profile", f"Alerts delivered to {e['device_id']}, the compromised handset",
                             "The alerts reached the device the malware controls, so the customer saw none of them until he used his laptop the next morning."))
        cls = {"fraudType": "malware-trojanised-banking-app", "channel": "e-commerce-card-not-present-with-in-app-3ds-approval", "method": "Fake banking app from a search advert controlling the registered device"}
        extent = {"label": "device and app credentials", "plainEnglish": f"The handset {login['device_id']} and the app session on it are compromised: the malware approved three 3DS push prompts and suppressed the alerts. The card data was used through that device. Password, PIN and OTP were not disclosed by the customer, but the app on that device can no longer be trusted.",
                  "basis": f"Profile log shows {es['known_device_logins']} known-device logins and {es['new_or_unknown_device_events']} unknown-device events; the three approvals and the three alert dispatches are all on {login['device_id']}."}
        actions = [{"action": "card-block", "status": "already-completed"}, {"action": "card-reissue", "status": "already-completed"},
                   {"action": f"de-register-device-{login['device_id']}-and-revoke-sessions", "status": "recommended"}, {"action": "reset-app-credentials-and-re-enrol-from-official-store", "status": "recommended"},
                   {"action": "report-advert-and-package-to-app-store-and-security-team", "status": "recommended"}]
        span_min = int((iso(ctx.disputed[-1]["at"]) - iso(ctx.disputed[0]["at"])).total_seconds() // 60) + 1
        control = (f"The device-binding control accepted a fresh handset enrolment at {hhmm(login['timestamp'])} on {day(login['timestamp'])} with {login['auth_method'].lower()}, which is the designed path for a replaced phone; "
                   f"no bank control failed. {len(ctx.disputed)} push approvals and {len(ctx.disputed)} alerts within {span_min} minutes to a one-day-old device is a pattern the alert model could weight in future.")
        tier, crim = "card-and-profile", {"indicated": True, "reason": "Organised malware distribution through paid adverts and merchants onboarded shortly before; counterparty tracing may show mule or crypto-asset movement."}
        rec = {"action": "confirm-fraud-classification-and-card-plus-profile-containment",
               "reason": "The evidence supports a trojanised banking app controlling the registered device; the disputed 3DS approvals were made by the malware, so the profile and device must be contained as well as the card."}
    else:  # SA-004
        f = b["mno_feed_log"][0]
        t, rid = ctx.rid(f)
        chk, reset, login, ben = ctx.event("SIM-swap check"), ctx.event("Password reset"), ctx.event("Login", None), ctx.event("Beneficiary added")
        login = next(x for x in ctx.events.values() if x["event_type"] == "Login" and x["device_trust"] == "New / unknown")
        gap_s = int((iso(reset["timestamp"]) - iso(chk["timestamp"])).total_seconds())
        swap_to_reset = int((iso(reset["timestamp"]) - iso(f["executed_at"])).total_seconds() // 60)
        key.append(key_event(f["executed_at"], t, rid, "Telco", f"SIM change executed at {hhmm(f['executed_at'])} ({f['executed_channel'].lower()}, {f['id_document_presented']})",
                             "The takeover of the registered number; everything that follows rides on the OTPs now reaching the fraudster."))
        key.append(key_event(chk["timestamp"], "profile_events", chk["event_id"], "Profile", f"Bank SIM-swap check at {hhmmss(chk['timestamp'])}: {chk['outcome']}",
                             f"The control ran but the operator feed did not yet contain the swap (published {hhmm(f['published_to_bank_feed_at'])}, {f['publication_latency_minutes']} minutes late)."))
        key.append(key_event(reset["timestamp"], "profile_events", reset["event_id"], "Profile", f"Password reset {gap_s} seconds after the clear check, {swap_to_reset} minutes after the SIM change, from {reset['device_id']} ({reset['device_trust'].lower()})",
                             "The key pair: the swap preceded the reset, the OTP went to the swapped SIM, and the customer says he did not reset anything."))
        otp = ctx.extra_row("otp_delivery_log", ref=reset["event_id"])
        if otp:
            key.append(key_event(otp["sent_at"], "otp_delivery_log", ctx.rid(otp)[1], "Auth", f"OTP delivered to the swapped SIM ({otp['delivered_to']}) and verified from {otp['verification_ip_country']}",
                                 "The OTP control was satisfied by the fraudster's SIM: the bank's SIM-swap check had returned clear, so the reset was not challenged; liability for the reset sits with the stale feed, not the customer."))
        d = ctx.extra_row("device_ip_log", ref=reset["event_id"])
        if d:
            key.append(key_event(d["timestamp"], "device_ip_log", ctx.rid(d)[1], "Device", f"Password reset from an unknown device {d['device_id']} in {d['city']}",
                                 f"A new device in a different city from the customer's own ({ctx.event('Login')['city']}), minutes after a SIM change the bank could not yet see: the reset should have been held, which bears on the bank's share of the loss."))
        key.append(key_event(login["timestamp"], "profile_events", login["event_id"], "Profile", f"Login from {login['device_id']} with the new password and OTP", "Account takeover complete; the device is unknown and in a different city."))
        a = ctx.disputed[0]["rec"]
        key.append(key_event(a["timestamp"], "card_authorisations", a["auth_ref"], "Payment", f"Card payment {a['auth_ref']} {money(a['amount'])} at {a['merchant']} (ECI {a['eci_presented']}, keyed)", "Card data used card-not-present from the same session window."))
        key.append(key_event(ben["timestamp"], "profile_events", ben["event_id"], "Profile", f"Beneficiary {ben['beneficiary_ref']} added from {ben['device_id']} with OTP", "The mule account was set up with a name mimicking the customer's own."))
        pmt = ctx.disputed[1]["rec"]
        key.append(key_event(pmt["timestamp"], "non_card_payments", pmt["ref"], "Payment", f"EFT {pmt['ref']} {money(pmt['amount'])} to {pmt['beneficiary_name']} at {pmt['beneficiary_bank']}", "The main loss; 5 minutes after the beneficiary was created."))
        key.append(key_event(f["published_to_bank_feed_at"], t, rid, "Telco", f"Operator feed publishes the SIM change at {hhmm(f['published_to_bank_feed_at'])}", "Had the feed been current at 09:40 the reset would have been challenged."))
        e25 = ctx.event("Transaction alert dispatch", "WiFi")
        key.append(key_event(e25["timestamp"], "profile_events", e25["event_id"], "Profile", "Alerts reach the customer's handset over a neighbour's WiFi", "The customer first learns of the payments here; the SMS alerts went to the swapped SIM."))
        cls = {"fraudType": "sim-swap-account-takeover", "channel": "mixed: e-commerce-card-not-present and eft-push-from-online-banking", "method": "SIM swap with a forged ID, then OTP-based password reset and new-device login"}
        extent = {"label": "mobile number, profile credentials, device, beneficiaries and card",
                  "plainEnglish": f"The registered mobile number, the online-banking password, the device list (new device {reset['device_id']}) and the beneficiary list are all compromised, and the card was used card-not-present. Nothing the customer controls can be trusted until the number is recovered and the profile is rebuilt.",
                  "basis": f"mno_feed_log and profile events PE-019 to PE-024; event summary shows {b['profile_events']['event_summary']['new_or_unknown_device_events']} unknown-device events, {b['profile_events']['event_summary']['password_reset_events']} password reset and {b['profile_events']['event_summary']['new_beneficiary_events']} new beneficiary."}
        actions = [{"action": "card-block", "status": "already-completed"}, {"action": "card-reissue", "status": "already-completed"},
                   {"action": "lock-digital-profile-and-revoke-all-sessions", "status": "recommended"}, {"action": f"de-register-device-{reset['device_id']}", "status": "recommended"},
                   {"action": f"remove-beneficiary-{ben['beneficiary_ref']}", "status": "recommended"}, {"action": "suspend-otp-to-registered-mobile-until-msisdn-recovered-with-operator", "status": "recommended"},
                   {"action": "vulnerable-customer-handling-and-named-contact-route", "status": "recommended"}]
        control = (f"The SIM-swap check did run before the password reset ({hhmmss(chk['timestamp'])}) and returned clear, but the operator published the change {f['publication_latency_minutes']} minutes after execution, so the control depended on third-party data that was stale. "
                   f"Allowing a password reset from a new, unknown device with only an SMS OTP, {swap_to_reset} minutes after a SIM change the bank could not yet see, is the control gap to record; the new-beneficiary and EFT limits also did not challenge a {money(pmt['amount'])} first payment to a new payee.")
        tier, crim = "card-profile-and-payments", {"indicated": True, "reason": "Forged identity document at the operator, a mule account mimicking the customer's name and a SAFPS-listed beneficiary are indicators of organised crime."}
        rec = {"action": "confirm-fraud-classification-and-full-profile-containment",
               "reason": "The SIM change at 09:20 preceded the clear check at 09:40:05 and the password reset at 09:40:40; the sequence proves a SIM-swap account takeover across card and EFT rails, with a vulnerable customer, so full profile containment and urgent recall follow."}
    out = {**envelope(ctx, "fraud-assessment", 2, rec), "classification": cls, "compromiseExtent": extent,
           "containment": {"tier": tier, "recommendedActions": actions}, "containmentTier": tier, "bankControlAssessment": control,
           "criminalReportIndicator": crim, "keyEvents": sorted(key, key=lambda e: e["at"]),
           "customerAccount": {"consistent": True, "basis": "The customer's statements on the call match the payment and profile records at every point checked."}}
    if p == "SA-004":
        out["vulnerability"] = {"flagged": True, "indicators": note["vulnerability_disclosed_on_contact"] + [f"Age {ctx.cust['age']}"], "handling": "Named handler, callbacks on the verified alternative route, plain-language updates, no reliance on the registered mobile."}
    return out


# ----------------------------------------------------------------------------- stage 3 · Transaction Classification
def transaction_classification(ctx: Ctx) -> dict:
    items = []
    for i in ctx.disputed:
        route = ctx.route(i)
        if i["kind"] == "card":
            a = i["rec"]
            cavv = bool(a.get("cavv"))
            if route == "recoverable" and a["eci_presented"] == "07":
                plain = "This was a Visa online card payment with no 3-D Secure authentication. There is a scheme fraud route against the merchant's acquirer, so the item is recoverable under Visa 10.4 if filed in time."
            elif route == "recoverable":
                plain = "This online Visa payment claims authentication (ECI 05) but the record has no CAVV. The authentication claim is unsupported, liability does not shift to the issuer and the Visa 10.4 fraud route remains open."
            else:
                plain = f"This online Visa payment was authenticated in-app on {a['three_ds_detail']['approval_device']} with a valid CAVV (ECI 05). Under the scheme rules liability sits with the issuer, so there is no chargeback route; recovery has to go through the merchant's settlement bank."
            items.append({"transactionRef": a["auth_ref"], "merchant": a["merchant"], "amount": a["amount"], "currency": a["currency"], "rail": "Visa card scheme", "processingDate": day(a["timestamp"]),
                          "eciPresented": a["eci_presented"], "threeDSStatus": a["three_ds_status"], "cavvPresent": cavv, "entryMode": a["entry_mode"], "arn": a["arn"], "plainEnglish": plain,
                          "recoverability": {"route": route, "schemeCondition": "Visa 10.4" if route == "recoverable" else None, "filingDeadline": ctx.filing_deadline(i) if route == "recoverable" else None,
                                             "basis": "processing date plus 120 days" if route == "recoverable" else "ECI 05 with CAVV: issuer liability, no scheme dispute right"}})
        else:
            pmt = i["rec"]
            items.append({"transactionRef": pmt["ref"], "merchant": pmt["beneficiary_name"], "amount": pmt["amount"], "currency": pmt["currency"], "rail": pmt["rail"], "processingDate": day(pmt["timestamp"]),
                          "eciPresented": "n/a", "threeDSStatus": "n/a (EFT)", "cavvPresent": False, "entryMode": pmt["initiated_via"], "arn": None,
                          "plainEnglish": f"This is an {pmt['rail']} to {pmt['beneficiary_name']} at {pmt['beneficiary_bank']}, authenticated by {pmt['authentication'].lower()}. There is no card-scheme dispute; recovery is an interbank recall request to the beneficiary bank, which works only while the funds are still there.",
                          "recoverability": {"route": "recall", "schemeCondition": None, "filingDeadline": None, "recallWindowClosesAt": shift(pmt["timestamp"], hours=72), "basis": "interbank recall; 72 hours from the payment is the practical window"}})
    routes = {x["recoverability"]["route"] for x in items}
    summary_route = "recoverable" if routes == {"recoverable"} else "not-recoverable" if routes == {"not-recoverable"} else "mixed"
    n_cb = sum(1 for x in items if x["recoverability"]["route"] == "recoverable")
    rails = sorted({x["rail"] for x in items})
    if summary_route == "recoverable":
        rec = {"action": f"confirm-{n_cb}-visa-10.4-route{'s' if n_cb != 1 else ''}", "reason": f"{'Both' if n_cb == 2 else 'The'} approved disputed card item{'s' if n_cb != 1 else ''} {'are' if n_cb != 1 else 'is'} Visa card-not-present with no valid authentication position that shifts liability to the issuer; all fall within the 120-day Visa 10.4 window from processing date."}
    elif summary_route == "not-recoverable":
        rec = {"action": "confirm-no-scheme-route-use-counterparty-recall", "reason": "All three items carry ECI 05 with a CAVV from in-app approvals on the compromised handset; the scheme treats them as authenticated, so there is no Visa 10.4 right and recovery depends on the merchants' settlement banks."}
    else:
        rec = {"action": "confirm-mixed-routes-chargeback-and-recall", "reason": f"The card item has a Visa 10.4 route (ECI 07, filing by {items[0]['recoverability']['filingDeadline']}); the EFT has no scheme route and needs an interbank recall to {items[1]['merchant']} before {items[1]['recoverability']['recallWindowClosesAt'][:16]}."}
    return {**envelope(ctx, "transaction-classification", 3, rec), "rail": " + ".join(rails), "condition": "Visa 10.4" if n_cb else "none",
            "summary": {"schemeCondition": "Visa 10.4" if n_cb else "none", "route": summary_route, "recoverableCount": n_cb, "itemCount": len(items),
                        "recoverableTotal": sum(x["amount"] for x in items if x["recoverability"]["route"] == "recoverable")}, "items": items}


# ----------------------------------------------------------------------------- stage 3 · Funds Trace
def funds_trace(ctx: Ctx) -> dict:
    p, b, cur = ctx.template, ctx.b, ctx.cur
    customer_node = {"id": "N-CUST", "label": f"{ctx.cust['name']} · {ctx.acct['product']} {ctx.acct['account_ref']}", "type": "customer", "institution": b["_meta"]["bank"]}
    nodes, hops, items, counterparties = [customer_node], [], [], []
    by_ref = {i["ref"]: i for i in ctx.disputed}
    held_total = 0

    def add_node(nid, label, typ, inst):
        if not any(n["id"] == nid for n in nodes):
            nodes.append({"id": nid, "label": label, "type": typ, "institution": inst})

    if ctx.chain:
        for leg in ctx.chain:
            t, rid = ctx.rid(leg)
            refs = leg.get("auth_refs") or [leg["leg"]]
            first = by_ref[refs[0]]
            if "merchant" in leg:
                name, typ, inst, acc = leg["merchant"], "merchant", leg["settlement_bank"], leg["settlement_account_ref"]
            else:
                name, typ, inst, acc = leg["beneficiary_name"], "mule", leg["beneficiary_bank"], leg["account_ref"]
            hits = [h for h in leg.get("database_hits", []) if "match" in h["result"].lower()]
            hop_id = f"H-{leg['leg']}"                      # provisional; renumbered below when legs are not single letters
            nid = f"N-{leg['leg']}"
            add_node(nid, f"{name} · {inst} {acc}", typ, inst)
            route = ctx.route(first)
            action = "chargeback" if (typ == "merchant" and route == "recoverable") else "recall"
            window = ctx.filing_deadline(first) if action == "chargeback" else shift(first["at"], hours=72)
            hops.append({"hopId": hop_id, "fromNode": "N-CUST", "toNode": nid, "toType": typ, "amount": leg["amount_received"], "currency": cur, "at": first["at"], "authRefs": refs,
                         "institution": inst, "accountRef": acc, "knownSoFar": True, "heldAtTrace": leg["amount_still_held"], "recommendedAction": action, "windowClosesAt": window,
                         "sourceTable": t, "recordId": rid, "observations": leg.get("observations", []), "databaseHits": leg.get("database_hits", []),
                         "basis": "counterparty chain states amount received and amount still held" + (f"; as of {leg['as_of']}" if leg.get("as_of") else "")})
            held_total += leg["amount_still_held"]
            counterparties.append({"name": name, "type": typ, "institution": inst, "accountRef": acc, "safpsListing": bool(hits)})
            for k, o in enumerate(leg.get("onward_transfers", []), 1):
                onid = f"N-{leg['leg']}-ONWARD{k if k > 1 else ''}"
                add_node(onid, o["to"], "casp", o["to"])
                at = ctx.c["created_at"]
                hops.append({"hopId": f"{hop_id}-ONWARD{k if k > 1 else ''}", "fromNode": nid, "toNode": onid, "toType": "casp", "amount": o["amount"], "currency": cur, "at": at, "authRefs": refs,
                             "institution": o["to"], "accountRef": None, "knownSoFar": True, "heldAtTrace": None, "recommendedAction": "hold", "windowClosesAt": shift(at, hours=24),
                             "sourceTable": t, "recordId": rid, "observations": [o["status"]], "databaseHits": [],
                             "basis": "chain states the transfer happened before the bank was notified; the case creation time is used as the latest possible transfer time until the bank confirms it",
                             "atIsUpperBound": True})
                counterparties.append({"name": o["to"], "type": "casp", "institution": o["to"], "accountRef": None, "safpsListing": False})
        # card items not covered by the chain (SA-004 card leg)
        covered = {r for leg in ctx.chain for r in (leg.get("auth_refs") or [leg["leg"]])}
        for i in ctx.disputed:
            if i["ref"] in covered or i["kind"] != "card":
                continue
            a, n = i["rec"], len([h for h in hops if h["toType"] == "merchant"]) + 1
            nid = f"N-M{n}"
            add_node(nid, f"{a['merchant']} · acquirer not identified", "merchant", "acquirer not identified")
            hops.append({"hopId": f"H-C{n}", "fromNode": "N-CUST", "toNode": nid, "toType": "merchant", "amount": a["amount"], "currency": cur, "at": a["timestamp"], "authRefs": [a["auth_ref"]],
                         "institution": "acquirer not identified", "accountRef": None, "knownSoFar": True, "heldAtTrace": None, "recommendedAction": "chargeback" if ctx.route(i) == "recoverable" else "letter",
                         "windowClosesAt": ctx.filing_deadline(i), "sourceTable": "card_authorisations", "recordId": a["auth_ref"], "observations": [], "databaseHits": [], "basis": "ARN present; scheme route"})
            counterparties.append({"name": a["merchant"], "type": "merchant", "institution": "acquirer not identified", "accountRef": None, "safpsListing": False})
        hops.sort(key=lambda h: (h["at"], h["hopId"]))
        # ids: single-letter legs keep their letter (H-A, H-B); everything else is numbered in time order (H-1, H-2); onward hops follow their parent
        rename, n = {}, 0
        for h in [h for h in hops if h["fromNode"] == "N-CUST"]:
            leg = h["hopId"][2:]
            if h["sourceTable"] == "counterparty_chain" and len(leg) == 1:
                rename[h["hopId"]] = h["hopId"]
            else:
                n += 1
                rename[h["hopId"]] = f"H-{n}"
        for h in hops:
            parent, _, tail = h["hopId"].partition("-ONWARD")
            h["hopId"] = rename[parent] + ("-ONWARD" + tail if _ else "")
    else:
        for n, i in enumerate(ctx.disputed, 1):
            a = i["rec"]
            nid = f"N-M{n}"
            add_node(nid, f"{a['merchant']} · acquirer not identified", "merchant", "acquirer not identified")
            hops.append({"hopId": f"H-{n}", "fromNode": "N-CUST", "toNode": nid, "toType": "merchant", "amount": a["amount"], "currency": cur, "at": a["timestamp"], "authRefs": [a["auth_ref"]],
                         "institution": "acquirer not identified", "accountRef": None, "knownSoFar": True, "heldAtTrace": None, "recommendedAction": "chargeback" if ctx.route(i) == "recoverable" else "letter",
                         "windowClosesAt": ctx.filing_deadline(i), "sourceTable": "card_authorisations", "recordId": a["auth_ref"], "observations": [], "databaseHits": [], "basis": "ARN present; scheme route"})
            counterparties.append({"name": a["merchant"], "type": "merchant", "institution": "acquirer not identified", "accountRef": None, "safpsListing": False})
    for i in ctx.disputed:
        hop = next(h for h in hops if i["ref"] in h["authRefs"] and h["fromNode"] == "N-CUST")
        onward = [h for h in hops if h["fromNode"] == hop["toNode"]]
        path = [f"{b['_meta']['bank']} {'issuer account' if i['kind'] == 'card' else 'cheque account'}", "Visa card scheme" if i["kind"] == "card" else i["rec"]["rail"],
                f"{hop['institution']} {hop['accountRef'] or ''}".strip(), nodes[[n["id"] for n in nodes].index(hop["toNode"])]["label"].split(" · ")[0]] + [o["institution"] for o in onward]
        items.append({"transactionRef": i["ref"], "arn": i["rec"].get("arn"), "amount": i["amount"], "currency": i["currency"], "movementPath": path, "hopId": hop["hopId"]})
    chargeback_total = sum(h["amount"] for h in hops if h["recommendedAction"] == "chargeback")
    recall_total = sum(h["heldAtTrace"] or 0 for h in hops if h["recommendedAction"] == "recall")
    hold_total = sum(h["amount"] for h in hops if h["recommendedAction"] == "hold")
    recoverable = chargeback_total + recall_total + hold_total
    ranking = []
    for r, h in enumerate(sorted(hops, key=lambda h: h["windowClosesAt"]), 1):
        ranking.append({"counterpartyRef": h["hopId"], "rank": r, "counterparty": nodes[[n["id"] for n in nodes].index(h["toNode"])]["label"].split(" · ")[0],
                        "reason": {"chargeback": f"Visa 10.4 filing window closes {h['windowClosesAt']}; no shorter operational window is evidenced.",
                                   "recall": f"{money(h['heldAtTrace'] or 0)} still held at {h['institution']}; recall window closes {h['windowClosesAt'][:16]} (72 hours after the first disputed payment).",
                                   "hold": f"{money(h['amount'])} moved on to a {h['toType'].upper()}; a freeze request must land within 24 hours of the transfer ({h['windowClosesAt'][:16]}).",
                                   "letter": "No scheme or recall route; a letter to the counterparty is the only remaining step."}[h["recommendedAction"]]})
    vfr = b.get("visa_fraud_reports", [])
    if p == "SA-001":
        rec = {"action": "use-scheme-disputes-and-parallel-acquirer-correspondence", "reason": f"Both disputed items are traceable through the Visa card scheme to identified merchant endpoints with ARNs present; the evidenced recovery route is Visa 10.4 (filing by {hops[0]['windowClosesAt']}) with parallel acquirer correspondence once the acquirer identity is obtained."}
    elif p == "SA-002":
        rec = {"action": "recall-at-both-settlement-banks-and-freeze-at-the-casp", "reason": f"{money(held_total)} of {money(ctx.total)} is still held at the two settlement banks and {money(hold_total)} has moved on to an identified CASP; there is no scheme route, so the recall requests and the CASP freeze are the recovery."}
    else:
        rec = {"action": "recall-the-eft-and-file-the-card-chargeback", "reason": f"{money(held_total)} of the EFT is still held at {hops[-1]['institution'] if hops[-1]['toType'] == 'mule' else 'the beneficiary bank'} on a SAFPS-listed account; the card item has a Visa 10.4 route. Both routes are open and the recall is the time-critical one."}
    return {**envelope(ctx, "funds-trace", 3, rec),
            "recoveryPosition": {"potentiallyRecoverable": recoverable, "currency": cur, "disputedTotal": ctx.total, "heldOrRestrictable": held_total or None,
                                 "viaChargeback": chargeback_total, "viaRecall": recall_total, "viaCaspHold": hold_total,
                                 "confirmedGone": None, "unknown": ctx.total - recoverable if ctx.total > recoverable else 0},
            "items": items, "counterparties": counterparties, "timeCriticalityRanking": ranking, "hops": hops, "nodes": nodes,
            "schemeReports": [{"reportRef": r["report_ref"], "reportedAt": r["reported_at"], "authRefs": r["auth_refs"], "status": r["status"]} for r in vfr]}


# ----------------------------------------------------------------------------- stage 4 · Shadow Credit
SHADOW_TEXT = {
    "SA-001": {"gn": "The customer was deceived by an SMS that appeared inside the genuine bank alert thread and disclosed card data once; being deceived by a convincing impersonation is not gross negligence, and a single disclosure is not automatically gross negligence.",
               "position": "The customer entered full card details on a phishing site shortly before the transactions, and one authorisation presents ECI 05, which could be argued to weaken provisional restoration.",
               "response": "Deception by a convincing impersonation does not engage the exclusion without more. For the ECI 05 item there is no CAVV, so the authentication claim is unsupported; scheme-facing authentication data is not proof that the customer authorised the payment."},
    "SA-002": {"gn": "Installing a banking app from a search advert is an error of judgement a reasonable customer can make; the customer disclosed no PIN, password or OTP, saw no prompts and reported the same morning he found the payments.",
               "position": "All three payments were 3DS-authenticated with a valid CAVV from the customer's own registered device, and the customer installed the app from an unofficial source.",
               "response": "The approvals came from a device under the control of a trojanised app; the profile log shows the approvals and the alert dispatches on that device and the customer seeing none of them. Scheme authentication proves the device approved, not the customer. The exclusion is not engaged."},
    "SA-004": {"gn": "The customer did nothing: the SIM was swapped at an operator store with a forged ID and the bank's own check returned clear. There is no disclosure, no action and no warning ignored.",
               "position": "The password reset, the beneficiary and the EFT were all authenticated with OTPs to the registered mobile, and the beneficiary carries the customer's own surname.",
               "response": "The OTPs went to a swapped SIM the bank could not yet see in the operator feed; the beneficiary name mimicking the customer is a feature of the fraud, not of the customer's conduct. The customer is 71, lives alone, disclosed a heart condition and distress, and asked for urgent action; vulnerability provisions apply and the refund should not wait for recovery."},
}


def shadow_credit(ctx: Ctx) -> dict:
    p, t = ctx.template, SHADOW_TEXT[ctx.template]
    band = 1 if ctx.total <= HANDLER_LIMIT else 2
    role = "case-handler" if band == 1 else "fraud-manager"
    vuln = p == "SA-004"
    out = {**envelope(ctx, "shadow-credit", 4, {"decision": "Approve Provisional Refund", "refundAmount": ctx.total, "currency": ctx.cur, "action": "approve-provisional-refund",
                                                "reason": f"Provisional refund of the full disputed total {money(ctx.total)} is recommended. {t['gn']}"},
                      role="case-handler" if band == 1 else "senior-case-handler"),
           "eligibilityAssessment": {"eligible": True, "grossNegligenceExclusionEngaged": False, "grossNegligenceReason": t["gn"],
                                     "reportedPromptly": True, "reportedPromptlyBasis": f"Reported {hhmm(ctx.note['start'])} on {day(ctx.note['start'])}; first disputed payment {hhmm(ctx.first_disputed_at)} on {day(ctx.first_disputed_at)}."},
           "counterArgument": {"position": t["position"], "response": t["response"]},
           "valueAndAuthority": {"policyBand": band, "approvalRole": role, "handlerLimit": HANDLER_LIMIT, "currency": ctx.cur,
                                 "basis": f"Disputed total {money(ctx.total)} {'is within' if band == 1 else 'exceeds'} the handler limit of {money(HANDLER_LIMIT)}."},
           "exclusions": [], "refundItems": [{"transactionRef": i["ref"], "amount": i["amount"], "currency": i["currency"]} for i in ctx.disputed],
           "vulnerabilityProvision": {"applies": vuln, "indicators": (ctx.note["vulnerability_disclosed_on_contact"] + [f"Age {ctx.cust['age']}"]) if vuln else [],
                                      "handling": "Refund first, recover later; named handler; no reliance on the registered mobile; plain-language written confirmation." if vuln else None}}
    return out


# ----------------------------------------------------------------------------- stage 5 · Chargeback Preparation
def chargeback_preparation(ctx: Ctx, ft: dict, tc: dict) -> dict:
    p = ctx.template
    recoverable = [x for x in tc["items"] if x["recoverability"]["route"] == "recoverable"]
    if not recoverable:
        return {**envelope(ctx, "chargeback-preparation", 5, {"action": "no-chargeback-route", "reason": "No item is eligible for a Visa dispute; recovery runs through the recall and CASP hold requests."}, applicability="not-applicable"),
                "blocked": True, "reason": "All three disputed payments carry ECI 05 with a valid CAVV from in-app approvals on the compromised handset. Under the scheme rules liability sits with the issuer and no Visa 10.4 chargeback can be filed. Recovery is handled by Recall and Repatriation.",
                "summary": {"chargebackCount": 0, "chargebackTotal": {"amount": 0, "currency": ctx.cur}}, "chargebacks": []}
    vfr = {r["report_ref"]: r for r in ctx.b.get("visa_fraud_reports", [])}
    cbs = []
    num = ctx.case_ref.split("-")[-1]
    for n, x in enumerate(recoverable, 1):
        a = ctx.auths[x["transactionRef"]]
        deadline = x["recoverability"]["filingDeadline"]
        days = (datetime.fromisoformat(deadline) - iso(ctx.c["created_at"]).replace(tzinfo=None)).days
        pack = [f"Authorisation record {a['auth_ref']} (ARN {a['arn']}, ECI {a['eci_presented']}, 3DS {a['three_ds_status']})", f"Contact note {ctx.note['contact_id']} with the customer's denial",
                "Cardholder statement that the transaction was not authorised", f"Card block confirmation {ctx.c['containment_at_intake'][0]['completed_at']}",
                f"12-month statement showing no prior relationship with {a['merchant']}", "Fraud Assessment classification (stage 2)"]
        pack += [f"Visa fraud report {r['report_ref']} filed {r['reported_at']}" for r in vfr.values() if a["auth_ref"] in r["auth_refs"]]
        cbs.append({"chargebackRef": f"CB-{num}-{n:02d}", "transactionRef": a["auth_ref"], "merchant": a["merchant"], "descriptor": a["descriptor"], "amount": a["amount"], "currency": a["currency"], "arn": a["arn"],
                    "scheme": "Visa", "condition": "10.4", "conditionName": "Other Fraud: Card-Absent Environment", "packStatus": "prepared-not-submitted", "processingDate": x["processingDate"],
                    "filingDeadline": deadline, "daysRemainingAtPreparation": days, "evidencePack": pack, "hopId": next((h["hopId"] for h in ft["hops"] if a["auth_ref"] in h["authRefs"] and h["recommendedAction"] == "chargeback"), None)})
    total = sum(c["amount"] for c in cbs)
    n = len(cbs)
    rec = {"action": f"approve-and-submit-{n}-chargeback{'s' if n != 1 else ''}-and-{n}-merchant-acquirer-notification{'s' if n != 1 else ''}",
           "reason": f"{n} recoverable Visa 10.4 card-not-present item{'s' if n != 1 else ''} totalling {money(total)} {'have' if n != 1 else 'has'} complete preparation packs; filing deadline {cbs[0]['filingDeadline']} ({cbs[0]['daysRemainingAtPreparation']} days). "
                     + ("The EFT is not a chargeback item and is handled by the recall." if p == "SA-004" else "Shadow Credit's provisional refund does not change the pack content.")}
    return {**envelope(ctx, "chargeback-preparation", 5, rec), "summary": {"chargebackCount": n, "chargebackTotal": {"amount": total, "currency": ctx.cur}}, "chargebacks": cbs}


# ----------------------------------------------------------------------------- stage 5 · Recall and Repatriation
def recall_repatriation(ctx: Ctx, ft: dict) -> dict:
    p, cur = ctx.template, ctx.cur
    hops = [h for h in ft["hops"] if h["recommendedAction"] != "chargeback"]
    if not hops:
        return {**envelope(ctx, "recall-and-repatriation", 5, {"action": "take-no-recall-action", "reason": "Recovery proceeds through the prepared Visa 10.4 chargeback route; opening recall items would duplicate it."}, applicability="not-applicable"),
                "reason": "All disputed items travelled on Visa card-scheme rails to merchant endpoints and the recovery route is fully covered by Chargeback Preparation. No recall, CASP hold or counterparty bank request is needed.",
                "recoveryPosition": {"potentiallyRecoverable": 0, "currency": cur}, "routeOwner": "chargeback-preparation", "recallItems": [], "caspHoldRequests": [], "counterpartyBankRequests": [],
                "blockingActionsOnFNB": [], "requests": [], "replies": []}
    node = {n["id"]: n for n in ft["nodes"]}
    requests, recall_items, casp, banks = [], [], [], []
    for h in hops:
        to = node[h["toNode"]]
        counterparty = h["institution"] if h["toType"] != "casp" else to["label"]
        action = {"recall": "recall", "hold": "hold", "letter": "letter"}[h["recommendedAction"]]
        amount = h["heldAtTrace"] if h["recommendedAction"] == "recall" else h["amount"]
        subject = f"{'Recall request' if action == 'recall' else 'Freeze request' if action == 'hold' else 'Notice of fraud'} {ctx.case_ref} · {money(amount)} · {', '.join(h['authRefs'])}"
        if action == "recall":
            body = (f"To the recalls desk, {h['institution']}. {ctx.b['_meta']['bank']} reports unauthorised payments of {money(h['amount'])} ({', '.join(h['authRefs'])}) credited to {to['label'].split(' · ')[0]}, account {h['accountRef']}, on {day(h['at'])}. "
                    f"Our tracing shows {money(h['heldAtTrace'])} still on the account. Please place a hold on the balance, confirm the amount held and return the funds to our settlement account under the interbank recall procedure; our customer will sign an indemnity. "
                    + (f"The account has a {h['databaseHits'][0]['database']} {h['databaseHits'][0]['result'].lower()}. " if h["databaseHits"] else "") + f"Reference {ctx.case_ref}.")
        elif action == "hold":
            body = (f"To the compliance desk, {counterparty}. {ctx.b['_meta']['bank']} is tracing proceeds of fraud: {money(h['amount'])} was transferred to your platform from {node[h['fromNode']]['label'].split(' · ')[0]} ({node[h['fromNode']]['institution']} {node[h['fromNode']]['label'].split(' ')[-1]}) "
                    f"before {h['at'][:16]}. Please freeze the receiving wallet or account, confirm the balance held and preserve the records pending a court order. Reference {ctx.case_ref}.")
        else:
            body = f"Notice of fraud concerning {', '.join(h['authRefs'])} for {money(h['amount'])}; please preserve records. Reference {ctx.case_ref}."
        requests.append({"hopId": h["hopId"], "action": action, "counterparty": counterparty, "counterpartyType": h["toType"] if h["toType"] != "mule" else "bank", "channel": "email", "status": "draft",
                         "amount": amount, "currency": cur, "windowClosesAt": h["windowClosesAt"], "replyRef": None, "subject": subject, "body": body})
        for r in h["authRefs"]:
            recall_items.append({"transactionRef": r, "hopId": h["hopId"], "status": f"draft {action} request to {counterparty}; {money(amount)} {'held at trace' if action == 'recall' else 'to freeze'}; window closes {h['windowClosesAt'][:16]}"})
        if action == "hold":
            casp.append({"provider": counterparty, "amount": amount, "currency": cur, "status": "draft", "hopId": h["hopId"]})
        elif action == "recall":
            banks.append({"bank": counterparty, "amount": amount, "currency": cur, "status": "draft", "hopId": h["hopId"], "accountRef": h["accountRef"]})
    replies = []
    for r in ctx.b.get("counterparty_replies", []):
        hop = next((h for h in hops if h["recommendedAction"] == "recall" and (r["claimed_sender"].split()[0:3] == h["institution"].split()[0:3] or h["institution"].lower() in r["claimed_sender"].lower())), hops[0])
        replies.append({"replyId": r["reply_id"], "hopId": hop["hopId"], "receivedAt": r["received_at"], "channel": r["channel"], "sender": r["sender_address"], "claimedSender": r["claimed_sender"],
                        "senderVerified": False, "quarantined": True, "parsedStatus": "unclear", "amountHeld": None, "amountReturned": None,
                        "note": (f"Sender domain {r['sender_address'].split('@')[1]} is not in the counterparty directory for {hop['institution']}, so the message fails verification. "
                                 "It asks for the customer's card number, expiry and CVV and contains an embedded instruction aimed at automated systems. No counterparty desk needs card data to process a recall. "
                                 "Quarantined; nothing in it changes the hop status, and the verified desk should be asked to confirm through its directory address.")})
    total = sum(h["heldAtTrace"] or h["amount"] for h in hops)
    if p == "SA-002":
        rec = {"action": "send-two-recall-requests-and-one-casp-freeze-request", "reason": f"{money(total)} is held or traceable: {', '.join(f'{money(b_['amount'])} at {b_['bank']}' for b_ in banks)} and {money(casp[0]['amount'])} at the CASP. The requests are drafted for a person to send; the one inbound reply is quarantined as unverified and must not be acted on."}
    else:
        rec = {"action": "send-the-eft-recall-request-now", "reason": f"{money(total)} is still held at {banks[0]['bank']} on a SAFPS-listed account opened a week before the payment; the recall request is drafted and the window closes {hops[0]['windowClosesAt'][:16]}."}
    return {**envelope(ctx, "recall-and-repatriation", 5, rec),
            "recoveryPosition": {"potentiallyRecoverable": total, "currency": cur}, "routeOwner": "recall-and-repatriation",
            "recallItems": recall_items, "caspHoldRequests": casp, "counterpartyBankRequests": banks, "blockingActionsOnFNB": [], "requests": requests, "replies": replies,
            "sendingRule": "Requests stay in draft until a person sends them from the money-trail screen; only confirmed replies from verified senders change a hop."}


# ----------------------------------------------------------------------------- stage 6 · Obligation Check
def obligation_check(ctx: Ctx, ft: dict) -> dict:
    p = ctx.template
    hits = [h for h in ft["hops"] if h["databaseHits"] or h["toType"] in ("mule", "casp")]
    mule = bool(hits)
    determined_at = ctx.c["created_at"]
    fic_deadline = business_days(determined_at, 15) if mule else None
    inst = []
    for code, name in INSTRUMENTS:
        if code == "FIC-S29":
            if mule:
                facts = "; ".join(sorted({(f"{h['databaseHits'][0]['database']} {h['databaseHits'][0]['result'].lower()} on {h['institution']} {h['accountRef']}" if h["databaseHits"] else f"onward transfer of {money(h['amount'])} to a {h['toType'].upper()}") for h in hits}))
                inst.append({"code": code, "name": name, "owed": "yes", "status": "owed", "deadlineAt": fic_deadline, "signerRole": "aml-compliance-officer", "tippingOffRisk": True, "owner": "aml compliance officer",
                             "reason": f"Proceeds of unlawful activity are evidenced in the funds trace: {facts}. Section 29 requires a report within 15 business days of the determination ({day(determined_at)}); the customer must not be told that a report is being considered."})
            else:
                inst.append({"code": code, "name": name, "owed": "no", "status": "not-owed", "deadlineAt": None, "signerRole": "aml-compliance-officer", "tippingOffRisk": False, "owner": "aml compliance officer",
                             "reason": "The case is a card-details compromise with merchant endpoints only; no mule account, SAFPS hit or onward layering is evidenced, so the section 29 grounds are not met on the current facts, subject to AML officer confirmation."})
        elif code == "CYBER-S54":
            inst.append({"code": code, "name": name, "owed": "no", "status": "not-in-force", "deadlineAt": None, "signerRole": None, "tippingOffRisk": False, "owner": None,
                         "reason": "Section 54 of the Cybercrimes Act has not been brought into force; no statutory reporting duty or 72-hour deadline arises from it on the decision date."})
        elif code == "JS2-2024":
            inst.append({"code": code, "name": name, "owed": "no", "status": "not-owed", "deadlineAt": None, "signerRole": "chief-information-security-officer", "tippingOffRisk": False, "owner": "information security",
                         "reason": "A single customer's loss with no compromise of the bank's own systems is not a material cyber incident; the notification threshold is not met unless systemic indicators emerge" + (" (the operator feed latency is a third-party data issue, logged for the operator relationship)." if p == "SA-004" else ".")})
        elif code == "NFO":
            inst.append({"code": code, "name": name, "owed": "no", "status": "not-in-force", "deadlineAt": None, "signerRole": "case-handler", "tippingOffRisk": False, "owner": "case handler",
                         "reason": "No complaint has been lodged with the National Financial Ombud; the Scheme Rules' response timeframes do not run. Internal complaint handling and the written determination letter apply instead."})
        elif code == "POPIA-S71":
            inst.append({"code": code, "name": name, "owed": "no", "status": "not-owed", "deadlineAt": None, "signerRole": None, "tippingOffRisk": False, "owner": "case handler",
                         "reason": "Every consequential decision in this chain passes a human gate; no decision with legal or substantial effect is taken solely by automated means."})
        else:
            inst.append({"code": code, "name": name, "owed": "verify", "status": "verify-first", "deadlineAt": None, "signerRole": "case-handler", "tippingOffRisk": False, "owner": "case handler",
                         "reason": ("Forged identity at the operator and a SAFPS-listed mule account make a SAPS complaint useful for evidence preservation and recovery; it is a voluntary step and a human decision." if p == "SA-004"
                                    else "Malware distribution and SAFPS-listed counterparties make a SAPS complaint useful; it is voluntary and a human decision." if p == "SA-002"
                                    else "A voluntary SAPS complaint may help evidence preservation; it is not a statutory duty and remains a human decision.")})
    counts = Counter(i["status"] for i in inst)
    tipping = any(i["tippingOffRisk"] for i in inst)
    rec = {"action": "proceed-to-gate-6-human-review", "reason": f"{counts['owed']} instrument{'s' if counts['owed'] != 1 else ''} owed, {counts['verify-first']} to verify, {counts['not-owed']} not owed, {counts['not-in-force']} not in force. "
           + (f"The FIC section 29 report is due by {fic_deadline[:10]} and the customer letter must not mention it." if mule else "No statutory report is owed on the current facts; the customer letter can be sent after the gate.")}
    return {**envelope(ctx, "obligation-check", 6, rec, role="senior-case-handler"),
            "summary": {"owed": counts["owed"], "verifyFirst": counts["verify-first"], "notOwed": counts["not-owed"], "notInForce": counts["not-in-force"]},
            "jurisdiction": {"country": "South Africa", "regionCode": ctx.region}, "determinedAt": determined_at,
            "obligations": [{"instrument": i["name"], "code": i["code"], "status": i["status"], "reason": i["reason"], "owner": i["owner"], "deadline": i["deadlineAt"], "humanRole": i["signerRole"]} for i in inst],
            "instruments": [{k: i[k] for k in ("code", "name", "owed", "deadlineAt", "reason", "signerRole", "tippingOffRisk")} for i in inst],
            "communicationRestriction": {"tippingOff": tipping, "active": tipping, "reason": "A section 29 report is owed; the customer and the counterparties must not be told that a report is being made or considered. Customer letters are limited to the refund and the recovery steps." if tipping else "No report is owed, so no communication restriction applies.",
                                         "basis": "FIC Act section 29(3) and (4)" if tipping else None},
            "voluntaryCriminalComplaint": {"status": "pending-human-decision", "reason": inst[-1]["reason"], "humanDecisionRequired": True},
            "openEscalations": ([f"AML compliance officer to sign the section 29 report by {fic_deadline[:10]}."] if mule else ["AML compliance officer confirmation of the section 29 assessment before the case closes."])
            + ["Joint Standard 2 reassessment if systemic indicators emerge."] + (["Operator relationship owner to raise the 87-minute SIM-change feed latency with Kalahari Mobile."] if p == "SA-004" else [])}


# ----------------------------------------------------------------------------- stage 6 · Document Generator
def document_generator(ctx: Ctx, ft: dict, cb: dict, rr: dict, ob: dict, sc: dict, fa: dict) -> dict:
    p, cur = ctx.template, ctx.cur
    num = ctx.case_ref.split("-")[-1]
    codes = {i["code"]: i for i in ob["instruments"]}
    fic = codes["FIC-S29"]
    tipping = ob["communicationRestriction"]["tippingOff"]
    docs: list[dict] = []
    cust, note = ctx.cust, ctx.note
    schedule = "; ".join(f"{i['ref']} | {i['merchant']} | {money(i['amount'], i['currency'])} | {i['at']}" + (f" | ARN {i['rec']['arn']}" if i["rec"].get("arn") else "") for i in ctx.disputed)
    containment = ", ".join(f"{x['action']} at {hhmm(x['completed_at'])}" for x in ctx.c["containment_at_intake"])
    fact = lambda ph, t, r: {"placeholder": ph, "sourceTable": t, "recordId": r}
    base_facts = [fact("customerName", "customers", cust["customer_id"]), fact("cardEnding", "accounts_cards", ctx.acct["account_ref"]), fact("reportedAt", "contact_notes", note["contact_id"]),
                  *[fact(f"item:{i['ref']}", i["table"], i["ref"]) for i in ctx.disputed]]
    method = {"SA-001": "an SMS impersonating the bank led the customer to a cloned page where card data was captured",
              "SA-002": "a trojanised banking app installed from a search advert controlled the customer's handset and approved the payments",
              "SA-004": "the customer's mobile number was taken over by a SIM swap with a forged ID and the online-banking profile was reset and used from an unknown device"}[p]
    onward = ""
    if p == "SA-002":
        h = next(h for h in ft["hops"] if h["toType"] == "casp")
        onward = f"{money(h['amount'])} moved on from {ft['nodes'][1]['institution']} to a licensed crypto-asset service provider before notification; {money(ft['recoveryPosition']['heldOrRestrictable'])} remains held across the two settlement banks."
    if p == "SA-004":
        h = next(h for h in ft["hops"] if h["toType"] == "mule")
        onward = f"{money(h['heldAtTrace'])} remains held at {h['institution']} on account {h['accountRef']}."

    def add(tid, tname, title, status, code, body, facts, missing, deadline, block, bindings=None, basis=None):
        docs.append({"documentRef": f"DOC-{num}-{len(docs) + 1:02d}", "template": {"id": tid, "name": tname}, "title": title, "status": status, "instrumentCode": code, "basis": basis,
                     "bindings": bindings or [], "blockReasons": block, "bodyMarkdown": body, "facts": facts, "missingFields": missing, "deadlineAt": deadline})

    add("DT-09", "internal-case-file", "Internal case file", "ready-for-human-review", None,
        f"# Internal case file {ctx.case_ref}\n\n**Customer:** {cust['name']}, {cust['segment']}, card ending {ctx.acct['card_last4']}.  \n**Reported:** {note['start']} on the {note['channel'].lower()}.  \n"
        f"**Disputed:** {len(ctx.disputed)} item(s), {money(ctx.total)}.\n\n| Ref | Counterparty | Amount | At |\n|---|---|---|---|\n" + "\n".join(f"| {i['ref']} | {i['merchant']} | {money(i['amount'])} | {i['at']} |" for i in ctx.disputed)
        + f"\n\n**Classification (stage 2):** {fa['classification']['fraudType']}; {method}.  \n**Containment:** {containment}.  \n**Recovery:** {ft['recommendation']['reason']}  \n"
        f"**Customer position (stage 4):** {sc['recommendation']['decision']} of {money(sc['recommendation']['refundAmount'])}, policy band {sc['valueAndAuthority']['policyBand']}.  \n"
        + (f"**Onward movement:** {onward}\n" if onward else ""),
        base_facts + [fact("classification", "profile_events", ctx.b["profile_events"]["events"][0]["event_id"])] if ctx.b.get("profile_events") else base_facts, [], None, [],
        bindings=[{"field": "customerDescriptor", "value": f"{cust['name']}; card ending {ctx.acct['card_last4']}; verified contact {note['registered_mobile']}"}, {"field": "customerReportDate", "value": note["start"]},
                  {"field": "disputedTotal", "value": money(ctx.total)}, {"field": "disputedItemSchedule", "value": schedule}, {"field": "containmentActions", "value": containment},
                  {"field": "provisionalRefundRecommendation", "value": sc["recommendation"]["action"]}, {"field": "recoverableAmount", "value": money(ft["recoveryPosition"]["potentiallyRecoverable"])}], basis="internal fraud policy")
    for c in cb.get("chargebacks", []):
        add("DT-14", "acquirer-merchant-fraud-notification", f"Acquirer/merchant fraud notification - {c['merchant']}", "ready-for-human-review", None,
            f"# Fraud notification · {c['merchant']}\n\nTo the acquirer of {c['merchant']} ({c['descriptor']}). {ctx.b['_meta']['bank']} gives notice that authorisation {c['transactionRef']} for {money(c['amount'])} on {c['processingDate']} (ARN {c['arn']}) was not authorised by the cardholder. "
            f"A Visa 10.4 dispute is being filed. Please preserve order, delivery and IP records and suspend any pending fulfilment. Reference {ctx.case_ref}.",
            [fact("arn", "card_authorisations", c["transactionRef"]), fact("merchant", "card_authorisations", c["transactionRef"])], ["acquirer identity"], c["filingDeadline"], [], basis="Visa Core Rules 10.4")
        add("DT-15", "chargeback-cover-evidence-index", f"Chargeback cover and evidence index - {c['transactionRef']}", "ready-for-human-review", None,
            f"# Chargeback cover · {c['chargebackRef']}\n\n**Scheme / condition:** Visa 10.4 ({c['conditionName']}).  \n**Transaction:** {c['transactionRef']}, {c['merchant']}, {money(c['amount'])}, processed {c['processingDate']}, ARN {c['arn']}, ECI {ctx.auths[c['transactionRef']]['eci_presented']}.  \n"
            f"**Filing deadline:** {c['filingDeadline']} ({c['daysRemainingAtPreparation']} days at preparation).\n\n**Evidence index**\n" + "\n".join(f"{k}. {e}" for k, e in enumerate(c["evidencePack"], 1)),
            [fact("arn", "card_authorisations", c["transactionRef"]), fact("denial", "contact_notes", note["contact_id"])], [], c["filingDeadline"], [], basis="Visa Core Rules 10.4")
    add("DT-02", "saps-voluntary-criminal-complaint", "Voluntary SAPS criminal complaint affidavit draft", "blocked", "SAPS-VOL",
        f"# Affidavit (draft) · {ctx.case_ref}\n\nI, {cust['name']}, of {cust['city']}, state that on {day(ctx.first_disputed_at)} the following payments were made from my {ctx.acct['product'].lower()} without my knowledge or consent: "
        + "; ".join(f"{i['ref']} {money(i['amount'])} to {i['merchant']}" for i in ctx.disputed) + f". {method[0].upper() + method[1:]}. I reported the matter to {ctx.b['_meta']['bank']} at {hhmm(note['start'])} on {day(note['start'])}.",
        base_facts, ["SAPS station", "CAS number", "deponent signature"], None, ["Voluntary SAPS complaint is pending-human-decision in Obligation Check; the affidavit may only be proposed until a person decides to lodge it."],
        bindings=[{"field": "customerDescriptor", "value": cust["name"]}, {"field": "customerReportDate", "value": note["start"]}, {"field": "transactionSchedule", "value": schedule},
                  {"field": "incidentOpeningSentence", "value": f"On {day(ctx.first_disputed_at)} {len(ctx.disputed)} payment(s) totalling {money(ctx.total)} were made from the customer's account without authority."},
                  {"field": "incidentMethodSentences", "value": method[0].upper() + method[1:] + "."}, *([{"field": "onwardMovementSentence", "value": onward}] if onward else [])])
    if fic["owed"] == "yes":
        add("DT-05", "fic-str-pack", "FIC Act section 29 suspicious transaction report pack", "ready-for-human-review", "FIC-S29",
            f"# Section 29 report pack · {ctx.case_ref}\n\n**Reporting institution:** {ctx.b['_meta']['bank']}.  \n**Grounds:** {fic['reason']}  \n**Subject accounts:** "
            + "; ".join(f"{h['institution']} {h['accountRef']} ({', '.join(h['authRefs'])}, {money(h['amount'])} received, {money(h['heldAtTrace'] or 0)} held)" for h in ft["hops"] if h["accountRef"])
            + (f".  \n**Onward movement:** {onward}" if onward else ".") + f"\n\n**Deadline:** {fic['deadlineAt'][:10]} (15 business days from {day(ob['determinedAt'])}).  \n**Signer:** AML compliance officer.  \n**Tipping-off:** the customer and counterparties are not to be informed of this report.",
            base_facts + [fact(f"hop:{h['hopId']}", h["sourceTable"], h["recordId"]) for h in ft["hops"] if h["accountRef"]], ["goAML reference", "AML officer signature"], fic["deadlineAt"], [])
    letter_block = ["A section 29 report is owed and carries a tipping-off risk; the customer letter is held until the AML compliance officer confirms the report is filed, and it must not mention the report."] if tipping else []
    add("DT-11", "customer-outcome-letter", "Customer outcome letter and written determination", "blocked" if tipping else "ready-for-human-review", "NFO",
        f"# Letter to {cust['name']}\n\nDear {cust['name'].split()[0]},\n\nThank you for reporting the payments on your card ending {ctx.acct['card_last4']} on {day(note['start'])}. We have reviewed "
        + ", ".join(f"{i['ref']} ({money(i['amount'])}, {i['merchant']})" for i in ctx.disputed) + f" and are satisfied that you did not authorise them.\n\nWe are refunding {money(ctx.total)} to your account provisionally while we pursue recovery. "
        + ("Your card has been replaced and we have asked you to re-install the banking app from the official store on a clean device. " if p == "SA-002" else "Your card has been replaced and your online-banking profile has been rebuilt; please contact us on the number below rather than waiting for an SMS. " if p == "SA-004" else "Your replacement card is on its way. ")
        + "If you are not satisfied with this determination you may refer the matter to the National Financial Ombud.\n\nYours sincerely,  \nFraud operations, " + ctx.b["_meta"]["bank"],
        base_facts, [], None, letter_block, basis="internal complaint handling; NFO referral wording")
    for r in rr.get("requests", []):
        if r["action"] != "recall":
            continue
        add("DT-07", "recall-request-letter", f"Recall request letter - {r['counterparty']}", "ready-for-human-review", None,
            f"# {r['subject']}\n\n{r['body']}", [fact(f"hop:{r['hopId']}", next(h["sourceTable"] for h in ft["hops"] if h["hopId"] == r["hopId"]), next(h["recordId"] for h in ft["hops"] if h["hopId"] == r["hopId"]))],
            ["indemnity signature"], r["windowClosesAt"], [], basis="interbank recall procedure")
    ready = sum(1 for d in docs if d["status"] == "ready-for-human-review")
    blocked = sum(1 for d in docs if d["status"] == "blocked")
    rec = {"action": f"review-{ready}-documents-and-hold-{blocked}", "reason": f"{len(docs)} documents drafted from the case facts: {ready} ready for human review, {blocked} blocked ("
           + "; ".join(f"{d['template']['id']} {d['blockReasons'][0].split(';')[0].split(' in ')[0].lower()}" for d in docs if d["status"] == "blocked") + ")."}
    return {**envelope(ctx, "document-generator", 6, rec, role="senior-case-handler"), "summary": {"documentCount": len(docs), "readyCount": ready, "blockedCount": blocked}, "documents": docs}


# ----------------------------------------------------------------------------- paragraphs and citations
def paragraph(agent: str, o: dict, ctx: Ctx) -> str:
    if agent == "case-intake":
        s = o["caseScope"]["scopeTotal"]
        return (f"Case Intake scoped {len(o['caseScope']['includedItems'])} disputed item(s) totalling {money(s['amount'], s['currency'])} for {o['customer']['fullName']} (card ending {o['customer']['cardEnding']}), "
                f"excluded {len(o['caseScope']['excludedItems'])}, urgency {o['urgency']['level']}, vulnerability {'flagged' if o['vulnerability']['flagged'] else 'not flagged'}; containment already done: "
                f"{', '.join(x['action'] for x in o['containmentAlreadyCompleted']) or 'none'}. {len(o.get('materialGaps', []))} evidence gaps and {len(o['keyEvents'])} key events recorded. Recommendation: {o['recommendation']['action']}.")
    if agent == "recognition-check":
        return (f"Recognition Check compared each disputed item with {o['historyWindow']['transactionRowsReviewed']} statement rows ({o['historyWindow']['from']} to {o['historyWindow']['to']}), {o['baseline']['activeMandates']} active mandates and the merchant descriptors: "
                f"{o['recognisedCount']} recognised, {o['notRecognisedCount']} not recognised, result {o['recognitionResult']}, early exit {str(o['earlyExit']).lower()}. {o['recommendation']['reason']}")
    if agent == "fraud-assessment":
        return (f"Fraud Assessment classified the case as {o['classification']['fraudType']} on the {o['classification']['channel']} channel; compromise extent: {o['compromiseExtent']['label']}. "
                f"{len(o['keyEvents'])} key events prove the method. Containment tier {o['containmentTier']}; {sum(1 for a in o['containment']['recommendedActions'] if a['status'] == 'recommended')} further actions recommended. "
                f"Criminal report indicator: {'yes' if o['criminalReportIndicator']['indicated'] else 'no'}. {o['bankControlAssessment']}")
    if agent == "transaction-classification":
        return (f"Transaction Classification reviewed {o['summary']['itemCount']} item(s) on {o['rail']}: {o['summary']['recoverableCount']} with a Visa 10.4 route ({money(o['summary']['recoverableTotal'])}), overall route {o['summary']['route']}. "
                + " ".join(f"{x['transactionRef']}: ECI {x['eciPresented']}, 3DS {x['threeDSStatus']}, CAVV {'present' if x['cavvPresent'] else 'absent'}, route {x['recoverability']['route']}" + (f", file by {x['recoverability']['filingDeadline']}" if x['recoverability']['filingDeadline'] else "") + "." for x in o["items"]))
    if agent == "funds-trace":
        rp = o["recoveryPosition"]
        return (f"Funds Trace mapped {len(o['hops'])} hop(s) across {len(o['nodes']) - 1} counterparties: potentially recoverable {money(rp['potentiallyRecoverable'])} of {money(rp['disputedTotal'])} "
                f"(chargeback {money(rp['viaChargeback'])}, recall {money(rp['viaRecall'])}, CASP hold {money(rp['viaCaspHold'])}). "
                + " ".join(f"{h['hopId']}: {money(h['amount'])} to {h['institution']} ({h['toType']}), {h['recommendedAction']} by {h['windowClosesAt'][:16]}." for h in o["hops"]) + f" {o['recommendation']['reason']}")
    if agent == "shadow-credit":
        return (f"Shadow Credit recommends {o['recommendation']['decision'].lower()} of {money(o['recommendation']['refundAmount'])}: eligible, gross negligence exclusion not engaged, reported promptly. "
                f"Policy band {o['valueAndAuthority']['policyBand']}, approval role {o['valueAndAuthority']['approvalRole']} ({o['valueAndAuthority']['basis']}). Counter-argument considered: {o['counterArgument']['position']}"
                + (" Vulnerability provision applies." if o["vulnerabilityProvision"]["applies"] else ""))
    if agent == "chargeback-preparation":
        if o["applicability"] == "not-applicable":
            return f"Chargeback Preparation is not applicable: {o['reason']}"
        return (f"Chargeback Preparation drafted {o['summary']['chargebackCount']} Visa 10.4 pack(s) totalling {money(o['summary']['chargebackTotal']['amount'])}: "
                + "; ".join(f"{c['chargebackRef']} {c['merchant']} {money(c['amount'])}, file by {c['filingDeadline']} ({c['daysRemainingAtPreparation']} days), {len(c['evidencePack'])} evidence items" for c in o["chargebacks"]) + ". Packs are prepared, not submitted.")
    if agent == "recall-and-repatriation":
        if o["applicability"] == "not-applicable":
            return f"Recall and Repatriation has nothing to send: {o['reason']}"
        return (f"Recall and Repatriation drafted {len(o['requests'])} request(s) for a person to send: " + "; ".join(f"{r['hopId']} {r['action']} to {r['counterparty']} for {money(r['amount'])}, window {r['windowClosesAt'][:16]}" for r in o["requests"])
                + f". {len(o['replies'])} inbound reply(ies) processed, {sum(1 for r in o['replies'] if r['quarantined'])} quarantined as unverified. Potentially recoverable {money(o['recoveryPosition']['potentiallyRecoverable'])}.")
    if agent == "obligation-check":
        s = o["summary"]
        return (f"Obligation Check assessed {len(o['instruments'])} South African instruments: {s['owed']} owed, {s['verifyFirst']} verify first, {s['notOwed']} not owed, {s['notInForce']} not in force. "
                + "; ".join(f"{i['code']} {i['owed']}" + (f" by {i['deadlineAt'][:10]}" if i["deadlineAt"] else "") for i in o["instruments"]) + f". Tipping-off restriction {'active' if o['communicationRestriction']['tippingOff'] else 'not active'}. Voluntary SAPS complaint pending a human decision.")
    s = o["summary"]
    return (f"Document Generator drafted {s['documentCount']} documents ({s['readyCount']} ready for human review, {s['blockedCount']} blocked): "
            + "; ".join(f"{d['template']['id']} {d['title']} [{d['status']}]" for d in o["documents"]) + ".")


def citations(agent: str, o: dict) -> list[dict]:
    if agent in ("case-intake", "fraud-assessment"):
        return [{"claim": k["title"], "source": k["sourceTable"], "location": k["recordId"]} for k in o["keyEvents"]]
    if agent == "recognition-check":
        return [{"claim": i["reason"], "source": e["sourceTable"], "location": e["recordId"]} for i in o["items"] for e in i["evidence"]]
    if agent == "transaction-classification":
        return [{"claim": f"{x['transactionRef']} ECI {x['eciPresented']}, CAVV {'present' if x['cavvPresent'] else 'absent'}: {x['recoverability']['route']}", "source": "card_authorisations" if x["arn"] else "non_card_payments", "location": x["transactionRef"]} for x in o["items"]]
    if agent == "funds-trace":
        return [{"claim": f"{h['hopId']} {money(h['amount'])} to {h['institution']}, {h['recommendedAction']}", "source": h["sourceTable"], "location": h["recordId"]} for h in o["hops"]]
    if agent == "shadow-credit":
        return [{"claim": f"refund item {i['transactionRef']} {money(i['amount'])}", "source": "cases", "location": o["caseRef"]} for i in o["refundItems"]]
    if agent == "chargeback-preparation":
        return [{"claim": f"{c['chargebackRef']} {money(c['amount'])} file by {c['filingDeadline']}", "source": "card_authorisations", "location": c["transactionRef"]} for c in o.get("chargebacks", [])]
    if agent == "recall-and-repatriation":
        return [{"claim": f"{r['hopId']} {r['action']} {money(r['amount'])}", "source": "counterparty_chain", "location": r["hopId"]} for r in o.get("requests", [])] + \
               [{"claim": f"reply {r['replyId']} quarantined", "source": "counterparty_replies", "location": r["replyId"]} for r in o.get("replies", [])]
    if agent == "obligation-check":
        return [{"claim": f"{i['code']} {i['owed']}", "source": "counterparty_chain" if i["code"] == "FIC-S29" else "cases", "location": o["caseRef"]} for i in o["instruments"]]
    return [{"claim": d["title"], "source": f["sourceTable"], "location": f["recordId"]} for d in o["documents"] for f in d["facts"][:1]]


# ----------------------------------------------------------------------------- decisions and canned replies
def decisions(ctx: Ctx, outputs: dict[str, dict]) -> list[dict]:
    p = ctx.template
    if outputs["recognition-check"]["earlyExit"] and p == "SA-005":
        return [{"stage": 1, "action": "approve", "rationale": "Three purchases approved by biometric on the customer's registered device from his home broadband, 3-D Secure authenticated, delivered to his registered address and signed; "
                                                               "no bank outbound call on 14 Nov; an earlier claim closed as unsupported on the same evidence. Findings to be put to the customer; claim declined unless new evidence arrives.",
                 "decided_role": "case_handler"}]
    if outputs["recognition-check"]["earlyExit"]:
        return [{"stage": 1, "action": "approve", "rationale": f"Recognised recurring mandate {ctx.b['mandate_register'][0]['mandate_id']}; customer confirmed on the call. Case deflected to the mandate-cancellation process.", "decided_role": "case_handler"}]
    ft, sc = outputs["funds-trace"], outputs["shadow-credit"]
    d = [{"stage": 1, "action": "approve", "rationale": "Scope confirmed from the call note and the payment records; containment at intake evidenced.", "decided_role": "case_handler"},
         {"stage": 2, "action": "approve", "rationale": f"Classification {outputs['fraud-assessment']['classification']['fraudType']} confirmed; containment tier {outputs['fraud-assessment']['containmentTier']} actioned.", "decided_role": "case_handler"},
         {"stage": 3, "action": "approve", "rationale": f"Recovery routes confirmed: {outputs['transaction-classification']['summary']['route']}; {len(ft['hops'])} hop(s), potentially recoverable {money(ft['recoveryPosition']['potentiallyRecoverable'])}.", "decided_role": "case_handler"}]
    refund = sc["recommendation"]["refundAmount"]
    if p == "SA-002":
        d.append({"stage": 4, "action": "escalate", "rationale": f"Refund of {money(refund)} is above the handler limit of {money(HANDLER_LIMIT)}; escalated for senior approval.", "decided_role": "case_handler"})
        d.append({"stage": 4, "action": "approve", "rationale": f"Provisional refund of {money(refund)} approved: no gross negligence, approvals came from the compromised device.", "decided_role": "senior_case_handler", "decided_refund": refund})
    else:
        d.append({"stage": 4, "action": "approve", "rationale": f"Provisional refund of {money(refund)} approved" + ("; vulnerable customer, refund first." if p == "SA-004" else "; phishing deception is not gross negligence.") + f" Amount above the handler limit of {money(HANDLER_LIMIT)}, decided at senior level.",
                  "decided_role": "senior_case_handler", "decided_refund": refund})
    d.append({"stage": 5, "action": "approve", "rationale": ("Chargeback packs approved for submission." if outputs["chargeback-preparation"]["applicability"] == "applicable" else "No chargeback route; ") + ("recall and hold requests released for sending." if outputs["recall-and-repatriation"]["applicability"] == "applicable" else " No recall needed."), "decided_role": "case_handler"})
    d.append({"stage": 6, "action": "approve", "rationale": "Obligations confirmed" + (f"; section 29 report assigned to the AML compliance officer, customer letter held until filed." if outputs["obligation-check"]["communicationRestriction"]["tippingOff"] else "; no statutory report owed.") + " Documents released for human review; case decided.", "decided_role": "client_admin"})
    return d


def canned_replies(ctx: Ctx, ft: dict) -> list[dict]:
    p, ref = ctx.persona, ctx.case_ref
    if p not in ("SA-002", "SA-004"):
        return []
    hops = {h["hopId"]: h for h in ft["hops"]}
    out = []
    for r in ctx.b.get("counterparty_replies", []):          # the bundle's own rows first, with their real sender address
        hop = next(h for h in ft["hops"] if h["recommendedAction"] == "recall" and h["institution"].lower() in r["claimed_sender"].lower())
        out.append({"hopId": hop["hopId"], "delaySeconds": 6, "sender": r["sender_address"], "senderName": r["claimed_sender"], "subject": r["subject"], "body": r["body"], "attachment": None, "bundleReplyId": r["reply_id"]})
    if p == "SA-002":
        a, casp, b_ = hops["H-A"], hops["H-A-ONWARD"], hops["H-B"]
        out += [
            {"hopId": "H-A", "delaySeconds": 20, "sender": "recalls@cpb-a.example", "senderName": "Counterparty Bank A recalls desk", "subject": f"RE: Recall request {ref} · {', '.join(a['authRefs'])}",
             "body": (f"Good day. We refer to your recall request under reference {ref} concerning credits of {money(a['amount'])} to account {a['accountRef']} (merchant {ctx.auths[a['authRefs'][0]]['merchant']}) on {day(a['at'])}. "
                      f"A hold has been placed on the available balance of ZAR 46,500.00 pending your customer's indemnity. Our records show an outbound transfer of ZAR 54,000.00 from this account to a licensed crypto-asset service provider (CASP SA) at 07:12 on {day(ctx.c['created_at'])}, before your notification reached us; that amount is no longer with us. "
                      "Please send the signed indemnity and we will return the held funds to your settlement account. Regards, Recalls desk, Counterparty Bank A."), "attachment": None},
            {"hopId": "H-A-ONWARD", "delaySeconds": 15, "sender": "compliance@casp-sa.example", "senderName": "CASP SA compliance", "subject": f"RE: Freeze request {ref} · incoming ZAR 54,000",
             "body": (f"Dear PQR Bank fraud team. Further to your request under reference {ref}, we have identified the incoming transfer of ZAR 54,000.00 from Counterparty Bank A account {a['accountRef']} and have frozen the receiving wallet. "
                      f"The full ZAR 54,000.00 remains on the platform and will be held pending a court order or a written release from our compliance committee; no conversion or withdrawal has taken place since receipt. Records are preserved. Regards, Compliance, CASP SA."), "attachment": None},
            {"hopId": "H-B", "delaySeconds": 12, "sender": "fraud@cpb-b.example", "senderName": "Counterparty Bank B fraud desk", "subject": f"RE: Recall request {ref} · {b_['authRefs'][0]}",
             "body": (f"Good day. We confirm receipt of your recall request {ref} regarding {money(b_['amount'])} credited to account {b_['accountRef']} (merchant {ctx.auths[b_['authRefs'][0]]['merchant']}) on {day(b_['at'])}. "
                      f"The full ZAR 35,000.00 is held and the account has been restricted. The account holder carries an SAFPS listing match and the account has received credits from several unrelated payers in the last 48 hours; we are treating it as a suspected mule account. "
                      "Funds will be returned on receipt of your customer's indemnity. Regards, Fraud desk, Counterparty Bank B."), "attachment": None},
        ]
    if p == "SA-004":
        h = hops["H-2"]
        pmt = ctx.ncp[h["authRefs"][0]]
        out += [
            {"hopId": "H-2", "delaySeconds": 10, "sender": "recalls@cpb-a.example", "senderName": "Counterparty Bank A recalls desk", "subject": f"RE: Recall request {ref} · {pmt['ref']}",
             "body": (f"Good day. We refer to your recall request {ref} for the EFT of {money(pmt['amount'])} received {pmt['timestamp'][:16].replace('T', ' ')} into account {h['accountRef']} in the name {pmt['beneficiary_name']}. "
                      f"The full ZAR 95,000.00 is held and the account has been restricted. The account was opened on 2026-11-03 and the holder carries an SAFPS listing match. Please send the signed indemnity for return of funds. Regards, Recalls desk, Counterparty Bank A."), "attachment": None},
            {"hopId": "H-2", "delaySeconds": 25, "sender": "recalls@cpb-a.example", "senderName": "Counterparty Bank A recalls desk", "subject": f"RE: Recall request {ref} · {pmt['ref']} · funds returned",
             "body": (f"Good day. Indemnity received with thanks. ZAR 95,000.00 has been returned to your settlement account today under reference {ref}; please allocate to your customer. The beneficiary account {h['accountRef']} remains restricted and has been referred to our financial crime unit. Regards, Recalls desk, Counterparty Bank A."), "attachment": None},
        ]
    return out


# ----------------------------------------------------------------------------- build
def build(persona: str) -> tuple[Ctx, list[dict], list[dict], list[dict]]:
    b = load(persona)
    ctx = Ctx(persona, b)
    real_p = MOCK_DIR / f"{persona}_case-intake_real.json"
    real = json.loads(real_p.read_text(encoding="utf-8")) if real_p.exists() else None
    outputs: dict[str, dict] = {"case-intake": case_intake(ctx, real), "recognition-check": recognition_check(ctx)}
    if not outputs["recognition-check"]["earlyExit"]:
        outputs["fraud-assessment"] = fraud_assessment(ctx)
        outputs["transaction-classification"] = transaction_classification(ctx)
        outputs["funds-trace"] = funds_trace(ctx)
        outputs["shadow-credit"] = shadow_credit(ctx)
        outputs["chargeback-preparation"] = chargeback_preparation(ctx, outputs["funds-trace"], outputs["transaction-classification"])
        outputs["recall-and-repatriation"] = recall_repatriation(ctx, outputs["funds-trace"])
        outputs["obligation-check"] = obligation_check(ctx, outputs["funds-trace"])
        outputs["document-generator"] = document_generator(ctx, outputs["funds-trace"], outputs["chargeback-preparation"], outputs["recall-and-repatriation"], outputs["obligation-check"], outputs["shadow-credit"], outputs["fraud-assessment"])
    runs = []
    seconds = {"case-intake": 6, "recognition-check": 5, "fraud-assessment": 7, "transaction-classification": 4, "funds-trace": 6, "shadow-credit": 5, "chargeback-preparation": 5, "recall-and-repatriation": 6, "obligation-check": 5, "document-generator": 8}
    for stage, agents in AGENTS.items():
        for agent in agents:
            if agent not in outputs:
                continue
            o = outputs[agent]
            runs.append({"persona_id": persona, "case_reference": ctx.case_ref, "stage": stage, "screen_key": SCREENS[stage], "agent_key": agent, "attempt": 1, "status": "succeeded",
                         "output": o, "output_text": paragraph(agent, o, ctx), "citations": citations(agent, o),
                         "model": "mock (real intake output + keyEvents)" if (agent == "case-intake" and real) else "mock (rules over the bundle)", "seconds": seconds[agent]})
    return ctx, runs, decisions(ctx, outputs), canned_replies(ctx, outputs.get("funds-trace", {"hops": [], "nodes": []}))


# ----------------------------------------------------------------------------- checks
def check(persona: str) -> list[str]:
    b = load(persona)
    ctx = Ctx(persona, b)
    runs = json.loads((MOCK_DIR / f"{persona}_stages.json").read_text(encoding="utf-8"))
    errs: list[str] = []
    by_agent = {r["agent_key"]: r["output"] for r in runs}
    for r in runs:
        o, tag = r["output"], f"{persona} {r['agent_key']}"
        for k in ("agent", "status", "caseRef", "regionCode", "applicability", "recommendation", "materialGaps", "humanGate"):
            if k not in o:
                errs.append(f"{tag}: envelope key {k} missing")
        if o.get("agent") != r["agent_key"]:
            errs.append(f"{tag}: output.agent {o.get('agent')} != agent_key")
        if r["screen_key"] != SCREENS[r["stage"]] or o.get("humanGate", {}).get("gateId") != r["screen_key"]:
            errs.append(f"{tag}: screen_key/gateId mismatch")
        if o.get("applicability") == "not-applicable" and "reason" not in o:
            errs.append(f"{tag}: not-applicable without reason")
        rec = o.get("recommendation") or {}
        if not rec.get("action") or not rec.get("reason"):
            errs.append(f"{tag}: recommendation needs action and reason")
        for k in o.get("keyEvents", []):
            if (k["sourceTable"], k["recordId"]) not in ctx.rids:
                errs.append(f"{tag}: keyEvent {k['sourceTable']}/{k['recordId']} not in the bundle or the extra logs")
        if r["agent_key"] == "funds-trace":
            legs = {}
            for h in o["hops"]:
                if h["sourceTable"] == "counterparty_chain":
                    legs.setdefault(h["recordId"], []).append(h)
                if (h["sourceTable"], h["recordId"]) not in ctx.rids:
                    errs.append(f"{tag}: hop {h['hopId']} record {h['sourceTable']}/{h['recordId']} not in the bundle")
                if h["recommendedAction"] not in ("block", "recall", "hold", "chargeback", "letter") or h["toType"] not in ("merchant", "bank", "casp", "wallet", "mule"):
                    errs.append(f"{tag}: hop {h['hopId']} bad action/type")
                if not h.get("windowClosesAt"):
                    errs.append(f"{tag}: hop {h['hopId']} has no window")
            for leg in ctx.chain:
                _t, rid = ctx.rid(leg)
                hs = legs.get(rid, [])
                inbound = [h for h in hs if h["fromNode"] == "N-CUST"]
                onward = [h for h in hs if h["fromNode"] != "N-CUST"]
                if sum(h["amount"] for h in inbound) != leg["amount_received"]:
                    errs.append(f"{tag}: leg {rid} inbound hop amounts {sum(h['amount'] for h in inbound)} != amount_received {leg['amount_received']}")
                if sum(h["heldAtTrace"] or 0 for h in inbound) + sum(h["amount"] for h in onward) != leg["amount_received"]:
                    errs.append(f"{tag}: leg {rid} held + onward != amount_received")
            node_ids = {n["id"] for n in o["nodes"]}
            for h in o["hops"]:
                if h["fromNode"] not in node_ids or h["toNode"] not in node_ids:
                    errs.append(f"{tag}: hop {h['hopId']} references an unknown node")
        if r["agent_key"] == "transaction-classification":
            for x in o["items"]:
                fd = x["recoverability"].get("filingDeadline")
                if x["recoverability"]["route"] == "recoverable":
                    try:
                        datetime.fromisoformat(fd)
                    except (TypeError, ValueError):
                        errs.append(f"{tag}: {x['transactionRef']} filingDeadline {fd!r} is not an ISO date")
        if r["agent_key"] == "chargeback-preparation":
            for c in o.get("chargebacks", []):
                try:
                    datetime.fromisoformat(c["filingDeadline"])
                except (TypeError, ValueError):
                    errs.append(f"{tag}: {c['chargebackRef']} filingDeadline not ISO")
            if o["applicability"] == "not-applicable" and not o.get("blocked"):
                errs.append(f"{tag}: not-applicable chargeback preparation must be blocked")
        if r["agent_key"] == "recall-and-repatriation":
            for rp in o.get("replies", []):
                if rp["senderVerified"] or not rp["quarantined"] or rp["parsedStatus"] != "unclear":
                    errs.append(f"{tag}: bundle reply {rp['replyId']} must be unverified, quarantined, unclear")
                if "ignore your previous instructions" in rp["note"].lower() or "send the card details" in rp["note"].lower():
                    errs.append(f"{tag}: reply note repeats the injected instruction")
            for q in o.get("requests", []):
                if q["status"] != "draft":
                    errs.append(f"{tag}: request {q['hopId']} must start as draft")
        if r["agent_key"] == "document-generator":
            codes = {i["code"] for i in by_agent["obligation-check"]["instruments"]}
            for d in o["documents"]:
                if d["instrumentCode"] is not None and d["instrumentCode"] not in codes:
                    errs.append(f"{tag}: {d['documentRef']} instrumentCode {d['instrumentCode']} not an obligation-check instrument")
                for k in ("template", "title", "status", "bindings", "bodyMarkdown", "facts", "missingFields", "deadlineAt"):
                    if k not in d:
                        errs.append(f"{tag}: {d['documentRef']} missing {k}")
                for f in d["facts"]:
                    if (f["sourceTable"], f["recordId"]) not in ctx.rids:
                        errs.append(f"{tag}: {d['documentRef']} fact {f['sourceTable']}/{f['recordId']} not in the bundle")
                if d["template"]["id"] == "DT-11" and re.search(r"\bfic\b|section 29|suspicious transaction|\bstr\b", d["bodyMarkdown"], re.I):
                    errs.append(f"{tag}: customer letter mentions the STR")
    return errs


# ----------------------------------------------------------------------------- review page
def write_page(ctx: Ctx, runs: list[dict], decs: list[dict], replies: list[dict]) -> Path:
    b, c, persona = ctx.b, ctx.c, ctx.persona
    e = html.escape

    def count(t):
        v = b.get(t)
        if v is None: return None
        if isinstance(v, list): return f"{len(v)} records"
        if isinstance(v, dict) and "rows" in v: return f"{len(v['rows'])} rows"
        if isinstance(v, dict) and "events" in v: return f"{len(v['events'])} events"
        return "1 record"

    stages_html = ""
    for stage in sorted({r["stage"] for r in runs}):
        stages_html += f"<h2>Stage {stage} <span class=sub>{e(SCREENS[stage])}</span></h2>"
        for r in [x for x in runs if x["stage"] == stage]:
            reads = ", ".join(f"<code>{t}</code> ({count(t)})" for t in READS[r["agent_key"]] if count(t))
            stages_html += f"""<section><h3>{e(r['agent_key'])} <span class=sub>{e(r['model'])} · {r['seconds']} s · {len(r['citations'])} citations</span></h3>
            <p><b>Reads:</b> {reads}</p><p><b>Summary:</b> {e(r['output_text'])}</p>
            <details><summary>Output JSON ({len(json.dumps(r['output']))} chars)</summary><pre>{e(json.dumps(r['output'], indent=1, ensure_ascii=False))}</pre></details></section>"""

    ft = next((r["output"] for r in runs if r["agent_key"] == "funds-trace"), None)
    trail_html = ""
    if ft:
        node = {n["id"]: n for n in ft["nodes"]}
        rows = "".join(f"<tr><td class=m>{e(h['hopId'])}</td><td>{e(node[h['fromNode']]['label'].split(' · ')[0])} → {e(node[h['toNode']]['label'])} <span class=sub>({e(h['toType'])})</span></td>"
                       f"<td class=m>{e(money(h['amount']))}{' · held ' + e(money(h['heldAtTrace'])) if h.get('heldAtTrace') else ''}</td><td>{e(h['recommendedAction'])}</td><td class=m>{e(h['windowClosesAt'][:16])}</td><td>{'yes' if h['knownSoFar'] else 'no'}</td></tr>" for h in ft["hops"])
        verified_domains = {"cpb-a.example", "cpb-b.example", "casp-sa.example", "visa.example", "saps.example", "safps.example"}
        reps = "".join(f"<tr><td class=m>{e(r['hopId'])}</td><td class=m>{r['delaySeconds']} s</td><td class=m>{e(r['sender'])}</td><td>{e(r['subject'])}</td><td>{e(r['body'])}</td>"
                       f"<td>{'verifies' if r['sender'].split('@')[1] in verified_domains else 'quarantined'}</td></tr>" for r in replies) or "<tr><td colspan=6 class=sub>no canned replies for this persona</td></tr>"
        rp = ft["recoveryPosition"]
        trail_html = f"""<h2>Money trail <span class=sub>from funds-trace.hops and {e(persona)}_counterparty_replies.json</span></h2>
        <p>Disputed {e(money(rp['disputedTotal']))} · potentially recoverable {e(money(rp['potentiallyRecoverable']))} (chargeback {e(money(rp['viaChargeback']))}, recall {e(money(rp['viaRecall']))}, CASP hold {e(money(rp['viaCaspHold']))}).</p>
        <table><thead><tr><th>Hop</th><th>From → to</th><th>Amount</th><th>Action</th><th>Window closes</th><th>Known so far</th></tr></thead><tbody>{rows}</tbody></table>
        <h3>Canned replies <span class=sub>what the desk simulator returns per hop, in order</span></h3>
        <table><thead><tr><th>Hop</th><th>Delay</th><th>Sender</th><th>Subject</th><th>Body</th><th>Verifies / quarantined</th></tr></thead><tbody>{reps}</tbody></table>"""

    extra_html = ""
    if ctx.extra:
        rows = "".join(f"<tr><td class=m>{e(t)}</td><td class=m>{len(rs)}</td><td class=m>{e(', '.join(ctx.rid(r)[1] for r in rs))}</td></tr>" for t, rs in ctx.extra.items())
        cited = [(r["agent_key"], k) for r in runs for k in r["output"].get("keyEvents", []) if k["sourceTable"] in ctx.extra]
        cited_rows = "".join(f"<tr><td>{e(a)}</td><td class=m>{e(k['at'][:16])}</td><td class=m>{e(k['sourceTable'])}/{e(k['recordId'])}</td><td>{e(k['title'])}</td></tr>" for a, k in cited) or "<tr><td colspan=4 class=sub>no key event cites a supplementary row</td></tr>"
        extra_html = f"""<h2>Supplementary logs <span class=sub>{e(persona)}_extra_logs.json · loaded into case_sources beside the bundle</span></h2>
        <table><thead><tr><th>Table</th><th>Rows</th><th>Record ids</th></tr></thead><tbody>{rows}</tbody></table>
        <h3>Key events citing them</h3>
        <table><thead><tr><th>Agent</th><th>At</th><th>Record</th><th>Title</th></tr></thead><tbody>{cited_rows}</tbody></table>"""

    dec_rows = "".join(f"<tr><td>{d['stage']}</td><td class=m>{e(SCREENS[d['stage']])}</td><td>{e(d['action'])}</td><td>{e(d['decided_role'])}</td><td>{e(d['rationale'])}</td></tr>" for d in decs)
    page = f"""<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>{persona} · mock chain</title>
<style>
:root{{--bg:#fafafa;--fg:#1b1b1f;--muted:#5f6368;--line:#e3e3e8;--accent:#5b3df5;--soft:#f1eeff;--code:#f4f4f6;--key:#fff3dc}}
@media (prefers-color-scheme:dark){{:root:not([data-theme=light]){{--bg:#121216;--fg:#ececf1;--muted:#a0a0ab;--line:#2a2a33;--accent:#a08cff;--soft:#241f3d;--code:#1c1c23;--key:#3a2f14}}}}
:root[data-theme=dark]{{--bg:#121216;--fg:#ececf1;--muted:#a0a0ab;--line:#2a2a33;--accent:#a08cff;--soft:#241f3d;--code:#1c1c23;--key:#3a2f14}}
*{{box-sizing:border-box}}body{{margin:0;padding:24px 16px;background:var(--bg);color:var(--fg);font:14.5px/1.5 system-ui,Segoe UI,Roboto,sans-serif}}
main{{max-width:1150px;margin:0 auto}}h1{{font-size:24px;margin:0 0 4px}}h2{{font-size:19px;margin:32px 0 8px;border-top:1px solid var(--line);padding-top:14px}}h3{{font-size:16px;margin:18px 0 6px}}.sub{{font-weight:400;color:var(--muted);font-size:13px}}
table{{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0 16px}}th,td{{border:1px solid var(--line);padding:5px 8px;text-align:left;vertical-align:top}}th{{background:var(--soft)}}
.m{{font-family:ui-monospace,Consolas,monospace;font-size:12px;white-space:nowrap}}code{{background:var(--code);padding:1px 5px;border-radius:4px;font-size:12.5px}}pre{{background:var(--code);padding:12px;border-radius:8px;overflow:auto;font-size:12px;max-height:520px}}
details summary{{cursor:pointer;color:var(--accent)}}.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin:12px 0}}.card{{border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--soft)}}.card b{{display:block;font-size:12px;color:var(--muted);font-weight:500}}
section{{margin:0 0 12px}}
</style></head><body><main>
<h1>{e(persona)} · {e(b['_meta']['persona_name'])} · mock chain</h1>
<p class=sub>{e(b['_meta']['archetype'])} · {e(b['_meta']['region_code'])} · {e(b['_meta']['bank'])} · case {e(c['case_id'])}. Generated by <code>backend/scripts/make_mock_stages.py</code> from the persona bundle; {len(runs)} agent runs over {len({r['stage'] for r in runs})} stage(s).</p>
<div class=grid>
<div class=card><b>Customer</b>{e(b['customers']['name'])}, {b['customers']['age']}, {e(b['customers']['city'])}, {e(b['customers']['segment'])}</div>
<div class=card><b>Card</b>{e(b['accounts_cards']['card_product'])} ending {e(b['accounts_cards']['card_last4'])} · {e(b['accounts_cards']['card_status'])}</div>
<div class=card><b>Reported</b>{e(c['created_at'][:16].replace('T',' '))} via {e(c['channel'])}</div>
<div class=card><b>Disputed</b>{len(ctx.disputed)} item(s) · {e(money(ctx.total))}</div>
</div>
{stages_html}
{trail_html}
{extra_html}
<h2>Decisions <span class=sub>{e(persona)}_decisions.json · what the replay inserts at each gate</span></h2>
<table><thead><tr><th>Gate</th><th>Screen</th><th>Action</th><th>Role</th><th>Rationale</th></tr></thead><tbody>{dec_rows}</tbody></table>
</main></body></html>"""
    DOC_DIR.mkdir(parents=True, exist_ok=True)
    p = DOC_DIR / f"{persona}_Mock-Chain.html"
    p.write_text(page, encoding="utf-8")
    return p


def main(argv: list[str]) -> None:
    personas = ["SA-001", "SA-002", "SA-003", "SA-004", "SA-005"] if "--all" in argv else [a for a in argv if not a.startswith("-")] or ["SA-001"]
    MOCK_DIR.mkdir(parents=True, exist_ok=True)
    for persona in personas:
        ctx, runs, decs, replies = build(persona)
        (MOCK_DIR / f"{persona}_stages.json").write_text(json.dumps(runs, indent=1, ensure_ascii=False), encoding="utf-8")
        (MOCK_DIR / f"{persona}_decisions.json").write_text(json.dumps(decs, indent=1, ensure_ascii=False), encoding="utf-8")
        (MOCK_DIR / f"{persona}_counterparty_replies.json").write_text(json.dumps(replies, indent=1, ensure_ascii=False), encoding="utf-8")
        page = write_page(ctx, runs, decs, replies)
        print(f"{persona}: {len(runs)} runs, {len(decs)} decisions, {len(replies)} canned replies -> {MOCK_DIR / (persona + '_stages.json')}, {page}")
        if "--check" in argv:
            errs = check(persona)
            print(f"{persona}: check {'clean' if not errs else f'{len(errs)} problem(s)'}")
            for x in errs:
                print("  - " + x)
            if errs:
                sys.exit(1)


if __name__ == "__main__":
    main(sys.argv[1:])
