"""Historical back-fill cases for the Intelligence layer (F4), PQR Bank (ZA) only.

    python scripts/load_backfill.py --write     write the bundles and mock files (no database)
    python scripts/load_backfill.py --load      write, then load: cases, sources, agent runs, decisions, closed at the final stage
    python scripts/load_backfill.py --reset     delete every row the back-fill created

Why: the five ZA personas share no party with each other, so the Intelligence layer
(cases linked by a shared account, device, IP, phone, merchant or wallet) has nothing to
show. The brief expects FNB to supply historical cases for a back-fill. These fifteen
closed cases are that back-fill.

How: each back-fill case is a clone of one of the four reviewed ZA personas (its bundle,
its supplementary logs, its six stages of agent output and its gate decisions), with the
identifiers, names, amounts, merchants, dates and parties swapped. The clone therefore
has exactly the same internal consistency as the persona it follows: every agent
citation points at a record that exists, every amount in a narrative matches the
payment record, and the timeline, money trail, obligations and intelligence screens all
work on it. Shared parties are planted on purpose:

  cluster A  SIM-swap mule ring   follows Thabo (SA-004): mule account CPB-A-****6203, device DEV-UNK-7F3A,
                                  IP 102.65.118.40, fake "Kalahari Mobile" caller, crypto wallet KV-7Q2M-ZA
  cluster B  fake merchant pair   follows Andile (SA-002): NEXAPAY DIGITAL / PRIMEGOODS SA and their settlement accounts
  cluster C  phishing crew        follows Sipho (SA-001): GAMEHUB DIGITAL / TECHZONE ONLINE, fingerprint FP-9C1E44, IP 41.13.72.9
  bridge     one case with the cluster A account and a NEXAPAY DIGITAL payment from the cluster A device
  noise      one recognised subscription (follows Nomvula, SA-003) and one phishing case sharing nothing

Everything is fictional and marked: cases.created_via = 'import', cases.is_sample = true,
cases.details->'source'->>'backfill' = 'true', case_sources.persona_id = 'ZA-BF-nn'.
"""
from __future__ import annotations

import argparse
import copy
import json
import re
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

import psycopg2
import psycopg2.extras

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
REPO = HERE.parent.parent
ROOT = REPO.parent.parent
BUNDLES = ROOT / "reference" / "Mock Data" / "Mock-Data_15-Personas" / "mock-data"
MOCK_DIR = REPO / "db" / "mock"
OUT_DIR = MOCK_DIR / "backfill"
TZ = "+02:00"

MULE_A = "CPB-A-****6203"            # Thabo's mule account (SA-004)
DEVICE_X = "DEV-UNK-7F3A"            # Thabo's unknown device (SA-004)
IP_JHB = "102.65.118.40"
CALLER = "+27 10 *** 8890"           # fake "Kalahari Mobile" caller id
WALLET = ("KryptoVault (CASP)", "KV-7Q2M-ZA")
DEVICE_C = "FP-9C1E44"               # phishing crew browser fingerprint
IP_DBN = "41.13.72.9"

# amounts are positional against the template's reported_items (SA-004: card, EFT · SA-002: 3 cards · SA-001: 3 cards, third declined · SA-003: 1 card)
SPEC = [
    dict(n=1, ref="CASE-PQR-50117", tpl="SA-004", cluster="A", name="Sizwe Mahlangu", age=58, city="Soweto", prov="Gauteng", job="Nurse", last4="2771", date="2026-10-06",
         amounts=[9900, 38000], merchants=["MEGATECH DIRECT"], device=DEVICE_X, ip=IP_JHB, caller=CALLER, wallet=True,
         summary="SIM swap, password reset from an unknown device, card payment and EFT of R38,000 to a new beneficiary within the hour. Full refund; recall declined, funds moved to a crypto wallet."),
    dict(n=2, ref="CASE-PQR-50233", tpl="SA-004", cluster="A", name="Pieter van der Merwe", age=66, city="Benoni", prov="Gauteng", job="Retired mechanic", last4="4038", date="2026-10-14",
         amounts=[12500, 52000], merchants=["MEGATECH DIRECT"], device=DEVICE_X, ip=None, caller=CALLER, wallet=True,
         summary="Vishing call claiming a 5G upgrade, SIM swap, card payment and EFT of R52,000. Full refund; the EFT was held and returned by Counterparty Bank A, the card payment charged back."),
    dict(n=3, ref="CASE-PQR-50341", tpl="SA-004", cluster="A", name="Bongani Zulu", age=44, city="Pietermaritzburg", prov="KwaZulu-Natal", job="Teacher", last4="6615", date="2026-10-22",
         amounts=[4300, 17000], merchants=["TECHSAVVY STORE"], device="DEV-UNK-22B9", ip=IP_JHB, caller=None, wallet=False,
         summary="SIM swap, card payment and EFT of R17,000 within 35 minutes. Full refund; R17,000 held and returned by Counterparty Bank A, the card payment charged back."),
    dict(n=4, ref="CASE-PQR-50488", tpl="SA-004", cluster="A", name="Rajesh Govender", age=51, city="Johannesburg", prov="Gauteng", job="Pharmacist", last4="1192", date="2026-11-01",
         amounts=[18750, 38500], merchants=["MEGATECH DIRECT"], device=DEVICE_X, ip=IP_JHB, caller=CALLER, wallet=True,
         summary="SIM swap while the bank's feed check showed clear, card payment and EFT of R38,500. Full refund; recall declined."),
    dict(n=5, ref="CASE-PQR-50502", tpl="SA-004", cluster="A", name="Mandla Khoza", age=37, city="Germiston", prov="Gauteng", job="Logistics planner", last4="8307", date="2026-11-06",
         amounts=[7200, 52000], merchants=["GADGET BAY ONLINE"], device="DEV-UNK-5C01", ip=None, caller=CALLER, wallet=False,
         summary="SIM swap, EFT of R52,000 to a beneficiary added four minutes earlier. Full refund; R52,000 held at Counterparty Bank A."),
    dict(n=6, ref="CASE-PQR-50519", tpl="SA-004", cluster="A", name="Johan Fourie", age=62, city="Pretoria", prov="Gauteng", job="Estate agent", last4="9450", date="2026-11-08",
         amounts=[21000, 29900], merchants=["MEGATECH DIRECT"], device=DEVICE_X, ip=IP_JHB, caller=None, wallet=True,
         summary="Credentials phished, login from an unknown device, card payment and EFT of R29,900. Full refund; funds moved on to a crypto wallet before the recall."),
    dict(n=7, ref="CASE-PQR-50126", tpl="SA-002", cluster="B", name="Tumelo Mabaso", age=29, city="Sandton", prov="Gauteng", job="Marketing analyst", last4="3310", date="2026-10-09",
         amounts=[24000, 31500, 19000], merchants=["PRIMEGOODS SA", "PRIMEGOODS SA", "NEXAPAY DIGITAL"], device=None, ip=None, caller=None, wallet=False,
         summary="App installed from a search advert, in-app approvals of three card payments at merchants with no trading history. Full refund; chargebacks filed."),
    dict(n=8, ref="CASE-PQR-50274", tpl="SA-002", cluster="B", name="Sibusiso Nkosi", age=48, city="Midrand", prov="Gauteng", job="HR officer", last4="7725", date="2026-10-19",
         amounts=[15000, 20000, 35000], merchants=["PRIMEGOODS SA", "PRIMEGOODS SA", "NEXAPAY DIGITAL"], device=None, ip=None, caller=None, wallet=False,
         summary="Card payments at NEXAPAY DIGITAL and PRIMEGOODS SA approved in-app during a remote-access session. Full refund; settlement account listed on SAFPS."),
    dict(n=9, ref="CASE-PQR-50455", tpl="SA-002", cluster="B", name="Daniel Botha", age=55, city="Roodepoort", prov="Gauteng", job="Accountant", last4="5582", date="2026-10-30",
         amounts=[48000, 22500, 22500], merchants=["PRIMEGOODS SA", "PRIMEGOODS SA", "NEXAPAY DIGITAL"], device=None, ip=None, caller=None, wallet=False,
         summary="Three card payments at the fake merchant pair within 15 minutes. Full refund; R22,500 held at Counterparty Bank B."),
    dict(n=10, ref="CASE-PQR-50148", tpl="SA-001", cluster="C", name="Siyabonga Mthembu", age=33, city="Durban", prov="KwaZulu-Natal", job="Call-centre agent", last4="2049", date="2026-10-11",
         amounts=[12400, 18900, 22000], merchants=["TECHZONE ONLINE", "GAMEHUB DIGITAL", "ELECTRO MART ONLINE"], device=DEVICE_C, ip=IP_DBN, caller=None, wallet=False,
         summary="Phishing SMS about a parcel fee, card details entered on a copy site, two online payments the same evening and a third declined. Full refund."),
    dict(n=11, ref="CASE-PQR-50302", tpl="SA-001", cluster="C", name="Sifiso Cele", age=41, city="Pinetown", prov="KwaZulu-Natal", job="Shop owner", last4="6180", date="2026-10-24",
         amounts=[8750, 31900, 15000], merchants=["TECHZONE ONLINE", "GAMEHUB DIGITAL", "ELECTRO MART ONLINE"], device=DEVICE_C, ip=IP_DBN, caller=None, wallet=False,
         summary="Phishing SMS, two online payments with no 3-D Secure, a third declined. Full refund; chargebacks accepted."),
    dict(n=12, ref="CASE-PQR-50463", tpl="SA-001", cluster="C", name="Kagiso Molefe", age=26, city="Umhlanga", prov="KwaZulu-Natal", job="Student", last4="9931", date="2026-11-03",
         amounts=[6400, 14200, 9900], merchants=["TECHZONE ONLINE", "GAMEHUB DIGITAL", "ELECTRO MART ONLINE"], device=DEVICE_C, ip=None, caller=None, wallet=False,
         summary="Phishing SMS the day after Sipho Ndlovu's case, same two merchants, same browser fingerprint. Full refund."),
    dict(n=13, ref="CASE-PQR-50531", tpl="SA-004", cluster="bridge", name="Nkosinathi Shabalala", age=47, city="Johannesburg", prov="Gauteng", job="Paralegal", last4="4466", date="2026-11-12",
         amounts=[15000, 30000], merchants=["NEXAPAY DIGITAL"], device=DEVICE_X, ip=IP_JHB, caller=CALLER, wallet=False,
         summary="SIM swap, card payment at NEXAPAY DIGITAL and EFT of R30,000 to the known mule account from the same device. Full refund; the EFT was held and returned, the card payment charged back."),
    dict(n=14, ref="CASE-PQR-50191", tpl="SA-003", cluster="none", name="Anele Dube", age=39, city="Polokwane", prov="Limpopo", job="Driver", last4="1507", date="2026-10-16",
         amounts=[449], merchants=["DirectLedger Billing (FitHub Wellness Sea Point)"], device=None, ip=None, caller=None, wallet=False,
         summary="Gym subscription debit not recognised at first; the customer confirmed the mandate on the call. Deflected, no refund."),
    dict(n=15, ref="CASE-PQR-50377", tpl="SA-001", cluster="none", name="Francois Steyn", age=70, city="Bloemfontein", prov="Free State", job="Retired librarian", last4="8824", date="2026-10-27",
         amounts=[6400, 12900, 9000], merchants=["HOMEWARE DIRECT", "QUICKSHOP ONLINE", "BOOKNOOK ZA"], device="WEB-UNKNOWN-9", ip="196.25.60.14", caller=None, wallet=False,
         summary="Phishing SMS about an electricity bill, card details entered on a copy site, two online purchases and a third declined. Full refund; nothing shared with other cases."),
]
ARCHETYPE = {"SA-001": "Phishing", "SA-002": "Malware", "SA-003": "Recognised", "SA-004": "SIM swap"}
FINAL_STAGE = {"SA-001": 6, "SA-002": 6, "SA-003": 1, "SA-004": 6}

ISO_RE = re.compile(r"\b(20\d\d-\d\d-\d\d)(T\d\d:\d\d(?::\d\d)?(?:\+\d\d:\d\d|Z)?)?\b")


# ----------------------------------------------------------------------------- cloning
class Cloner:
    """Swap one persona's identifiers for a back-fill case's, deep in any JSON value."""

    def __init__(self, spec: dict, tb: dict):
        self.spec, self.tb = spec, tb
        c, cust, acct, note = tb["cases"], tb["customers"], tb["accounts_cards"], tb["contact_notes"]
        self.num = spec["ref"].split("-")[-1]
        tnum = c["case_id"].split("-")[-1]
        first, *rest = cust["name"].split()
        surname = rest[-1] if rest else first
        nfirst, *nrest = spec["name"].split()
        nsurname = nrest[-1] if nrest else nfirst
        initials = "".join(w[0] for w in cust["name"].split()[:2]).upper()
        ninitials = "".join(w[0] for w in spec["name"].split()[:2]).upper()
        card4, mob4 = acct["card_last4"], cust["registered_mobile"][-4:]
        nmob4 = spec["last4"] if card4 == mob4 else str(int(spec["last4"][::-1]) % 10000).zfill(4)
        self.day_delta = (date.fromisoformat(spec["date"]) - date.fromisoformat(note["start"][:10])).days
        subs: list[tuple[str, str]] = [
            (c["case_id"], spec["ref"]),
            (f"{first[0]} {surname.upper()}", f"{nfirst[0]} {nsurname.upper()}"),
            (cust["name"], spec["name"]), (surname.upper(), nsurname.upper()), (surname, nsurname), (first, nfirst),
            (f"DEV-{initials}-", f"DEV-{ninitials}-"), (f"WEB-{initials}-", f"WEB-{ninitials}-"), (f"-{initials}-", f"-{ninitials}-"),
            (cust["city"], spec["city"]), (cust["province_or_state"], spec["prov"]), (cust["occupation"], spec["job"]),
            (note["agent_badge"], str(7000 + spec["n"] * 13)),
            (tnum, self.num),
        ]
        if card4 != mob4:
            subs += [(card4, spec["last4"]), (mob4, nmob4)]
        else:
            subs += [(card4, spec["last4"])]
        # merchants, positional on the template's authorisations
        for a, m in zip(tb.get("card_authorisations", []), spec["merchants"]):
            if a["merchant"] != m:
                subs += [(a["descriptor"], f"{m.replace(' ', '*')} ZA"), (a["merchant"], m)]
        # parties
        if spec["tpl"] == "SA-004" and spec["device"] != DEVICE_X:
            subs.append((DEVICE_X, spec["device"]))
        if spec["tpl"] == "SA-001" and spec["device"]:
            subs += [("WEB-UNKNOWN-1", spec["device"]), ("WEB-UNKNOWN-2", spec["device"])]
        self.subs = [(o, n) for o, n in subs if o and o != n]
        # amounts, positional on reported_items, plus every subset sum the narratives may quote
        t_amounts = [i["amount"] for i in c["reported_items"]]
        n_amounts = list(spec["amounts"])
        assert len(t_amounts) == len(n_amounts), f"{spec['ref']}: {len(n_amounts)} amounts for a {len(t_amounts)}-item template"
        self.amounts: dict[float, float] = {}
        for mask in range(1, 1 << len(t_amounts)):
            told = sum(a for k, a in enumerate(t_amounts) if mask >> k & 1)
            tnew = sum(a for k, a in enumerate(n_amounts) if mask >> k & 1)
            self.amounts.setdefault(float(told), float(tnew))
        for leg in tb.get("counterparty_chain", []):                        # held / moved-on splits of a leg
            rec = float(leg.get("amount_received") or 0)
            if rec in self.amounts and self.amounts[rec] != rec:
                ratio = self.amounts[rec] / rec
                for v in [leg.get("amount_still_held")] + [o.get("amount") for o in leg.get("onward_transfers", [])]:
                    if v and float(v) not in self.amounts:
                        self.amounts[float(v)] = float(round(float(v) * ratio))
        self.amount_strings = sorted(((self._fmt(o), self._fmt(n)) for o, n in self.amounts.items() if o != n), key=lambda x: -len(x[0][0]))

    @staticmethod
    def _fmt(v: float) -> tuple[str, ...]:
        i = int(v)
        return (f"{i:,}.00", f"{i:,}", f"{i}.00", str(i)) if v == i else (f"{v:,.2f}", f"{v:.2f}")

    def text(self, s: str) -> str:
        for o, n in self.subs:
            s = s.replace(o, n)
        for olds, news in self.amount_strings:
            for o, n in zip(olds, news):
                s = re.sub(r"(?<![\d,.])" + re.escape(o) + r"(?!\d|,\d|\.\d)", n, s)
        if self.day_delta:
            s = ISO_RE.sub(lambda m: (datetime.fromisoformat(m.group(1)) + timedelta(days=self.day_delta)).strftime("%Y-%m-%d") + (m.group(2) or ""), s)
        return s

    def walk(self, v, key: str | None = None):
        if isinstance(v, dict):
            return {k: self.walk(x, k) for k, x in v.items()}
        if isinstance(v, list):
            return [self.walk(x, key) for x in v]
        if isinstance(v, bool) or v is None:
            return v
        if isinstance(v, (int, float)):
            if key == "age":
                return self.spec["age"]
            return type(v)(self.amounts[float(v)]) if float(v) in self.amounts and self.amounts[float(v)] != float(v) else v
        if isinstance(v, str):
            if key == "date_of_birth":
                return f"{2026 - self.spec['age']}-{(self.spec['n'] % 12) + 1:02d}-{(self.spec['n'] * 3) % 28 + 1:02d}"
            return self.text(v)
        return v


def build(spec: dict) -> dict:
    """Bundle, extra logs, stages, decisions and replies for one back-fill persona, cloned from its template."""
    tpl = spec["tpl"]
    tb = json.loads((BUNDLES / f"{tpl}.json").read_text(encoding="utf-8"))
    cl = Cloner(spec, tb)
    b = cl.walk(copy.deepcopy(tb))
    pid = f"ZA-BF-{spec['n']:02d}"
    b["_meta"].update({"persona_id": pid, "persona_name": spec["name"], "archetype": ARCHETYPE[tpl], "template": tpl, "backfill": True, "cluster": spec["cluster"],
                       "note": f"Historical back-fill case for the Intelligence layer, cloned from {tpl} with identifiers, amounts, dates and parties swapped. Fictional."})
    note = b["contact_notes"]
    note["reported_contact_numbers"] = [spec["caller"]] if spec["caller"] else []
    if spec["caller"]:
        note["running_note"].append({"time": note["running_note"][-1]["time"], "text": f"Customer recalls a call from {spec['caller']} claiming to be the mobile network shortly before the phone lost signal."})
    if spec["wallet"]:
        for leg in b.get("counterparty_chain", []):
            if leg.get("account_ref") == MULE_A:
                leg["onward_transfers"] = [{"to": WALLET[0], "wallet_ref": WALLET[1], "amount": leg["amount_received"], "status": "Moved out before the bank was notified; destination CASP identified",
                                           "at": b["non_card_payments"][0]["timestamp"][:11] + "11:40:00" + TZ}]
                leg["amount_still_held"] = 0
                leg["observations"] = list(leg.get("observations", [])) + ["Account listed on SAFPS"]
    extra_p = MOCK_DIR / f"{tpl}_extra_logs.json"
    extra = cl.walk(json.loads(extra_p.read_text(encoding="utf-8"))) if extra_p.exists() else {}
    if extra:
        extra["_meta"] = {**extra.get("_meta", {}), "persona_id": pid, "cloned_from": tpl}
        if spec["ip"]:
            for r in extra.get("device_ip_log", []):
                if str(r.get("device_trust", "")).lower() != "known":
                    r["ip_address"] = spec["ip"]
    stages = cl.walk(json.loads((MOCK_DIR / f"{tpl}_stages.json").read_text(encoding="utf-8")))
    for r in stages:
        r["persona_id"] = pid
    decisions = cl.walk(json.loads((MOCK_DIR / f"{tpl}_decisions.json").read_text(encoding="utf-8")))
    replies_p = MOCK_DIR / f"{tpl}_counterparty_replies.json"
    replies = cl.walk(json.loads(replies_p.read_text(encoding="utf-8"))) if replies_p.exists() else []
    return {"persona": pid, "bundle": b, "extra": extra, "stages": stages, "decisions": decisions, "replies": replies, "spec": spec}


def write_all() -> list[dict]:
    OUT_DIR.mkdir(exist_ok=True)
    built = []
    for spec in SPEC:
        x = build(spec)
        pid = x["persona"]
        (OUT_DIR / f"{pid}.json").write_text(json.dumps(x["bundle"], indent=1, ensure_ascii=False), encoding="utf-8")
        if x["extra"]:
            (MOCK_DIR / f"{pid}_extra_logs.json").write_text(json.dumps(x["extra"], indent=1, ensure_ascii=False), encoding="utf-8")
        (MOCK_DIR / f"{pid}_stages.json").write_text(json.dumps(x["stages"], indent=1, ensure_ascii=False), encoding="utf-8")
        (MOCK_DIR / f"{pid}_decisions.json").write_text(json.dumps(x["decisions"], indent=1, ensure_ascii=False), encoding="utf-8")
        (MOCK_DIR / f"{pid}_counterparty_replies.json").write_text(json.dumps(x["replies"], indent=1, ensure_ascii=False), encoding="utf-8")
        built.append(x)
    (MOCK_DIR / "ZA_backfill.json").write_text(json.dumps({"_meta": {"bank": "PQR Bank Ltd", "generated_by": "backend/scripts/load_backfill.py", "cases": len(built),
                                                             "shared_parties": {"mule_account": MULE_A, "device": DEVICE_X, "ip": IP_JHB, "caller": CALLER, "wallet": WALLET[1], "phishing_device": DEVICE_C, "phishing_ip": IP_DBN}},
                                                   "cases": [x["bundle"] for x in built]}, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {len(built)} back-fill personas to db/mock/backfill and their mock files to db/mock")
    return built


# ----------------------------------------------------------------------------- database
def dsn() -> str:
    for line in (HERE.parent / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("DATABASE_URL="):
            return line.split("=", 1)[1].strip()
    raise SystemExit("DATABASE_URL not in backend/.env")


def load(built: list[dict]) -> None:
    from load_personas import DECISION_TYPES, load_one, replay, user_with_role
    with psycopg2.connect(dsn(), sslmode="require") as conn, conn.cursor() as cur:
        cur.execute("select id from clients where slug = 'demo-za'")
        client_id = cur.fetchone()[0]
        senior, _ = user_with_role(cur, client_id, "senior_case_handler")
        handler, _ = user_with_role(cur, client_id, "case_handler")
        for i, x in enumerate(built):
            b, spec, pid = x["bundle"], x["spec"], x["persona"]
            c = b["cases"]
            total = sum(it["amount"] for it in c["reported_items"] if it.get("disputed", True))
            final = FINAL_STAGE[spec["tpl"]]
            genuine = final == 1
            details = {"cases": c, "customers": b["customers"], "_meta": {"archetype": ARCHETYPE[spec["tpl"]], "backfill": True, "cluster": spec["cluster"], "template": spec["tpl"]},
                       "source": {"bank": "PQR Bank Ltd", "file": f"backfill/{pid}.json", "currency": "ZAR", "personaId": pid, "regionCode": "AFR-SA", "backfill": True}}
            cur.execute("""
                insert into cases (client_id, reference, suite, status, classification, disputed_total, currency, country_code, assigned_to, created_via, is_sample,
                                   details, summary, opened_at, created_by, stage, stage_status, region_code, channel, reported_at, urgency, vulnerability_flag)
                values (%s, %s, 'fraud', 'open', null, %s, 'ZAR', 'ZA', %s, 'import', true, %s, %s, %s, %s, 0, 'idle', 'AFR-SA', %s, %s, %s, %s)
                on conflict (client_id, reference) do update set details = excluded.details, summary = excluded.summary, disputed_total = excluded.disputed_total,
                    opened_at = excluded.opened_at, reported_at = excluded.reported_at, created_via = 'import', is_sample = true, urgency = excluded.urgency, vulnerability_flag = excluded.vulnerability_flag
            """, (client_id, c["case_id"], total, handler if i % 3 else senior, psycopg2.extras.Json(details), spec["summary"], c["created_at"], senior,
                  c["channel"], c["created_at"], "low" if genuine else "high" if total >= 30000 else "medium", bool(b["contact_notes"].get("vulnerability_disclosed_on_contact"))))
            conn.commit()
            load_one(cur, pid)                       # case_sources (+ extra logs) and demo_agent_runs
            conn.commit()
            replay(cur, pid, final)                  # runs for every stage, decisions for the gates below the final one
            # decide the final gate and close the case the way the pipeline does
            cur.execute("select id, reference from cases where client_id = %s and reference = %s", (client_id, c["case_id"]))
            case_id, reference = cur.fetchone()
            closed_at = datetime.fromisoformat(c["created_at"]) + timedelta(days=6 + spec["n"] % 5, hours=4)
            decs = [d for d in x["decisions"] if d["stage"] == final]
            screen = {1: "gate-1-confirm-intake", 6: "gate-6-confirm-obligations-and-documents"}[final]
            for d in decs:
                user, role = user_with_role(cur, client_id, d["decided_role"])
                cur.execute("""insert into decisions (client_id, case_id, screen_key, decision_type, recommended, decided, rationale, decided_by, decided_role, decided_at)
                               values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                            (client_id, case_id, screen, DECISION_TYPES[d["action"]], psycopg2.extras.Json([]), psycopg2.extras.Json({"action": d["action"], "stage": final}), d["rationale"], user, role, closed_at))
            refund = next((d.get("decided_refund") for d in x["decisions"] if d["stage"] == 4 and d.get("decided_refund") is not None), None)
            cur.execute("""update cases set status = %s, classification = %s, stage_status = 'closed', closed_at = %s, decided_refund = coalesce(%s, decided_refund),
                           recommended_refund = coalesce(recommended_refund, %s) where id = %s""",
                        ("closed" if genuine else "decided", "genuine" if genuine else "fraud", closed_at, refund, refund, case_id))
            conn.commit()
            print(f"{pid} {reference} {spec['name']:<22} cluster {spec['cluster']:<6} R{total:>9,.0f}  closed at stage {final} as {'genuine' if genuine else 'fraud'}")
    # F4: parties of the new cases (the running API only extracts on case open and at startup)
    sys.path.insert(0, str(HERE.parent))
    from app.services import db, intel, obligations
    print(f"{intel.extract_all(client_id)} party sightings extracted for the bank")
    # F3: documents and clocks of the closed cases, so the first open of the Obligations tab is instant
    n = 0
    for row in db.query("select * from cases where client_id = %s and details->'source'->>'backfill' = 'true' and stage >= 6", (client_id,)):
        try:
            obligations.sync_from_outputs(row)
            n += 1
        except Exception as e:  # noqa: BLE001
            print(f"{row['reference']}: obligations sync failed: {e}")
    print(f"obligations synced for {n} cases")
    settle_history(client_id)
    settle_money_trail(client_id, built)
    settle_customer_thread(client_id)


def settle_customer_thread(client_id: str) -> None:
    """The customer of a closed historical case was written to at each milestone at the time: draft the
    messages from the case facts, then record them as sent on the day the milestone was reached."""
    from app.services import customer_messages as cm, db
    senior = db.one("select m.user_id from memberships m where m.client_id = %s and m.role = 'senior_case_handler' and m.status = 'active' limit 1", (client_id,))["user_id"]
    n = 0
    for case in db.query("""select id, client_id, reference, currency, details, disputed_total, recommended_refund, decided_refund, opened_at, closed_at from cases
                             where client_id = %s and details->'source'->>'backfill' = 'true'""", (client_id,)):
        cm.ensure_drafts(case)
        offsets = {"acknowledgement": 0.05, "investigating": 0.5, "recognised": 0.5, "provisional-credit": 2}
        for m in db.query("select id, trigger from customer_messages where case_id = %s and direction = 'out' and status = 'draft'", (case["id"],)):
            at = case["opened_at"] + timedelta(days=offsets.get(m["trigger"], 1))
            n += db.execute("""update customer_messages set status = 'sent', sent_at = %s, sent_by = %s, delivery_mode = 'historical record',
                               subject = '[Communication] PQR Bank Ltd · ' || subject where id = %s""", (min(at, case["closed_at"] or at), senior, m["id"]))
    print(f"customer threads settled: {n} messages recorded as sent at the time")


def settle_money_trail(client_id: str, built: list[dict]) -> None:
    """The recovery actions of a closed historical case happened at the time: a recall or hold request went to the
    counterparty for every EFT and settlement hop, a chargeback to the scheme for every card hop, and the replies
    came back and were confirmed. Replies follow each case's real outcome (held and returned, or moved on to the
    crypto wallet before the request arrived); the texts parse through the same inbox as a live reply."""
    from app.services import db, inbox, money_trail
    specs = {x["persona"]: x for x in built}
    dir_rows = money_trail.directory(client_id)
    bank = db.one("select name from clients where id = %s", (client_id,))["name"]
    senior = db.one("select m.user_id from memberships m where m.client_id = %s and m.role = 'senior_case_handler' and m.status = 'active' limit 1", (client_id,))["user_id"]
    n_req = n_rep = 0
    for case in db.query("""select id, client_id, reference, currency, details, opened_at, closed_at from cases
                             where client_id = %s and details->'source'->>'backfill' = 'true' and stage >= 6 and classification = 'fraud'""", (client_id,)):
        x = specs.get(case["details"]["source"]["personaId"])
        if not x:
            continue
        ft = db.one("select output from demo_case_runs where case_id = %s and agent_key = 'funds-trace' and status = 'succeeded' order by started_at desc limit 1", (case["id"],))
        if not ft:
            continue
        hops = (ft["output"] or {}).get("hops") or []
        canned = {}
        for r in x["replies"]:
            canned.setdefault(r["hopId"], []).append(r)
        sent_at = case["opened_at"] + timedelta(hours=2)
        wallet = x["spec"]["wallet"]
        for hop in hops:
            action = hop.get("recommendedAction")
            if action not in ("recall", "hold", "chargeback"):
                continue
            cp = money_trail.match_counterparty(hop, dir_rows)
            draft = money_trail.draft_for(hop, case, bank, cp)
            channel = "portal" if action == "chargeback" else "email"
            req = db.one("""insert into counterparty_requests (client_id, case_id, hop_id, counterparty_id, counterparty_name, action, channel, subject, body, status, thread_key, sent_by, sent_at, to_address)
                            values (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'sent', %s, %s, %s, %s) returning id""",
                         (client_id, case["id"], hop["hopId"], (cp or {}).get("id"), (cp or {}).get("name") or hop.get("institution"), action, channel, draft["subject"], draft["body"],
                          f"{case['reference']}/{hop['hopId']}", senior, sent_at, (cp or {}).get("contact_email") or "sandbox@localhost"))
            n_req += 1
            amount = float(hop.get("amount") or 0)
            replies = []
            if action == "chargeback":
                replies.append({"hours": 5 * 24, "sender": (cp or {}).get("contact_email") or "disputes@visa.example", "senderName": (cp or {}).get("name") or "Visa Resolve Online",
                                "subject": f"Chargeback {case['reference']} · {', '.join(hop.get('authRefs') or [])} · accepted",
                                "body": f"Dispute {case['reference']} for {', '.join(hop.get('authRefs') or [])} under reason code 10.4 (other fraud, card-absent) has been accepted by the acquirer. "
                                        f"ZAR {amount:,.2f} has been credited back to the issuer under reference VROL-{case['reference'].split('-')[-1]}-{hop['hopId']}. No further action is required."})
            elif wallet and hop.get("accountRef") == MULE_A:
                moved_at = (case["opened_at"] - timedelta(minutes=20)).strftime("%Y-%m-%d at %H:%M")
                replies.append({"hours": 3, "sender": (cp or {}).get("contact_email"), "senderName": f"{(cp or {}).get('name')} recalls desk",
                                "subject": f"RE: Recall request {case['reference']} · {hop['hopId']} · funds no longer available",
                                "body": f"Good day. We refer to your recall request {case['reference']} for the EFT of ZAR {amount:,.2f} received into account {hop.get('accountRef')}. "
                                        f"The full ZAR {amount:,.2f} was transferred out to {WALLET[0]} on {moved_at}, before your request reached us; the balance is nil. "
                                        f"The account has been restricted and the holder referred to our financial crime unit and listed with SAFPS. Regards, Recalls desk, {(cp or {}).get('name')}."})
            else:
                for i, r in enumerate(canned.get(hop["hopId"], [])):
                    replies.append({"hours": float(r.get("delaySeconds", 10)) * (1 if i == 0 else 1.0) + (0 if i == 0 else 20), "sender": r["sender"], "senderName": r["senderName"], "subject": r["subject"], "body": r["body"]})
            for r in replies:
                received = sent_at + timedelta(hours=r["hours"])
                row = inbox.ingest(case, hop["hopId"], source="email", sender=r["sender"], sender_name=r["senderName"], received_at=received,
                                   subject=r["subject"], raw_text=r["body"], request_id=req["id"])
                decided_at = received + timedelta(hours=1)
                if row["status"] == "quarantined":      # an unverified sender (the injected "please close the case" message): rejected at the time
                    db.execute("update counterparty_updates set status = 'rejected', confirmed_by = %s, confirmed_at = %s, note = %s where id = %s",
                               (senior, decided_at, "Rejected at the time: sender not in the counterparty directory; no action taken (historical record).", row["id"]))
                    final = "rejected"
                else:
                    db.execute("update counterparty_updates set status = 'confirmed', confirmed_by = %s, confirmed_at = %s, note = %s where id = %s",
                               (senior, decided_at, "Confirmed at the time (historical record).", row["id"]))
                    final = "confirmed"
                db.execute("update case_sources set record = record || %s where case_id = %s and source_table = 'counterparty_replies' and record_id = %s",
                           (db.jsonb({"status": final}), case["id"], str(row["id"])))
                n_rep += 1
    print(f"money trail settled: {n_req} requests sent, {n_rep} replies received and confirmed")


def settle_history(client_id: str) -> None:
    """Historical cases closed weeks ago had their letters and reports dealt with at the time: mark the drafts sent
    (signed by the senior at closure), the blocked SAPS complaints withdrawn at closure, the clocks done."""
    from app.services import db
    senior = db.one("select m.user_id from memberships m where m.client_id = %s and m.role = 'senior_case_handler' and m.status = 'active' limit 1", (client_id,))["user_id"]
    rows = db.query("""select d.id, d.case_id, d.status, k.closed_at from documents d join cases k on k.id = d.case_id
                        where k.client_id = %s and k.details->'source'->>'backfill' = 'true' and d.status in ('draft', 'in_review', 'approved', 'blocked')""", (client_id,))
    for r in rows:
        if r["status"] == "blocked":
            db.execute("update documents set status = 'rejected', updated_at = %s where id = %s", (r["closed_at"], r["id"]))
            db.execute("insert into document_events (document_id, case_id, client_id, action, by_user, role, note) values (%s, %s, %s, 'rejected', %s, 'senior_case_handler', %s)",
                       (r["id"], r["case_id"], client_id, senior, "Withdrawn at closure: the customer chose not to lay a charge; evidence kept on file."))
        else:
            db.execute("update documents set status = 'sent', approved_by = %s, approved_at = %s, sent_at = %s, sent_via = 'historical record', updated_at = %s where id = %s",
                       (senior, r["closed_at"], r["closed_at"], r["closed_at"], r["id"]))
            for action in ("approved", "sent"):
                db.execute("insert into document_events (document_id, case_id, client_id, action, by_user, role, note) values (%s, %s, %s, %s, %s, 'senior_case_handler', %s)",
                           (r["id"], r["case_id"], client_id, action, senior, "Historical case: signed and sent at closure (imported record)."))
    n = db.execute("""update case_obligations o set status = 'done', updated_at = k.closed_at from cases k
                      where k.id = o.case_id and k.client_id = %s and k.details->'source'->>'backfill' = 'true' and o.status in ('open', 'verify')""", (client_id,))
    print(f"history settled: {len(rows)} documents, {n} obligations")


def reset() -> None:
    with psycopg2.connect(dsn(), sslmode="require") as conn, conn.cursor() as cur:
        cur.execute("select id, reference from cases where details->'source'->>'backfill' = 'true'")
        ids = [r[0] for r in cur.fetchall()]
        for table in ("counterparty_updates", "counterparty_requests", "document_events", "document_comments", "document_versions", "documents", "case_obligations",
                      "decisions", "demo_case_runs", "agent_runs", "case_parties", "intel_links_removed", "intel_events", "case_sources"):
            try:
                cur.execute("savepoint t")
                cur.execute(f"delete from {table} where case_id = any(%s::uuid[])", (ids,))
                cur.execute("release savepoint t")
            except psycopg2.Error:
                cur.execute("rollback to savepoint t")
        cur.execute("delete from demo_agent_runs where persona_id like 'ZA-BF-%%'")
        cur.execute("delete from cases where id = any(%s::uuid[])", (ids,))
        print(f"removed {cur.rowcount} back-fill cases and their rows")
        conn.commit()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--load", action="store_true")
    ap.add_argument("--reset", action="store_true")
    a = ap.parse_args()
    if a.reset:
        reset()
    elif a.load:
        load(write_all())
    else:
        write_all()
