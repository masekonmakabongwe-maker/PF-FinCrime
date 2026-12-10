"""Historical back-fill cases for the Intelligence layer (F4): fifteen closed cases per bank, built from REAL agent output.

    python scripts/load_backfill_region.py --plan    [--bank za|uk|in]   templates: which are ready, which cases each would load (no writes)
    python scripts/load_backfill_region.py --prepare [--bank ...]        create the template clone cases that still need a live run (stage 0, records only)
    python scripts/load_backfill_region.py --live    [--bank ...]        run the Purple Fabric agents on the prepared template clones, gate by gate, to closure
    python scripts/load_backfill_region.py --load    [--bank ...]        build the fifteen cases from the ready templates (safe to re-run)
    python scripts/load_backfill_region.py --remock  [--bank ...]        the persona cases' mock rows (demo_agent_runs) in the real agents' shape
    python scripts/load_backfill_region.py --reset   [--bank ...]        remove the bank's history cases (keeps a template clone that holds a live run; --hard removes it too)

Why real output: the hand-written mocks differ from what the Purple Fabric agents produce (other keys, other
shapes). History cases are opened and read like any other, so their agent findings must look exactly like a live
run's. A template is one case per archetype with a succeeded run of every live agent of stages 1..final:

  the bank's own persona case when the team has run it live (SA-001, IN-004, UK-005 as of 30 Nov 2026), otherwise
  a TEMPLATE CLONE: the first history case of that archetype (nn = 01 SIM swap, 07 malware, 10 phishing, 14 recognised),
  created by --prepare with its records only and run by --live on the real agents. The team's persona cases are
  never run or changed by this script.

The other history cases are clones of the template: its records, its agents' outputs and its gate decisions with
the identifiers, names, parties, amounts and dates swapped (class Cloner), so each has the internal consistency
of a real run. Layout per bank, as the South Africa back-fill had it:
  01-06 SIM-swap mule ring (shared mule account and device, a fake operator caller on four, a crypto wallet on three)
  07-09 fake-merchant ring (shared merchants and settlement accounts)   10-12 phishing crew (shared device and IP)
  13 bridge (the ring's account and device, a fake-merchant payment)    14 recognised subscription (genuine)   15 phishing, nothing shared

Everything is fictional and marked: cases.created_via = 'import', is_sample = true, details.source.backfill = true,
case_sources.persona_id = 'ZA-BF-nn' / 'UK-BF-nn' / 'IN-BF-nn'. Runs go to demo_case_runs (and demo_agent_runs for
mock mode); in live mode the API mirrors them into agent_runs at startup (pipeline.mirror_history_runs). A template
clone keeps its real agent_runs rows. Document Generator has no live agent, so history cases carry no documents.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import re
import sys
import tempfile
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))

import psycopg2.extras  # noqa: E402

import load_backfill as za  # noqa: E402  (the ZA names and references, so the ZA-BF cases keep their identity)
import load_personas as lp  # noqa: E402
from app.services import customer_messages as cm, db, inbox, intel, money_trail, obligations, stages, trace_shape  # noqa: E402

HISTORY_RUNS = "demo_case_runs"
BUNDLES = next((p / "reference" / "Mock Data" / "Mock-Data_15-Personas" / "mock-data" for p in HERE.parents if (p / "reference" / "Mock Data").exists()), lp.BUNDLES)
MOCK_DIR = lp.MOCK_DIR
ISO_RE = re.compile(r"\b(20\d\d-\d\d-\d\d)(T\d\d:\d\d(?::\d\d)?(?:\.\d+)?(?:[+-]\d\d:\d\d|Z)?)?\b")
TEXT_DATE_RE = re.compile(r"\b(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (20\d\d)\b")
STAGE_OF = {k: s["stage"] for s in stages.STAGES for k in s["agent_keys"]}
SCREEN_OF = {s["stage"]: s["screen_key"] for s in stages.STAGES}
ARCHETYPE = {"phishing": "Phishing", "malware": "Malware", "recognised": "Recognised", "simswap": "SIM swap"}
FINAL = {"phishing": 6, "malware": 6, "recognised": 1, "simswap": 6}
TEMPLATE_CLONE = {"simswap": 1, "malware": 7, "phishing": 10, "recognised": 14}
# n, archetype, cluster, parties kept from the template, amount scale, fake caller, crypto wallet, days after 6 Oct 2026
LAYOUT = [
    (1, "simswap", "A", {"account", "device"}, 0.70, True, True, 0), (2, "simswap", "A", {"account", "device"}, 1.10, True, True, 8),
    (3, "simswap", "A", {"account"}, 0.40, False, False, 16), (4, "simswap", "A", {"account", "device"}, 0.90, True, True, 26),
    (5, "simswap", "A", {"account", "device"}, 1.30, True, False, 31), (6, "simswap", "A", {"account", "device"}, 0.80, False, False, 34),
    (7, "malware", "B", {"merchant", "account"}, 0.90, False, False, 2), (8, "malware", "B", {"merchant", "account"}, 1.20, False, False, 11),
    (9, "malware", "B", {"merchant", "account"}, 0.60, False, False, 27),
    (10, "phishing", "C", {"device", "ip"}, 0.80, False, False, 5), (11, "phishing", "C", {"device", "ip"}, 1.10, False, False, 18),
    (12, "phishing", "C", {"device", "ip"}, 0.50, False, False, 29),
    (13, "simswap", "bridge", {"account", "device", "bridge"}, 0.60, True, False, 37),
    (14, "recognised", "none", set(), 1.00, False, False, 10), (15, "phishing", "none", set(), 0.70, False, False, 21),
]
BANKS = {
    "za": {
        "slug": "demo-za", "prefix": "ZA-BF", "ref": "CASE-PQR-", "currency": "ZAR", "round": 50,
        "templates": {"phishing": "SA-001", "malware": "SA-002", "recognised": "SA-003", "simswap": "SA-004"},
        "caller": za.CALLER, "wallet": za.WALLET, "phish_ip": za.IP_DBN, "ring_ip": za.IP_JHB,
        "merchants": ["MEGATECH DIRECT", "TECHSAVVY STORE", "HOMEWARE DIRECT", "QUICKSHOP ONLINE", "BOOKNOOK ZA", "GADGETWORLD SA", "STYLEHUB ZA", "PRIMEDEALS ONLINE",
                      "CAPE ELECTRONICS", "URBANWEAR SA", "SOUNDWAVE AUDIO", "KITCHENKING ZA", "FITGEAR ONLINE", "PIXELMART SA", "GARDENPRO DIRECT", "TOYTOWN ZA",
                      "BIGSCREEN SA", "PETCORNER ONLINE", "DECORLAND ZA", "SNEAKERBOX SA", "CAMPGEAR DIRECT", "BEAUTYBAR ZA", "OFFICEPRO SA", "WINEROUTE ONLINE"],
        "phish_device": za.DEVICE_C,
        "people": [(s["name"], s["age"], s["city"], s["prov"], s["job"]) for s in za.SPEC],
        "numbers": [int(s["ref"].split("-")[-1]) for s in za.SPEC],
    },
    "uk": {
        "slug": "demo-uk", "prefix": "UK-BF", "ref": "CASE-XYZ-", "currency": "GBP", "round": 10,
        "templates": {"phishing": "UK-001", "malware": "UK-002", "recognised": "UK-003", "simswap": "UK-004"},
        "caller": "+44 20 *** 4471", "wallet": ("CoinVault (CASP)", "CV-9X3K-GB"), "phish_ip": "81.97.214.36", "ring_ip": "86.12.140.77",
        "merchants": ["URBANKIT STORE", "BRIGHTWAVE AUDIO", "NOVA HOMEWARE", "PIXELDEPOT", "CITYTECH OUTLET", "HALLMARK GADGETS", "QUICKBUY UK", "FLEXIFIT ONLINE",
                      "THAMES ELECTRICAL", "NORTHGATE HOME", "SILVERLINE AUDIO", "GREENWAY GARDEN", "KIDSWORLD UK", "PEAK OUTDOOR", "METRO GADGETS", "CLOUDNINE DIGITAL",
                      "BRISTOL HOMEWARE", "PETPALS UK", "DECORHUB ONLINE", "KICKS DIRECT", "TRAILHEAD UK", "GLOWUP BEAUTY", "DESKWORKS UK", "VINEYARD ONLINE"],
        "phish_device": "FP-3A7D21",
        "people": [
            ("Oliver Bennett", 61, "Manchester", "Greater Manchester", "Retired engineer"), ("Priya Shah", 38, "Leicester", "Leicestershire", "Pharmacist"),
            ("George Hughes", 72, "Cardiff", "Wales", "Retired postman"), ("Amelia Clarke", 45, "Sheffield", "South Yorkshire", "Teacher"),
            ("Hassan Ali", 52, "Bradford", "West Yorkshire", "Taxi driver"), ("Margaret Lewis", 68, "Swansea", "Wales", "Retired nurse"),
            ("Chloe Evans", 29, "Nottingham", "Nottinghamshire", "Marketing assistant"), ("Daniel Okoye", 41, "London", "Greater London", "IT consultant"),
            ("Fiona MacLeod", 36, "Glasgow", "Scotland", "Accountant"), ("Ryan Cooper", 24, "Liverpool", "Merseyside", "Student"),
            ("Sophie Turner", 33, "Brighton", "East Sussex", "Graphic designer"), ("Kwame Mensah", 47, "Croydon", "Greater London", "Bus driver"),
            ("Ian Robertson", 55, "Edinburgh", "Scotland", "Surveyor"), ("Emily Watson", 39, "Bath", "Somerset", "Physiotherapist"),
            ("Arthur Price", 74, "Norwich", "Norfolk", "Retired librarian")],
        "numbers": [70117, 70233, 70341, 70488, 70502, 70519, 70126, 70274, 70455, 70148, 70302, 70463, 70531, 70191, 70377],
    },
    "in": {
        "slug": "demo-in", "prefix": "IN-BF", "ref": "CASE-ABC-", "currency": "INR", "round": 50,
        "templates": {"phishing": "IN-001", "malware": "IN-002", "recognised": "IN-003", "simswap": "IN-004"},
        "caller": "+91 80 *** 5521", "wallet": ("BitNest (VDA)", "BN-4R8T-IN"), "phish_ip": "103.21.58.140", "ring_ip": "49.36.112.9",
        "merchants": ["TRENDCART ONLINE", "GADGETBAZAAR", "STYLEHUB INDIA", "MEGAMART DIGITAL", "QUICKKART", "DESIGNDEPOT", "ZIPMART ONLINE", "PRIMEBUY INDIA",
                      "SAREEHOUSE ONLINE", "ELECTROHUB INDIA", "HOMENEST DIGITAL", "SPORTSZONE INDIA", "BOOKWALA", "KITCHENMART INDIA", "TOYCART ONLINE", "GLOWBEAUTY DIGITAL",
                      "BIGSCREEN INDIA", "PETCORNER INDIA", "DECORLAND ONLINE", "SNEAKERBOX INDIA", "CAMPGEAR INDIA", "OFFICEPRO DIGITAL", "SPICEROUTE ONLINE", "GIFTKART"],
        "phish_device": "FP-8E2C55",
        "people": [
            ("Suresh Iyer", 63, "Chennai", "Tamil Nadu", "Retired bank clerk"), ("Meena Kulkarni", 58, "Nashik", "Maharashtra", "School principal"),
            ("Ramesh Yadav", 49, "Lucknow", "Uttar Pradesh", "Shop owner"), ("Anil Deshmukh", 66, "Nagpur", "Maharashtra", "Retired engineer"),
            ("Kavita Reddy", 44, "Hyderabad", "Telangana", "Doctor"), ("Harish Nair", 70, "Kochi", "Kerala", "Retired professor"),
            ("Neha Gupta", 31, "Jaipur", "Rajasthan", "Software tester"), ("Farhan Qureshi", 37, "Bhopal", "Madhya Pradesh", "Sales executive"),
            ("Pooja Singh", 28, "Patna", "Bihar", "Nurse"), ("Aditya Rao", 23, "Bengaluru", "Karnataka", "Student"),
            ("Divya Menon", 35, "Thiruvananthapuram", "Kerala", "Architect"), ("Manoj Tiwari", 46, "Kanpur", "Uttar Pradesh", "Accountant"),
            ("Sanjay Joshi", 52, "Ahmedabad", "Gujarat", "Chartered accountant"), ("Lakshmi Pillai", 41, "Coimbatore", "Tamil Nadu", "Bank officer"),
            ("Gopal Krishnan", 75, "Mysuru", "Karnataka", "Retired librarian")],
        "numbers": [60117, 60233, 60341, 60488, 60502, 60519, 60126, 60274, 60455, 60148, 60302, 60463, 60531, 60191, 60377],
    },
}


def _h(*parts) -> str:
    return hashlib.sha1("|".join(map(str, parts)).encode()).hexdigest()


def persona_bundle(pid: str) -> dict:
    return json.loads((BUNDLES / f"{pid}.json").read_text(encoding="utf-8"))


# ----------------------------------------------------------------------------- what a bundle holds
def bundle_parties(b: dict, extra: dict | None = None) -> dict[str, list[str]]:
    """The party values of a bundle (and its supplementary logs) by kind, as the Intelligence extraction would find them."""
    accounts, devices, ips = [], [], []
    for p in b.get("non_card_payments") or []:
        if isinstance(p, dict) and p.get("beneficiary_account_ref"):
            accounts.append(p["beneficiary_account_ref"])
    for leg in b.get("counterparty_chain") or []:
        for k in ("account_ref", "settlement_account_ref"):
            if isinstance(leg, dict) and leg.get(k):
                accounts.append(leg[k])
    rows = []
    pe = b.get("profile_events")
    if isinstance(pe, dict):
        rows += [e for e in pe.get("events", []) if isinstance(e, dict)]
    for src in (b, extra or {}):
        for t in ("device_ip_log", "sca_log"):
            v = src.get(t)
            rows += [e for e in (v if isinstance(v, list) else (v or {}).get("events") or (v or {}).get("rows") or []) if isinstance(e, dict)]
    for a in b.get("card_authorisations") or []:
        if isinstance(a, dict):
            rows.append({"device_id": a.get("device"), "device_trust": a.get("device_trust", "unknown"), "ip_address": a.get("ip_address")})
    for e in rows:
        if intel._unknown(e.get("device_trust")):
            if e.get("device_id"):
                devices.append(e["device_id"])
            if e.get("ip_address"):
                ips.append(e["ip_address"])
    merchants = [a["merchant"] for a in b.get("card_authorisations") or [] if isinstance(a, dict) and a.get("merchant")]
    uniq = lambda xs: list(dict.fromkeys(x for x in xs if x and intel.norm(x) not in intel.EXCLUDED_DEVICES))  # noqa: E731
    return {"account": uniq(accounts), "device": uniq(devices), "ip": uniq(ips), "merchant": uniq(merchants)}


# ----------------------------------------------------------------------------- cloning
class Cloner:
    """Swap one bundle's identifiers, parties, amounts and dates for a history case's, deep in any JSON value."""

    def __init__(self, spec: dict, tb: dict, bank: dict):
        self.spec = spec
        c, cust, acct, note = tb["cases"], tb["customers"], tb["accounts_cards"], tb["contact_notes"]
        self.num = spec["ref"].split("-")[-1]
        tnum = c["case_id"].split("-")[-1]
        first, *rest = cust["name"].split()
        surname = rest[-1] if rest else first
        nfirst, *nrest = spec["name"].split()
        nsurname = nrest[-1] if nrest else nfirst
        initials = "".join(w[0] for w in cust["name"].split()[:2]).upper()
        ninitials = "".join(w[0] for w in spec["name"].split()[:2]).upper()
        card4, mob4 = str(acct.get("card_last4") or ""), str(cust.get("registered_mobile") or "")[-4:]
        nmob4 = spec["last4"] if card4 == mob4 else str(int(spec["last4"][::-1]) % 10000).zfill(4)
        self.day_delta = (date.fromisoformat(spec["date"]) - date.fromisoformat(note["start"][:10])).days
        subs: list[tuple[str, str]] = [(c["case_id"], spec["ref"])] + list(spec["party_subs"]) + [
            (f"{first[0]} {surname.upper()}", f"{nfirst[0]} {nsurname.upper()}"),
            (f"{first[0]}{surname}".lower(), f"{nfirst[0]}{nsurname}".lower()),          # hop ids such as H-CP-2-rpatelsavings
            (cust["name"], spec["name"]), (surname.upper(), nsurname.upper()), (surname, nsurname), (first, nfirst),
            (f"DEV-{initials}-", f"DEV-{ninitials}-"), (f"WEB-{initials}-", f"WEB-{ninitials}-"), (f"-{initials}-", f"-{ninitials}-"),
            (cust["city"], spec["city"]), (cust["province_or_state"], spec["prov"]), (cust["occupation"], spec["job"]),
            (str(note.get("agent_badge") or ""), str(7000 + spec["n"] * 13)),
            (tnum, self.num),
        ]
        subs += [(card4, spec["last4"]), (mob4, nmob4)] if card4 != mob4 else [(card4, spec["last4"])]
        self.subs = [(o, n) for o, n in subs if o and o != n]
        self.indian = bank["currency"] == "INR"
        t_amounts = [float(i["amount"]) for i in c["reported_items"]]
        rnd = bank["round"]
        n_amounts = ([float(a) for a in spec["amounts"]] if spec.get("amounts")
                     else [float(max(rnd, round(a * spec["scale"] / rnd) * rnd)) if a >= rnd * 2 else a for a in t_amounts])
        assert len(n_amounts) == len(t_amounts), f"{spec['pid']}: {len(n_amounts)} amounts for {len(t_amounts)} reported items"
        self.amounts: dict[float, float] = {}
        for mask in range(1, 1 << len(t_amounts)):
            told = sum(a for k, a in enumerate(t_amounts) if mask >> k & 1)
            tnew = sum(a for k, a in enumerate(n_amounts) if mask >> k & 1)
            self.amounts.setdefault(round(told, 2), round(tnew, 2))
        for leg in tb.get("counterparty_chain") or []:
            rec = float(leg.get("amount_received") or 0) if isinstance(leg, dict) else 0
            if rec in self.amounts and self.amounts[rec] != rec:
                ratio = self.amounts[rec] / rec
                for v in [leg.get("amount_still_held")] + [o.get("amount") for o in leg.get("onward_transfers", []) or [] if isinstance(o, dict)]:
                    if v and float(v) not in self.amounts:
                        self.amounts[float(v)] = float(round(float(v) * ratio))
        self.amount_strings = sorted(((self._fmt(o), self._fmt(n)) for o, n in self.amounts.items() if o != n), key=lambda x: -len(x[0][0]))

    def _fmt(self, v: float) -> tuple[str, ...]:
        i = int(v)
        whole = v == i
        out = [f"{i:,}.00", f"{i:,}", f"{i}.00", str(i)] if whole else [f"{v:,.2f}", f"{v:.2f}"]
        if self.indian and whole:                                # 1,43,750 as well as 143,750
            s = str(i)
            head, tail = (s[:-3], s[-3:]) if len(s) > 3 else ("", s)
            groups = []
            while len(head) > 2:
                groups.insert(0, head[-2:])
                head = head[:-2]
            ind = ",".join(([head] if head else []) + groups + [tail])
            out = [f"{ind}.00", ind] + out
        return tuple(dict.fromkeys(out))

    def _shift_text_date(self, m: re.Match) -> str:
        d = datetime.strptime(f"{m.group(1)} {m.group(2)} {m.group(3)}", "%d %b %Y") + timedelta(days=self.day_delta)
        return f"{d.day} {d.strftime('%b')} {d.year}"

    def text(self, s: str) -> str:
        for o, n in self.subs:
            s = s.replace(o, n)
        for olds, news in self.amount_strings:
            for o, n in zip(olds, news):
                s = re.sub(r"(?<![\d,.])" + re.escape(o) + r"(?!\d|,\d|\.\d)", n, s)
        if self.day_delta:
            s = ISO_RE.sub(lambda m: (datetime.fromisoformat(m.group(1)) + timedelta(days=self.day_delta)).strftime("%Y-%m-%d") + (m.group(2) or ""), s)
            s = TEXT_DATE_RE.sub(self._shift_text_date, s)
        return s

    def walk(self, v, key: str | None = None):
        if isinstance(v, dict):
            return {(self.text(k) if isinstance(k, str) else k): self.walk(x, k) for k, x in v.items()}
        if isinstance(v, list):
            return [self.walk(x, key) for x in v]
        if isinstance(v, bool) or v is None:
            return v
        if isinstance(v, (int, float)):
            if key == "age":
                return self.spec["age"]
            f = round(float(v), 2)
            return type(v)(self.amounts[f]) if f in self.amounts and self.amounts[f] != f else v
        if isinstance(v, str):
            if key == "date_of_birth":
                return self.spec.get("dob") or f"{2026 - self.spec['age']}-{(self.spec['n'] % 12) + 1:02d}-{(self.spec['n'] * 3) % 28 + 1:02d}"
            return self.text(v)
        return v


def make_specs(bank_key: str, source_parties: dict[str, dict[str, list[str]]], only: set[int] | None = None) -> list[dict]:
    """One spec per history case: who, which reference, which parties are swapped (against the source bundle's parties)."""
    bank = BANKS[bank_key]
    out = []
    next_merchant = 0                                             # swapped merchants are handed out in order, so no two cases share one by accident
    for (n, kind, cluster, keep, scale, caller, wallet, day), (name, age, city, prov, job), num in zip(LAYOUT, bank["people"], bank["numbers"]):
        tp = source_parties[kind]
        subs: list[tuple[str, str]] = []
        uniq = lambda what, i=0: _h(bank_key, n, what, i)  # noqa: E731
        for i, a in enumerate(tp["account"]):
            if "account" not in keep:
                subs.append((a, f"CPB-{'CDEFGH'[(n + i) % 6]}-****{int(uniq('acct', i)[:6], 16) % 9000 + 1000}"))
        for i, d in enumerate(tp["device"]):
            generic = d.upper().startswith(("WEB-UNKNOWN", "UNKNOWN", "DEV-UNKNOWN"))     # the bundles' placeholder names appear in every archetype
            if generic and cluster == "C":
                subs.append((d, bank["phish_device"]))             # the crew's one browser fingerprint
            elif generic or "device" not in keep:
                subs.append((d, f"DEV-UNK-{uniq('dev', i)[:4].upper()}"))
        for i, ip in enumerate(tp["ip"]):
            if "ip" not in keep:
                h = uniq("ip", i)
                subs.append((ip, f"{int(h[:2], 16) % 120 + 80}.{int(h[2:4], 16)}.{int(h[4:6], 16)}.{int(h[6:8], 16) % 250 + 2}"))
        for i, m in enumerate(tp["merchant"]):
            if "bridge" in keep and i == 0 and source_parties["malware"]["merchant"]:
                subs.append((m, source_parties["malware"]["merchant"][0]))
            elif "merchant" not in keep:
                subs.append((m, bank["merchants"][next_merchant % len(bank["merchants"])]))
                next_merchant += 1
        if only is not None and n not in only:
            continue
        merchant_subs = [(o, nw) for o, nw in subs if o in tp["merchant"]]
        subs += [(o.replace(" ", "*"), nw.replace(" ", "*")) for o, nw in merchant_subs]           # descriptor MERCHANT*NAME
        subs += [(o.lower().replace(" ", ""), nw.lower().replace(" ", "")) for o, nw in merchant_subs]  # hop ids H-CP-1-merchantname
        out.append({"n": n, "pid": f"{bank['prefix']}-{n:02d}", "ref": f"{bank['ref']}{num}", "kind": kind, "tpl": bank["templates"][kind], "cluster": cluster,
                    "name": name, "age": age, "city": city, "prov": prov, "job": job, "last4": f"{int(_h(bank_key, n, 'card')[:6], 16) % 9000 + 1000}",
                    "date": (date(2026, 10, 6) + timedelta(days=day)).isoformat(), "scale": scale, "caller": bank["caller"] if caller else None,
                    "wallet": wallet, "party_subs": subs})
    return out


def clone_bundle(spec: dict, bank: dict, tb: dict, extra: dict | None) -> tuple[dict, dict | None]:
    """The history case's records: the source bundle (and its supplementary logs, ZA) with everything swapped."""
    cl = Cloner(spec, tb, bank)
    b = cl.walk(copy.deepcopy(tb))
    b["_meta"].update({"persona_id": spec["pid"], "persona_name": spec["name"], "archetype": ARCHETYPE[spec["kind"]], "template": spec["tpl"], "backfill": True,
                       "cluster": spec["cluster"], "note": "Historical back-fill case for the Intelligence layer, cloned from a real agent run with identifiers, amounts, dates and parties swapped. Fictional."})
    note = b["contact_notes"]
    note["reported_contact_numbers"] = [spec["caller"]] if spec["caller"] else []
    if spec["caller"] and note.get("running_note"):
        note["running_note"].append({"time": note["running_note"][-1]["time"], "text": f"Customer recalls a call from {spec['caller']} claiming to be the mobile network shortly before the phone lost signal."})
    if spec["wallet"]:
        for leg in b.get("counterparty_chain") or []:
            if isinstance(leg, dict) and leg.get("account_ref") and (b.get("non_card_payments") or []):
                ts = b["non_card_payments"][0].get("timestamp") or ""
                leg["onward_transfers"] = [{"to": bank["wallet"][0], "wallet_ref": bank["wallet"][1], "amount": leg.get("amount_received"),
                                            "status": "Moved out before the bank was notified; destination crypto provider identified", "at": ts[:11] + "11:40:00" + ts[19:]}]
                leg["amount_still_held"] = 0
                break
    # the parties Intelligence links on, planted on the disputed card payments: the crew's fingerprint and IP (C),
    # the ring's IP (A and the bridge; the ring's device comes with the records), a one-off pair for the noise case
    h = _h(bank["prefix"], spec["n"], "xip")
    own_ip = f"{int(h[:2], 16) % 120 + 80}.{int(h[2:4], 16)}.{int(h[4:6], 16)}.{int(h[6:8], 16) % 250 + 2}"
    plant = {"C": {"device": bank["phish_device"], "ip_address": bank["phish_ip"]}, "A": {"ip_address": bank["ring_ip"]}, "bridge": {"ip_address": bank["ring_ip"]},
             "none": {"device": f"DEV-UNK-{h[8:12].upper()}", "ip_address": own_ip} if spec["kind"] != "recognised" else {}}.get(spec["cluster"], {})
    for a in b.get("card_authorisations") or []:
        if isinstance(a, dict) and plant:
            a.update(plant)
            if "device" in plant:
                a["device_trust"] = "unknown"
    ex = None
    if extra:
        ex = cl.walk(copy.deepcopy(extra))
        ex["_meta"] = {**ex.get("_meta", {}), "persona_id": spec["pid"], "cloned_from": spec["tpl"]}
        ip = bank["ring_ip"] if spec["cluster"] in ("A", "bridge") else bank["phish_ip"] if spec["cluster"] == "C" else None
        for r in ex.get("device_ip_log", []) or []:
            if isinstance(r, dict) and intel._unknown(r.get("device_trust")) and r.get("ip_address"):
                h = _h(bank["prefix"], spec["n"], "xip")
                r["ip_address"] = ip or f"{int(h[:2], 16) % 120 + 80}.{int(h[2:4], 16)}.{int(h[4:6], 16)}.{int(h[6:8], 16) % 250 + 2}"
    return b, ex


# ----------------------------------------------------------------------------- templates
def case_by_persona(pid: str, history: bool) -> dict | None:
    return db.one("""select id, client_id, reference, region_code, country_code, currency, channel, status, stage, stage_status from cases
                      where details->'source'->>'personaId' = %s and (coalesce(created_via, '') = 'import') = %s limit 1""", (pid, history))


def real_runs(case_id, final: int) -> tuple[list[dict], list[str]]:
    """The latest REAL succeeded run per live agent of stages 1..final (the agent's own stored row first, then ours). Returns (runs, missing)."""
    wanted = [k for s in stages.STAGES if s["stage"] <= final for k in s["agent_keys"] if k != "document-generator"]
    runs, missing = [], []
    for k in wanted:
        # real = written by a live run: the agent's own stored row (model null) or our call row (model purple-fabric);
        # never a mock row ('mock ...' models, is_fallback) and never the mirror of the history tables
        r = db.one("""select agent_key, output, output_text, citations, model, extract(epoch from (ended_at - started_at)) as secs from agent_runs
                       where case_id = %s and agent_key = %s and status = 'succeeded' and output is not null
                         and coalesce(is_fallback, false) = false and (model is null or model = 'purple-fabric')
                       order by (coalesce(model, '') = 'purple-fabric'), started_at desc limit 1""", (case_id, k))
        if not r:
            # a history row cloned from a real run is real-shaped too: every live output carries bankName, no hand-written mock does
            r = db.one(f"""select agent_key, output, output_text, citations, model, extract(epoch from (ended_at - started_at)) as secs from {HISTORY_RUNS}
                            where case_id = %s and agent_key = %s and status = 'succeeded' and output is not null and output ? 'bankName'
                            order by started_at desc limit 1""", (case_id, k))
        if not r:
            missing.append(k)
            continue
        runs.append({"stage": STAGE_OF[k], "screen_key": SCREEN_OF[STAGE_OF[k]], "agent_key": k, "attempt": 1, "status": "succeeded", "output": r["output"],
                     "output_text": r["output_text"], "citations": r["citations"] or [], "model": r["model"], "seconds": int(min(max(float(r["secs"] or 4), 3), 15))})
    return runs, missing


def real_decisions(case_id, runs: list[dict], final: int, currency: str) -> list[dict]:
    """The case's own gate decisions where it has them; an approval with a plain reason for the others."""
    have = {}
    for d in db.query("select screen_key, decided, rationale, decided_role from decisions where case_id = %s order by decided_at", (case_id,)):
        st = next((s for s, k in SCREEN_OF.items() if k == d["screen_key"]), None)
        dec = d["decided"] if isinstance(d["decided"], dict) else {}
        if st and dec.get("action", "approve") in ("approve", "override"):
            have[st] = {"stage": st, "action": dec.get("action", "approve"), "rationale": d["rationale"] or "Confirmed.", "decided_role": d["decided_role"] or "case_handler",
                        **({"decided_refund": dec["decided_refund"]} if dec.get("decided_refund") is not None else {})}
    out_of = {r["agent_key"]: r["output"] for r in runs}
    refund = ((out_of.get("shadow-credit") or {}).get("recommendation") or {}).get("refundAmount")
    plain = {1: "Scope confirmed from the call note and the payment records.", 2: "Fraud assessment confirmed; containment actioned.",
             3: "Recovery routes confirmed.", 4: f"Provisional refund of {currency} {refund:,.2f} approved." if isinstance(refund, (int, float)) else "Customer position confirmed.",
             5: "Recovery actions sent.", 6: "Obligations and documents confirmed; case closed."}
    role = {4: "senior_case_handler", 6: "senior_case_handler"}
    decs = []
    for st in range(1, final + 1):
        d = have.get(st) or {"stage": st, "action": "approve", "rationale": plain[st], "decided_role": role.get(st, "case_handler")}
        if st == 4 and "decided_refund" not in d and isinstance(refund, (int, float)):
            d["decided_refund"] = refund
        decs.append(d)
    return decs


def resolve_templates(bank_key: str) -> dict[str, dict]:
    """kind -> {source: persona|clone|none, pid, case, bundle, extra, runs, decisions, missing}."""
    bank = BANKS[bank_key]
    out = {}
    pb = {kind: persona_bundle(pid) for kind, pid in bank["templates"].items()}
    extras = {kind: json.loads((MOCK_DIR / f"{pid}_extra_logs.json").read_text(encoding="utf-8")) if (MOCK_DIR / f"{pid}_extra_logs.json").exists() else None
              for kind, pid in bank["templates"].items()}
    clone_specs = {s["kind"]: s for s in make_specs(bank_key, {k: bundle_parties(b, extras[k]) for k, b in pb.items()}, only=set(TEMPLATE_CLONE.values()))}
    for kind, pid in bank["templates"].items():
        final = FINAL[kind]
        t = {"kind": kind, "final": final, "persona": pid, "clone_spec": clone_specs[kind], "source": "none", "missing": [], "runs": [], "decisions": []}
        k = case_by_persona(pid, history=False)
        if k:
            runs, missing = real_runs(k["id"], final)
            if not missing:
                t.update(source="persona", pid=pid, case=k, bundle=pb[kind], extra=extras[kind], runs=runs, decisions=real_decisions(k["id"], runs, final, bank["currency"]))
                out[kind] = t
                continue
        sp = clone_specs[kind]
        cb, cx = clone_bundle(sp, bank, pb[kind], extras[kind])
        t.update(pid=sp["pid"], bundle=cb, extra=cx, source="clone")
        ck = case_by_persona(sp["pid"], history=True)
        t["case"] = ck
        if ck:
            runs, missing = real_runs(ck["id"], final)
            t["missing"] = missing
            if not missing:
                t.update(runs=runs, decisions=real_decisions(ck["id"], runs, final, bank["currency"]))
        else:
            t["missing"] = ["not prepared"]
        out[kind] = t
    return out


def ready(t: dict) -> bool:
    return t["source"] == "persona" or (t["source"] == "clone" and not t["missing"])


# ----------------------------------------------------------------------------- writing cases
def upsert_case(cur, bank: dict, client_id, bank_name: str, spec: dict, b: dict, tk: dict, senior, handler, i: int):
    c = b["cases"]
    total = sum(float(it["amount"]) for it in c["reported_items"] if it.get("disputed", True))
    genuine = FINAL[spec["kind"]] == 1
    # the live agents read the bank records from cases.details (card_authorisations, accounts_cards, visa_fraud_reports, ...),
    # exactly as the persona cases carry them: the whole bundle goes in, with our markers beside it
    details = {**{k: v for k, v in b.items() if k != "_meta"},
               "_meta": {"archetype": ARCHETYPE[spec["kind"]], "backfill": True, "cluster": spec["cluster"], "template": spec["tpl"]},
               "source": {"bank": bank_name, "file": f"backfill/{spec['pid']}.json", "currency": bank["currency"], "personaId": spec["pid"], "regionCode": tk["region_code"], "backfill": True}}
    summary = (f"{ARCHETYPE[spec['kind']]}: {len(c['reported_items'])} reported payment(s), {bank['currency']} {total:,.2f}. "
               + ("Recognised by the customer on the call; deflected, no refund." if genuine else "Confirmed fraud; refunded and recovery actions sent. Historical case."))
    cur.execute("""
        insert into cases (client_id, reference, suite, status, classification, disputed_total, currency, country_code, assigned_to, created_via, is_sample,
                           details, summary, opened_at, created_by, stage, stage_status, region_code, channel, reported_at, urgency, vulnerability_flag)
        values (%s, %s, 'fraud', 'open', null, %s, %s, %s, %s, 'import', true, %s, %s, %s, %s, 0, 'idle', %s, %s, %s, %s, %s)
        on conflict (client_id, reference) do update set details = excluded.details, summary = excluded.summary, disputed_total = excluded.disputed_total,
            opened_at = excluded.opened_at, reported_at = excluded.reported_at, created_via = 'import', is_sample = true, urgency = excluded.urgency,
            status = 'open', classification = null, stage = 0, stage_status = 'idle', closed_at = null, decided_refund = null, recommended_refund = null
    """, (client_id, spec["ref"], total, bank["currency"], tk["country_code"], handler if i % 3 else senior, psycopg2.extras.Json(details), summary,
          c["created_at"], senior, tk["region_code"], c.get("channel") or tk["channel"], c["created_at"],
          "low" if genuine else "high" if spec["scale"] >= 1 else "medium", bool(b["contact_notes"].get("vulnerability_disclosed_on_contact"))))
    cur.execute("select id from cases where client_id = %s and reference = %s", (client_id, spec["ref"]))
    case_id = cur.fetchone()[0]
    cur.execute("delete from case_sources where case_id = %s", (case_id,))       # no stale records from an earlier build
    return case_id


def write_tmp(tmpdir: Path, pid: str, b: dict, extra: dict | None, runs: list[dict] | None, decisions: list[dict] | None) -> None:
    (tmpdir / "backfill" / f"{pid}.json").write_text(json.dumps(b, ensure_ascii=False), encoding="utf-8")
    if extra:
        (tmpdir / f"{pid}_extra_logs.json").write_text(json.dumps(extra, ensure_ascii=False), encoding="utf-8")
    if runs is not None:
        (tmpdir / f"{pid}_stages.json").write_text(json.dumps(runs, ensure_ascii=False, default=str), encoding="utf-8")
    if decisions is not None:
        (tmpdir / f"{pid}_decisions.json").write_text(json.dumps(decisions, ensure_ascii=False), encoding="utf-8")


def _bank_people(bank: dict):
    client = db.one("select id, name, country_code, settings->>'region_code' as region_code from clients where slug = %s", (bank["slug"],))
    if not client:
        raise SystemExit(f"no bank {bank['slug']}")
    return client


def prepare(bank_key: str) -> list[dict]:
    """Create (or recreate, records only) the template clone cases whose archetype has no real run yet. Returns their specs."""
    bank = BANKS[bank_key]
    client = _bank_people(bank)
    client_id, bank_name = client["id"], client["name"]
    t = resolve_templates(bank_key)
    todo = []
    for x in t.values():
        if x["source"] != "clone" or not x["missing"]:
            continue
        if x["case"] and db.one("""select 1 from agent_runs where case_id = %s and status = 'succeeded' and coalesce(is_fallback, false) = false
                                    and (model is null or model = 'purple-fabric') limit 1""", (x["case"]["id"],)):
            print(f"{x['pid']}: a live run is under way (missing {', '.join(x['missing'])}); left as it is, --live resumes it")
            continue                                            # never reset a clone that already holds real agent rows
        todo.append(x)
    if not todo:
        print(f"{bank_key.upper()}: nothing to prepare")
        return []
    from app.services import demo_reset
    lp.RUNS_TABLE = HISTORY_RUNS
    tk = {"region_code": client["region_code"], "country_code": client["country_code"], "channel": "inbound-telephone-24hr-fraud-line"}
    with tempfile.TemporaryDirectory() as tmp:
        tmpdir = Path(tmp)
        (tmpdir / "backfill").mkdir()
        lp.MOCK_DIR, lp.BUNDLES = tmpdir, tmpdir / "none"
        with psycopg2.connect(lp.dsn(), sslmode="require") as conn, conn.cursor() as cur:
            senior, _ = lp.user_with_role(cur, client_id, "senior_case_handler")
            handler, _ = lp.user_with_role(cur, client_id, "case_handler")
            for x in todo:
                sp = x["clone_spec"]
                old = case_by_persona(sp["pid"], history=True)
                if old:
                    print(f"{sp['pid']}: clearing the earlier build:", demo_reset.reset_cases([str(old["id"])]))
                    db.execute("delete from case_parties where case_id = %s", (old["id"],))
                case_id = upsert_case(cur, bank, client_id, bank_name, sp, x["bundle"], tk, senior, handler, 0)
                conn.commit()
                write_tmp(tmpdir, sp["pid"], x["bundle"], x["extra"], None, None)
                lp.load_one(cur, sp["pid"])                       # records; no mock files, so no mock runs
                conn.commit()
                print(f"prepared {sp['pid']} {sp['ref']} {sp['name']} ({ARCHETYPE[x['kind']]}) at stage 0 with its records: {case_id}")
    return [x["clone_spec"] for x in todo]


# ----------------------------------------------------------------------------- the live run on a template clone
def live(bank_key: str, budget_minutes: int = 45) -> None:
    """Run the Purple Fabric agents on the bank's prepared template clones, approving every gate, until each is closed."""
    from fastapi.testclient import TestClient
    from app.deps import auth
    from app.main import app
    from app.services import pipeline
    bank = BANKS[bank_key]
    if pipeline.mode() != "live":
        raise SystemExit("AGENT_MODE is not live")
    # this process shares the Supabase session pooler with the Purple Fabric agents' own database tool; the app's pool keeps
    # every connection it opens (minconn 20), which starves Funds Trace. Here three are plenty, and idle ones are given back.
    client_id = _bank_people(bank)["id"]
    admin = db.one("select m.user_id from memberships m where m.client_id = %s and m.role = 'client_admin' and m.status = 'active' limit 1", (client_id,))
    user = auth.load_user(user_id=admin["user_id"])
    app.dependency_overrides[auth.current_user] = lambda: user
    c = TestClient(app)
    hdr = {"X-Client-Id": str(client_id)}
    t = resolve_templates(bank_key)
    todo = [x for x in t.values() if x["source"] == "clone" and x["missing"] and x["case"]]
    if not todo:
        print(f"{bank_key.upper()}: nothing prepared that still needs a live run")
        return
    for x in todo:
        ref, final = x["case"]["reference"], x["final"]
        print(f"\n=== {bank_key.upper()} {x['pid']} {ref} ({ARCHETYPE[x['kind']]}, to stage {final}) ===", flush=True)
        t0 = time.monotonic()
        tries: dict[str, int] = {}

        def case():
            return db.one("select id, stage, stage_status, status, classification from cases where reference = %s", (ref,))

        def runs_of(stage):
            return db.query("""select distinct on (agent_key) agent_key, status, error from agent_runs where case_id = %s and stage = %s
                               order by agent_key, started_at desc nulls last, id desc""", (case()["id"], stage))

        k = case()
        if int(k["stage"] or 0) == 0:
            r = c.post(f"/api/cases/{ref}/start", headers=hdr)
            print(f"  start -> {r.status_code} {r.text[:200]}", flush=True)
            if r.status_code != 200:
                continue
        while time.monotonic() - t0 < budget_minutes * 60:
            k = case()
            st, ss = int(k["stage"] or 0), k["stage_status"]
            if ss == "closed" or k["status"] in ("closed", "decided"):
                print(f"  closed as {k['classification']} at stage {st} after {int(time.monotonic() - t0)} s", flush=True)
                break
            if ss == "awaiting_gate":
                if st > final:
                    print(f"  past the final stage {final}; stopping", flush=True)
                    break
                r = c.post(f"/api/cases/{ref}/gate", headers=hdr, json={"action": "approve", "rationale": f"Historical case: gate {st} approved as recorded at the time."})
                print(f"  gate {st} approve -> {r.status_code} {r.text[:160]}", flush=True)
                if r.status_code != 200:
                    break
                if st == 1 and x["kind"] == "recognised" and case()["status"] not in ("closed", "decided"):
                    print("  the live Recognition Check did not close it as recognised; its stage-1 runs are still the template", flush=True)
                    break
                continue
            if ss == "stopped":
                failed = [r for r in runs_of(st) if r["status"] in ("failed", "cancelled")]
                order = stages.agent_keys(st)
                failed.sort(key=lambda r: order.index(r["agent_key"]) if r["agent_key"] in order else 99)
                if not failed:
                    print("  stopped with nothing failed; stopping", flush=True)
                    break
                key = failed[0]["agent_key"]
                tries[key] = tries.get(key, 0) + 1
                if tries[key] > 3:
                    print(f"  {key} failed {tries[key] - 1} times: {(failed[0]['error'] or '')[:200]}", flush=True)
                    break
                print(f"  {key} failed ({(failed[0]['error'] or '')[:120]}); rerun {tries[key]}", flush=True)
                r = c.post(f"/api/cases/{ref}/rerun/{key}", headers=hdr)
                print(f"  rerun -> {r.status_code} {r.text[:120]}", flush=True)
                if r.status_code != 200:
                    break
                continue
            pipeline.fail_stale_live()                            # rows left running by a killed process are failed once stale, then rerun
            time.sleep(10)                                        # running: the agents are at work in the background task
        else:
            print(f"  budget of {budget_minutes} min used up at stage {case()['stage']} {case()['stage_status']}", flush=True)
    app.dependency_overrides.clear()


# ----------------------------------------------------------------------------- the fifteen
def load(bank_key: str) -> None:
    bank = BANKS[bank_key]
    client = _bank_people(bank)
    client_id, bank_name = client["id"], client["name"]
    t = resolve_templates(bank_key)
    src_parties = {k: bundle_parties(x["bundle"], x.get("extra")) for k, x in t.items()}
    all_specs = make_specs(bank_key, src_parties)
    todo = [s for s in all_specs if ready(t[s["kind"]])]
    if not todo:
        print(f"{bank_key.upper()}: no template is ready (run --plan)")
        return
    lp.RUNS_TABLE = HISTORY_RUNS
    stages.runs_table = lambda: HISTORY_RUNS
    loaded = []
    with tempfile.TemporaryDirectory() as tmp:
        tmpdir = Path(tmp)
        (tmpdir / "backfill").mkdir()
        lp.MOCK_DIR, lp.BUNDLES = tmpdir, tmpdir / "none"
        with psycopg2.connect(lp.dsn(), sslmode="require") as conn, conn.cursor() as cur:
            senior, _ = lp.user_with_role(cur, client_id, "senior_case_handler")
            handler, _ = lp.user_with_role(cur, client_id, "case_handler")
            for i, spec in enumerate(todo):
                tt = t[spec["kind"]]
                final = FINAL[spec["kind"]]
                if tt["source"] == "clone" and tt["pid"] == spec["pid"]:
                    # the template clone itself: its real runs stay; the history tables get a copy for mock mode and the mirror
                    k = tt["case"]
                    runs = [{**r, "persona_id": spec["pid"], "case_reference": spec["ref"]} for r in tt["runs"]]
                    xp = MOCK_DIR / f"{spec['tpl']}_extra_logs.json"
                    tb2, tx2 = clone_bundle(spec, bank, persona_bundle(spec["tpl"]), json.loads(xp.read_text(encoding="utf-8")) if xp.exists() else None)
                    cur.execute("update cases set details = details || %s::jsonb where id = %s", (psycopg2.extras.Json({kk: vv for kk, vv in tb2.items() if kk != "_meta"}), k["id"]))
                    cur.execute("delete from case_sources where case_id = %s", (k["id"],))
                    write_tmp(tmpdir, spec["pid"], tb2, tx2, runs, tt["decisions"])
                    lp.load_one(cur, spec["pid"])
                    for r in runs:
                        cur.execute("""insert into demo_agent_runs (persona_id, case_reference, stage, screen_key, agent_key, attempt, status, output, output_text, citations, model, seconds)
                                       values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                                       on conflict (persona_id, agent_key, attempt) do update set output = excluded.output, output_text = excluded.output_text, citations = excluded.citations""",
                                    (spec["pid"], spec["ref"], r["stage"], r["screen_key"], r["agent_key"], 1, "succeeded", psycopg2.extras.Json(r["output"]), r["output_text"],
                                     psycopg2.extras.Json(r["citations"]), r["model"], r["seconds"]))
                    cur.execute(f"delete from {HISTORY_RUNS} where case_id = %s", (k["id"],))
                    cur.execute(f"""insert into {HISTORY_RUNS} (id, client_id, case_id, screen_key, agent_key, agent_version, triggered_by, status, started_at, ended_at, input, output, output_text, citations, error, model, tokens_in, tokens_out, stage, is_fallback, pf_trace_id)
                                    select id, client_id, case_id, screen_key, agent_key, agent_version, triggered_by, status, started_at, ended_at, input, output, output_text, citations, error, model, tokens_in, tokens_out, stage, is_fallback, pf_trace_id
                                      from agent_runs where case_id = %s and status = 'succeeded'""", (k["id"],))
                    conn.commit()
                    loaded.append({"case_id": str(k["id"]), "spec": spec, "stages": runs})
                    print(f"{spec['pid']} {spec['ref']} {spec['name']:<22} {ARCHETYPE[spec['kind']]:<10} cluster {spec['cluster']:<6} TEMPLATE (its own live run kept)")
                    continue
                b, ex = clone_bundle(spec, bank, tt["bundle"], tt["extra"])
                cl = Cloner(spec, tt["bundle"], bank)
                runs = [{**cl.walk(copy.deepcopy(r)), "persona_id": spec["pid"], "case_reference": spec["ref"]} for r in tt["runs"]]
                decisions = cl.walk(copy.deepcopy(tt["decisions"]))
                tk = {"region_code": tt["case"]["region_code"], "country_code": tt["case"]["country_code"], "channel": tt["case"]["channel"]}
                case_id = upsert_case(cur, bank, client_id, bank_name, spec, b, tk, senior, handler, i)
                conn.commit()
                write_tmp(tmpdir, spec["pid"], b, ex, runs, decisions)
                lp.load_one(cur, spec["pid"])
                conn.commit()
                lp.replay(cur, spec["pid"], final)
                c = b["cases"]
                closed_at = datetime.fromisoformat(c["created_at"]) + timedelta(days=6 + spec["n"] % 5, hours=4)
                for d in [d for d in decisions if d["stage"] == final]:
                    user, role = lp.user_with_role(cur, client_id, d["decided_role"])
                    cur.execute("""insert into decisions (client_id, case_id, screen_key, decision_type, recommended, decided, rationale, decided_by, decided_role, decided_at)
                                   values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                                (client_id, case_id, SCREEN_OF[final], lp.DECISION_TYPES[d["action"]], psycopg2.extras.Json([]), psycopg2.extras.Json({"action": d["action"], "stage": final}),
                                 d["rationale"], user, role, closed_at))
                genuine = final == 1
                refund = next((d.get("decided_refund") for d in decisions if d["stage"] == 4 and d.get("decided_refund") is not None), None)
                cur.execute("""update cases set status = %s, classification = %s, stage_status = 'closed', closed_at = %s, decided_refund = coalesce(%s, decided_refund),
                               recommended_refund = coalesce(recommended_refund, %s) where id = %s""",
                            ("closed" if genuine else "decided", "genuine" if genuine else "fraud", closed_at, refund, refund, case_id))
                conn.commit()
                total = sum(float(it["amount"]) for it in c["reported_items"] if it.get("disputed", True))
                loaded.append({"case_id": str(case_id), "spec": spec, "stages": runs})
                print(f"{spec['pid']} {spec['ref']} {spec['name']:<22} {ARCHETYPE[spec['kind']]:<10} cluster {spec['cluster']:<6} {bank['currency']} {total:>10,.0f}  closed at stage {final}")
    settle(client_id, bank_name, bank, loaded)
    waiting = [s["pid"] for s in all_specs if not ready(t[s["kind"]])]
    if waiting:
        print("waiting for a template:", ", ".join(waiting))


def settle(client_id, bank_name: str, bank: dict, loaded: list[dict]) -> None:
    """Parties, obligations, customer thread and money trail of the cases just loaded, as at the time."""
    senior = db.one("select m.user_id from memberships m where m.client_id = %s and m.role = 'senior_case_handler' and m.status = 'active' limit 1", (client_id,))["user_id"]
    n_parties = n_msgs = n_req = n_rep = 0
    for x in loaded:
        case = db.one("select * from cases where id = %s", (x["case_id"],))
        if not case.get("closed_at"):                              # a template clone whose last gate is still open: dated as of now
            case["closed_at"] = datetime.now(timezone.utc)
        n_parties += intel.extract_case(case)
        outs = {r["agent_key"]: r["output"] for r in x["stages"]}
        if case["classification"] == "fraud":
            try:
                obligations.sync_from_outputs(case, outputs={k: v for k, v in outs.items() if k in ("obligation-check", "document-generator")})
            except Exception as e:  # noqa: BLE001
                print(f"{case['reference']}: obligations sync failed: {e}")
        for d in db.query("select id, status from documents where case_id = %s and status in ('draft', 'in_review', 'approved', 'blocked')", (case["id"],)):
            db.execute("update documents set status = 'sent', approved_by = %s, approved_at = %s, sent_at = %s, sent_via = 'historical record', updated_at = %s where id = %s",
                       (senior, case["closed_at"], case["closed_at"], case["closed_at"], d["id"]))
        db.execute("update case_obligations set status = 'done', updated_at = %s where case_id = %s and status in ('open', 'verify')", (case["closed_at"], case["id"]))
        cm.ensure_drafts(case)
        offsets = {"acknowledgement": 0.05, "investigating": 0.5, "recognised": 0.5, "provisional-credit": 2}
        for m in db.query("select id, trigger from customer_messages where case_id = %s and direction = 'out' and status = 'draft'", (case["id"],)):
            at = case["opened_at"] + timedelta(days=offsets.get(m["trigger"], 1))
            n_msgs += db.execute("""update customer_messages set status = 'sent', sent_at = %s, sent_by = %s, delivery_mode = 'historical record',
                                    subject = %s || subject where id = %s""", (min(at, case["closed_at"] or at), senior, f"[Communication] {bank_name} · ", m["id"]))
        if case["classification"] != "fraud" or not outs.get("funds-trace") or db.one("select 1 from counterparty_requests where case_id = %s limit 1", (case["id"],)):
            continue
        hops = (trace_shape.normalise(outs["funds-trace"]) or {}).get("hops") or []
        dir_rows = money_trail.directory(client_id)
        sent_at = case["opened_at"] + timedelta(hours=2)
        cur_code = bank["currency"]
        for hop in hops:
            action = hop.get("recommendedAction")
            if action not in ("recall", "hold", "chargeback") or not hop.get("hopId"):
                continue
            cp = money_trail.match_counterparty(hop, dir_rows)
            draft = money_trail.draft_for(hop, case, bank_name, cp)
            req = db.one("""insert into counterparty_requests (client_id, case_id, hop_id, counterparty_id, counterparty_name, action, channel, subject, body, status, thread_key, sent_by, sent_at, to_address)
                            values (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'sent', %s, %s, %s, %s) returning id""",
                         (client_id, case["id"], hop["hopId"], (cp or {}).get("id"), (cp or {}).get("name") or hop.get("institution"), action, "portal" if action == "chargeback" else "email",
                          draft["subject"], draft["body"], f"{case['reference']}/{hop['hopId']}", senior, sent_at, (cp or {}).get("contact_email") or "sandbox@localhost"))
            n_req += 1
            amount = float(hop.get("amount") or 0)
            who = (cp or {}).get("name") or hop.get("institution") or "Counterparty"
            if action == "chargeback":
                r = {"hours": 120, "subject": f"Chargeback {case['reference']} · accepted",
                     "body": f"Dispute {case['reference']} ({', '.join(hop.get('authRefs') or [])}) has been accepted by the acquirer. {cur_code} {amount:,.2f} has been credited back to the issuer. No further action is required."}
            elif x["spec"]["wallet"] and hop.get("accountRef"):
                r = {"hours": 3, "subject": f"RE: Recall request {case['reference']} · {hop['hopId']} · funds no longer available",
                     "body": f"We refer to your recall request {case['reference']} for {cur_code} {amount:,.2f} received into account {hop.get('accountRef')}. The funds were transferred out to "
                             f"{bank['wallet'][0]} before your request reached us; the balance is nil. The account has been restricted and the holder referred to our financial crime unit. Regards, {who}."}
            else:
                r = {"hours": 4, "subject": f"RE: Recall request {case['reference']} · {hop['hopId']} · funds held and returned",
                     "body": f"We refer to your request {case['reference']} for {cur_code} {amount:,.2f} received into account {hop.get('accountRef') or ''}. The full amount was held on receipt of your request "
                             f"and has been returned to you today. Regards, {who}."}
            received = sent_at + timedelta(hours=r["hours"])
            row = inbox.ingest(case, hop["hopId"], source="email", sender=(cp or {}).get("contact_email"), sender_name=who, received_at=received,
                               subject=r["subject"], raw_text=r["body"], request_id=req["id"])
            final = "rejected" if row["status"] == "quarantined" else "confirmed"
            db.execute("update counterparty_updates set status = %s, confirmed_by = %s, confirmed_at = %s, note = %s where id = %s",
                       (final, senior, received + timedelta(hours=1), f"{final.capitalize()} at the time (historical record).", row["id"]))
            db.execute("update case_sources set record = record || %s where case_id = %s and source_table = 'counterparty_replies' and record_id = %s",
                       (db.jsonb({"status": final}), case["id"], str(row["id"])))
            n_rep += 1
    for k in db.query("select id, client_id, reference, currency from cases where client_id = %s and coalesce(created_via, '') <> 'import' and suite = 'fraud'", (client_id,)):
        intel.ensure_extracted(k)                                 # the persona cases share the ring's parties
    print(f"settled: {n_parties} party sightings, {n_msgs} customer messages, {n_req} recovery requests, {n_rep} replies")


# ----------------------------------------------------------------------------- the persona cases' mock rows
PERSONA_KIND = {"Phishing": "phishing", "Malware": "malware", "Deflection": "recognised", "SIM swap": "simswap", "First-party fraud": "firstparty"}


def persona_spec(pid: str, b: dict, tb: dict) -> dict:
    """A spec that turns the template's records into this persona's: its own name, reference, card, amounts, dates and parties."""
    c, cu, ac, n = b["cases"], b["customers"], b["accounts_cards"], b["contact_notes"]
    mine, theirs = bundle_parties(b), bundle_parties(tb)
    subs = []
    for kind in ("account", "device", "ip", "merchant"):
        for o, nw in zip(theirs[kind], mine[kind]):
            subs.append((o, nw))
    merchant_subs = [(o, nw) for o, nw in subs if o in theirs["merchant"]]
    subs += [(o.replace(" ", "*"), nw.replace(" ", "*")) for o, nw in merchant_subs]
    subs += [(o.lower().replace(" ", ""), nw.lower().replace(" ", "")) for o, nw in merchant_subs]
    return {"n": int(pid.split("-")[-1]), "pid": pid, "ref": c["case_id"], "name": cu["name"], "age": cu.get("age") or 40, "dob": cu.get("date_of_birth"),
            "city": cu.get("city") or "", "prov": cu.get("province_or_state") or "", "job": cu.get("occupation") or "", "last4": str(ac.get("card_last4") or "0000"),
            "date": n["start"][:10], "scale": 1.0, "amounts": [float(i["amount"]) for i in c["reported_items"]], "caller": None, "wallet": False, "party_subs": subs}


def remock(bank_key: str) -> None:
    """The bank's persona cases get mock rows (demo_agent_runs) in the real agents' shape: a persona the team ran live keeps its
    own real runs as its mock; the others take the template of their archetype with the persona's identifiers put back.
    Only demo_agent_runs is written (mock mode reads it). The persona cases, agent_runs and demo_case_runs are not touched."""
    bank = BANKS[bank_key]
    t = resolve_templates(bank_key)
    done, skipped = [], []
    prefix = bank["templates"]["phishing"].rsplit("-", 1)[0]
    for i in range(1, 6):
        pid = f"{prefix}-{i:03d}"
        if not (BUNDLES / f"{pid}.json").exists():
            continue
        b = persona_bundle(pid)
        kind = PERSONA_KIND.get(b["_meta"].get("archetype"), "phishing")
        k = case_by_persona(pid, history=False)
        if not k:
            skipped.append(f"{pid} (no case)")
            continue
        final = 1 if kind == "recognised" else 6
        own, missing = real_runs(k["id"], final)
        if not missing:
            runs = [{**r, "persona_id": pid, "case_reference": k["reference"]} for r in own]
            how = "its own live run"
        elif kind in t and ready(t[kind]):
            tt = t[kind]
            cl = Cloner(persona_spec(pid, b, tt["bundle"]), tt["bundle"], bank)
            runs = [{**cl.walk(copy.deepcopy(r)), "persona_id": pid, "case_reference": k["reference"]} for r in tt["runs"]]
            how = f"template {tt['pid']}"
        else:
            skipped.append(f"{pid} ({ARCHETYPE.get(kind, kind)}: no real-shaped template yet)")
            continue
        db.execute("delete from demo_agent_runs where persona_id = %s and agent_key <> 'document-generator'", (pid,))
        for r in runs:
            db.execute("""insert into demo_agent_runs (persona_id, case_reference, stage, screen_key, agent_key, attempt, status, output, output_text, citations, model, seconds)
                          values (%s, %s, %s, %s, %s, 1, 'succeeded', %s, %s, %s, %s, %s)
                          on conflict (persona_id, agent_key, attempt) do update set case_reference = excluded.case_reference, output = excluded.output,
                              output_text = excluded.output_text, citations = excluded.citations, model = excluded.model, seconds = excluded.seconds""",
                       (pid, k["reference"], r["stage"], r["screen_key"], r["agent_key"], db.jsonb(r["output"]), r["output_text"], db.jsonb(r["citations"]), r["model"], r["seconds"]))
        done.append(f"{pid} {k['reference']} <- {how} ({len(runs)} agents)")
    print(f"{bank_key.upper()} mock rows in the real shape:")
    for d in done:
        print("  ", d)
    if skipped:
        print("   skipped:", "; ".join(skipped))


def plan(bank_key: str) -> None:
    bank = BANKS[bank_key]
    t = resolve_templates(bank_key)
    print(f"\n{bank_key.upper()} ({bank['slug']})")
    for kind, x in t.items():
        where = f"persona {x['persona']} {x['case']['reference']}" if x["source"] == "persona" else f"clone {x['pid']} {(x['case'] or {}).get('reference', '(not created)')}"
        state = "READY (real run)" if ready(x) else ("needs --prepare" if x["missing"] == ["not prepared"] else "needs --live: missing " + ", ".join(x["missing"]))
        print(f"  {ARCHETYPE[kind]:<10} template = {where:<34} {state}")
    for s in make_specs(bank_key, {k: bundle_parties(x["bundle"], x.get("extra")) for k, x in t.items()}):
        print(f"   {'load' if ready(t[s['kind']]) else 'wait'} {s['pid']} {s['ref']} {s['name']:<22} {ARCHETYPE[s['kind']]:<10} cluster {s['cluster']}")


def reset(bank_key: str, hard: bool = False) -> None:
    bank = BANKS[bank_key]
    rows = db.query("""select id, reference, details->'source'->>'personaId' pid,
                              exists (select 1 from agent_runs a where a.case_id = k.id and coalesce(a.model, '') <> 'purple-fabric' and a.status = 'succeeded') as has_live
                         from cases k where details->'source'->>'backfill' = 'true' and details->'source'->>'personaId' like %s""", (bank["prefix"] + "-%",))
    keep = [r for r in rows if r["has_live"] and not hard]
    ids = [str(r["id"]) for r in rows if r not in keep]
    if keep:
        print(f"{bank_key.upper()}: keeping the template clones with a live run:", ", ".join(r["pid"] for r in keep), "(--hard removes them)")
    if not ids:
        print(f"{bank_key.upper()}: nothing to remove")
        return
    from app.services import demo_reset
    removed = demo_reset.reset_cases(ids)
    for table in ("case_parties", "intel_links_removed", "intel_events", "case_sources"):
        try:
            removed[table] = db.execute(f"delete from {table} where case_id = any(%s::uuid[])", (ids,))
        except Exception as e:  # noqa: BLE001
            print(f"skipped {table}: {str(e).splitlines()[0]}")
    pids = [r["pid"] for r in rows if str(r["id"]) in ids]
    removed["demo_agent_runs"] = db.execute("delete from demo_agent_runs where persona_id = any(%s)", (pids,))
    removed["cases"] = db.execute("delete from cases where id = any(%s::uuid[])", (ids,))
    print(f"{bank_key.upper()}: removed", {k: v for k, v in removed.items() if v})


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--bank", choices=list(BANKS), action="append")
    ap.add_argument("--hard", action="store_true")
    g = ap.add_mutually_exclusive_group(required=True)
    for flag in ("--plan", "--prepare", "--live", "--load", "--remock", "--reset"):
        g.add_argument(flag, action="store_true")
    a = ap.parse_args()
    # this process shares the Supabase session pooler (15 clients on the free plan) with the Purple Fabric agents' SQL tool;
    # the app's pool keeps every connection it opens, so cap it here, whatever the action
    _pool = db._get_pool()
    _pool.minconn, _pool.maxconn = 1, 3
    for bk in a.bank or list(BANKS):
        if a.plan:
            plan(bk)
        elif a.prepare:
            prepare(bk)
        elif a.live:
            live(bk)
        elif a.load:
            load(bk)
        elif a.remock:
            remock(bk)
        else:
            reset(bk, hard=a.hard)
