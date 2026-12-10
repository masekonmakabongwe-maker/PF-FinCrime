"""Bank policies: list, add, change and delete rows of the policy tables the agents read.

The agents cite two tables as their rule source: `policy_rules` (the clauses, such as
CFP-SA-4.2) and `policy_templates` (the document templates, such as DT-IN-14). Their
columns are not fixed here. Each table is read from the database's own catalogue
(information_schema), so the screen always shows the columns the table really has,
and a column added later appears by itself.

Safety: only the tables named in POLICY_TABLES can be touched; table and column names
come from the catalogue, never from the request; every value is sent as a parameter.
A bank's administrator sees and edits only the rows of their own region when the
table has a region column whose values can be matched to the bank.
"""
from __future__ import annotations

import json
import re
from typing import Any

import psycopg2

from ..config import get_settings
from . import db

IDENT = re.compile(r"^[a-z_][a-z0-9_]*$")
REGION_COLUMNS = ("region_code", "region", "regioncode", "jurisdiction", "country_code", "country", "market")
# Other ways a region may be written in a policy table, per platform region code.
REGION_ALIASES = {
    "AFR-SA": {"AFR-SA", "SA", "ZA", "ZAF", "SOUTH AFRICA", "AFR_SA"},
    "APAC-IN": {"APAC-IN", "IN", "IND", "INDIA", "APAC_IN"},
    "EUR-UK": {"EUR-UK", "UK", "GB", "GBR", "UNITED KINGDOM", "EUR_UK"},
}
MAX_ROWS = 2000


class PolicyError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


def tables() -> list[str]:
    names = [t.strip().lower() for t in (get_settings().policy_tables or "").split(",") if t.strip()]
    return [t for t in names if IDENT.match(t)]


def _check_table(table: str) -> str:
    t = (table or "").strip().lower()
    if t not in tables():
        raise PolicyError(404, f"'{table}' is not a policy table")
    return t


def describe(table: str) -> dict[str, Any] | None:
    """Columns, key and region column of one policy table; None when the table is not in this database."""
    t = _check_table(table)
    cols = db.query(
        """select column_name, data_type, udt_name, is_nullable, column_default, is_identity, is_generated, character_maximum_length
             from information_schema.columns where table_schema = 'public' and table_name = %s order by ordinal_position""", (t,))
    if not cols:
        return None
    pk = [r["column_name"] for r in db.query(
        """select kcu.column_name from information_schema.table_constraints tc
             join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
            where tc.table_schema = 'public' and tc.table_name = %s and tc.constraint_type = 'PRIMARY KEY' order by kcu.ordinal_position""", (t,))]
    columns = []
    for c in cols:
        name = c["column_name"]
        if not IDENT.match(name):
            continue                                            # a column name this screen cannot address safely is left out
        kind = _kind(c["data_type"], c["udt_name"])
        auto = c["is_identity"] == "YES" or c["is_generated"] == "ALWAYS"
        if t in ("policy_rules", "policy_templates") and name == "client_id":
            auto = True                                         # the bank: set by a trigger from the policy document (db/017)
        columns.append({
            "name": name, "kind": kind, "type": c["data_type"], "nullable": c["is_nullable"] == "YES", "has_default": c["column_default"] is not None,
            "auto": auto, "key": name in pk, "max_length": c["character_maximum_length"],
            # filled by the database unless a value is given: ids and row timestamps
            "system": auto or (c["column_default"] is not None and (name in pk or name in ("created_at", "updated_at", "inserted_at"))),
        })
    region = next((c["name"] for c in columns for want in REGION_COLUMNS if c["name"] == want), None)
    return {"table": t, "columns": columns, "key": [k for k in pk if IDENT.match(k)], "region_column": region}


def _kind(data_type: str, udt: str) -> str:
    d = (data_type or "").lower()
    if d in ("json", "jsonb"):
        return "json"
    if d == "array":
        return "list"
    if d == "boolean":
        return "boolean"
    if d in ("smallint", "integer", "bigint"):
        return "integer"
    if d in ("numeric", "real", "double precision"):
        return "number"
    if d == "date":
        return "date"
    if d.startswith("timestamp"):
        return "datetime"
    if d == "uuid":
        return "uuid"
    return "text"


def region_values(meta: dict, region_code: str | None) -> list[str] | None:
    """The values of the region column that mean this bank's region; None when rows cannot be told apart by region."""
    col = meta.get("region_column")
    if not col or not region_code:
        return None
    aliases = REGION_ALIASES.get(region_code.upper(), {region_code.upper()})
    seen = [r["v"] for r in db.query(f"select distinct {col}::text as v from {meta['table']} where {col} is not null")]
    mine = [v for v in seen if v.strip().upper() in aliases]
    return mine or None


def _coerce(col: dict, value: Any) -> Any:
    kind = col["kind"]
    if value is None or (isinstance(value, str) and value.strip() == "" and (col["nullable"] or kind != "text")):
        return None
    try:
        if kind == "json":
            return db.jsonb(json.loads(value) if isinstance(value, str) else value)
        if kind == "list":
            if isinstance(value, str):
                value = json.loads(value) if value.strip().startswith("[") else [v.strip() for v in value.split(",") if v.strip()]
            return list(value)
        if kind == "boolean":
            return value if isinstance(value, bool) else str(value).strip().lower() in ("true", "yes", "1", "y")
        if kind == "integer":
            return int(str(value).strip())
        if kind == "number":
            return float(str(value).strip())
    except (ValueError, TypeError) as exc:
        raise PolicyError(422, f"'{col['name']}' needs a valid {kind} value") from exc
    return value if not isinstance(value, str) else value.strip() if kind != "text" else value


def _where_key(meta: dict, key: dict) -> tuple[str, list]:
    if meta["key"]:
        missing = [k for k in meta["key"] if k not in (key or {})]
        if missing:
            raise PolicyError(422, f"Row key is missing: {', '.join(missing)}")
        return " and ".join(f"{k} = %s" for k in meta["key"]), [key[k] for k in meta["key"]]
    if not (key or {}).get("ctid"):
        raise PolicyError(422, "Row key is missing")
    return "ctid = %s::tid", [str(key["ctid"])]


def _select(meta: dict) -> str:
    return "*" if meta["key"] else "ctid::text as ctid, *"


def _row_key(meta: dict, row: dict) -> dict:
    return {k: row.get(k) for k in meta["key"]} if meta["key"] else {"ctid": row.get("ctid")}


def _plain(row: dict) -> dict:
    out = {}
    for k, v in row.items():
        out[k] = v if isinstance(v, (str, int, float, bool, list, dict)) or v is None else str(v)
    return out


def _view(meta: dict, row: dict) -> dict:
    data = _plain({k: v for k, v in row.items() if k != "ctid"})
    return {"key": _plain(_row_key(meta, row)), "values": data}


def _must(meta: dict | None, table: str) -> dict:
    if meta is None:
        raise PolicyError(404, f"The table '{table}' is not in this database")
    return meta


def list_rows(table: str, region_code: str | None, restrict: bool) -> dict[str, Any]:
    meta = describe(table)
    if meta is None:
        return {"table": _check_table(table), "exists": False, "columns": [], "key": [], "rows": [], "count": 0, "region_column": None, "region_values": None, "restricted": False}
    mine = region_values(meta, region_code)
    where, params = "", []
    if restrict and mine:
        where, params = f" where {meta['region_column']}::text = any(%s)", [mine]
    order = ", ".join(meta["key"]) or "1"
    rows = db.query(f"select {_select(meta)} from {meta['table']}{where} order by {order} limit {MAX_ROWS}", tuple(params))
    total = db.one(f"select count(*) as n from {meta['table']}{where}", tuple(params))
    return {**meta, "exists": True, "rows": [_view(meta, r) for r in rows], "count": int((total or {}).get("n") or 0),
            "region_values": mine, "restricted": bool(restrict and mine), "truncated": len(rows) >= MAX_ROWS}


def _values(meta: dict, values: dict, *, inserting: bool) -> dict[str, Any]:
    cols = {c["name"]: c for c in meta["columns"]}
    unknown = [k for k in (values or {}) if k not in cols]
    if unknown:
        raise PolicyError(422, f"Unknown column: {', '.join(unknown)}")
    out: dict[str, Any] = {}
    for name, raw in (values or {}).items():
        col = cols[name]
        if col["auto"]:
            continue                                            # the database fills these
        blank = raw is None or (isinstance(raw, str) and raw.strip() == "")
        if inserting and blank and col["has_default"]:
            continue                                            # let the default apply
        value = _coerce(col, raw)
        if value is None and not col["nullable"]:
            raise PolicyError(422, f"'{name}' is required")
        out[name] = value
    if inserting:
        missing = [c["name"] for c in meta["columns"] if not c["nullable"] and not c["has_default"] and not c["auto"] and c["name"] not in out]
        if missing:
            raise PolicyError(422, f"Required: {', '.join(missing)}")
    return out


def _guard_region(meta: dict, mine: list[str] | None, restrict: bool, row_or_values: dict, *, present_only: bool = False) -> None:
    col = meta.get("region_column")
    if not (restrict and mine and col):
        return
    if present_only and col not in row_or_values:
        return
    if str(row_or_values.get(col) or "") not in mine:
        raise PolicyError(403, "You can only change the policies of your own region")


def _db_error(exc: Exception) -> PolicyError:
    text = str(getattr(getattr(exc, "diag", None), "message_primary", None) or exc).strip().split("\n")[0]
    if isinstance(exc, psycopg2.errors.UniqueViolation):
        return PolicyError(409, f"A policy with this key already exists ({text})")
    if isinstance(exc, psycopg2.errors.ForeignKeyViolation):
        return PolicyError(409, f"Another record depends on this one ({text})")
    return PolicyError(422, f"The database refused the change: {text}")


def create(table: str, values: dict, region_code: str | None, restrict: bool) -> dict:
    meta = _must(describe(table), table)
    mine = region_values(meta, region_code)
    col = meta.get("region_column")
    values = dict(values or {})
    if restrict and mine and col and values.get(col) in (None, ""):
        values[col] = mine[0]                                   # a new policy belongs to the administrator's own region
    data = _values(meta, values, inserting=True)
    _guard_region(meta, mine, restrict, data)
    if not data:
        raise PolicyError(422, "Nothing to save")
    names = list(data)
    try:
        row = db.one(f"insert into {meta['table']} ({', '.join(names)}) values ({', '.join(['%s'] * len(names))}) returning {_select(meta)}", tuple(data[n] for n in names))
    except psycopg2.Error as exc:
        raise _db_error(exc) from exc
    return _view(meta, row)


def update(table: str, key: dict, values: dict, region_code: str | None, restrict: bool) -> dict:
    meta = _must(describe(table), table)
    mine = region_values(meta, region_code)
    where, params = _where_key(meta, key)
    current = db.one(f"select {_select(meta)} from {meta['table']} where {where}", tuple(params))
    if not current:
        raise PolicyError(404, "This policy no longer exists. Refresh the list.")
    _guard_region(meta, mine, restrict, current)
    data = _values(meta, values, inserting=False)
    _guard_region(meta, mine, restrict, data, present_only=True)
    if not data:
        return _view(meta, current)
    try:
        row = db.one(f"update {meta['table']} set {', '.join(f'{n} = %s' for n in data)} where {where} returning {_select(meta)}", tuple(list(data.values()) + params))
    except psycopg2.Error as exc:
        raise _db_error(exc) from exc
    return _view(meta, row)


def delete(table: str, key: dict, region_code: str | None, restrict: bool) -> dict:
    meta = _must(describe(table), table)
    mine = region_values(meta, region_code)
    where, params = _where_key(meta, key)
    current = db.one(f"select {_select(meta)} from {meta['table']} where {where}", tuple(params))
    if not current:
        raise PolicyError(404, "This policy no longer exists. Refresh the list.")
    _guard_region(meta, mine, restrict, current)
    try:
        db.execute(f"delete from {meta['table']} where {where}", tuple(params))
    except psycopg2.Error as exc:
        raise _db_error(exc) from exc
    return _view(meta, current)
