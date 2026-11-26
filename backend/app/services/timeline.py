"""Forensic timeline (F1): one ordered event list for a case.

Merges three things into one event format:
  case_sources   raw records from the bank systems (today the persona bundles)
  agent_runs     every agent attempt, as an event when it ended
  decisions      every human act
and marks the key events named by the latest Case Intake and Fraud Assessment outputs
(`keyEvents`, merged and de-duplicated on source table, record id and time), each
with the reason the agent gave. Counterparty replies ingested by services/inbox.py
are in case_sources too and appear in the Counterparty lane with a quarantined flag. Gaps between consecutive key events are computed so
the screen can show "alert to report: 2 min".

Event shape:
  {at, lane, source, kind, title, detail, record: {table, id}, is_key, key_reason, amount, currency}
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any

from . import db
from .stages import RUNS

# tables that are not events on their own (reference data) or too noisy
SKIP_TABLES = {"customers", "accounts_cards", "recurring_mandates", "mandate_register", "merchant_descriptor_map",
               "statement_history_12m", "statement_history_12m.rows", "claim_history_12m", "contact_notes"}

LANES = {
    "card_authorisations": "Payment", "non_card_payments": "Payment", "profile_events": "Profile",
    "contact_notes.running_note": "Contact", "outbound_call_log": "Contact", "visa_fraud_reports": "Scheme",
    "mno_feed_log": "Telco", "sca_log": "Auth", "otp_delivery_log": "Auth", "device_ip_log": "Device",
    "sms_alert_log": "Contact", "pre_debit_sms_log": "Contact", "delivery_confirmations": "Counterparty",
    "counterparty_chain": "Counterparty", "counterparty_replies": "Counterparty", "cases": "Case",
}
SOURCE_SYSTEM = {
    "profile_events": "Digital banking profile events", "card_authorisations": "Card authorisation log", "non_card_payments": "Payments (EFT and instant)",
    "contact_notes": "Contact centre notes", "contact_notes.running_note": "Contact centre notes", "outbound_call_log": "Contact centre call log",
    "mno_feed_log": "Mobile network SIM-change feed", "device_ip_log": "Device and IP log", "sca_log": "SCA and 3-D Secure log", "otp_delivery_log": "OTP delivery log",
    "sms_alert_log": "SMS gateway", "pre_debit_sms_log": "SMS gateway", "visa_fraud_reports": "Visa fraud reporting", "delivery_confirmations": "Courier confirmations",
    "counterparty_chain": "Counterparty correspondence", "counterparty_replies": "Counterparty correspondence", "cases": "Bank case platform",
    f"{RUNS}": "Agent run", "decisions": "Human decision",
}
PROFILE_SOURCE_LANE = {"Card Management": "Card", "Case Management": "Case", "Alert Service": "Profile", "Digital Banking": "Profile"}


def _fmt_amount(a: Any, ccy: Any) -> str:
    try:
        return f"{ccy or ''} {float(a):,.0f}".strip()
    except (TypeError, ValueError):
        return ""


def _source_event(row: dict) -> dict | None:
    t, r = row["source_table"], row["record"]
    if t in SKIP_TABLES or row["occurred_at"] is None:
        return None
    lane = LANES.get(t, "Source")
    title, detail, amount, ccy = t, "", None, None
    if t == "card_authorisations":
        amount, ccy = r.get("amount"), r.get("currency")
        title = f"{r.get('auth_ref')} · {r.get('merchant')} · {_fmt_amount(amount, ccy)} · {r.get('status')}"
        detail = f"{r.get('channel')} · {r.get('entry_mode')} · ECI {r.get('eci_presented')} · 3DS {r.get('three_ds_status')} · MCC {r.get('mcc')} · {r.get('device_browser') or ''}"
    elif t == "non_card_payments":
        amount, ccy = r.get("amount"), r.get("currency")
        title = f"{row['record_id']} · {r.get('beneficiary') or r.get('counterparty') or r.get('rail', '')} · {_fmt_amount(amount, ccy)} · {r.get('status', '')}"
        detail = " · ".join(str(r[k]) for k in ("rail", "channel", "auth_method") if r.get(k))
    elif t == "profile_events":
        lane = PROFILE_SOURCE_LANE.get(r.get("source", ""), "Profile")
        title = f"{r.get('event_type')} · {r.get('outcome')}"
        detail = " · ".join(str(x) for x in (r.get("auth_method"), f"device {r.get('device_id')} ({r.get('device_trust')})" if r.get("device_id") else None,
                                              f"{r.get('city')} {r.get('ip_country')}" if r.get("city") else None, r.get("profile_change")) if x)
    elif t == "contact_notes.running_note":
        title = f"Call note {r.get('time')}"
        detail = r.get("text", "")
    elif t == "visa_fraud_reports":
        title = f"Visa fraud report {r.get('report_ref')} · {r.get('status')}"
        detail = f"items {', '.join(r.get('auth_refs', []))} · filed by {r.get('filed_by')}"
    elif t == "cases":
        title = f"Case {r.get('case_id')} created in the bank case platform"
        detail = f"{r.get('queue')} · alert score {r.get('alert_score')} ({r.get('alert_model')})"
    elif t == "mno_feed_log":
        title = f"Mobile network: {r.get('event')} · {r.get('operator')}"
        detail = f"{r.get('executed_channel') or ''} · published to the bank feed at {r.get('published_to_bank_feed_at')} · latency {r.get('publication_latency_minutes')} min · ID presented: {r.get('id_document_presented')}"
    elif t == "device_ip_log":
        title = f"Device {r.get('device_id')} ({r.get('device_trust')}) · {r.get('context')}"
        detail = f"{r.get('ip_address')} {r.get('ip_country')} · {r.get('ip_type')} · {r.get('auth_method') or ''}"
    elif t == "sca_log":
        title = f"SCA {r.get('sca_ref')} · {r.get('challenge_method') or 'no challenge'} · {r.get('challenge_result') or ''}"
        detail = f"{r.get('auth_ref')} · 3DS {r.get('three_ds_version') or ''} · CAVV {'present' if r.get('cavv_present') else 'absent'} · exemption {r.get('exemption_flag') or 'none'} · device {r.get('challenge_device') or ''}"
    elif t in ("otp_delivery_log", "sms_alert_log", "pre_debit_sms_log"):
        title = f"{t.replace('_', ' ').replace(' log', '').capitalize()} · {r.get('delivery_status') or r.get('status')}"
        detail = f"{r.get('auth_ref') or r.get('mandate_id') or ''} · to {r.get('delivered_to') or r.get('to') or ''} · {r.get('text') or r.get('verification_result') or ''}"
    elif t == "delivery_confirmations":
        title = f"Courier delivery · {r.get('merchant')} · {r.get('auth_ref')}"
        detail = f"{r.get('courier')} · {r.get('delivery_address')} · received by {r.get('received_by')} · address matches customer record: {r.get('address_matches_customer_record')}"
    elif t == "outbound_call_log":
        title = "Bank outbound call check"
        detail = str(r.get("result") or "")
    elif t == "counterparty_replies":
        # the bundle's own rows (claimed_sender, sender_verified) and the rows written by inbox.ingest (sender_name, parsed, status)
        who = r.get("sender_name") or r.get("claimed_sender") or r.get("sender") or r.get("sender_address") or "counterparty"
        parsed = r.get("parsed") or {}
        outcome = parsed.get("status") or ("unverified sender" if r.get("sender_verified") is False else "unparsed")
        quarantined = bool(r.get("quarantined")) or r.get("status") == "quarantined" or r.get("sender_verified") is False
        title = f"Reply from {who} · {outcome}" + (" · quarantined" if quarantined else "")
        detail = " · ".join(str(x) for x in (r.get("subject"), parsed.get("summary"), f"status {r['status']}" if r.get("status") else None) if x)
    else:
        title = f"{t} · {row['record_id']}"
        detail = ", ".join(f"{k}: {v}" for k, v in list(r.items())[:5] if not isinstance(v, (dict, list)))
    event = {"at": row["occurred_at"], "lane": lane, "source": t, "kind": "source", "title": title, "detail": detail,
             "record": {"table": t, "id": row["record_id"]}, "is_key": False, "key_reason": None, "amount": amount, "currency": ccy}
    if isinstance(r, dict) and r.get("supplementary"):
        event["supplementary"] = True
    if t == "counterparty_replies":
        event["quarantined"] = bool(r.get("quarantined")) or r.get("status") == "quarantined" or r.get("sender_verified") is False
        event["hop_id"] = r.get("hop_id")
    return event


def build(case_id: str) -> dict:
    sources = db.query("select source_table, record_id, occurred_at, record from case_sources where case_id = %s order by occurred_at", (case_id,))
    runs = db.query(f"""select r.id, r.screen_key, r.agent_key, r.status, r.stage, r.started_at, r.ended_at, r.output_text, r.output, r.is_fallback, p.display_name as by_name
                         from {RUNS} r left join profiles p on p.user_id = r.triggered_by where r.case_id = %s order by r.started_at""", (case_id,))
    decisions = db.query("""select d.screen_key, d.decision_type, d.rationale, d.decided_role, d.decided_at, p.display_name as by_name
                              from decisions d left join profiles p on p.user_id = d.decided_by where d.case_id = %s order by d.decided_at""", (case_id,))

    events: list[dict] = [e for e in (_source_event(s) for s in sources) if e]

    # agent runs as events; the latest Case Intake and Fraud Assessment carry the key events
    key_by_agent: dict[str, list[dict]] = {}
    for r in runs:
        at = r["ended_at"] or r["started_at"]
        label = r["agent_key"].replace("-", " ").replace("_", " ").title()
        events.append({"at": at, "lane": "Agent", "source": f"{RUNS}", "kind": "agent",
                       "title": f"{label} · {r['status']}" + (" · fallback" if r.get("is_fallback") else ""),
                       "detail": (r.get("output_text") or "")[:240], "record": {"table": f"{RUNS}", "id": r["id"]},
                       "is_key": False, "key_reason": None, "amount": None, "currency": None, "status": r["status"], "screen_key": r["screen_key"]})
        agent = r["agent_key"].replace("_", "-")
        if agent in ("case-intake", "caseIntake", "fraud-assessment", "fraudAssessment") and r["status"] == "succeeded" \
                and isinstance(r.get("output"), dict) and isinstance(r["output"].get("keyEvents"), list):
            key_by_agent[agent] = r["output"]["keyEvents"]          # runs are in start order: the latest wins
    key_events: list[dict] = []
    seen: set[tuple] = set()
    for agent in ("case-intake", "caseIntake", "fraud-assessment", "fraudAssessment"):
        for k in key_by_agent.get(agent, []):
            ident = (k.get("sourceTable"), k.get("recordId"), str(k.get("at") or ""))
            if ident in seen:
                continue
            seen.add(ident)
            key_events.append({**k, "stated_by": "Case Intake" if agent in ("case-intake", "caseIntake") else "Fraud Assessment"})
        for k in key_by_agent.get(agent, []):                      # the same moment can be relied on by both agents
            ident = (k.get("sourceTable"), k.get("recordId"), str(k.get("at") or ""))
            who = "Case Intake" if agent in ("case-intake", "caseIntake") else "Fraud Assessment"
            for ke in key_events:
                if (ke.get("sourceTable"), ke.get("recordId"), str(ke.get("at") or "")) == ident and who not in ke.setdefault("relied_on_by", [ke["stated_by"]]):
                    ke["relied_on_by"].append(who)
    for d in decisions:
        events.append({"at": d["decided_at"], "lane": "Human", "source": "decisions", "kind": "human",
                       "title": f"{d['decision_type'].replace('_', ' ')} · {d.get('by_name') or ''} ({d.get('decided_role') or ''})",
                       "detail": d.get("rationale") or "", "record": {"table": "decisions", "id": d["screen_key"]},
                       "is_key": False, "key_reason": None, "amount": None, "currency": None})

    # mark key events: match an existing event on (table, record id) and time, else add one from the agent's statement
    def _dt(v: Any) -> datetime | None:
        if isinstance(v, datetime):
            return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
        try:
            return datetime.fromisoformat(str(v))
        except (TypeError, ValueError):
            return None

    for k in key_events:
        kat = _dt(k.get("at"))
        match = next((e for e in events if e["record"]["table"] == k.get("sourceTable") and e["record"]["id"] == k.get("recordId")
                      and e["kind"] == "source" and kat and abs((_dt(e["at"]) - kat).total_seconds()) < 60), None)
        if match:
            match["is_key"], match["key_reason"] = True, k.get("reason")
            match["relied_on_by"] = k.get("relied_on_by") or [k.get("stated_by") or "Case Intake"]
            match["short"] = k.get("short") or _short(k.get("title") or match["title"])
            if k.get("title"):
                match["title"] = k["title"]
        else:
            events.append({"at": kat, "lane": k.get("lane") or "Contact", "source": k.get("sourceTable") or "agent", "kind": "stated",
                           "title": k.get("title") or "Key event", "detail": f"Stated by the customer, recorded by {k.get('stated_by') or 'Case Intake'} from the call note.",
                           "record": {"table": k.get("sourceTable"), "id": k.get("recordId")}, "is_key": True, "key_reason": k.get("reason"), "amount": None, "currency": None,
                           "relied_on_by": k.get("relied_on_by") or [k.get("stated_by") or "Case Intake"], "short": k.get("short") or _short(k.get("title") or "Key event")})

    events = [e for e in events if _dt(e["at"]) is not None]
    events.sort(key=lambda e: _dt(e["at"]))
    for e in events:
        e["at"] = _dt(e["at"]).astimezone(timezone.utc).isoformat()
        e["source_system"] = SOURCE_SYSTEM.get(e["source"], e["source"].replace("_", " "))
        e["evidence_id"] = e["record"].get("id")

    keys = [e for e in events if e["is_key"]]
    counts: dict[str, int] = {}
    for e in keys:
        if e.get("short") in ("Payment", "Transfer", "3DS approval", "Bank alert"):
            counts[e["short"]] = counts.get(e["short"], 0) + 1
    seen_n: dict[str, int] = {}
    for e in keys:
        sh = e.get("short")
        if sh in counts and counts[sh] > 1:
            seen_n[sh] = seen_n.get(sh, 0) + 1
            e["short"] = f"{sh} {seen_n[sh]}"
    gaps = []
    for a, b in zip(keys, keys[1:]):
        secs = (_dt(b["at"]) - _dt(a["at"])).total_seconds()
        gaps.append({"from": a["title"], "to": b["title"], "from_short": a.get("short") or _short(a["title"]), "to_short": b.get("short") or _short(b["title"]),
                     "from_at": a["at"], "to_at": b["at"], "seconds": int(secs), "label": _human(secs)})
    headline = None
    if gaps:
        g0 = gaps[0]
        headline = {"main": f"From {g0['from_short'].lower()} to {g0['to_short'].lower()}: {g0['label']}.",
                    "rest": " · ".join(f"{g['from_short'].lower()} to {g['to_short'].lower()}: {g['label']}" for g in gaps[1:4]),
                    "span_seconds": sum(g["seconds"] for g in gaps), "span_label": _human(sum(g["seconds"] for g in gaps))}
    lanes = sorted({e["lane"] for e in events}, key=lambda l: ["Contact", "Telco", "Auth", "Device", "Profile", "Card", "Payment", "Counterparty", "Scheme", "Case", "Agent", "Human", "Source"].index(l) if l in ["Contact", "Telco", "Auth", "Device", "Profile", "Card", "Payment", "Counterparty", "Scheme", "Case", "Agent", "Human", "Source"] else 99)
    # a run is "live" only while it is recent; a queued row left behind by an old test does not keep the screen polling
    now = datetime.now(timezone.utc)
    live = sum(1 for r in runs if r["status"] in ("queued", "running") and r["started_at"] and (now - _dt(r["started_at"])).total_seconds() < 1800)
    lane_counts = {l: sum(1 for e in events if e["lane"] == l) for l in lanes}
    return {"count": len(events), "lanes": lanes, "lane_counts": lane_counts, "key_count": len(keys), "gaps": gaps, "headline": headline, "events": events, "runs_running": live}


SHORT_RULES = [                                   # (pattern on the title, label for the key-events track)
    (r"unknown (browser|device)|unrecognised device|new device.*reset|reset from", "Unknown device"),
    (r"otp delivered|otp .*swapped|swapped sim", "OTP to swapped SIM"), (r"approval session|accessibility|remote[- ]access", "Malware session"),
    (r"rate change|price (change|increase)", "Rate change"), (r"recognis", "Recognised"), (r"mandate", "Mandate set up"),
    (r"sim[- ]?swap|sim change", "SIM swap"), (r"password reset|credential reset|reset", "Reset"),
    (r"phishing|smishing|fake sms|sms received", "Phishing SMS"), (r"entered|keyed|typed|gave|disclos", "Details entered"),
    (r"installed|trojan|malware|download", "App installed"), (r"first login|new device|new handset|enrol", "New device login"),
    (r"3ds|in-app approval|push approval|otp", "3DS approval"), (r"alert", "Bank alert"),
    (r"calls|called|report", "Reported"), (r"card blocked|block", "Card blocked"), (r"profile lock|locked", "Profile locked"),
    (r"eft|transfer|payment to|instant payment", "Transfer"), (r"authorisation|purchase|payment", "Payment"),
    (r"mno|network|telco", "Telco feed"), (r"reply|counterparty|recall", "Bank reply"),
]


def _short(title: str) -> str:
    """A label short enough for the key-events track, from the title's wording."""
    t = (title or "").strip()
    low = t.lower()
    for pat, label in SHORT_RULES:
        if re.search(pat, low):
            return label
    t = t.split(" · ")[0].strip()
    return t if len(t) <= 18 else t[:16].rstrip() + "…"


def _human(secs: float) -> str:
    secs = int(secs)
    if secs < 60:
        return f"{secs} s"
    m, s = divmod(secs, 60)
    if m < 60:
        return f"{m} min" + (f" {s} s" if s else "")
    h, m = divmod(m, 60)
    if h < 48:
        return f"{h} h" + (f" {m} min" if m else "")
    d, h = divmod(h, 24)
    return f"{d} d" + (f" {h} h" if h else "")
