"""Load persona bundles into case_sources and mock outputs into demo_agent_runs.

    python scripts/load_personas.py SA-001                      one persona
    python scripts/load_personas.py --all                       every bundle that has a case in the database
    python scripts/load_personas.py --replay SA-002 --to-stage 4   fast-forward a case: succeeded agent_runs for
                                                                stages 1..4, decisions for gates 1..3, case at stage 4 awaiting_gate
    python scripts/load_personas.py --reset SA-002              delete the case's runs, decisions and counterparty rows; stage 0 idle open

The plain load also reads db/mock/<persona>_extra_logs.json (supplementary device, OTP, SCA and SMS
logs written by make_extra_logs.py) into case_sources with the same persona_id.

Needs DATABASE_URL in backend/.env (the same connection the API uses). Safe to re-run:
rows are upserted on (case_id, source_table, record_id) and (persona_id, agent_key, attempt).

The case is found by cases.details->'source'->>'personaId' (how the 15 cases were
seeded) or, failing that, by cases.reference = the bundle's case_id.
"""
from __future__ import annotations

import json
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

import psycopg2
import psycopg2.extras

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
ROOT = REPO.parent.parent
BUNDLES = ROOT / "reference" / "Mock Data" / "Mock-Data_15-Personas" / "mock-data"
MOCK_DIR = REPO / "db" / "mock"


def bundle_path(persona: str) -> Path:
    """Persona bundles in reference/Mock Data; the ZA back-fill bundles (ZA-BF-nn) in db/mock/backfill."""
    p = BUNDLES / f"{persona}.json"
    return p if p.exists() else MOCK_DIR / "backfill" / f"{persona}.json"
DECISION_TYPES = {"approve": "approve_screen", "override": "override_screen", "escalate": "escalate"}


def runs_table() -> str:
    """demo_case_runs while AGENT_MODE=mock (the mock runner's table), agent_runs in live mode."""
    mode = "mock"
    for line in (HERE.parent / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("AGENT_MODE="):
            mode = line.split("=", 1)[1].strip().lower() or "mock"
    return "demo_case_runs" if mode == "mock" else "agent_runs"


RUNS_TABLE = runs_table()


def dsn() -> str:
    for line in (HERE.parent / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("DATABASE_URL="):
            return line.split("=", 1)[1].strip()
    raise SystemExit("DATABASE_URL not in backend/.env")


def ts(v: str | None) -> datetime | None:
    if not v:
        return None
    try:
        return datetime.fromisoformat(v)
    except ValueError:
        return None


def records(b: dict) -> list[tuple[str, str, datetime | None, dict]]:
    """Flatten a bundle into (source_table, record_id, occurred_at, record)."""
    out: list[tuple[str, str, datetime | None, dict]] = []
    c = b["cases"]
    out.append(("cases", c["case_id"], ts(c["created_at"]), c))
    out.append(("customers", b["customers"]["customer_id"], None, b["customers"]))
    out.append(("accounts_cards", b["accounts_cards"]["account_ref"], None, b["accounts_cards"]))
    n = b.get("contact_notes")
    if n:
        out.append(("contact_notes", n["contact_id"], ts(n["start"]), n))
        day = n["start"][:10]
        tz = n["start"][19:] if len(n["start"]) > 19 else ""
        for i, item in enumerate(n.get("running_note", []), 1):      # each note line is its own event
            out.append(("contact_notes.running_note", f"{n['contact_id']}#{i}", ts(f"{day}T{item['time']}:00{tz}"), {"contact_id": n["contact_id"], **item}))
    for a in b.get("card_authorisations", []):
        out.append(("card_authorisations", a["auth_ref"], ts(a["timestamp"]), a))
    for p in b.get("non_card_payments", []):
        out.append(("non_card_payments", p.get("payment_ref") or p.get("ref") or p.get("id"), ts(p.get("timestamp") or p.get("at")), p))
    pe = b.get("profile_events")
    if pe:
        for e in pe.get("events", []):
            out.append(("profile_events", e["event_id"], ts(e["timestamp"]), e))
    st = b.get("statement_history_12m")
    if st:
        meta = {k: v for k, v in st.items() if k != "rows"}
        out.append(("statement_history_12m", st.get("card_token") or "statement", None, meta))
        for r in st.get("rows", []):
            d = date.fromisoformat(r["booking_date"])
            out.append(("statement_history_12m.rows", r["txn_id"], datetime.combine(d, time(0, 0), tzinfo=timezone.utc), r))
    for m in b.get("recurring_mandates", []):
        out.append(("recurring_mandates", m["mandate_id"], None, m))
    for r in b.get("visa_fraud_reports", []):
        out.append(("visa_fraud_reports", r["report_ref"], ts(r["reported_at"]), r))
    # every other table: list of dicts with some id and some time, best effort
    # (a counterparty_chain leg is identified by its "leg"; the mno feed row by its position)
    known = {"_meta", "cases", "customers", "accounts_cards", "contact_notes", "card_authorisations", "non_card_payments", "profile_events", "statement_history_12m", "recurring_mandates", "visa_fraud_reports"}
    for table, v in b.items():
        if table in known:
            continue
        out.extend(table_records(table, v))
    return out


def table_records(table: str, v) -> list[tuple[str, str, datetime | None, dict]]:
    """Flatten one generic table: a list of dicts (or a dict with events/rows/entries) with some id and some time."""
    out: list[tuple[str, str, datetime | None, dict]] = []
    items = v if isinstance(v, list) else v.get("events") or v.get("rows") or v.get("entries") or [v]
    for i, item in enumerate(items, 1):
        if not isinstance(item, dict):
            continue
        rid = next((str(item[k]) for k in item if k.endswith("_id") or k.endswith("_ref") or k in ("id", "leg")), f"{table}-{i}")
        at = next((ts(item[k]) for k in ("timestamp", "at", "sent_at", "received_at", "executed_at", "approved_at", "challenged_at", "delivered_at", "issued_at", "logged_at", "time", "start") if isinstance(item.get(k), str)), None)
        if at is None and isinstance(item.get("query_window"), dict) and isinstance(item["query_window"].get("from"), str):
            at = ts(item["query_window"]["from"])
        out.append((table, rid, at, item))
    return out


def extra_records(persona: str) -> list[tuple[str, str, datetime | None, dict]]:
    """Supplementary source logs from db/mock/<persona>_extra_logs.json (written by make_extra_logs.py), same flattening."""
    p = MOCK_DIR / f"{persona}_extra_logs.json"
    if not p.exists():
        return []
    extra = json.loads(p.read_text(encoding="utf-8"))
    return [r for table, v in extra.items() if table != "_meta" for r in table_records(table, v)]


def find_case(cur, persona: str, b: dict):
    cur.execute("select id, client_id, reference, assigned_to, coalesce(reported_at, opened_at) from cases where details->'source'->>'personaId' = %s or reference = %s limit 1", (persona, b["cases"]["case_id"]))
    return cur.fetchone()


def load_one(cur, persona: str) -> None:
    b = json.loads(bundle_path(persona).read_text(encoding="utf-8"))
    row = find_case(cur, persona, b)
    if not row:
        print(f"{persona}: no case in the database, skipped")
        return
    case_id, client_id, reference, _assigned, _reported = row
    extra = extra_records(persona)
    rows = [(client_id, case_id, persona, t, rid, at, psycopg2.extras.Json(rec)) for t, rid, at, rec in records(b) + extra]
    psycopg2.extras.execute_batch(cur, """
        insert into case_sources (client_id, case_id, persona_id, source_table, record_id, occurred_at, record)
        values (%s, %s, %s, %s, %s, %s, %s)
        on conflict (case_id, source_table, record_id) do update set occurred_at = excluded.occurred_at, record = excluded.record
    """, rows, page_size=200)
    print(f"{persona}: {len(rows)} source records ({len(extra)} supplementary) -> {reference}")

    n = 0
    for mock in mock_files(persona):
        for r in json.loads(mock.read_text(encoding="utf-8")):
            cur.execute("""
                insert into demo_agent_runs (persona_id, case_reference, stage, screen_key, agent_key, attempt, status, output, output_text, citations, model, seconds)
                values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                on conflict (persona_id, agent_key, attempt) do update set case_reference = excluded.case_reference, stage = excluded.stage,
                    screen_key = excluded.screen_key, status = excluded.status, output = excluded.output, output_text = excluded.output_text,
                    citations = excluded.citations, model = excluded.model, seconds = excluded.seconds
            """, (r["persona_id"], reference, r["stage"], r["screen_key"], r["agent_key"], r.get("attempt", 1), r.get("status", "succeeded"),
                  psycopg2.extras.Json(r["output"]), r.get("output_text"), psycopg2.extras.Json(r.get("citations", [])), r.get("model"), r.get("seconds", 4)))
            n += 1
    print(f"{persona}: {n} mock agent runs")


def mock_files(persona: str) -> list[Path]:
    """<persona>_stages.json (the whole chain) or the older <persona>_stage*.json split files."""
    whole = MOCK_DIR / f"{persona}_stages.json"
    return [whole] if whole.exists() else sorted(MOCK_DIR.glob(f"{persona}_stage*.json"))


def user_with_role(cur, client_id, role: str, fallback_roles=("senior_case_handler", "client_admin", "case_handler")):
    for r in (role, *fallback_roles):
        cur.execute("select m.user_id from memberships m join profiles p on p.user_id = m.user_id where m.client_id = %s and m.role = %s and m.status = 'active' order by p.created_at limit 1", (client_id, r))
        row = cur.fetchone()
        if row:
            return row[0], r
    raise SystemExit(f"no active user of the client with role {role}")


def replay(cur, persona: str, to_stage: int) -> None:
    b = json.loads(bundle_path(persona).read_text(encoding="utf-8"))
    row = find_case(cur, persona, b)
    if not row:
        raise SystemExit(f"{persona}: no case in the database")
    case_id, client_id, reference, assigned_to, reported_at = row
    runs = [r for f in mock_files(persona) for r in json.loads(f.read_text(encoding="utf-8")) if r["stage"] <= to_stage]
    decs = json.loads((MOCK_DIR / f"{persona}_decisions.json").read_text(encoding="utf-8")) if (MOCK_DIR / f"{persona}_decisions.json").exists() else []
    max_stage = max((r["stage"] for r in runs), default=0)
    if max_stage < to_stage:
        print(f"{persona}: mock rows stop at stage {max_stage}; replaying to that stage")
        to_stage = max_stage
    triggered_by = assigned_to or user_with_role(cur, client_id, "case_handler")[0]
    reset(cur, persona, quiet=True)
    t = (reported_at or datetime.now(timezone.utc)) + timedelta(minutes=5)
    recommended: dict[int, list] = {}
    for r in sorted(runs, key=lambda r: (r["stage"], r["agent_key"])):
        started, ended = t, t + timedelta(seconds=r.get("seconds", 4))
        cur.execute(f"""
            insert into {RUNS_TABLE} (client_id, case_id, screen_key, agent_key, triggered_by, status, stage, is_fallback, input, output, output_text, citations, model, started_at, ended_at)
            values (%s, %s, %s, %s, %s, 'succeeded', %s, true, %s, %s, %s, %s, %s, %s, %s)
        """, (client_id, case_id, r["screen_key"], r["agent_key"], triggered_by, r["stage"], psycopg2.extras.Json({"mode": "mock", "replay": True}),
              psycopg2.extras.Json(r["output"]), r.get("output_text"), psycopg2.extras.Json(r.get("citations", [])), r.get("model"), started, ended))
        recommended.setdefault(r["stage"], []).append({"agent": r["agent_key"], **(r["output"].get("recommendation") or {})})
        t = ended + timedelta(minutes=3)
        # gate decisions follow the last agent of each stage below the target stage
        if r is max((x for x in runs if x["stage"] == r["stage"]), key=lambda x: x["agent_key"]) and r["stage"] < to_stage:
            for d in [d for d in decs if d["stage"] == r["stage"]]:
                user, role = user_with_role(cur, client_id, d["decided_role"])
                decided = {"action": d["action"], "stage": d["stage"]}
                if d.get("decided_refund") is not None:
                    decided["decided_refund"] = d["decided_refund"]
                cur.execute("""
                    insert into decisions (client_id, case_id, screen_key, decision_type, recommended, decided, rationale, decided_by, decided_role, decided_at)
                    values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """, (client_id, case_id, r["screen_key"], DECISION_TYPES[d["action"]], psycopg2.extras.Json(recommended[r["stage"]]), psycopg2.extras.Json(decided), d["rationale"], user, role, t))
                t += timedelta(minutes=4)
    refund = next((d.get("decided_refund") for d in decs if d["stage"] == 4 and d["action"] == "approve" and 4 < to_stage), None)
    rec_refund = next((r["output"]["recommendation"].get("refundAmount") for r in runs if r["agent_key"] == "shadow-credit"), None)
    cur.execute("""update cases set stage = %s, stage_status = 'awaiting_gate', status = 'in_progress',
                   classification = case when %s >= 3 then 'fraud' else classification end,
                   recommended_refund = coalesce(%s, recommended_refund), decided_refund = coalesce(%s, decided_refund) where id = %s""",
                (to_stage, to_stage, rec_refund, refund, case_id))
    print(f"{persona}: {reference} replayed to stage {to_stage}: {len(runs)} {RUNS_TABLE}, {sum(1 for d in decs if d['stage'] < to_stage)} decisions")


def reset(cur, persona: str, quiet: bool = False) -> None:
    b = json.loads(bundle_path(persona).read_text(encoding="utf-8"))
    row = find_case(cur, persona, b)
    if not row:
        raise SystemExit(f"{persona}: no case in the database")
    case_id, _client, reference, _a, _r = row
    counts = {}
    for table in ("counterparty_updates", "counterparty_requests", "decisions", f"{RUNS_TABLE}"):
        try:
            cur.execute("savepoint t")
            cur.execute(f"delete from {table} where case_id = %s", (case_id,))
            counts[table] = cur.rowcount
            cur.execute("release savepoint t")
        except psycopg2.Error:                              # the money-trail tables may not exist yet
            cur.execute("rollback to savepoint t")
            counts[table] = "n/a"
    cur.execute("""update cases set stage = 0, stage_status = 'idle', status = 'open', classification = null, recommended_refund = null, decided_refund = null,
                   escalated_to = null, closed_at = null where id = %s""", (case_id,))
    if not quiet:
        print(f"{persona}: {reference} reset: " + ", ".join(f"{k} {v}" for k, v in counts.items()))


def main(argv: list[str]) -> None:
    conn = psycopg2.connect(dsn(), connect_timeout=15, sslmode="require")
    try:
        with conn.cursor() as cur:
            if "--replay" in argv:
                persona = argv[argv.index("--replay") + 1]
                to_stage = int(argv[argv.index("--to-stage") + 1]) if "--to-stage" in argv else 6
                replay(cur, persona, to_stage)
            elif "--reset" in argv:
                reset(cur, argv[argv.index("--reset") + 1])
            else:
                personas = [p.stem for p in BUNDLES.glob("*.json") if not p.name.startswith("_")] if "--all" in argv else [a for a in argv if not a.startswith("-")] or ["SA-001"]
                for p in personas:
                    load_one(cur, p)
        conn.commit()
    finally:
        conn.close()


if __name__ == "__main__":
    main(sys.argv[1:])
