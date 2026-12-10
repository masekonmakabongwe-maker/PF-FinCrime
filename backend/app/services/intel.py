"""Intelligence layer (F4): parties, links, ranking, clusters and the Intelligence Copilot.

Everything here is rules. The copilot answers from the same facts (mock mode) so that
every sentence can point at a record; a live model receives the same context pack
(`context_pack`) and must return the same shape.

Parties are pulled out of case_sources and the Funds Trace output by `extract_case`:

  account   counterparty_chain.account_ref / settlement_account_ref, non_card_payments.beneficiary_account_ref, Funds Trace hop accountRef
  merchant  card_authorisations.merchant on disputed items (never the 12-month statement baseline)
  device    device_ip_log / profile_events device_id when the device is unknown or new (not the customer's own, not the contact centre)
  ip        device_ip_log.ip_address on the same rows
  phone     contact_notes.reported_contact_numbers (the number the attacker called from), never the customer's registered mobile
  wallet    counterparty_chain.onward_transfers[].wallet_ref

A link is two cases of the same bank sharing a party of the same type and key, unless a
person removed it (intel_links_removed).

Which cases count (ready_sql): Intelligence follows the cases as they move. A case joins once its
agents have a finding (Fraud Assessment, Transaction Classification or Funds Trace succeeded, fraud
confirmed at gate 2, or the case is decided or closed; history cases always count). While any of its agents is queued or running
(a new case being worked, or a rerun) it is left out, and it comes back with the new finding when the
run succeeds. Cases classified genuine never count. Score and alert thresholds are per bank
(clients.settings.policy.intel) with defaults in THRESHOLDS.
"""
from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any

from . import db, stages

log = logging.getLogger(__name__)

THRESHOLDS = {"min_cases": 3, "fast_cases": 2, "fast_days": 14, "value": 100000}
EXCLUDED_DEVICES = {"CONTACT-CENTRE", "CASE-SYSTEM", "N/A", "NA", "", "NONE", "NULL"}
TRUSTED = ("KNOWN", "STAFF", "SYSTEM", "CUSTOMER")
TYPE_LABEL = {"account": "Receiving account", "merchant": "Merchant", "device": "Device", "ip": "IP address", "phone": "Phone number", "wallet": "Crypto wallet"}
FINDING_AGENTS = ("fraud-assessment", "transaction-classification", "funds-trace")   # a succeeded run of one of these is a finding


def ready_sql(k: str = "k") -> str:
    """SQL condition on the cases alias `k`: the case counts in Intelligence now (see the module docstring)."""
    runs = stages.runs_table()
    agents = ", ".join(f"'{a}'" for a in FINDING_AGENTS)
    return f"""(coalesce({k}.classification, '') <> 'genuine'
        and not exists (select 1 from {runs} r where r.case_id = {k}.id and r.status in ('queued', 'running'))
        and (coalesce({k}.details->'source'->>'backfill', 'false') = 'true' or coalesce({k}.created_via, '') = 'import'
             or {k}.status in ('closed', 'decided') or coalesce({k}.classification, '') = 'fraud'   -- fraud confirmed at gate 2 is a finding
             or (coalesce({k}.stage, 0) > 0                       -- a case back at stage 0 has not been worked, whatever old runs remain
                 and exists (select 1 from {runs} r where r.case_id = {k}.id and r.status = 'succeeded' and r.agent_key in ({agents})))))"""


def waiting(client_id: str) -> dict:
    """Fraud cases not in Intelligence yet: being worked (an agent queued or running) or no finding so far."""
    runs = stages.runs_table()
    row = db.one(f"""select count(*) filter (where exists (select 1 from {runs} r where r.case_id = k.id and r.status in ('queued', 'running'))) as running,
                            count(*) as total
                       from cases k where k.client_id = %s and k.suite = 'fraud' and coalesce(k.classification, '') <> 'genuine' and not {ready_sql('k')}""", (client_id,))
    return {"running": int((row or {}).get("running") or 0), "total": int((row or {}).get("total") or 0)}


def norm(v: Any) -> str:
    return " ".join(str(v or "").strip().upper().split())


def _ts(v: Any) -> datetime | None:
    if isinstance(v, datetime):
        return v
    if not v or not isinstance(v, str):
        return None
    try:
        return datetime.fromisoformat(v)
    except ValueError:
        return None


def _unknown(trust: Any) -> bool:
    """True for an unknown or new device; False for the customer's known device, staff and system rows, or no trust value."""
    t = norm(trust)
    if not t:
        return False
    return not re.search(r"\b(" + "|".join(TRUSTED) + r")\b", t)


# ----------------------------------------------------------------------------- extraction
def extract_case(case: dict) -> int:
    """Rebuild case_parties for one case from its sources and Funds Trace output. Returns the row count."""
    case_id, client_id = case["id"], case["client_id"]
    currency = (case.get("currency") or "").strip() or None
    rows = db.query("select source_table, record_id, occurred_at, record from case_sources where case_id = %s", (case_id,))
    by_table: dict[str, list[dict]] = {}
    for r in rows:
        by_table.setdefault(r["source_table"], []).append(r)

    customer = next((r["record"] for r in by_table.get("customers", [])), {}) or {}
    own_mobile = norm(customer.get("registered_mobile"))
    own_devices = {norm(p.get("device")) for p in customer.get("contact_preferences", []) if isinstance(p, dict) and p.get("device")}
    for r in by_table.get("profile_events", []):
        rec = r["record"]
        if rec.get("device_id") and not _unknown(rec.get("device_trust")):
            own_devices.add(norm(rec["device_id"]))
    case_rec = next((r["record"] for r in by_table.get("cases", [])), {}) or {}
    disputed = {norm(i.get("ref")) for i in case_rec.get("reported_items", []) if isinstance(i, dict) and i.get("disputed", True)}
    amounts = {}
    for r in by_table.get("card_authorisations", []) + by_table.get("non_card_payments", []):
        rec = r["record"]
        amounts[norm(r["record_id"])] = rec.get("amount")

    found: dict[tuple, dict] = {}

    def add(ptype: str, raw: Any, display: str, table: str, rid: str, at: Any, amount: Any = None) -> None:
        key = norm(raw)
        if not key or key in EXCLUDED_DEVICES:
            return
        if ptype == "device" and key in own_devices:
            return
        if ptype == "phone" and (key == own_mobile or not re.search(r"\d", key)):
            return
        k = (ptype, key, table, rid)
        if k in found:
            return
        found[k] = {"party_type": ptype, "party_key": key, "display": display or str(raw), "source_table": table, "record_id": rid, "seen_at": _ts(at),
                    "amount": float(amount) if isinstance(amount, (int, float)) else None, "currency": currency if amount is not None else None}

    for r in by_table.get("counterparty_chain", []):
        rec, rid, at = r["record"], r["record_id"], r["occurred_at"] or r["record"].get("as_of")
        acct = rec.get("account_ref") or rec.get("settlement_account_ref")
        if acct:
            bank = rec.get("beneficiary_bank") or rec.get("settlement_bank") or ""
            add("account", acct, f"{bank} {acct}".strip(), "counterparty_chain", rid, at, rec.get("amount_received"))
        for o in rec.get("onward_transfers", []) or []:
            if isinstance(o, dict) and o.get("wallet_ref"):
                add("wallet", o["wallet_ref"], f"{o.get('to') or 'wallet'} {o['wallet_ref']}", "counterparty_chain", rid, o.get("at") or at, o.get("amount"))
    for r in by_table.get("non_card_payments", []):
        rec, rid = r["record"], r["record_id"]
        if rec.get("beneficiary_account_ref"):
            add("account", rec["beneficiary_account_ref"], f"{rec.get('beneficiary_bank') or ''} {rec['beneficiary_account_ref']}".strip(), "non_card_payments", rid, r["occurred_at"], rec.get("amount"))
    for r in by_table.get("card_authorisations", []):
        rec, rid = r["record"], r["record_id"]
        if disputed and norm(rid) not in disputed:
            continue
        if rec.get("merchant"):
            add("merchant", rec["merchant"], rec["merchant"], "card_authorisations", rid, r["occurred_at"], rec.get("amount"))
        if rec.get("device") and _unknown(rec.get("device_trust", "unknown")):
            add("device", rec["device"], rec["device"], "card_authorisations", rid, r["occurred_at"], rec.get("amount"))
        if rec.get("ip_address"):
            add("ip", rec["ip_address"], rec["ip_address"], "card_authorisations", rid, r["occurred_at"], rec.get("amount"))
    for r in by_table.get("device_ip_log", []):
        rec, rid = r["record"], r["record_id"]
        if not _unknown(rec.get("device_trust")):
            continue
        amt = amounts.get(norm(rec.get("ref")))
        if rec.get("device_id"):
            add("device", rec["device_id"], rec["device_id"], "device_ip_log", rid, r["occurred_at"], amt)
        if rec.get("ip_address"):
            add("ip", rec["ip_address"], rec["ip_address"], "device_ip_log", rid, r["occurred_at"], amt)
    for r in by_table.get("profile_events", []):
        rec, rid = r["record"], r["record_id"]
        if rec.get("device_id") and _unknown(rec.get("device_trust")):
            add("device", rec["device_id"], rec["device_id"], "profile_events", rid, r["occurred_at"])
    for r in by_table.get("contact_notes", []):
        rec, rid = r["record"], r["record_id"]
        for n in rec.get("reported_contact_numbers", []) or []:
            add("phone", n, str(n), "contact_notes", rid, r["occurred_at"])
    # Funds Trace output: accounts and wallets the agent traced
    try:
        run = db.one(f"select output from {stages.runs_table()} where case_id = %s and agent_key = 'funds-trace' and status = 'succeeded' order by started_at desc limit 1", (case_id,))
        if run is None and stages.runs_table() != "demo_case_runs":   # history cases keep their runs in demo_case_runs whatever AGENT_MODE says
            run = db.one("select output from demo_case_runs where case_id = %s and agent_key = 'funds-trace' and status = 'succeeded' order by started_at desc limit 1", (case_id,))
    except Exception:  # noqa: BLE001 - the runs table may not exist on a fresh database
        run = None
    from . import trace_shape                                   # the live agent's answer is converted to hops first
    for h in (trace_shape.normalise((run or {}).get("output") or {}) or {}).get("hops", []) or []:
        if not isinstance(h, dict):
            continue
        rid = h.get("recordId") or h.get("hopId") or "hop"
        if h.get("accountRef"):
            add("account", h["accountRef"], f"{h.get('institution') or ''} {h['accountRef']}".strip(), "funds_trace", rid, h.get("at"), h.get("amount"))
        if h.get("walletRef") or (norm(h.get("toType")) in ("CRYPTO", "WALLET", "CASP", "BETTING") and h.get("accountRef") is None and h.get("toNodeRef")):
            add("wallet", h.get("walletRef") or h.get("toNodeRef"), f"{h.get('institution') or 'wallet'} {h.get('walletRef') or h.get('toNodeRef')}", "funds_trace", rid, h.get("at"), h.get("amount"))

    with db.connection() as conn, conn.cursor() as cur:
        cur.execute("delete from case_parties where case_id = %s", (case_id,))
        for p in found.values():
            cur.execute("""insert into case_parties (client_id, case_id, party_type, party_key, display, source_table, record_id, seen_at, amount, currency)
                           values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) on conflict do nothing""",
                        (client_id, case_id, p["party_type"], p["party_key"], p["display"], p["source_table"], p["record_id"], p["seen_at"], p["amount"], p["currency"]))
    return len(found)


def extract_all(client_id: str | None = None) -> int:
    where, params = ("where client_id = %s", (client_id,)) if client_id else ("", ())
    n = 0
    for c in db.query(f"select id, client_id, reference, currency from cases {where}", params):
        n += extract_case(c)
    return n


def ensure_extracted(case: dict) -> None:
    """Extract once per case (cheap check); the pipeline re-extracts after a stage."""
    if db.one("select 1 from case_parties where case_id = %s limit 1", (case["id"],)) is None and db.one("select 1 from case_sources where case_id = %s limit 1", (case["id"],)):
        try:
            extract_case(case)
        except Exception:  # noqa: BLE001
            log.exception("party extraction failed for %s", case.get("reference"))


# ----------------------------------------------------------------------------- ranking
def thresholds(client_id: str) -> dict:
    row = db.one("select settings->'policy'->'intel' as t from clients where id = %s", (client_id,))
    t = dict(THRESHOLDS)
    if row and isinstance(row.get("t"), dict):
        t.update({k: v for k, v in row["t"].items() if k in t})
    return t


def _sightings(client_id: str) -> list[dict]:
    """One row per (party, case): display, amount, first seen, plus the case's customer and dates."""
    return db.query(f"""
        select p.party_type, p.party_key, min(p.display) as display, p.case_id, max(p.amount) as amount,
               min(p.seen_at) as seen_at, k.reference, k.status, k.stage, k.classification, k.disputed_total, k.currency,
               coalesce(k.reported_at, k.opened_at, k.created_at) as case_at, k.closed_at,
               k.details->'customers'->>'name' as customer_name, k.details->'customers'->>'customer_id' as customer_id,
               k.details->'_meta'->>'archetype' as archetype, k.summary,
               k.assigned_to as handler_id, h.display_name as handled_by
          from case_parties p join cases k on k.id = p.case_id left join profiles h on h.user_id = k.assigned_to
         where p.client_id = %s and {ready_sql('k')}
           and not exists (select 1 from intel_links_removed x where x.client_id = p.client_id and x.party_type = p.party_type and x.party_key = p.party_key and x.case_id = p.case_id)
         group by p.party_type, p.party_key, p.case_id, k.id, h.user_id
         order by case_at
    """, (client_id,))


def _score(cases: int, victims: int, value: float, days: float, t: dict) -> tuple[float, float]:
    velocity = cases / max(days, 1.0) * 7.0           # cases per week over the span
    score = 40 * min(cases, 6) / 6 + 20 * min(victims, 6) / 6 + 20 * min(value / float(t["value"] or 1), 1.0) + 20 * min(velocity / 3.0, 1.0)
    return round(score, 1), round(velocity, 2)


def _alert(cases: int, value: float, days: float, t: dict) -> bool:
    return cases >= int(t["min_cases"]) or (cases >= int(t["fast_cases"]) and days <= float(t["fast_days"])) or value >= float(t["value"])


def ranked_parties(client_id: str, *, min_cases: int = 2, party_type: str | None = None) -> dict:
    t = thresholds(client_id)
    groups: dict[tuple, list[dict]] = {}
    for s in _sightings(client_id):
        groups.setdefault((s["party_type"], s["party_key"]), []).append(s)
    clusters = {(c["party_type"], c["party_key"]): c for c in db.query(
        "select c.*, p.display_name as assigned_to_name from intel_clusters c left join profiles p on p.user_id = c.assigned_to where c.client_id = %s", (client_id,))}
    out = []
    for (ptype, key), ss in groups.items():
        if party_type and ptype != party_type:
            continue
        n = len({s["case_id"] for s in ss})
        if n < min_cases:
            continue
        victims = len({s["customer_id"] or s["case_id"] for s in ss})
        value = sum(float(s["amount"] or 0) for s in ss)
        dates = [s["case_at"] for s in ss if s["case_at"]]
        days = (max(dates) - min(dates)).total_seconds() / 86400 if len(dates) > 1 else 0.0
        score, velocity = _score(n, victims, value, days, t)
        c = clusters.get((ptype, key), {})
        open_cases = sum(1 for s in ss if s["status"] not in ("closed", "decided"))
        out.append({"party_type": ptype, "party_key": key, "display": ss[0]["display"], "label": TYPE_LABEL.get(ptype, ptype), "cases": n, "open_cases": open_cases, "victims": victims,
                    "value": round(value, 2), "currency": next((s["currency"] for s in ss if s["currency"]), None), "first_seen": min(dates).isoformat() if dates else None,
                    "last_seen": max(dates).isoformat() if dates else None, "days": round(days, 1), "velocity": velocity, "score": score, "alert": _alert(n, value, days, t),
                    "case_refs": sorted({s["reference"] for s in ss}), "tag": c.get("tag"), "status": c.get("status") or "open", "assigned_to": str(c["assigned_to"]) if c.get("assigned_to") else None,
                    "assigned_to_name": c.get("assigned_to_name")})
    out.sort(key=lambda p: (-p["score"], -p["cases"], p["display"]))
    return {"thresholds": t, "parties": out, "total_linked_cases": len({s["case_id"] for ss in groups.values() if len({x['case_id'] for x in ss}) >= 2 for s in ss})}


def _rank_one(client_id: str, ptype: str, key: str, ss: list[dict], meta: dict, t: dict | None = None) -> dict:
    """The ranked-list row for one party from its sightings (same numbers as ranked_parties)."""
    t = t or thresholds(client_id)
    n = len({s["case_id"] for s in ss})
    victims = len({s["customer_id"] or s["case_id"] for s in ss})
    value = sum(float(s["amount"] or 0) for s in ss)
    dates = [s["case_at"] for s in ss if s["case_at"]]
    days = (max(dates) - min(dates)).total_seconds() / 86400 if len(dates) > 1 else 0.0
    score, velocity = _score(n, victims, value, days, t)
    return {"party_type": ptype, "party_key": key, "display": ss[0]["display"], "label": TYPE_LABEL.get(ptype, ptype), "cases": n,
            "open_cases": sum(1 for s in ss if s["status"] not in ("closed", "decided")), "victims": victims, "value": round(value, 2),
            "currency": next((s["currency"] for s in ss if s["currency"]), None), "first_seen": min(dates).isoformat() if dates else None,
            "last_seen": max(dates).isoformat() if dates else None, "days": round(days, 1), "velocity": velocity, "score": score, "alert": _alert(n, value, days, t),
            "case_refs": sorted({s["reference"] for s in ss}), "tag": meta.get("tag"), "status": meta.get("status") or "open",
            "assigned_to": str(meta["assigned_to"]) if meta.get("assigned_to") else None, "assigned_to_name": meta.get("assigned_to_name")}


def alerts(client_id: str) -> list[dict]:
    """Syndicates over the bank's threshold, light (for the command centre card)."""
    return [{k: v for k, v in s.items() if k not in ("cases", "briefing", "removed")} | {"case_refs": [c["reference"] for c in s["cases"]]}
            for s in syndicates(client_id, light=True)["syndicates"] if s["alert"]]


# ----------------------------------------------------------------------------- one cluster
def cluster(client_id: str, ptype: str, key: str) -> dict | None:
    key = norm(key)
    all_s = _sightings(client_id)
    mine = [s for s in all_s if s["party_type"] == ptype and s["party_key"] == key]
    if not mine:
        removed_only = db.one("select 1 from intel_links_removed where client_id = %s and party_type = %s and party_key = %s limit 1", (client_id, ptype, key))
        if not removed_only:
            return None
    case_ids = {s["case_id"] for s in mine}
    # evidence per case: every sighting row of this party in that case
    ev = db.query("""select p.case_id, p.source_table, p.record_id, p.seen_at, p.display, p.amount, p.currency from case_parties p
                      where p.client_id = %s and p.party_type = %s and p.party_key = %s order by p.seen_at""", (client_id, ptype, key))
    ev_by_case: dict[str, list[dict]] = {}
    for e in ev:
        ev_by_case.setdefault(str(e["case_id"]), []).append({"source_table": e["source_table"], "record_id": e["record_id"], "seen_at": e["seen_at"].isoformat() if e["seen_at"] else None, "amount": float(e["amount"]) if e["amount"] is not None else None, "currency": e["currency"]})
    cases = []
    for s in sorted(mine, key=lambda x: x["case_at"] or datetime.min.replace(tzinfo=timezone.utc)):
        cases.append({"case_id": str(s["case_id"]), "reference": s["reference"], "customer_name": s["customer_name"], "status": s["status"], "stage": s["stage"], "classification": s["classification"],
                      "disputed_total": float(s["disputed_total"] or 0), "currency": (s["currency"] or "").strip() or None, "opened_at": s["case_at"].isoformat() if s["case_at"] else None,
                      "closed_at": s["closed_at"].isoformat() if s["closed_at"] else None, "archetype": s["archetype"], "summary": s["summary"], "amount": float(s["amount"] or 0),
                      "handled_by": s.get("handled_by"), "handler_id": str(s["handler_id"]) if s.get("handler_id") else None,
                      "evidence": ev_by_case.get(str(s["case_id"]), [])})
    # second ring: other parties shared by two or more of these cases
    ring: dict[tuple, dict] = {}
    for s in all_s:
        if s["case_id"] in case_ids and not (s["party_type"] == ptype and s["party_key"] == key):
            r = ring.setdefault((s["party_type"], s["party_key"]), {"party_type": s["party_type"], "party_key": s["party_key"], "display": s["display"], "label": TYPE_LABEL.get(s["party_type"]), "case_refs": set()})
            r["case_refs"].add(s["reference"])
    shared = sorted([{**r, "case_refs": sorted(r["case_refs"]), "cases": len(r["case_refs"])} for r in ring.values() if len(r["case_refs"]) >= 2], key=lambda r: -r["cases"])
    removed = db.query("""select x.case_id, k.reference, x.reason, x.removed_at, p.display_name as removed_by_name from intel_links_removed x join cases k on k.id = x.case_id
                          left join profiles p on p.user_id = x.removed_by where x.client_id = %s and x.party_type = %s and x.party_key = %s order by x.removed_at desc""", (client_id, ptype, key))
    meta = db.one("select c.tag, c.status, c.note, c.assigned_to, c.updated_at, p.display_name as assigned_to_name from intel_clusters c left join profiles p on p.user_id = c.assigned_to where c.client_id = %s and c.party_type = %s and c.party_key = %s", (client_id, ptype, key)) or {}
    events = db.query("""select e.action, e.detail, e.at, p.display_name as by_name, k.reference from intel_events e left join profiles p on p.user_id = e.by_user left join cases k on k.id = e.case_id
                         where e.client_id = %s and e.party_type = %s and e.party_key = %s and e.action <> 'chat' order by e.at desc limit 30""", (client_id, ptype, key))
    rank = _rank_one(client_id, ptype, key, mine, meta) if mine else None
    return {"party": rank or {"party_type": ptype, "party_key": key, "display": key, "label": TYPE_LABEL.get(ptype), "cases": 0, "victims": 0, "value": 0, "score": 0, "alert": False},
            "cases": cases, "shared": shared, "removed": [{**r, "case_id": str(r["case_id"]), "removed_at": r["removed_at"].isoformat()} for r in removed],
            "cluster": {"tag": meta.get("tag"), "status": meta.get("status") or "open", "note": meta.get("note"), "assigned_to": str(meta["assigned_to"]) if meta.get("assigned_to") else None,
                        "assigned_to_name": meta.get("assigned_to_name"), "updated_at": meta["updated_at"].isoformat() if meta.get("updated_at") else None},
            "events": [{**e, "at": e["at"].isoformat()} for e in events], "briefing": briefing(ptype, key, cases, shared, rank)}


def case_links(case: dict) -> dict:
    """The 'linked to N cases' flag: every party of this case that also appears in another case of the bank."""
    if (case.get("classification") or "") == "genuine" or not db.one(f"select 1 from cases k where k.id = %s and {ready_sql('k')}", (case["id"],)):
        return {"count": 0, "parties": []}
    rows = db.query(f"""
        with mine as (select distinct party_type, party_key, min(display) as display from case_parties where case_id = %s group by party_type, party_key)
        select m.party_type, m.party_key, m.display, k.reference, k.details->'customers'->>'name' as customer_name, k.disputed_total, k.currency, coalesce(k.reported_at, k.opened_at) as at
          from mine m join case_parties p on p.client_id = %s and p.party_type = m.party_type and p.party_key = m.party_key and p.case_id <> %s
          join cases k on k.id = p.case_id
         where {ready_sql('k')}
           and not exists (select 1 from intel_links_removed x where x.client_id = p.client_id and x.party_type = p.party_type and x.party_key = p.party_key and x.case_id in (p.case_id, %s))
         group by m.party_type, m.party_key, m.display, k.id order by m.party_type, at desc""", (case["id"], case["client_id"], case["id"], case["id"]))
    parties: dict[tuple, dict] = {}
    for r in rows:
        p = parties.setdefault((r["party_type"], r["party_key"]), {"party_type": r["party_type"], "party_key": r["party_key"], "display": r["display"], "label": TYPE_LABEL.get(r["party_type"]), "cases": []})
        p["cases"].append({"reference": r["reference"], "customer_name": r["customer_name"], "disputed_total": float(r["disputed_total"] or 0), "currency": (r["currency"] or "").strip() or None, "at": r["at"].isoformat() if r["at"] else None})
    out = sorted(parties.values(), key=lambda p: -len(p["cases"]))
    return {"count": len({c["reference"] for p in out for c in p["cases"]}), "parties": out}


# ----------------------------------------------------------------------------- human actions
def record(client_id: str, action: str, *, ptype: str | None = None, key: str | None = None, case_id: str | None = None, by_user: str | None = None, detail: dict | None = None) -> None:
    db.execute("insert into intel_events (client_id, party_type, party_key, case_id, action, detail, by_user) values (%s, %s, %s, %s, %s, %s, %s)",
               (client_id, ptype, key, case_id, action, db.jsonb(detail or {}), by_user))


def remove_link(client_id: str, ptype: str, key: str, case_id: str, reason: str, by_user: str) -> None:
    key = norm(key)
    db.execute("""insert into intel_links_removed (client_id, party_type, party_key, case_id, reason, removed_by) values (%s, %s, %s, %s, %s, %s)
                  on conflict (client_id, party_type, party_key, case_id) do update set reason = excluded.reason, removed_by = excluded.removed_by, removed_at = now()""",
               (client_id, ptype, key, case_id, reason, by_user))
    record(client_id, "remove_link", ptype=ptype, key=key, case_id=case_id, by_user=by_user, detail={"reason": reason})


def restore_link(client_id: str, ptype: str, key: str, case_id: str, by_user: str) -> None:
    key = norm(key)
    db.execute("delete from intel_links_removed where client_id = %s and party_type = %s and party_key = %s and case_id = %s", (client_id, ptype, key, case_id))
    record(client_id, "restore_link", ptype=ptype, key=key, case_id=case_id, by_user=by_user)


def update_cluster(client_id: str, ptype: str, key: str, by_user: str, **fields: Any) -> dict:
    key = norm(key)
    allowed = {k: v for k, v in fields.items() if k in ("tag", "assigned_to", "status", "note")}
    sets = ", ".join(f"{k} = %s" for k in allowed)
    db.execute(f"""insert into intel_clusters (client_id, party_type, party_key, {', '.join(allowed)}, updated_by) values (%s, %s, %s, {', '.join('%s' for _ in allowed)}, %s)
                   on conflict (client_id, party_type, party_key) do update set {sets}, updated_by = excluded.updated_by, updated_at = now()""",
               (client_id, ptype, key, *allowed.values(), by_user, *allowed.values()))
    for k, v in allowed.items():
        record(client_id, k if k != "assigned_to" else "assign", ptype=ptype, key=key, by_user=by_user, detail={k: v})
    return allowed


def refer(client_id: str, ptype: str, key: str, by_user: str, by_role: str) -> dict:
    """Pass the finding to F3: an Intelligence note document on the newest linked case, routed to the senior."""
    c = cluster(client_id, ptype, key)
    if not c or not c["cases"]:
        raise ValueError("No linked cases")
    open_cases = [k for k in c["cases"] if k["status"] not in ("closed", "decided")]
    newest = max(open_cases or c["cases"], key=lambda x: x["opened_at"] or "")
    p = c["party"]
    body = render_note(c)
    facts = [{"placeholder": f"link:{k['reference']}", "sourceTable": e["source_table"], "recordId": e["record_id"]} for k in c["cases"] for e in k["evidence"][:1]]
    ref = f"INTEL-{key[-6:].replace('*', '')}-{len(c['cases'])}"
    row = db.one("""insert into documents (client_id, case_id, document_ref, instrument_code, template_id, template_name, title, audience, status, owed, reason, signer_role, body, facts, bindings, checks, assigned_role)
                    values (%s, %s, %s, 'INTEL-NOTE', 'DT-INTEL', 'intelligence-note', %s, 'internal', 'in_review', 'owed', %s, 'senior_case_handler', %s, %s, %s, %s, 'senior_case_handler')
                    on conflict (case_id, document_ref) do update set body = excluded.body, facts = excluded.facts, bindings = excluded.bindings, status = 'in_review', updated_at = now()
                    returning id, (xmax = 0) as inserted""",
                (client_id, newest["case_id"], ref, f"Intelligence note · {p['label']} {p['display']} in {len(c['cases'])} cases", "bank policy: syndicate finding referred by the Intelligence layer",
                 body, db.jsonb(facts), db.jsonb([{"field": "party", "value": f"{p['label']} {p['display']}"}, {"field": "cases", "value": ", ".join(k["reference"] for k in c["cases"])}, {"field": "value", "value": f"{p.get('currency') or ''} {p['value']:,.0f}"}]),
                 db.jsonb({"tipping_off": {"ok": True, "applies": False, "matches": [], "audience": "internal"}})))
    db.execute("insert into document_events (document_id, case_id, client_id, action, by_user, role, note, detail) values (%s, %s, %s, 'submitted', %s, %s, %s, %s)",
               (row["id"], newest["case_id"], client_id, by_user, by_role, "Referred from the Intelligence layer", db.jsonb({"party_type": ptype, "party_key": key})))
    update_cluster(client_id, ptype, key, by_user, status="referred")
    record(client_id, "refer", ptype=ptype, key=key, case_id=newest["case_id"], by_user=by_user, detail={"document_id": str(row["id"]), "document_ref": ref})
    return {"document_id": str(row["id"]), "document_ref": ref, "case_reference": newest["reference"], "inserted": row["inserted"]}


def render_note(c: dict) -> str:
    p = c["party"]
    lines = [f"# Intelligence note · {p['label']} {p['display']}", "",
             f"**Finding:** the same {p['label'].lower()} appears in {len(c['cases'])} cases of this bank between {(c['cases'][0]['opened_at'] or '')[:10]} and {(c['cases'][-1]['opened_at'] or '')[:10]}, {p.get('currency') or ''} {p['value']:,.0f} in total across {p['victims']} customers.", "",
             "| Case | Customer | Amount | Opened | Evidence |", "|---|---|---|---|---|"]
    for k in c["cases"]:
        e = k["evidence"][0] if k["evidence"] else {}
        lines.append(f"| {k['reference']} | {k['customer_name'] or ''} | {k['currency'] or ''} {k['disputed_total']:,.0f} | {(k['opened_at'] or '')[:10]} | {e.get('source_table', '')} {e.get('record_id', '')} |")
    if c["shared"]:
        lines += ["", "**Also shared by these cases:** " + "; ".join(f"{s['label']} {s['display']} ({s['cases']} cases)" for s in c["shared"][:6])]
    lines += ["", f"**Story:** {c['briefing']['narrative']}", "", "**Recommended:** " + " ".join(a["text"] for a in c["briefing"]["actions"][:3]),
              "", "_Drafted by the Intelligence layer from the linked records. A person reviews and signs; nothing has been sent._"]
    return "\n".join(lines)


# ----------------------------------------------------------------------------- the copilot (mock mode: rules over the facts)
def _modus(cases: list[dict]) -> str:
    kinds = {}
    for k in cases:
        a = (k.get("archetype") or "unknown").strip()
        kinds[a] = kinds.get(a, 0) + 1
    return max(kinds.items(), key=lambda x: x[1])[0] if kinds else "unknown"


def _swap_to_payment_minutes(case_ids: list[str]) -> list[float]:
    """Minutes from the operator's SIM change to the first EFT, per case that has both (one query)."""
    if not case_ids:
        return []
    rows = db.query("""select case_id, source_table, record, occurred_at from case_sources
                        where case_id = any(%s::uuid[]) and source_table in ('mno_feed_log', 'non_card_payments') order by occurred_at""", (case_ids,))
    swap: dict[str, datetime] = {}
    pay: dict[str, datetime] = {}
    for r in rows:
        cid = str(r["case_id"])
        if r["source_table"] == "mno_feed_log" and cid not in swap and _ts(r["record"].get("executed_at")):
            swap[cid] = _ts(r["record"]["executed_at"])
        elif r["source_table"] == "non_card_payments" and cid not in pay and r["occurred_at"]:
            pay[cid] = r["occurred_at"]
    out = [(pay[c] - swap[c]).total_seconds() / 60 for c in swap if c in pay]
    return [m for m in out if m > 0]


def briefing(ptype: str, key: str, cases: list[dict], shared: list[dict], rank: dict | None) -> dict:
    """What the copilot says when a cluster opens. Every sentence comes from the rows."""
    if not cases:
        return {"narrative": "No linked cases.", "modus": None, "why": [], "actions": []}
    label = TYPE_LABEL.get(ptype, ptype).lower()
    disp = cases[0]["evidence"][0].get("display") if cases[0]["evidence"] and cases[0]["evidence"][0].get("display") else (rank or {}).get("display", key)
    modus = _modus(cases)
    span = (cases[-1]["opened_at"] or "")[:10], (cases[0]["opened_at"] or "")[:10]
    value = (rank or {}).get("value", sum(k["amount"] for k in cases))
    ccy = (rank or {}).get("currency") or cases[0]["currency"] or ""
    open_n = sum(1 for k in cases if k["status"] not in ("closed", "decided"))
    gaps = _swap_to_payment_minutes([k["case_id"] for k in cases])
    wallets = [s for s in shared if s["party_type"] == "wallet"]
    devices = [s for s in shared if s["party_type"] == "device"]
    phones = [s for s in shared if s["party_type"] == "phone"]
    sent = [f"{TYPE_LABEL.get(ptype, ptype)} {disp} appears in {len(cases)} cases between {span[1]} and {span[0]} ({ccy} {value:,.0f} in total, {open_n} still open)."]
    if modus == "SIM swap" and gaps:
        sent.append(f"Pattern: a SIM swap, then an EFT to this account a median {sorted(gaps)[len(gaps)//2]:.0f} minutes later.")
    elif modus == "Malware":
        sent.append("Pattern: in-app approvals during a remote-access or malware session, paid to merchants with no trading history.")
    elif modus == "Phishing":
        sent.append("Pattern: a phishing SMS, card details entered on a copy site, then online payments the same evening.")
    if devices:
        sent.append(f"{devices[0]['cases']} of the cases share device {devices[0]['display']}.")
    if phones:
        sent.append(f"{phones[0]['cases']} victims were called from {phones[0]['display']} before the fraud.")
    if wallets:
        sent.append(f"In {wallets[0]['cases']} cases the money moved on to {wallets[0]['display']} before the bank was told.")
    why = [{"reference": k["reference"], "text": f"{k['reference']} ({k['customer_name'] or 'customer'}): {label} seen in {k['evidence'][0]['source_table']} {k['evidence'][0]['record_id']}" + (f" on {k['evidence'][0]['seen_at'][:10]}" if k['evidence'][0].get('seen_at') else "") if k["evidence"] else f"{k['reference']}: linked"} for k in cases]
    actions = []
    open_cases = [k for k in cases if k["status"] not in ("closed", "decided")]
    if ptype == "account" and open_cases:
        institution = disp.replace(key, "").replace(key.lower(), "").strip() or "the receiving bank"
        actions.append({"kind": "hold", "text": f"Ask {institution} to hold the account: {len(open_cases)} open case(s) still have money there.", "case_reference": open_cases[-1]["reference"]})
    actions.append({"kind": "refer", "text": "Refer the finding to Obligations so the SAPS and FIC reports mention the syndicate."})
    if wallets:
        actions.append({"kind": "casp", "text": f"Send one hold request to {wallets[0]['display'].split(' ')[0]} covering every case; the wallet is the common exit."})
    if devices or phones:
        actions.append({"kind": "rule", "text": "Propose a rule to Fraud Strategy: step up authentication when this device or caller appears again."})
    actions.append({"kind": "tag", "text": "Tag the cluster and assign it so new cases that match land with one owner."})
    return {"narrative": " ".join(sent), "modus": modus, "why": why, "actions": actions}


# ----------------------------------------------------------------------------- syndicates (parties that keep appearing together)
SYNDICATE_NAME = {"SIM swap": "SIM-swap mule ring", "Malware": "Fake-merchant ring", "Phishing": "Phishing crew", "Recognised": "Recognised merchant"}
SYNDICATE_TONE = {"SIM swap": "red", "Malware": "amber", "Phishing": "blue"}
ANCHOR_ORDER = {"account": 0, "wallet": 1, "device": 2, "phone": 3, "ip": 4, "merchant": 5}


def syndicates(client_id: str, light: bool = False) -> dict:
    """Group linked parties into syndicates: two parties belong together when they appear in the same two or more cases.

    One call returns everything the Intelligence page needs (cards and the detail of each), so
    selecting a syndicate on screen costs nothing. A case can sit in two syndicates (a bridge).
    """
    t = thresholds(client_id)
    all_s = _sightings(client_id)
    groups: dict[tuple, list[dict]] = {}
    for s in all_s:
        groups.setdefault((s["party_type"], s["party_key"]), []).append(s)
    linked = {k: ss for k, ss in groups.items() if len({x["case_id"] for x in ss}) >= 2}
    cases_of = {k: {str(x["case_id"]) for x in ss} for k, ss in linked.items()}
    parent = {k: k for k in linked}

    def find(k):
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    keys = list(linked)
    for i, a in enumerate(keys):
        for b in keys[i + 1:]:
            if len(cases_of[a] & cases_of[b]) >= 2:
                parent[find(a)] = find(b)
    comps: dict[tuple, list[tuple]] = {}
    for k in keys:
        comps.setdefault(find(k), []).append(k)
    metas = {(c["party_type"], c["party_key"]): c for c in db.query(
        "select c.*, p.display_name as assigned_to_name from intel_clusters c left join profiles p on p.user_id = c.assigned_to where c.client_id = %s", (client_id,))}
    removed_all = db.query("""select x.party_type, x.party_key, x.case_id, k.reference, x.reason, x.removed_at, p.display_name as removed_by_name from intel_links_removed x
                              join cases k on k.id = x.case_id left join profiles p on p.user_id = x.removed_by where x.client_id = %s order by x.removed_at desc""", (client_id,))
    out = []
    for members in comps.values():
        members.sort(key=lambda k: (-len(cases_of[k]), ANCHOR_ORDER.get(k[0], 9)))
        anchor = members[0]
        by_case: dict[str, dict] = {}
        for k in members:
            for x in linked[k]:
                cid = str(x["case_id"])
                if cid not in by_case:
                    by_case[cid] = x
        case_rows = sorted(by_case.values(), key=lambda x: x["case_at"] or datetime.min.replace(tzinfo=timezone.utc))
        ev = [] if light else db.query("""select case_id, party_type, party_key, source_table, record_id, seen_at, display from case_parties
                          where client_id = %s and (party_type, party_key) in %s order by seen_at""", (client_id, tuple(members)))
        ev_by_case: dict[str, list[dict]] = {}
        for e in ev:
            ev_by_case.setdefault(str(e["case_id"]), []).append(e)
        cases = []
        for x in case_rows:
            cid = str(x["case_id"])
            evs = sorted(ev_by_case.get(cid, []), key=lambda e: 0 if (e["party_type"], e["party_key"]) == anchor else 1)
            seen: list[dict] = []
            for e in evs:
                if all((q["party_type"], q["party_key"]) != (e["party_type"], e["party_key"]) for q in seen):
                    seen.append({"party_type": e["party_type"], "party_key": e["party_key"], "display": e["display"], "label": TYPE_LABEL.get(e["party_type"]),
                                 "source_table": e["source_table"], "record_id": e["record_id"], "seen_at": e["seen_at"].isoformat() if e["seen_at"] else None})
            cases.append({"case_id": cid, "reference": x["reference"], "customer_name": x["customer_name"], "status": x["status"], "stage": x["stage"], "classification": x["classification"],
                          "disputed_total": float(x["disputed_total"] or 0), "currency": (x["currency"] or "").strip() or None, "opened_at": x["case_at"].isoformat() if x["case_at"] else None,
                          "closed_at": x["closed_at"].isoformat() if x["closed_at"] else None, "archetype": x["archetype"], "summary": x["summary"], "amount": float(x["amount"] or 0),
                          "open": x["status"] not in ("closed", "decided"), "parties": seen,
                          "handled_by": x.get("handled_by"), "handler_id": str(x["handler_id"]) if x.get("handler_id") else None,
                          "evidence": [{"source_table": e["source_table"], "record_id": e["record_id"], "seen_at": e["seen_at"].isoformat() if e["seen_at"] else None} for e in evs[:1]]})
        parties = sorted([{"party_type": k[0], "party_key": k[1], "display": linked[k][0]["display"], "label": TYPE_LABEL.get(k[0]), "cases": len(cases_of[k]),
                           "case_refs": sorted({x["reference"] for x in linked[k]}), "anchor": k == anchor} for k in members], key=lambda q: (-q["cases"], ANCHOR_ORDER.get(q["party_type"], 9)))
        modus = _modus(cases)
        anchor_meta = metas.get(anchor, {})
        rank = _rank_one(client_id, anchor[0], anchor[1], linked[anchor], anchor_meta, t)
        dates = [x["case_at"] for x in case_rows if x["case_at"]]
        days = (max(dates) - min(dates)).total_seconds() / 86400 if len(dates) > 1 else 0.0
        value = sum(c["disputed_total"] for c in cases)
        open_cases = [c for c in cases if c["open"]]
        victims = len({x["customer_id"] or x["case_id"] for x in case_rows})
        score, velocity = _score(len(cases), victims, value, days, t)
        shared = [q for q in parties if not q["anchor"]]
        brief = {"narrative": "", "modus": modus, "why": [], "actions": []} if light else briefing(anchor[0], anchor[1], cases, shared, rank)
        removed = [{**r, "case_id": str(r["case_id"]), "removed_at": r["removed_at"].isoformat()} for r in removed_all if (r["party_type"], r["party_key"]) in members]
        out.append({"id": f"{anchor[0]}:{anchor[1]}", "name": SYNDICATE_NAME.get(modus, f"{TYPE_LABEL.get(anchor[0], 'Party')} ring"), "tone": SYNDICATE_TONE.get(modus, "purple"), "modus": modus,
                    "anchor": {"party_type": anchor[0], "party_key": anchor[1], "display": linked[anchor][0]["display"], "label": TYPE_LABEL.get(anchor[0])},
                    "cases": cases, "parties": parties, "n_cases": len(cases), "n_open": len(open_cases), "victims": victims, "value": round(value, 2),
                    "in_play": round(sum(c["disputed_total"] for c in open_cases), 2), "currency": rank.get("currency") or next((c["currency"] for c in cases if c["currency"]), None),
                    "first_seen": min(dates).isoformat() if dates else None, "last_seen": max(dates).isoformat() if dates else None, "days": round(days, 1),
                    "velocity": velocity, "score": score, "alert": _alert(len(cases), value, days, t),
                    "recent_30d": sum(1 for d in dates if d >= datetime.now(timezone.utc) - timedelta(days=30)),
                    "cluster": {"tag": anchor_meta.get("tag"), "status": anchor_meta.get("status") or "open", "note": anchor_meta.get("note"),
                                "assigned_to": str(anchor_meta["assigned_to"]) if anchor_meta.get("assigned_to") else None, "assigned_to_name": anchor_meta.get("assigned_to_name")},
                    "briefing": brief, "removed": removed})
    names: dict[str, list[dict]] = {}
    for syn in out:
        names.setdefault(syn["name"], []).append(syn)
    for same in names.values():
        if len(same) > 1:
            for syn in same:
                syn["name"] = f"{syn['name']} ({syn['anchor']['display'].split()[-1]})"
    out.sort(key=lambda x: (-x["score"], -x["n_cases"]))
    linked_case_ids = {c["case_id"] for syn in out for c in syn["cases"]}
    total = db.one("select count(*) as n from cases where client_id = %s and suite = 'fraud'", (client_id,)) or {"n": 0}
    fastest = max(out, key=lambda x: (x["recent_30d"], x["velocity"]), default=None)
    return {"thresholds": t, "syndicates": out,
            "signals": {"syndicates": len(out), "alerts": sum(1 for x in out if x["alert"]), "linked_cases": len(linked_case_ids), "total_cases": int(total["n"]),
                        "waiting": waiting(client_id), "as_of": datetime.now(timezone.utc).isoformat(),
                        "in_play": round(sum(x["in_play"] for x in out), 2), "currency": next((x["currency"] for x in out if x["currency"]), None),
                        "fastest": {"name": fastest["name"], "recent_30d": fastest["recent_30d"], "id": fastest["id"]} if fastest else None},
            "patterns": [] if light else patterns(client_id)}


def patterns(client_id: str) -> list[dict]:
    """Emerging patterns: per modus, cases in the last 30 days against the 30 before."""
    now = datetime.now(timezone.utc)
    rows = db.query(f"""select k.id, coalesce(k.reported_at, k.opened_at, k.created_at) as at, k.details->'_meta'->>'archetype' as archetype, k.disputed_total
                         from cases k where k.client_id = %s and k.suite = 'fraud' and {ready_sql('k')}""", (client_id,))
    out = []
    kinds = {}
    for r in rows:
        kinds.setdefault(r["archetype"] or "Unclassified", []).append(r)
    for kind, rs in kinds.items():
        recent = [r for r in rs if r["at"] and r["at"] >= now - timedelta(days=30)]
        before = [r for r in rs if r["at"] and now - timedelta(days=60) <= r["at"] < now - timedelta(days=30)]
        total = len(rs)
        if total < 2 or kind == "Unclassified":
            continue
        trend = "rising" if len(recent) > len(before) else "steady" if len(recent) == len(before) else "falling"
        out.append({"modus": kind, "cases_total": total, "last_30_days": len(recent), "previous_30_days": len(before), "trend": trend,
                    "value": float(sum(float(r["disputed_total"] or 0) for r in rs)),
                    "suggest": {"SIM swap": "Block beneficiary additions and EFTs for 24 h after an operator SIM-change alert.", "Malware": "Challenge in-app approvals when an accessibility service is active.",
                                "Phishing": "Require 3-D Secure on first payments to a new online merchant.", "Recognised": "Show the real merchant name on the statement to cut false reports."}.get(kind, "Review with Fraud Strategy.")})
    out.sort(key=lambda p: (-p["last_30_days"], -p["cases_total"]))
    return out


QUESTIONS = [
    "Has this party appeared in other cases?",
    "Why are these cases linked?",
    "What should we do first?",
    "What is rising this week?",
    "How much is still recoverable?",
    "Which cases are still open?",
]


def context_pack(client_id: str, *, party_type: str | None = None, party_key: str | None = None, case: dict | None = None) -> dict:
    """What a live model would receive. Also what the mock answers from. No raw card data."""
    pack: dict[str, Any] = {"bank_thresholds": thresholds(client_id)}
    if case:
        pack["case"] = {"reference": case["reference"], "customer_name": (case.get("details") or {}).get("customers", {}).get("name"), "status": case.get("status"), "stage": case.get("stage"), "disputed_total": float(case.get("disputed_total") or 0), "currency": (case.get("currency") or "").strip()}
        pack["links"] = case_links(case)
        if not party_key and pack["links"]["parties"]:
            top = pack["links"]["parties"][0]
            party_type, party_key = top["party_type"], top["party_key"]
    if party_type and party_key:
        c = cluster(client_id, party_type, party_key)
        if c:
            pack["cluster"] = {k: v for k, v in c.items() if k != "events"}
    pack["patterns"] = patterns(client_id)
    return pack


def answer(client_id: str, question: str, *, party_type: str | None = None, party_key: str | None = None, case: dict | None = None) -> dict:
    """Mock copilot: rule answers over the context pack, each with citations. A live model replaces this function only."""
    q = (question or "").lower()
    pack = context_pack(client_id, party_type=party_type, party_key=party_key, case=case)
    c = pack.get("cluster")
    links = pack.get("links")
    cites: list[dict] = []
    actions: list[dict] = []

    def cite(k: dict) -> None:
        for e in k.get("evidence", [])[:1]:
            cites.append({"case_reference": k["reference"], "source_table": e["source_table"], "record_id": e["record_id"]})

    if any(w in q for w in ("other case", "appeared", "seen before", "elsewhere", "linked to")):
        if links is not None:
            if not links["parties"]:
                text = f"No. None of the parties in {pack['case']['reference']} appears in another case of this bank."
            else:
                top = links["parties"][0]
                text = f"Yes. {top['label']} {top['display']} appears in {len(top['cases'])} other case(s): " + ", ".join(f"{k['reference']} ({k['customer_name']}, {k['currency'] or ''} {k['disputed_total']:,.0f})" for k in top["cases"][:6]) + "."
                if len(links["parties"]) > 1:
                    text += " Also shared: " + "; ".join(f"{p['label']} {p['display']} ({len(p['cases'])})" for p in links["parties"][1:4]) + "."
                actions.append({"kind": "open_cluster", "label": "Open network view", "party_type": top["party_type"], "party_key": top["party_key"]})
        elif c:
            text = c["briefing"]["narrative"]
            for k in c["cases"]:
                cite(k)
        else:
            text = "Pick a party or a case first."
    elif any(w in q for w in ("why", "linked", "link", "how do you know")):
        if c:
            text = "Each case holds the same party in its own records: " + " ".join(w["text"] + "." for w in c["briefing"]["why"][:8])
            for k in c["cases"]:
                cite(k)
        else:
            text = "Open a cluster and I will list the record that links each case."
    elif any(w in q for w in ("first", "do next", "should we", "what now", "action", "priorit")):
        if c:
            text = " ".join(f"{i + 1}. {a['text']}" for i, a in enumerate(c["briefing"]["actions"]))
            actions.append({"kind": "refer", "label": "Refer to Obligations"})
        else:
            top = next(iter(ranked_parties(client_id)["parties"]), None)
            text = f"Start with {top['label'].lower()} {top['display']}: {top['cases']} cases, {top['currency'] or ''} {top['value']:,.0f}, score {top['score']}." if top else "Nothing is linked yet."
            if top:
                actions.append({"kind": "open_cluster", "label": "Open it", "party_type": top["party_type"], "party_key": top["party_key"]})
    elif any(w in q for w in ("rising", "week", "trend", "pattern", "emerging")):
        ps = pack["patterns"]
        text = "; ".join(f"{p['modus']}: {p['last_30_days']} in the last 30 days against {p['previous_30_days']} before ({p['trend']})" for p in ps[:4]) + "." if ps else "Not enough cases in the last two months to call a trend."
        if ps:
            text += f" Suggested rule for {ps[0]['modus']}: {ps[0]['suggest']}"
    elif any(w in q for w in ("recover", "held", "still there", "money")):
        if c:
            open_cases = [k for k in c["cases"] if k["status"] not in ("closed", "decided")]
            text = f"{len(open_cases)} of {len(c['cases'])} cases are still open, {c['party'].get('currency') or ''} {sum(k['disputed_total'] for k in open_cases):,.0f} disputed. The Money trail of each open case shows what is held; the closed ones are settled."
            for k in open_cases:
                cite(k)
                actions.append({"kind": "open_case", "label": f"Open {k['reference']}", "case_reference": k["reference"]})
        else:
            text = "Open a cluster to see what is still recoverable across its cases."
    elif any(w in q for w in ("open", "closed", "status")):
        if c:
            open_cases = [k for k in c["cases"] if k["status"] not in ("closed", "decided")]
            text = ("Still open: " + ", ".join(f"{k['reference']} ({k['customer_name']}, stage {k['stage'] or 0})" for k in open_cases) + ". ") if open_cases else "Every linked case is closed. "
            text += f"Closed: {len(c['cases']) - len(open_cases)}."
        else:
            text = "Open a cluster first."
    else:
        text = "In demo mode I answer the six questions below from the case records. Free questions need the live copilot, which is not switched on yet."
    return {"answer": text, "citations": cites[:10], "actions": actions[:4], "mode": "mock", "questions": QUESTIONS}
