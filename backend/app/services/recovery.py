"""Recovery likelihood, exposure and next actions for the money trail (F2).

Everything here works on the hop dicts that `money_trail.build()` produces
(status, window, amountHeld, amountReturned, request, updates, counterparty ...)
plus two fields build adds before calling in: `hours_since_left` (hours since the
money left for this hop, on the demo clock) and `amount_open` (what is neither
secured nor already counted on a child hop).

DEMO RULES. The curves below are hand-set rules so the screens behave sensibly
on the mock cases. They are to be replaced by learned curves fitted on recall
outcomes (time-to-reply and amount-returned per rail, counterparty and region)
once the desk has a history. Keep the function signatures; swap the bodies.

Rule table (p = probability the open amount on the hop comes back)
  confirmed returned                      1.00
  confirmed held                          0.95
  declined / no-funds                     0.02
  moved-on, no hold on the onward hop     0.05   (with a hold: 0, counted on the child hop)
  recall   (bank)   window open           0.85 * exp(-h / 12), floor 0.05;  window closed 0.02
  hold     (CASP)   window open           0.70;                             window closed 0.10
  chargeback        before filing deadline 0.90;                            after 0.00
  letter                                  0.10
  status `requested`                      +0.05 (the desk is already looking), capped at 1
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any

CURVE_HOURS = list(range(0, 73, 6))          # 0, 6, 12 ... 72: thirteen points
TYPICAL_REPLY_HOURS = 4.0                    # chase a desk after this many hours without a reply
DEFAULT_REPLY_HOURS = {"bank": 4.0, "casp": 48.0, "scheme": 24.0}

REGION_RULE = {
    "AFR-SA": "Code of Banking Practice and the bank's fraud policy CFP-3.6: the bank bears unauthorised card loss unless gross negligence is shown",
    "EUR-UK": "PSR 2017 reg 77: the bank refunds an unauthorised payment unless gross negligence; APP fraud under the CRM code",
    "APAC-IN": "RBI circular of 6 July 2017: zero customer liability when reported within 3 working days, capped liability to 7 days, bank bears after that",
}

ACTION_TEXT = {
    "recall": "Send recall request to {name}",
    "hold": "Send hold request to {name}",
    "block": "Send hold request to {name}",
    "chargeback": "File Visa 10.4 chargeback",
    "letter": "Send preservation letter",
}
ACTION_KIND = {"recall": "send", "hold": "send", "block": "send", "chargeback": "file", "letter": "send"}


# ----------------------------------------------------------------------------- small helpers
def _num(v: Any) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def _dt(v: Any) -> datetime | None:
    if v is None:
        return None
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _iso(d: datetime | None) -> str | None:
    return d.astimezone(timezone.utc).isoformat() if d else None


def _fmt(amount: float, ccy: str) -> str:
    return f"{ccy} {amount:,.0f}".strip()


def _window_open(hop: dict, at: datetime) -> bool | None:
    """True/False when the hop has a window, None when it has none (treated as open)."""
    closes = _dt(hop.get("windowClosesAt") or (hop.get("window") or {}).get("closesAt"))
    if closes is None:
        return None
    return closes > at


def hours_left(hop: dict, now: datetime) -> float | None:
    closes = _dt(hop.get("windowClosesAt") or (hop.get("window") or {}).get("closesAt"))
    return round((closes - now).total_seconds() / 3600, 1) if closes else None


def open_amount(hop: dict) -> float:
    """What is still at stake on the hop. build() sets `amount_open`; fall back to amount less what is secured."""
    if hop.get("amount_open") is not None:
        return max(0.0, _num(hop.get("amount_open")))
    return max(0.0, _num(hop.get("amount")) - _num(hop.get("amountHeld")) - _num(hop.get("amountReturned")))


def hours_since_left(hop: dict, now: datetime, rebased_from: Any = None, first_run_at: Any = None) -> float:
    """Hours between the hop's `at` and now.

    When the trace carries `windowsRebasedFrom` (the bundle time the windows were
    shifted away from) and the case has a first `demo_case_runs` row, the hop time
    is shifted by the same offset so the demo clock matches the rebased windows.
    """
    left = _dt(hop.get("at"))
    if left is None:
        return 0.0
    base, first = _dt(rebased_from), _dt(first_run_at)
    if base and first:
        left = left + (first - base)
    return max(0.0, round((now - left).total_seconds() / 3600, 2))


# ----------------------------------------------------------------------------- likelihood
def likelihood(hop: dict, hours_since_left: float, now: datetime) -> float:
    """p in [0, 1] that the open amount on `hop` is recovered, evaluated at `now` (rule table in the module docstring)."""
    status = hop.get("status") or "identified"
    if status == "returned":
        return 1.0
    if status == "held":
        return 0.95
    if status in ("declined", "no-funds"):
        return 0.02
    if status == "moved-on":
        return 0.0 if hop.get("onwardHeld") else 0.05
    action = hop.get("recommendedAction") or "letter"
    open_ = _window_open(hop, now)
    open_ = True if open_ is None else open_
    h = max(0.0, float(hours_since_left or 0))
    if action in ("recall",):
        p = max(0.05, 0.85 * math.exp(-h / 12.0)) if open_ else 0.02
    elif action in ("hold", "block"):
        p = 0.70 if open_ else 0.10
    elif action == "chargeback":
        p = 0.90 if open_ else 0.0
    else:
        p = 0.10
    if status == "requested":
        p += 0.05
    return round(min(1.0, max(0.0, p)), 4)


def curve(hop: dict, now: datetime) -> list[dict]:
    """Thirteen points over the next 72 h: {hours, at, p, expected} with expected = p x open amount."""
    amount = open_amount(hop)
    h0 = float(hop.get("hours_since_left") or 0)
    out = []
    for k in CURVE_HOURS:
        at = now + timedelta(hours=k)
        p = likelihood(hop, h0 + k, at)
        out.append({"hours": k, "at": _iso(at), "p": p, "expected": round(p * amount, 2)})
    return out


# ----------------------------------------------------------------------------- exposure
def exposure(case: dict, hop: dict, outputs: dict[str, dict]) -> dict:
    """Who carries the loss on the hop if nothing more comes back.

    recognised (Recognition Check earlyExit)              -> customer
    Shadow Credit eligible, no gross-negligence exclusion -> bank
    Shadow Credit exclusion engaged                       -> customer
    Shadow Credit not run                                 -> undecided, with the region's liability rule as `rule`
    share = open amount x (1 - expected recovery now) on the side that bears it.
    """
    rc = outputs.get("recognition-check") or {}
    sc = outputs.get("shadow-credit")
    region = (case.get("region_code") or "").strip()
    region_rule = REGION_RULE.get(region) or "Liability rule for this region is not configured; the bank's fraud policy applies"
    if rc.get("earlyExit"):
        bearer, rule, basis = "customer", "Customer's own transaction", "Recognition Check: the customer recognised the payments (early exit)"
    elif isinstance(sc, dict) and sc:
        eligible = bool((sc.get("eligibilityAssessment") or {}).get("eligible"))
        excluded = bool(sc.get("grossNegligenceExclusionEngaged"))
        if excluded:
            bearer, rule, basis = "customer", region_rule, "Shadow Credit: gross-negligence exclusion engaged"
        elif eligible:
            bearer, rule, basis = "bank", region_rule, "Shadow Credit: eligible, no gross-negligence exclusion"
        else:
            bearer, rule, basis = "customer", region_rule, "Shadow Credit: not eligible for provisional credit"
    else:
        bearer, rule, basis = "undecided", region_rule, "Shadow Credit has not run; liability not yet assessed"
    amount = open_amount(hop)
    p = float(hop.get("likelihood_now") if hop.get("likelihood_now") is not None else likelihood(hop, float(hop.get("hours_since_left") or 0), datetime.now(timezone.utc)))
    at_risk = round(amount * (1.0 - p), 2)
    return {
        "bearer": bearer,
        "share_bank": at_risk if bearer == "bank" else 0.0,
        "share_customer": at_risk if bearer == "customer" else 0.0,
        "share_undecided": at_risk if bearer == "undecided" else 0.0,
        "rule": rule, "basis": basis,
    }


# ----------------------------------------------------------------------------- next actions
def _desk_name(hop: dict) -> str:
    cp = hop.get("counterparty") or {}
    return cp.get("name") or hop.get("institution") or hop.get("toNode") or "the counterparty"


def _reply_hours(hop: dict) -> float:
    cp = hop.get("counterparty") or {}
    v = cp.get("typical_reply_hours")
    if v is not None:
        return _num(v) or TYPICAL_REPLY_HOURS
    return DEFAULT_REPLY_HOURS.get(cp.get("type") or "", TYPICAL_REPLY_HOURS)


def next_actions(hops: list[dict], now: datetime) -> list[dict]:
    """Ranked to-do list: score = expected recovery now x urgency, urgency = 1 + 2 / (1 + hours left)."""
    todo, done = [], []
    for hop in hops:
        hid, status = hop.get("hopId"), hop.get("status") or "identified"
        name = _desk_name(hop)
        amount = open_amount(hop)
        expected = round(_num(hop.get("expected_now")), 2)
        left = hours_left(hop, now)
        closed = left is not None and left <= 0
        due = (hop.get("window") or {}).get("closesAt") or _iso(_dt(hop.get("windowClosesAt")))
        if status in ("held", "returned"):
            done.append({"rank": None, "hopId": hid, "action": f"Nothing to do: {status}", "kind": "none", "amount_open": amount, "expected_now": expected,
                         "hours_left": left, "due_by": due, "reason": f"Counterparty confirmed the funds are {status}", "counterparty_name": name, "done": True, "score": 0.0})
            continue
        if status not in ("identified", "requested") or closed:
            continue
        urgency = 1.0 + 2.0 / (1.0 + max(0.0, left if left is not None else 72.0))
        score = round(expected * urgency, 2)
        action = hop.get("recommendedAction") or "letter"
        if status == "requested":
            req = hop.get("request") or {}
            sent = _dt(req.get("sent_at"))
            replied = bool(hop.get("updates"))
            waited = (now - sent).total_seconds() / 3600 if sent else 0.0
            typical = _reply_hours(hop)
            if not replied and waited > typical:
                overdue = round(waited - typical, 1)
                todo.append({"rank": None, "hopId": hid, "action": f"Chase {name}: reply overdue by {overdue:g} h", "kind": "chase", "amount_open": amount,
                             "expected_now": expected, "hours_left": left, "due_by": due,
                             "reason": f"Request sent {waited:.1f} h ago; this desk usually answers within {typical:g} h", "counterparty_name": name, "done": False, "score": score})
            continue
        text = ACTION_TEXT.get(action, ACTION_TEXT["letter"]).format(name=name)
        reason = f"{_fmt(amount, hop.get('currency') or '')} open; window closes in {left:g} h" if left is not None else f"{_fmt(amount, hop.get('currency') or '')} open; no window on this hop"
        todo.append({"rank": None, "hopId": hid, "action": text, "kind": ACTION_KIND.get(action, "send"), "amount_open": amount, "expected_now": expected,
                     "hours_left": left, "due_by": due, "reason": reason, "counterparty_name": name, "done": False, "score": score})
    todo.sort(key=lambda a: (-a["score"], a["hours_left"] if a["hours_left"] is not None else 1e9))
    out = todo + done
    for i, a in enumerate(out, 1):
        a["rank"] = i
    return out


# ----------------------------------------------------------------------------- the race
def race(hops: list[dict], now: datetime, tz: str | None = None) -> dict:
    """The recoverable amount over the next 72 h, summed over hops, and the hop that loses the most value within 24 h."""
    ccy = next((h.get("currency") for h in hops if h.get("currency")), "")
    points = []
    for i, k in enumerate(CURVE_HOURS):
        total = 0.0
        for h in hops:
            c = h.get("curve") or []
            if i < len(c):
                total += _num(c[i].get("expected"))
        points.append({"hours": k, "at": _iso(now + timedelta(hours=k)), "expected": round(total, 2)})
    by_hours = {p["hours"]: p["expected"] for p in points}
    secured = round(sum(_num(h.get("amountHeld")) + _num(h.get("amountReturned")) for h in hops), 2)
    biggest = None
    for h in hops:
        c = h.get("curve") or []
        if len(c) < 5 or (h.get("status") in ("held", "returned")):
            continue
        start, end = _num(c[0]["expected"]), _num(c[4]["expected"])        # 0 h and 24 h
        drop = round(start - end, 2)
        if drop > 0 and (biggest is None or drop > biggest["amount"]):
            action = h.get("recommendedAction") or "letter"
            what = {"recall": "recall request", "hold": "hold", "block": "hold", "chargeback": "chargeback", "letter": "preservation letter"}.get(action, "request")
            verb = "placed" if what == "hold" else "filed" if what == "chargeback" else "sent"
            try:
                from zoneinfo import ZoneInfo
                when = (now + timedelta(hours=24)).astimezone(ZoneInfo(tz or "UTC")).strftime("%H:%M")
            except Exception:  # noqa: BLE001
                when = (now + timedelta(hours=24)).astimezone(timezone.utc).strftime("%H:%M UTC")
            biggest = {"hopId": h.get("hopId"), "from_hours": 0, "to_hours": 24, "amount": drop,
                       "text": f"{_fmt(start, ccy)} at {_desk_name(h)} falls to {_fmt(end, ccy)} by {when} if no {what} is {verb}"}
    return {
        "currency": ccy,
        "recoverable_now": by_hours.get(0, 0.0), "in_6h": by_hours.get(6, 0.0), "in_24h": by_hours.get(24, 0.0), "in_72h": by_hours.get(72, 0.0),
        "curve": points, "secured": secured, "biggest_drop": biggest,
    }
