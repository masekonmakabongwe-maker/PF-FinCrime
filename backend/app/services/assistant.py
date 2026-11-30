"""Vigil: the assistant in the corner of the product.

It answers two kinds of question, always from the bank's own data and never from memory:

  about cases     "where is CASE-PQR-51204?", "what did Funds Trace find?", "which cases are
                  waiting for me?", "what is due this week?"
  about the app   "how do I approve a gate?", "how do I rerun a case?", "what is the money trail?"

How it answers
  The built-in engine reads the question for a case (a reference, a customer name, or the case
  on screen), a topic and an intent, then writes the answer from the database rows: cases,
  the agents' latest outputs and the recorded decisions. It makes nothing up: when it has no
  data for a question it says so and offers what it can answer.

  When ASSISTANT_ASSET_ID names a Purple Fabric conversational agent, the question is also sent
  to that agent (services/pf_conversation.py). The agent keeps the conversation, so it remembers
  earlier messages, and it reads the bank's records itself with its SQL tool. The browser then
  polls for its reply; the built-in answer is returned at once and is what the person sees if
  the agent fails or takes too long.

Everything is scoped to the bank of the person asking.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import re
from typing import Any

from ..config import get_settings
from . import db, stages

log = logging.getLogger(__name__)

NAME = "Vigil"
SYMBOL = {"ZAR": "R", "INR": "₹", "GBP": "£", "EUR": "€", "USD": "$"}
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
AGENTS = {
    "case-intake": "Case Intake", "recognition-check": "Recognition Check", "fraud-assessment": "Fraud Assessment",
    "transaction-classification": "Transaction Classification", "funds-trace": "Funds Trace", "shadow-credit": "Shadow Credit",
    "chargeback-preparation": "Chargeback Preparation", "recall-and-repatriation": "Recall and Repatriation",
    "obligation-check": "Obligation Check", "document-generator": "Document Generator",
}
AGENT_WORDS = {
    "case-intake": ("case intake", "intake"), "recognition-check": ("recognition",), "fraud-assessment": ("fraud assessment",),
    "transaction-classification": ("transaction classification", "classification", "classif"), "funds-trace": ("funds trace", "fund trace", "trace"),
    "shadow-credit": ("shadow credit", "provisional credit", "provisional refund"), "chargeback-preparation": ("chargeback",),
    "recall-and-repatriation": ("recall", "repatriation"), "obligation-check": ("obligation check", "obligation"),
    "document-generator": ("document generator",),
}
AGENT_DOES = {
    "case-intake": "builds the first reliable record of the case from the bank's records: what was reported, the payments in dispute, urgency and any vulnerability.",
    "recognition-check": "checks each disputed payment against the customer's own history, to see whether it could be their own spend before the case is treated as fraud.",
    "fraud-assessment": "says whether the case presents as fraud, what kind, how far the compromise goes and what containment is needed.",
    "transaction-classification": "decides, payment by payment, whether the card scheme can recover it, under which dispute rule and by what date.",
    "funds-trace": "follows where each payment went, who received it, what is held and what could still be recovered.",
    "shadow-credit": "recommends whether the customer gets a provisional refund, how much, and who has the authority to approve it.",
    "chargeback-preparation": "prepares the chargeback packs with their evidence and filing deadlines, ready for approval.",
    "recall-and-repatriation": "prepares the recall requests to the banks holding the money, and tracks replies.",
    "obligation-check": "works out who bears the loss and which regulatory and policy obligations the case triggers, with their deadlines.",
    "document-generator": "drafts the filings and letters the case needs.",
}
STATUS_WORDS = {
    "idle": "not started", "running": "digital experts are running", "awaiting_gate": "waiting for a person's decision", "escalated": "escalated and waiting for a senior case handler",
    "stopped": "stopped", "closed": "closed",
}


# ----------------------------------------------------------------------------- small formatters
def money(amount: Any, currency: str | None) -> str | None:
    try:
        n = float(amount)
    except (TypeError, ValueError):
        return None
    code = (currency or "").strip().upper()
    return f"{SYMBOL.get(code, code + ' ' if code else '')}{n:,.2f}"


def when(value: Any) -> str | None:
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?", str(value or ""))
    if not m:
        return None
    day = f"{int(m.group(3))} {MONTHS[int(m.group(2)) - 1]} {m.group(1)}"
    return f"{day}, {m.group(4)}:{m.group(5)}" if m.group(4) else day


def words(code: Any) -> str:
    text = re.sub(r"[-_]+", " ", str(code or "")).strip()
    return text[:1].upper() + text[1:] if text else ""


def gist(text: Any, sentences: int = 2, limit: int = 360) -> str:
    """The first sentences of an agent's reasoning, without policy references."""
    raw = re.sub(r"\s*\[(?:[A-Z]{2,5}-)+[A-Za-z0-9.()]+(?:\s*,\s*(?:[A-Z]{2,5}-)+[A-Za-z0-9.()]+)*\]", "", str(text or "")).strip()
    parts = re.findall(r".+?[.!?](?=\s+[A-Z]|\s*$)", raw, flags=re.S) or ([raw] if raw else [])
    out = " ".join(p.strip() for p in parts[:sentences])
    return out if len(out) <= limit else out[:limit].rsplit(" ", 1)[0] + "…"


def _amount(obj: Any, fallback_currency: str | None = None) -> str | None:
    if isinstance(obj, dict) and "amount" in obj:
        return money(obj.get("amount"), obj.get("currency") or fallback_currency)
    return None


# ----------------------------------------------------------------------------- what one agent found, in a few lines
def agent_lines(key: str, o: dict, ccy: str | None) -> list[str]:
    if not isinstance(o, dict):
        return []
    if o.get("applicability") == "not-applicable":
        return [f"This step did not need to run for this case. {gist(o.get('reason'))}".strip()]
    rec = o.get("recommendation") if isinstance(o.get("recommendation"), dict) else {}
    lines: list[str] = []
    if key == "case-intake":
        ev, urg, vul = o.get("reportedEvent") or {}, o.get("urgency") or {}, o.get("vulnerability") or {}
        if ev.get("provisionalHypothesis"):
            lines.append(gist(ev["provisionalHypothesis"], 1))
        total = _amount(ev.get("reportedTotal"), ccy) or _amount((o.get("caseScope") or {}).get("scopeTotal"), ccy)
        if ev.get("reportedCount") or total:
            lines.append(f"{ev.get('reportedCount') or 'Some'} payment(s) disputed{', ' + total + ' in total' if total else ''}.")
        if urg.get("level"):
            lines.append(f"Urgency: {words(urg['level']).lower()}." + (" The customer is flagged as vulnerable." if vul.get("flagged") else ""))
    elif key == "recognition-check":
        res = o.get("recognitionResult")
        lines.append({"no-match": "Not recognised: none of the payments match the customer's own history.", "match": "Recognised: this looks like the customer's own arrangement.",
                      "human-review-required": "Unclear: a person needs to review whether the customer recognises these."}.get(res, f"Result: {words(res).lower()}." if res else ""))
    elif key == "fraud-assessment":
        cls, ext, cont = o.get("classification") or {}, o.get("compromiseExtent") or {}, o.get("containment") or {}
        if cls.get("casePresentsAsFraud") is not None:
            lines.append(("Presents as fraud" + (f": {words(cls.get('fraudType')).lower()}" if cls.get("fraudType") else "") if cls["casePresentsAsFraud"] else "Does not clearly present as fraud")
                         + (f" ({words(cls.get('confidence')).lower()} confidence)." if cls.get("confidence") else "."))
        if ext.get("plainEnglish"):
            lines.append(gist(ext["plainEnglish"], 1))
        if cont.get("policyTier") is not None:
            lines.append(f"Containment tier {cont['policyTier']}.")
    elif key == "transaction-classification":
        s = o.get("summary") or {}
        n = s.get("disputedItemCount", len(o.get("items") or []))
        if s.get("recoverableItemCount"):
            lines.append(f"{s['recoverableItemCount']} of {n} payment(s) can be recovered through a card scheme dispute"
                         + (f" ({_amount(s.get('recoverableTotal'), ccy)})" if _amount(s.get("recoverableTotal"), ccy) else "") + ".")
        elif n:
            lines.append(f"None of the {n} payment(s) can be recovered through the card scheme.")
        deadlines = sorted(d for d in ((i.get("recoverability") or {}).get("filingDeadline") for i in (o.get("items") or []) if isinstance(i, dict)) if d)
        if deadlines:
            lines.append(f"Earliest filing deadline: {when(deadlines[0])}" + (f", under {s['schemeCondition']}." if s.get("schemeCondition") else "."))
    elif key == "funds-trace":
        pos = o.get("recoveryPosition") or {}
        c = pos.get("currency") or ccy
        bits = [f"{label} {money(pos[k], c)}" for k, label in (("potentiallyRecoverable", "could still be recovered:"), ("heldOrRestrictable", "held:"), ("confirmedGone", "confirmed gone:")) if pos.get(k) is not None]
        if bits:
            lines.append("Position: " + "; ".join(bits) + ".")
        hops = o.get("hops") if isinstance(o.get("hops"), list) else None
        if hops:
            lines.append(f"{len(hops)} movement(s) traced.")
    elif key == "shadow-credit":
        va = o.get("valueAndAuthority") or {}
        c = rec.get("currency") or va.get("currency") or ccy
        lines.append(f"Recommends a provisional refund of {money(rec['refundAmount'], c)}." if rec.get("refundAmount") else "No provisional refund is recommended yet: a person needs to review.")
        if va.get("approvalRole"):
            lines.append(f"Approver: {words(va['approvalRole']).lower()}" + (f", decision due by {when(va['decisionDueBy'])}." if va.get("decisionDueBy") else "."))
    elif key == "chargeback-preparation":
        s, cbs = o.get("summary") or {}, o.get("chargebacks") or []
        n = s.get("chargebackCount", len(cbs))
        lines.append(f"{n} chargeback pack(s) prepared" + (f" for {_amount(s.get('chargebackTotal'), ccy)}" if _amount(s.get("chargebackTotal"), ccy) else "") + ", waiting for approval." if n else "No chargeback to prepare for this case.")
        deadlines = sorted(c["filingDeadline"] for c in cbs if isinstance(c, dict) and c.get("filingDeadline"))
        if deadlines:
            lines.append(f"Earliest filing deadline: {when(deadlines[0])}.")
    elif key == "recall-and-repatriation":
        s = o.get("summary") or {}
        n = s.get("recallCount", len(o.get("recallItems") or []))
        lines.append(f"{n} recall request(s) prepared" + (f" for {_amount(s.get('recallTotal'), ccy)}" if n and _amount(s.get("recallTotal"), ccy) else "") + "." if n else "No recall is needed for this case.")
        if s.get("outboundApprovalCount"):
            lines.append(f"{s['outboundApprovalCount']} message(s) are waiting for approval before anything is sent.")
    elif key == "obligation-check":
        s, la = o.get("summary") or {}, o.get("liabilityAssessment") or {}
        if s:
            lines.append(f"{s.get('total', len(o.get('obligations') or []))} obligations checked: {s.get('owed', 0)} owed, {s.get('verifyFirst', 0)} to verify first, {s.get('notOwed', 0)} not owed.")
        if la.get("outcome"):
            restore = money(la.get("bankRestorationAmount"), la.get("currency") or ccy)
            lines.append(f"Liability: {words(la['outcome']).lower()}" + (f"; the bank restores {restore}." if restore else "."))
        owed = sorted(x["deadlineAt"] for x in (o.get("obligations") or []) if isinstance(x, dict) and x.get("status") == "owed" and x.get("deadlineAt"))
        if owed:
            lines.append(f"Next deadline on an owed obligation: {when(owed[0])}.")
    if rec.get("action"):
        lines.append(f"Recommends: {words(rec['action']).lower()}.")
    if rec.get("reason") and len(lines) < 4:
        lines.append(gist(rec["reason"], 1))
    return [l for l in lines if l]


# ----------------------------------------------------------------------------- data, scoped to one bank
def _cases(client_id: str) -> list[dict]:
    return db.query(
        """select k.id, k.reference, k.status, k.stage, k.stage_status, k.disputed_total, k.currency, k.urgency, k.classification, k.recommended_refund, k.decided_refund,
                  k.assigned_to, k.opened_at, k.closed_at, k.vulnerability_flag, k.details->'customers'->>'name' as customer_name, a.display_name as assigned_to_name,
                  coalesce(k.details->'source'->>'backfill', 'false') = 'true' as history
             from cases k left join profiles a on a.user_id = k.assigned_to
            where k.client_id = %s and k.suite = 'fraud' order by k.opened_at desc nulls last""", (client_id,))


def _outputs(case_id: str) -> dict[str, dict]:
    rows = db.query(
        f"""select distinct on (agent_key) agent_key, output, status, ended_at from {stages.runs_table()}
             where case_id = %s order by agent_key, started_at desc""", (case_id,))
    return {r["agent_key"]: r for r in rows}


def _decisions(case_id: str) -> list[dict]:
    return db.query(
        """select d.screen_key, d.decision_type, d.rationale, d.decided_at, d.decided_role, p.display_name as by_name
             from decisions d left join profiles p on p.user_id = d.decided_by where d.case_id = %s order by d.decided_at""", (case_id,))


def _stage_title(stage: int) -> str:
    row = stages.stage_row(int(stage or 0))
    return row["title"] if row else "Not started"


def _link(case: dict, tab: str | None = None, label: str | None = None) -> dict:
    to = f"/fraud/case?id={case['reference']}" + (f"&tab={tab}" if tab else "")
    return {"label": label or f"Open {case['reference']}", "to": to}


def _who(case: dict) -> str:
    return f"{case.get('customer_name') or 'The customer'} ({case['reference']})"


def _state_line(case: dict) -> str:
    stage, st = int(case.get("stage") or 0), case.get("stage_status") or "idle"
    if case.get("status") in ("closed", "decided") or st == "closed":
        return f"closed{' on ' + when(case['closed_at']) if when(case.get('closed_at')) else ''}"
    if stage == 0:
        return "not started"
    return f"at stage {stage} of 6, {_stage_title(stage)}: {STATUS_WORDS.get(st, words(st).lower())}"


# ----------------------------------------------------------------------------- how the product works
HELP: list[tuple[tuple[str, ...], str, str, dict | None]] = [
    (("start a case", "start case", "open a case", "begin a case", "run a case", "start the agents", "start the digital experts", "start the experts"), "Starting a case",
     "Open the case from **Case queue**. A case that has not started begins by itself: Case Intake runs as soon as the case is on screen, then Recognition Check. "
     "If it does not start (for example you have read-only access), use **Start case** at the top of the case.", {"label": "Case queue", "to": "/fraud/cases"}),
    (("approve", "decide a gate", "decision gate", "gate", "sign off", "override"), "Deciding a gate",
     "Each stage ends at a gate that a person decides. On the case, open the **Decision gate** tab. The gate panel on the right shows what the digital experts recommend, with three buttons:\n"
     "- **Approve**: accept the recommendation; the next stage starts.\n- **Override**: decide differently from the digital experts.\n- **Escalate**: send it to a senior case handler.\n"
     "You must give a reason every time. Your name, the time and the reason are recorded.", None),
    (("escalat", "take over", "senior"), "Escalated cases",
     "When a case is escalated it waits for a senior case handler. A senior opens it and presses **Take over and decide**. The case is then theirs: the gate panel shows who escalated it and why, "
     "and they Approve or Override to move the case to the next stage.", None),
    (("rerun", "re-run", "run again", "restart", "start again", "reset a case"), "Rerunning",
     "There are two reruns.\n- **Rerun** on a digital expert's card runs that one digital expert again; digital experts that depend on it follow.\n"
     "- **Rerun case** at the top of the case clears everything the earlier run produced (digital expert outputs, decisions, requests, documents, messages) and starts again from Case Intake.", None),
    (("full output", "view output", "agent output", "what the agent said", "expert output", "what the expert said", "report"), "Reading a digital expert's output",
     "Each digital expert card shows what it found, a short summary and key facts. Press **View full output** on the card for the complete report in plain English: "
     "the recommendation, the evidence, what is missing, and what the digital expert did not do on its own.", None),
    (("money trail", "where the money", "follow the money", "recall request", "counterparty"), "Money trail",
     "The **Money trail** tab on a case shows where each payment went once Funds Trace has run: who received it, what is held, what was returned and what is still recoverable. "
     "From there you send recall and hold requests to the banks holding the money, and record their replies.", None),
    (("obligation", "deadline", "regulatory", "filing", "liability"), "Obligations",
     "The **Obligations** tab on a case lists what the case triggers under regulation and bank policy, each with its status and deadline, plus the documents to sign. "
     "The **Obligations** page in the menu shows every deadline across your cases, most urgent first.", {"label": "Obligations", "to": "/fraud/obligations"}),
    (("timeline", "forensic", "what happened when", "sequence of events"), "Forensic timeline",
     "The **Forensic timeline** tab puts the bank's own records in time order: authorisations, alerts, contact notes, digital expert runs and decisions. Click an entry to see the record behind it.", None),
    (("customer message", "customer thread", "communication", "email the customer", "contact the customer", "write to the customer"), "Customer communication",
     "Use the **Communication** tab, or **Customer thread** at the top of the case. Drafts are prepared at each milestone; a person reviews and sends them. Replies from the customer appear in the same thread.", None),
    (("stage", "stages", "six stages", "workflow", "process", "pipeline"), "The six stages",
     "A case moves through six stages, each closed by a person:\n"
     + "\n".join(f"- **{s['stage']}. {s['title']}**: {', '.join(AGENTS[a] for a in s['agent_keys'])}" for s in stages.STAGES)
     + "\nThe strip at the top of the **Decision gate** tab shows them. A stage you have not reached shows a lock.", None),
    (("policy", "policies", "bank policies", "rules the agents", "rules the digital experts", "rules the experts"), "Bank policies",
     "Administrators manage the rules the digital experts check cases against under **Admin console > Bank policies**: add a policy, change one or delete one. A change applies to cases run after you save.",
     {"label": "Bank policies", "to": "/admin/policies"}),
    (("reset", "demo", "restore", "clear the cases", "pre-run", "agent settings", "digital expert settings", "expert settings"), "Resetting the demo cases",
     "Administrators can put a bank's demo cases back to not started under **Admin console > Digital expert settings**, with **Reset digital expert outputs**. "
     "It removes what the runs produced and keeps the cases, the bank's records, users and policies.", {"label": "Digital expert settings", "to": "/admin/agent-settings"}),
    (("region", "persona", "sign in as", "switch bank", "switch user", "log in as"), "Regions and personas",
     "On the sign-in page, pick a region (South Africa, India or United Kingdom) and a persona. The case handler, senior and administrator shown belong to that region's bank. "
     "Digital experts receive the region and bank of whoever is signed in.", None),
    (("intelligence", "linked cases", "ring", "shared account", "cluster"), "Intelligence",
     "The **Intelligence** page links cases that share a party: an account, device, IP address, phone, merchant or wallet. It shows clusters and why the cases are linked.",
     {"label": "Intelligence", "to": "/fraud/intel"}),
    (("role", "permission", "who can", "authority", "limit", "allowed to"), "Roles and authority",
     "Case handlers decide gates 1, 2, 3 and 5, and gate 4 up to their refund limit. Senior case handlers take escalated cases, have a higher refund limit and decide gate 6. "
     "Client administrators can decide any gate and manage users, policies and settings. Platform administrators browse any bank read-only.", None),
]
HOW_WORDS = ("how do", "how can", "how to", "how does", "where do", "where can", "where is the", "can i", "what is the", "what are the", "what does", "explain", "show me how", "help with", "what's the")


def _help(text: str) -> dict | None:
    scored = []
    for keys, title, body, link in HELP:
        score = sum(len(k) for k in keys if re.search(r"(?<![a-z])" + re.escape(k), text))
        if score:
            scored.append((score, title, body, link))
    if not scored:
        return None
    _, title, body, link = max(scored, key=lambda x: x[0])
    return {"answer": f"**{title}**\n{body}", "sources": [link] if link else []}


# ----------------------------------------------------------------------------- answers about cases
def _find_case(text: str, cases: list[dict], current: str | None) -> dict | None:
    m = re.search(r"\b([a-z]{2,6}-[a-z0-9]{2,6}-\d{3,7}|[a-z]{2}-\d{4,6})\b", text)
    if m:
        ref = m.group(1).upper()
        hit = next((c for c in cases if c["reference"].upper() == ref), None)
        if hit:
            return hit
    best, best_len = None, 0
    for c in cases:
        name = (c.get("customer_name") or "").lower().strip()
        if not name:
            continue
        for token in [name] + [t for t in name.split() if len(t) >= 4]:
            if re.search(rf"\b{re.escape(token)}\b", text) and len(token) > best_len:
                best, best_len = c, len(token)
    if best:
        return best
    if current:
        return next((c for c in cases if c["reference"] == current or str(c["id"]) == current), None)
    return None


def _case_overview(case: dict, outputs: dict[str, dict]) -> dict:
    ccy = case.get("currency")
    lines = [f"**{_who(case)}** is {_state_line(case)}."]
    facts = [f"Disputed: {money(case.get('disputed_total'), ccy)}" if money(case.get("disputed_total"), ccy) else None,
             f"Urgency: {words(case['urgency']).lower()}" if case.get("urgency") else None,
             "Vulnerable customer" if case.get("vulnerability_flag") else None,
             f"Handled by {case['assigned_to_name']}" if case.get("assigned_to_name") else None,
             f"Refund decided: {money(case['decided_refund'], ccy)}" if case.get("decided_refund") is not None else None]
    facts = [f for f in facts if f]
    if facts:
        lines.append(" · ".join(facts) + ".")
    done = [k for k in AGENTS if k in outputs and outputs[k].get("status") == "succeeded"]
    if done:
        last = done[-1]
        found = agent_lines(last, outputs[last].get("output") or {}, ccy)
        lines.append(f"{len(done)} digital expert(s) have run. Latest, **{AGENTS[last]}**: {found[0] if found else 'finished.'}")
    failed = [AGENTS[k] for k in AGENTS if k in outputs and outputs[k].get("status") == "failed"]
    if failed:
        lines.append(f"Failed and waiting for a rerun: {', '.join(failed)}.")
    lines.append(_next_step(case))
    return {"answer": "\n".join(lines), "sources": [_link(case)],
            "suggestions": [f"What did the digital experts find on {case['reference']}?", f"Who decided what on {case['reference']}?", f"What is due on {case['reference']}?"]}


def _next_step(case: dict) -> str:
    stage, st = int(case.get("stage") or 0), case.get("stage_status") or "idle"
    if case.get("status") in ("closed", "decided") or st == "closed":
        return "Nothing is waiting on this case."
    if stage == 0:
        return "**Next:** open the case and the digital experts start."
    if st == "awaiting_gate":
        row = stages.stage_row(stage) or {}
        return f"**Next:** a {words(row.get('gate_role')).lower() or 'case handler'} decides gate {stage} ({_stage_title(stage)}) on the Decision gate tab."
    if st == "escalated":
        return "**Next:** a senior case handler takes it over and decides the gate."
    if st == "running":
        return "**Next:** wait for the digital experts to finish; the gate opens when they do."
    if st == "stopped":
        return "**Next:** rerun the failed digital expert from its card, or use Rerun case."
    return ""


def _case_agents(case: dict, outputs: dict[str, dict], only: str | None = None) -> dict:
    ccy = case.get("currency")
    keys = [only] if only else [k for k in AGENTS if k in outputs]
    if not keys or all(k not in outputs for k in keys):
        what = AGENTS.get(only, "The digital experts") if only else "No digital expert"
        return {"answer": f"{what} has not run on {_who(case)} yet. The case is {_state_line(case)}.", "sources": [_link(case)]}
    lines = [f"**{_who(case)}**" + (": what the digital experts found" if not only else "")]
    for k in keys:
        run = outputs.get(k)
        if not run:
            continue
        if run.get("status") in ("queued", "running"):
            lines.append(f"- **{AGENTS[k]}**: still {run['status']}.")
        elif run.get("status") != "succeeded":
            lines.append(f"- **{AGENTS[k]}**: did not finish ({run.get('status')}). Rerun it from its card.")
        else:
            found = agent_lines(k, run.get("output") or {}, ccy) or ["finished; open the full output for the detail."]
            lines.append(f"- **{AGENTS[k]}**: " + " ".join(found[: 4 if only else 2]))
    return {"answer": "\n".join(lines), "sources": [_link(case, label=f"Open {case['reference']} for the full outputs")]}


def _case_decisions(case: dict) -> dict:
    rows = _decisions(str(case["id"]))
    if not rows:
        return {"answer": f"No decision has been recorded on {_who(case)} yet. The case is {_state_line(case)}.", "sources": [_link(case)]}
    label = {"approve_screen": "Approved", "override_screen": "Overridden", "escalate": "Escalated", "take_escalation": "Taken over"}
    by_screen = {s["screen_key"]: s for s in stages.STAGES}
    lines = [f"**Decisions on {_who(case)}**"]
    for d in rows:
        st = by_screen.get(d["screen_key"])
        title = f"Gate {st['stage']}, {st['title']}" if st else words(d["screen_key"])
        lines.append(f"- {title}: **{label.get(d['decision_type'], words(d['decision_type']))}** by {d.get('by_name') or 'someone'}"
                     + (f" ({words(d['decided_role']).lower()})" if d.get("decided_role") else "") + (f", {when(d['decided_at'])}" if when(d.get("decided_at")) else "")
                     + (f". Reason: “{d['rationale']}”" if d.get("rationale") else "."))
    return {"answer": "\n".join(lines), "sources": [_link(case)]}


def _case_deadlines(case: dict, outputs: dict[str, dict]) -> dict:
    items: list[tuple[str, str]] = []
    tc = (outputs.get("transaction-classification") or {}).get("output") or {}
    for i in tc.get("items") or []:
        d = (i.get("recoverability") or {}).get("filingDeadline") if isinstance(i, dict) else None
        if d:
            items.append((d, f"File the scheme dispute for {i.get('merchant') or i.get('transactionRef')}"))
    sc = ((outputs.get("shadow-credit") or {}).get("output") or {}).get("valueAndAuthority") or {}
    if sc.get("decisionDueBy"):
        items.append((sc["decisionDueBy"], "Decide the provisional refund"))
    ob = (outputs.get("obligation-check") or {}).get("output") or {}
    for o in (ob.get("obligations") or ob.get("instruments") or []):
        if isinstance(o, dict) and o.get("deadlineAt") and o.get("status") in ("owed", "verify-first"):
            items.append((o["deadlineAt"], f"{o.get('instrument') or 'Obligation'} ({words(o['status']).lower()})"))
    if not items:
        return {"answer": f"I have no dated deadline for {_who(case)} yet. Deadlines appear once Transaction Classification, Shadow Credit or Obligation Check has run.", "sources": [_link(case, "obligations", "Obligations tab")]}
    items.sort(key=lambda x: str(x[0]))
    lines = [f"**Deadlines on {_who(case)}**"] + [f"- {when(d)}: {what}" for d, what in items[:8]]
    return {"answer": "\n".join(lines), "sources": [_link(case, "obligations", "Obligations tab")]}


def _case_money(case: dict, outputs: dict[str, dict]) -> dict:
    ccy = case.get("currency")
    lines = [f"**Money on {_who(case)}**", f"- Disputed: {money(case.get('disputed_total'), ccy) or 'not recorded'}"]
    for key in ("transaction-classification", "funds-trace", "shadow-credit", "chargeback-preparation", "recall-and-repatriation"):
        run = outputs.get(key)
        if run and run.get("status") == "succeeded":
            found = agent_lines(key, run.get("output") or {}, ccy)
            if found:
                lines.append(f"- **{AGENTS[key]}**: {found[0]}")
    if case.get("decided_refund") is not None:
        lines.append(f"- Refund decided by a person: {money(case['decided_refund'], ccy)}")
    if len(lines) == 2:
        lines.append("The recovery digital experts have not run yet.")
    return {"answer": "\n".join(lines), "sources": [_link(case, "money", "Money trail")]}


# ----------------------------------------------------------------------------- answers about the queue
def _list(cases: list[dict], title: str, empty: str, limit: int = 8) -> dict:
    if not cases:
        return {"answer": empty, "sources": [{"label": "Case queue", "to": "/fraud/cases"}]}
    lines = [f"**{title}** ({len(cases)})"]
    for c in cases[:limit]:
        lines.append(f"- {_who(c)}: {_state_line(c)}" + (f", {money(c.get('disputed_total'), c.get('currency'))}" if money(c.get("disputed_total"), c.get("currency")) else ""))
    if len(cases) > limit:
        lines.append(f"…and {len(cases) - limit} more in the case queue.")
    return {"answer": "\n".join(lines), "sources": [_link(c) for c in cases[:3]] + [{"label": "Case queue", "to": "/fraud/cases"}]}


def _queue(text: str, cases: list[dict], user_id: str | None) -> dict | None:
    live = [c for c in cases if not c.get("history")]
    open_ = [c for c in live if c.get("status") not in ("closed", "decided") and c.get("stage_status") != "closed"]
    has = lambda *w: any(x in text for x in w)                                     # noqa: E731
    if has("escalat"):
        return _list([c for c in open_ if c.get("stage_status") == "escalated"], "Escalated cases", "No case is escalated right now.")
    if has("waiting for me", "need my", "needs my", "my decision", "for me to decide", "awaiting", "waiting for a decision", "to decide", "pending decision", "what should i do", "what do i need to do", "my work", "my day", "to-do", "todo"):
        waiting = [c for c in open_ if c.get("stage_status") in ("awaiting_gate", "escalated")]
        mine = [c for c in waiting if user_id and str(c.get("assigned_to") or "") == str(user_id)] or waiting
        return _list(mine, "Cases waiting for a decision", "Nothing is waiting for a decision right now.")
    if has("running", "in progress", "being worked", "agents working", "digital experts working", "experts working"):
        return _list([c for c in open_ if c.get("stage_status") == "running" or (int(c.get("stage") or 0) > 0 and c.get("stage_status") not in ("awaiting_gate", "escalated"))], "Cases in progress", "No case is running right now.")
    if has("not started", "new cases", "unstarted", "haven't started", "have not started"):
        return _list([c for c in open_ if int(c.get("stage") or 0) == 0], "Cases not started", "Every case has been started.")
    if has("closed", "resolved", "completed", "finished", "done cases"):
        return _list([c for c in cases if c.get("status") in ("closed", "decided") or c.get("stage_status") == "closed"], "Closed cases", "No case is closed yet.")
    if has("urgent", "critical", "priority", "vulnerab"):
        hot = [c for c in open_ if str(c.get("urgency") or "").lower() in ("critical", "high") or c.get("vulnerability_flag")]
        return _list(hot, "Urgent or vulnerable-customer cases", "No open case is marked high urgency or vulnerable.")
    if has("biggest", "largest", "highest", "most money", "top case"):
        ranked = sorted(open_, key=lambda c: float(c.get("disputed_total") or 0), reverse=True)
        return _list(ranked, "Open cases by disputed amount", "There is no open case.", limit=5)
    if has("how many", "count", "number of", "overview", "summary of cases", "all cases", "list cases", "list the cases", "my cases", "which cases", "what cases", "status of cases"):
        waiting = sum(1 for c in open_ if c.get("stage_status") in ("awaiting_gate", "escalated"))
        started = sum(1 for c in open_ if int(c.get("stage") or 0) > 0)
        closed = sum(1 for c in cases if c.get("status") in ("closed", "decided") or c.get("stage_status") == "closed")
        totals: dict[str, float] = {}
        for c in open_:
            totals[c.get("currency") or ""] = totals.get(c.get("currency") or "", 0.0) + float(c.get("disputed_total") or 0)
        value = ", ".join(money(v, k) for k, v in totals.items() if v) or "nothing"
        answer = (f"**Your bank has {len(cases)} card fraud case(s).**\n- Open: {len(open_)} ({started} started, {len(open_) - started} not started)\n- Waiting for a decision: {waiting}\n"
                  f"- Closed: {closed}\n- Disputed on open cases: {value}")
        return {"answer": answer, "sources": [{"label": "Case queue", "to": "/fraud/cases"}],
                "suggestions": ["Which cases are waiting for a decision?", "Which cases are urgent?", "Which case has the highest amount?"]}
    return None


# ----------------------------------------------------------------------------- the entry point
CAPABILITIES = (f"I'm **{NAME}**, the assistant for PF FinCrime. I answer from your bank's own cases and from how the product works.\n"
                "- **Cases**: where a case stands, what each digital expert found, who decided what, deadlines, money and recovery.\n"
                "- **Your queue**: what is waiting for a decision, what is escalated, urgent or not started.\n"
                "- **Using the product**: starting a case, deciding a gate, escalating, rerunning, the money trail, obligations, policies.\n"
                "I only report what is recorded. I do not decide cases.")
START = ["Which cases are waiting for a decision?", "How do I approve a gate?", "Give me an overview of my cases"]


def ask(actor: Any, message: str, case_ref: str | None = None, conversation_id: str | None = None) -> dict[str, Any]:
    text = re.sub(r"\s+", " ", (message or "").strip().lower())
    base: dict[str, Any] = {"name": NAME, "mode": "built-in", "sources": [], "suggestions": []}
    if not text:
        return {**base, "answer": CAPABILITIES, "suggestions": START}
    client_id = getattr(actor, "client_id", None)
    user_id = getattr(getattr(actor, "user", None), "id", None)
    can_see_cases = bool(client_id) and "fraud" in (getattr(actor, "suites", None) or [])
    cases = _cases(client_id) if can_see_cases else []

    result = _answer(text, cases, case_ref, user_id, can_see_cases)
    out = {**base, **result}
    out["sources"] = [s for s in out.get("sources") or [] if s][:4]
    on_screen = next((c["reference"] for c in cases if case_ref and (c["reference"] == case_ref or str(c["id"]) == case_ref)), None)
    out.update(_send_to_agent(actor, message, on_screen, conversation_id))
    return out


# ----------------------------------------------------------------------------- the conversational agent
# The browser holds the conversation id between questions. It is handed out with a signature that ties it to
# the person and bank it was started for, so the server keeps no list of conversations: any instance can check
# it (on Vercel a follow-up question may land on another instance). An id that does not check out, such as
# another person's, is never reused: a new conversation is started.
def _owner(actor: Any) -> tuple[str, str]:
    return (str(getattr(getattr(actor, "user", None), "id", "") or ""), str(getattr(actor, "client_id", "") or ""))


def _conversation_mac(conversation: str, actor: Any) -> str:
    return hmac.new(get_settings().auth_secret.encode("utf-8"), "|".join((conversation, *_owner(actor))).encode("utf-8"), hashlib.sha256).hexdigest()[:32]


def conversation_token(conversation: str, actor: Any) -> str:
    return f"{conversation}.{_conversation_mac(conversation, actor)}"


def own_conversation(token: str | None, actor: Any) -> str | None:
    """The Purple Fabric conversation id inside `token` when it was issued to this person at this bank, else None."""
    conversation, _, mac = (token or "").rpartition(".")
    return conversation if conversation and hmac.compare_digest(mac, _conversation_mac(conversation, actor)) else None


def session_line(actor: Any, case_ref: str | None) -> str | None:
    """The first line of every message to the agent: whose bank this is. Built from the sign-in only. None when the bank has no region."""
    from . import purple_fabric
    region = purple_fabric.region_for_login(getattr(getattr(actor, "membership", None), "country_code", None))
    if not region:
        return None
    return f"SESSION bank_name={purple_fabric.BANKS[region]}; region_code={region}; case_on_screen={case_ref or 'none'}; user_role={getattr(actor, 'role', '') or 'unknown'}"


def agent_query(actor: Any, message: str, case_ref: str | None) -> str | None:
    """What is sent to the agent: the session line, then the question on one line (so nothing the person types can pose as a session line)."""
    line = session_line(actor, case_ref)
    if not line:
        return None
    return f"{line}\nQUESTION {re.sub(r'\s+', ' ', message).strip()[:2000]}"


def _send_to_agent(actor: Any, message: str, case_ref: str | None, conversation_id: str | None) -> dict[str, Any]:
    """Send the question to the conversational agent, if one is configured. {} when it is not, or on any failure: the built-in answer stands."""
    from . import pf_conversation
    if not pf_conversation.configured():
        return {}
    query = agent_query(actor, message, case_ref)
    if not query:
        return {}
    try:
        conv = own_conversation(conversation_id, actor) or pf_conversation.create()
        return {"mode": "agent", "pending": True, "conversation_id": conversation_token(conv, actor), "message_id": pf_conversation.add_message(conv, query)}
    except Exception:  # noqa: BLE001 - the built-in answer stands
        log.exception("assistant agent could not be reached; using the built-in answer")
        return {}


def reply(actor: Any, conversation_id: str, message_id: str) -> dict[str, Any]:
    """One check for the agent's reply to a message this person sent. status: PENDING | COMPLETED | FAILED."""
    from . import pf_conversation
    conv = own_conversation(conversation_id, actor)
    if not conv:
        return {"status": pf_conversation.FAILED, "answer": None}
    got = pf_conversation.check_once(conv, message_id)
    return {"status": got["status"], "answer": got["reply"]}


def _answer(text: str, cases: list[dict], case_ref: str | None, user_id: str | None, can_see_cases: bool) -> dict:
    if re.fullmatch(r"(hi|hello|hey|good (morning|afternoon|evening|day)|help|what can you do\??|who are you\??|what are you\??)[.! ]*", text):
        return {"answer": CAPABILITIES, "suggestions": START}

    is_how = any(w in text for w in HOW_WORDS)
    names_case = bool(re.search(r"\b[a-z]{2,6}-[a-z0-9]{2,6}-\d{3,7}\b", text)) or any(
        (c.get("customer_name") or "").lower() and re.search(rf"\b{re.escape(t)}\b", text) for c in cases for t in (c.get("customer_name") or "").lower().split() if len(t) >= 4)
    about_this = bool(re.search(r"\b(this|the|current) case\b|\bhere\b|\bthis one\b", text))

    # what an agent is for ("what does Funds Trace do?")
    if is_how and not names_case and not about_this:
        for key, kws in AGENT_WORDS.items():
            if any(k in text for k in kws) and re.search(r"\b(do|does|for|mean|is)\b", text) and not re.search(r"\b(find|found|say|said|recommend)\b", text):
                return {"answer": f"**{AGENTS[key]}** {AGENT_DOES[key]}", "suggestions": ["What are the six stages?"]}
        helped = _help(text)
        if helped:
            return helped

    if can_see_cases:
        case = _find_case(text, cases, case_ref if (about_this or not names_case) else None) if (names_case or about_this or case_ref) else None
        queue = None if (names_case or about_this) else _queue(text, cases, user_id)
        if queue:
            return queue
        if case:
            outputs = _outputs(str(case["id"]))
            agent = next((k for k, kws in AGENT_WORDS.items() if any(w in text for w in kws)), None)
            if re.search(r"who (decided|approved|overrode|escalated|took)|decision|approved by|decided by|human|sign", text):
                return _case_decisions(case)
            if re.search(r"deadline|due|by when|time left|clock|sla|file by", text):
                return _case_deadlines(case, outputs)
            if agent and not re.search(r"\bobligations? (tab|page)\b", text):
                return _case_agents(case, outputs, agent)
            if re.search(r"money|recover|refund|amount|how much|held|chargeback|recall|trace", text):
                return _case_money(case, outputs)
            if re.search(r"agent|expert|found|find|output|result|recommend|said|say", text):
                return _case_agents(case, outputs)
            if re.search(r"next|what (should|do) i|to do|action", text):
                return {"answer": f"**{_who(case)}** is {_state_line(case)}.\n{_next_step(case)}", "sources": [_link(case)]}
            return _case_overview(case, outputs)

    helped = _help(text)
    if helped:
        return helped
    if not can_see_cases and re.search(r"case|queue|customer|refund|deadline", text):
        return {"answer": "I can only answer about cases for someone who has the Card Fraud suite. I can still explain how the product works.", "suggestions": START[1:2] + ["What are the six stages?"]}
    return {"answer": "I could not match that to a case or to something the product does. Try a case reference or a customer's name, or one of these.", "suggestions": START}
