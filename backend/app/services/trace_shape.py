"""One shape for the money trail, whatever shape Funds Trace answered in.

The money trail, the recovery actions and Intelligence read `nodes[]` and `hops[]`
(the mock outputs' shape, pipeline contract section 4). The live Funds Trace agent
answers with `items[]` (one per disputed payment), `counterparties[]` and
`onwardMovement[]` instead. `normalise` turns that live answer into nodes and hops,
so every reader keeps working; an output that already has `hops` is returned as it is.

One hop per place the money reached: payments that ended at the same counterparty
are one hop (their amounts added, their references listed). Hop ids come from the
agent's own counterparty and movement references, so they stay the same between
runs and the requests sent for a hop stay attached to it.
"""
from __future__ import annotations

import re
from typing import Any

_ISO = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?")
_ACCOUNT = re.compile(r"[A-Z0-9][A-Z0-9-]*\*{2,}\d+")
_AT_BANK = re.compile(r"\bat\s+(.+?)(?:\s+account\b.*)?$", re.I)


def _num(v: Any) -> float | None:
    try:
        return None if v is None or v == "" else float(v)
    except (TypeError, ValueError):
        return None


def _action(modes: list[str], kind: str) -> str:
    text = " ".join(str(m).lower() for m in modes)
    if "recall" in text or "repatriation" in text:
        return "recall"
    if "hold" in text or "freeze" in text:
        return "hold"
    if "scheme" in text or "chargeback" in text or "dispute" in text:
        return "chargeback"
    return "recall" if kind != "merchant" else "letter"


def _match(endpoint: str, path: list[str], counterparties: list[dict]) -> dict | None:
    """The counterparty an item ended at: named in its last confirmed endpoint, else the last one named on its path."""
    end = (endpoint or "").lower()
    named = [c for c in counterparties if c.get("name") and str(c["name"]).lower() in end]
    if named:
        return max(named, key=lambda c: len(str(c["name"])))
    account = _ACCOUNT.search(endpoint or "")                  # the same masked account number, however the name is written
    if account:
        named = [c for c in counterparties if account.group(0) in str(c.get("name") or "")]
        if named:
            return named[0]
    for step in reversed(path or []):
        low = str(step).lower()
        named = [c for c in counterparties if c.get("name") and str(c["name"]).lower() in low]
        if named:
            return max(named, key=lambda c: len(str(c["name"])))
    return None


def normalise(trace: Any, classification: dict | None = None, recall: dict | None = None) -> Any:
    """Funds Trace output with `nodes` and `hops`. Live outputs are converted; anything else is returned unchanged."""
    if not isinstance(trace, dict) or isinstance(trace.get("hops"), list):
        return trace
    items = [i for i in (trace.get("items") or []) if isinstance(i, dict)]
    if not items and not trace.get("counterparties"):
        return trace
    counterparties = [c for c in (trace.get("counterparties") or []) if isinstance(c, dict)]
    by_ref = {c.get("counterpartyRef"): c for c in counterparties if c.get("counterpartyRef")}
    processed = {i.get("transactionRef"): i.get("processedAt") for i in ((classification or {}).get("items") or []) if isinstance(i, dict)}
    held_by_ref = {r.get("counterpartyRef"): _num(r.get("amountHeld")) for r in ((recall or {}).get("recallItems") or []) if isinstance(r, dict)}
    currency = (trace.get("recoveryPosition") or {}).get("currency")

    first_path = next((i.get("movementPath") for i in items if i.get("movementPath")), None) or []
    nodes: list[dict] = [{"id": "N-CUST", "label": str(first_path[0]) if first_path else (trace.get("bankName") or "Customer account"),
                          "type": "customer", "institution": trace.get("bankName")}]
    hops: dict[str, dict] = {}

    def node_for(cp: dict | None, fallback: str) -> tuple[str, dict]:
        ref = (cp or {}).get("counterpartyRef") or re.sub(r"[^A-Za-z0-9]+", "-", fallback).strip("-")[:40] or "UNKNOWN"
        node_id = f"N-{ref}"
        name = str((cp or {}).get("name") or fallback or "Destination not identified")
        kind = "merchant" if (cp or {}).get("type") == "merchant" else "bank"
        account = _ACCOUNT.search(name)
        bank = _AT_BANK.search(name)
        institution = ((cp or {}).get("acquirerName") or "acquirer not identified") if kind == "merchant" else (bank.group(1).strip() if bank else name)
        info = {"kind": kind, "institution": institution, "accountRef": account.group(0) if account else None, "ref": ref}
        if not any(n["id"] == node_id for n in nodes):
            nodes.append({"id": node_id, "label": name, "type": kind, "institution": institution, "accountRef": info["accountRef"]})
        return node_id, info

    for item in items:
        path = [str(p) for p in (item.get("movementPath") or [])]
        endpoint = str(item.get("lastConfirmedEndpoint") or (path[-1] if path else ""))
        cp = _match(endpoint, path, counterparties)
        node_id, info = node_for(cp, endpoint)
        ref = item.get("transactionRef")
        at = processed.get(ref) or next((m.group(0) for step in path for m in [_ISO.search(step)] if m), None)
        hop = hops.get(node_id)
        if hop is None:
            hop = hops[node_id] = {
                "hopId": f"H-{info['ref']}", "fromNode": "N-CUST", "toNode": node_id, "toType": info["kind"], "amount": 0.0,
                "currency": item.get("currency") or currency, "at": at, "authRefs": [], "institution": info["institution"], "accountRef": info["accountRef"],
                "knownSoFar": True, "heldAtTrace": None, "recommendedAction": _action(item.get("recoveryMode") or [], info["kind"]), "windowClosesAt": None,
                "sourceTable": "card_authorisations" if str(ref or "").upper().startswith("AUTH") else "non_card_payments", "recordId": ref,
                "observations": list((cp or {}).get("indicators") or []), "basis": (cp or {}).get("recoveryAction"),
            }
        hop["amount"] = round(hop["amount"] + (_num(item.get("amount")) or 0.0), 2)
        if ref:
            hop["authRefs"].append(ref)
        if at and (not hop["at"] or str(at) < str(hop["at"])):
            hop["at"] = at
        held = _num(item.get("heldAmountConfirmed"))
        if held is not None:
            hop["heldAtTrace"] = round((hop["heldAtTrace"] or 0.0) + held, 2)
    for hop in hops.values():                                   # a leg shared by several payments: the held amount is on the recall item
        ref = hop["toNode"][2:]
        if hop["heldAtTrace"] is None and held_by_ref.get(ref) is not None:
            hop["heldAtTrace"] = held_by_ref[ref]

    out = list(hops.values())
    for n, move in enumerate([m for m in (trace.get("onwardMovement") or []) if isinstance(m, dict)], start=1):
        src = by_ref.get(move.get("from"))
        from_id = f"N-{move.get('from')}" if move.get("from") else None
        if src is None and from_id and not any(x["id"] == from_id for x in nodes):
            continue                                            # moved on from a place the trace never reached: nothing to attach it to
        ref = str(move.get("movementRef") or f"MOV-{n}")
        target = by_ref.get(move.get("to"))
        to_id, info = node_for(target, str(move.get("to") or "Destination not traced")) if target else (f"N-{ref}", None)
        if info is None:
            nodes.append({"id": to_id, "label": str(move.get("to") or "Destination not traced").capitalize(), "type": "unknown", "institution": None, "accountRef": None})
        out.append({
            "hopId": f"H-{ref}", "fromNode": from_id, "toNode": to_id, "toType": (info or {}).get("kind") or "unknown", "amount": _num(move.get("amount")) or 0.0,
            "currency": move.get("currency") or currency, "at": move.get("movedAt"), "authRefs": [], "institution": (info or {}).get("institution"),
            "accountRef": (info or {}).get("accountRef"), "knownSoFar": bool(info), "heldAtTrace": None, "recommendedAction": "letter", "windowClosesAt": None,
            "sourceTable": "counterparty_chain", "recordId": ref, "observations": [], "basis": "Onward movement reported by Funds Trace",
        })
    return {**trace, "nodes": nodes, "hops": out, "shapeConvertedFrom": "items"}
