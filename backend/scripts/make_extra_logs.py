"""Build supplementary source logs (device, OTP, SCA, SMS) for the South African personas.

    python scripts/make_extra_logs.py SA-004        one persona
    python scripts/make_extra_logs.py --all         SA-001 .. SA-004

Reads  ../../reference/Mock Data/Mock-Data_15-Personas/mock-data/<persona>.json
Writes db/mock/<persona>_extra_logs.json   {table_name: [records], "_meta": {...}}

Only tables the bundle does not already have are written. Every timestamp, amount, device id,
auth reference, masked MSISDN and city is copied from a bundle record (profile_events,
card_authorisations, non_card_payments, mno_feed_log, mandate_register, customers); each row
aligns to an existing bundle event and carries supplementary: true. Field names follow the
same tables in the IN/UK bundles (otp_delivery_log, device_ip_log, sms_alert_log, sca_log,
pre_debit_sms_log); the row id is the first key so the loader uses it as record_id.
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
ROOT = REPO.parent.parent
BUNDLES = ROOT / "reference" / "Mock Data" / "Mock-Data_15-Personas" / "mock-data"
MOCK_DIR = REPO / "db" / "mock"
TABLES = ("device_ip_log", "otp_delivery_log", "sca_log", "sms_alert_log", "pre_debit_sms_log")


def load(persona: str) -> dict:
    return json.loads((BUNDLES / f"{persona}.json").read_text(encoding="utf-8"))


def norm_ts(v: str) -> str:
    """Repair a malformed bundle time such as 2026-11-04T19:29:40:00+02:00 -> 2026-11-04T19:29:40+02:00."""
    if len(v) > 19 and v[19] == ":":
        v = v[:19] + v[22:]
    datetime.fromisoformat(v)
    return v


def money_text(amount, currency: str) -> str:
    return f"R{amount:,.2f}" if currency == "ZAR" else f"{currency} {amount:,.2f}"


def alert_text(bank: str, a: dict, last4: str) -> str:
    return f"{bank}: {money_text(a['amount'], a['currency'])} spent on card ending {last4} at {a['merchant']}. Not you? Call our 24x7 fraud line now."


def num(ref: str) -> str:
    """AUTH-51204-01 -> 51204 (the case number every supplementary id is built on)."""
    return ref.split("-")[1]


def dip(dip_id, ref, ts, device_id, trust, ip_country, city, ip_type, auth_method, context, source_table, source_record) -> dict:
    return {"dip_id": dip_id, "ref": ref, "timestamp": ts, "device_id": device_id, "device_trust": trust, "ip_address": None, "ip_country": ip_country,
            "city": city, "ip_type": ip_type, "auth_method": auth_method, "context": context, "aligned_to": {"sourceTable": source_table, "recordId": source_record}, "supplementary": True}


def sms(alert_id, ref, to, sent_at, text, note=None) -> dict:
    r = {"alert_id": alert_id, "auth_ref": ref, "channel": "SMS", "to": to, "sent_at": sent_at, "delivered_at": sent_at, "status": "Delivered",
         "bank_notification_date": sent_at[:10], "text": text, "supplementary": True}
    if note:
        r["note"] = note
    return r


def sca(sca_ref, a: dict, version="2.2", issued=False, method=None, device=None, result=None, approved_at=None) -> dict:
    return {"sca_ref": sca_ref, "auth_ref": a["auth_ref"], "timestamp": approved_at or a["timestamp"], "three_ds_version": version, "challenge_issued": issued,
            "challenge_method": method, "challenge_device": device, "challenge_result": result, "approved_at": approved_at, "exemption_flag": None,
            "cavv_present": bool(a.get("cavv")), "eci": a["eci_presented"], "three_ds_status": a["three_ds_status"], "supplementary": True}


def events(b: dict) -> list[dict]:
    return b.get("profile_events", {}).get("events", [])


def event(b: dict, event_type: str, note_contains: str | None = None, device_trust: str | None = None) -> dict:
    for e in events(b):
        if e["event_type"] == event_type and (note_contains is None or note_contains in (e.get("note") or "")) and (device_trust is None or e["device_trust"] == device_trust):
            return e
    raise KeyError(f"no profile event {event_type} {note_contains or ''}")


# ----------------------------------------------------------------------------- per persona
def sa_001(b: dict) -> tuple[dict, str]:
    """Phishing, keyed CNP, ECI 07 / no CAVV: the fraudster's browser is unknown, no OTP or 3DS challenge ever went out."""
    bank, last4, mobile = b["_meta"]["bank"], b["accounts_cards"]["card_last4"], b["customers"]["registered_mobile"]
    auths = b["card_authorisations"]
    disputed = {i["ref"] for i in b["cases"]["reported_items"] if i["disputed"]}
    n = num(auths[0]["auth_ref"])
    out = {t: [] for t in ("device_ip_log", "otp_delivery_log", "sca_log", "sms_alert_log")}
    k = 0
    for a in auths:
        if a["auth_ref"] in disputed:
            k += 1
            out["device_ip_log"].append(dip(f"DIP-{n}-{k:02d}", a["auth_ref"], a["timestamp"], f"WEB-UNKNOWN-{k}", "Unknown", a["ip_country"], None,
                                            "Not matched to any address or device on file", "None (keyed card data, no 3DS challenge)", "Disputed authorisation", "card_authorisations", a["auth_ref"]))
            out["device_ip_log"][-1]["browser"] = a["device_browser"]
            out["otp_delivery_log"].append({"otp_ref": f"OTP-{n}-{k:02d}", "auth_ref": a["auth_ref"], "timestamp": a["timestamp"], "sent_at": None, "delivered_to": None,
                                            "delivery_status": "Not required", "verified_at": None, "verification_result": "No 3DS challenge issued", "attempts": 0,
                                            "verification_client": None, "verification_ip_country": None, "supplementary": True})
    # the customer's own known device: nearest login in the profile log to the disputed authorisations
    logins = [e for e in events(b) if e["event_type"] == "Login"]
    first = min(a["timestamp"] for a in auths if a["auth_ref"] in disputed)
    own = min(logins, key=lambda e: abs(datetime.fromisoformat(e["timestamp"]) - datetime.fromisoformat(first)))
    out["device_ip_log"].append(dip(f"DIP-{n}-{k + 1:02d}", own["event_id"], own["timestamp"], own["device_id"], own["device_trust"], own["ip_country"], own["city"],
                                    "Customer's registered device", own["auth_method"], "Customer's own login (known device, for comparison)", "profile_events", own["event_id"]))
    for i, a in enumerate(auths, 1):
        detail = a.get("three_ds_detail") or {}
        out["sca_log"].append(sca(f"SCA-{n}-{i:02d}", a, version=detail.get("version") or "2.2", issued=False))
    alert_event = next((e for e in events(b) if e["event_type"] == "Transaction alert dispatch"), None)
    j = 0
    for a in auths:
        if a["auth_ref"] in disputed and a["status"] == "Approved":
            j += 1
            sent = a.get("alert_sent_at") or alert_event["timestamp"]
            out["sms_alert_log"].append(sms(f"ALR-{n}-{j:02d}", a["auth_ref"], mobile, sent, alert_text(bank, a, last4)))
    return out, ("device_ip_log: one unknown-browser row per disputed authorisation at the authorisation time plus the customer's nearest own login; "
                 "otp_delivery_log: Not required (ECI 07 / attempted 3DS, no challenge); sca_log: one row per authorisation, no challenge; "
                 "sms_alert_log: one per approved disputed authorisation at alert_sent_at.")


def sa_002(b: dict) -> tuple[dict, str]:
    """Trojanised app on the new handset: every 3DS approval was an in-app push on DEV-AK-5107."""
    bank, last4, mobile = b["_meta"]["bank"], b["accounts_cards"]["card_last4"], b["customers"]["registered_mobile"]
    auths = b["card_authorisations"]
    n = num(auths[0]["auth_ref"])
    out = {t: [] for t in ("device_ip_log", "otp_delivery_log", "sca_log", "sms_alert_log")}
    enrol = next(e for e in events(b) if e["event_type"] == "Login" and (e.get("note") or "").startswith("Handset replaced"))
    out["device_ip_log"].append(dip(f"DIP-{n}-01", enrol["event_id"], enrol["timestamp"], enrol["device_id"], enrol["device_trust"], enrol["ip_country"], enrol["city"],
                                    "Mobile data / home network (not matched)", enrol["auth_method"], "New handset enrolment login (app installed from a search advert)", "profile_events", enrol["event_id"]))
    for i, a in enumerate(auths, 1):
        e = event(b, "Payment approval (3DS)", a["auth_ref"])
        detail = a["three_ds_detail"]
        approved_at = norm_ts(detail["approved_at"])
        out["device_ip_log"].append(dip(f"DIP-{n}-{i + 1:02d}", a["auth_ref"], e["timestamp"], e["device_id"], e["device_trust"], a["ip_country"], e["city"],
                                        "Mobile data / home network (not matched)", e["auth_method"], "In-app approval session (accessibility service active)", "profile_events", e["event_id"]))
        out["otp_delivery_log"].append({"otp_ref": f"OTP-{n}-{i:02d}", "auth_ref": a["auth_ref"], "timestamp": e["timestamp"], "sent_at": None, "delivered_to": None,
                                        "delivery_status": "Not applicable", "verified_at": approved_at, "verification_result": "Approved by in-app push on the registered device; no SMS OTP issued",
                                        "attempts": 0, "verification_client": f"{detail['approval_device']} / {bank} app 3DS screen", "verification_ip_country": a["ip_country"], "supplementary": True})
        out["sca_log"].append(sca(f"SCA-{n}-{i:02d}", a, version=detail.get("version") or "2.2", issued=True, method=detail["method"], device=detail["approval_device"],
                                  result=detail["result"], approved_at=approved_at))
        out["sms_alert_log"].append(sms(f"ALR-{n}-{i:02d}", a["auth_ref"], mobile, a["alert_sent_at"], alert_text(bank, a, last4)))
    return out, ("device_ip_log: the new-handset enrolment login plus one row per in-app 3DS approval event on DEV-AK-5107; otp_delivery_log: Not applicable (push approval); "
                 "sca_log: one row per authorisation with the push approval from three_ds_detail (approved_at normalised); sms_alert_log: one per authorisation at alert_sent_at.")


def sa_003(b: dict) -> tuple[dict, str]:
    """Recognised mandate: the pre-debit notice and the debit alert the bank sent."""
    bank, last4, mobile = b["_meta"]["bank"], b["accounts_cards"]["card_last4"], b["customers"]["registered_mobile"]
    a = b["card_authorisations"][0]
    m = b["mandate_register"][0]
    n = num(a["auth_ref"])
    debit = datetime.fromisoformat(a["timestamp"])
    sent = (debit - timedelta(days=3)).replace(hour=9, minute=0, second=0).isoformat()
    text = (f"{bank}: {money_text(m['amount_history'][-1]['amount'], a['currency'])} will be debited on {debit.strftime('%d-%b-%Y')} from card ending {last4} for "
            f"{m['underlying_merchant']} via {m['aggregator']} (mandate {m['mandate_id']}). To cancel, open the app or call us.")
    pre = {"sms_id": f"PDS-{n}-01", "mandate_id": m["mandate_id"], "auth_ref": a["auth_ref"], "sent_at": sent, "delivered_at": sent, "status": "Delivered", "to": mobile, "text": text,
           "note": "Pre-debit notice three days before the billing day; the time is the notice schedule, not a bundle event", "supplementary": True}
    alert = sms(f"ALR-{n}-01", a["auth_ref"], mobile, a["alert_sent_at"], alert_text(bank, a, last4))
    return {"pre_debit_sms_log": [pre], "sms_alert_log": [alert]}, ("pre_debit_sms_log: one notice three days before the mandate debit at 09:00 local naming the merchant, the new amount and the mandate id; "
                                                                      "sms_alert_log: the debit alert at alert_sent_at.")


def sa_004(b: dict) -> tuple[dict, str]:
    """SIM swap: the attacker's unknown device after the SIM change, OTPs delivered to the swapped SIM, alerts the customer never saw."""
    bank, last4, mobile = b["_meta"]["bank"], b["accounts_cards"]["card_last4"], b["customers"]["registered_mobile"]
    a = b["card_authorisations"][0]
    pmt = b["non_card_payments"][0]
    feed = b["mno_feed_log"][0]
    n = num(a["auth_ref"])
    swap_at, published_at = feed["executed_at"], feed["published_to_bank_feed_at"]
    out = {t: [] for t in ("device_ip_log", "otp_delivery_log", "sca_log", "sms_alert_log")}
    unknown = [e for e in events(b) if e["device_trust"] == "New / unknown" and e["timestamp"] > swap_at]
    ctx_by_type = {"Password reset": "Password reset", "Login": "Login", "Beneficiary added": "Beneficiary added"}
    k = 0
    for e in unknown:
        k += 1
        out["device_ip_log"].append(dip(f"DIP-{n}-{k:02d}", e["event_id"], e["timestamp"], e["device_id"], "Unknown", e["ip_country"], e["city"],
                                        "Not matched to any address or device on file", e["auth_method"], ctx_by_type[e["event_type"]], "profile_events", e["event_id"]))
    k += 1
    out["device_ip_log"].append(dip(f"DIP-{n}-{k:02d}", pmt["ref"], pmt["timestamp"], unknown[0]["device_id"], "Unknown", unknown[0]["ip_country"], unknown[0]["city"],
                                    "Not matched to any address or device on file", pmt["authentication"], "EFT payment", "non_card_payments", pmt["ref"]))
    own = max((e for e in events(b) if e["event_type"] == "Login" and e["device_trust"] == "Known" and e["timestamp"] < swap_at), key=lambda e: e["timestamp"])
    k += 1
    out["device_ip_log"].append(dip(f"DIP-{n}-{k:02d}", own["event_id"], own["timestamp"], own["device_id"], own["device_trust"], own["ip_country"], own["city"],
                                    "Customer's registered device", own["auth_method"], "Customer's own login before the SIM change (known device)", "profile_events", own["event_id"]))
    note = "Delivered to the MSISDN after the SIM change recorded in mno_feed_log"
    steps = [(event(b, "Password reset"), "Password reset"), (event(b, "Beneficiary added"), "Beneficiary add")]
    attacker_country = unknown[0]["ip_country"]
    for i, (e, step) in enumerate(steps, 1):
        out["otp_delivery_log"].append({"otp_ref": f"OTP-{n}-{i:02d}", "auth_ref": None, "ref": e["event_id"], "step": step, "sent_at": e["timestamp"], "delivered_to": feed["msisdn_masked"],
                                        "delivery_status": "Delivered", "verified_at": e["timestamp"], "verification_result": "Verified", "attempts": 1,
                                        "verification_client": f"{e['device_id']} / Online banking", "verification_ip_country": attacker_country, "note": note, "supplementary": True})
    out["otp_delivery_log"].append({"otp_ref": f"OTP-{n}-03", "auth_ref": None, "ref": pmt["ref"], "step": "EFT payment", "sent_at": pmt["timestamp"], "delivered_to": feed["msisdn_masked"],
                                    "delivery_status": "Delivered", "verified_at": pmt["timestamp"], "verification_result": "Verified", "attempts": 1,
                                    "verification_client": f"{unknown[0]['device_id']} / Online banking", "verification_ip_country": attacker_country, "note": note, "supplementary": True})
    out["sca_log"].append(sca(f"SCA-{n}-01", a, version=(a.get("three_ds_detail") or {}).get("version") or "2.2", issued=False))
    alert_note = "Delivered to the swapped SIM; customer did not receive"
    out["sms_alert_log"].append(sms(f"ALR-{n}-01", a["auth_ref"], mobile, a["alert_sent_at"], alert_text(bank, a, last4), alert_note))
    eft_alert = event(b, "Transaction alert dispatch", pmt["ref"])
    out["sms_alert_log"].append(sms(f"ALR-{n}-02", pmt["ref"], mobile, eft_alert["timestamp"],
                                    f"{bank}: {money_text(pmt['amount'], pmt['currency'])} paid to {pmt['beneficiary_name']} ({pmt['rail']}) from your account. Not you? Call our 24x7 fraud line now.", alert_note))
    for r in out["sms_alert_log"] + out["otp_delivery_log"]:
        r["sim_change"] = {"executed_at": swap_at, "published_to_bank_feed_at": published_at}
    return out, ("device_ip_log: the unknown device at each post-swap profile event and the EFT, plus the customer's last own login before the swap; "
                 "otp_delivery_log: one row per OTP step after the SIM change (password reset, beneficiary add, EFT) delivered to the swapped MSISDN; "
                 "sca_log: the card leg (no challenge); sms_alert_log: the two transaction alerts after the swap. Anchored on mno_feed_log executed_at / published_to_bank_feed_at.")


BUILDERS = {"SA-001": sa_001, "SA-002": sa_002, "SA-003": sa_003, "SA-004": sa_004}


def build(persona: str) -> dict:
    b = load(persona)
    tables, rule = BUILDERS[persona](b)
    tables = {t: rows for t, rows in tables.items() if t not in b and rows}      # only tables the bundle does not already have
    used = sorted({x["aligned_to"]["sourceTable"] for rows in tables.values() for x in rows if "aligned_to" in x} | {"card_authorisations", "customers", "accounts_cards"}
                  | ({"non_card_payments", "mno_feed_log"} if "mno_feed_log" in b else set()) | ({"mandate_register"} if "mandate_register" in b else set())
                  | ({"profile_events"} if "profile_events" in b else set()))
    out = {"_meta": {"persona_id": persona, "supplementary": True, "generated_from": used, "rule": rule, "generated_by": "backend/scripts/make_extra_logs.py"}}
    out.update(tables)
    return out


def main(argv: list[str]) -> None:
    personas = list(BUILDERS) if "--all" in argv else [a for a in argv if not a.startswith("-")] or ["SA-001"]
    MOCK_DIR.mkdir(parents=True, exist_ok=True)
    for persona in personas:
        out = build(persona)
        p = MOCK_DIR / f"{persona}_extra_logs.json"
        p.write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
        print(f"{persona}: " + ", ".join(f"{t} {len(rows)}" for t, rows in out.items() if t != "_meta") + f" -> {p}")


if __name__ == "__main__":
    main(sys.argv[1:])
