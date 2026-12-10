"""Bank policies for the platform administrator: the policy documents, and the rules and templates in them.

A policy document (policy_documents) is one uploaded file: the card fraud policy (CFP), the regulatory
instruments (RI), the scheme dispute rules (SR) or the document templates (DT) of one region. Uploading
reads the file and stores every rule (policy_rules) and template (policy_templates) word for word as a
DRAFT (policy_ingest.core, moved here from the separate policy-ingest service).

Life of a document:   draft -> approved -> retired      (draft -> rejected; approved/retired -> draft to edit again)
  - only a draft can be edited (its rules and templates added, changed or deleted) or deleted;
  - approving a version retires the version of the same document code and bank that was approved before,
    so each bank has at most one approved version of each document.
What the agents read is decided on the agent side; this screen only keeps the tables right.
"""
from __future__ import annotations

import re
from typing import Any

from . import db
from .policy_ingest import core

UUID = re.compile(r"^[0-9a-fA-F-]{36}$")
STATUSES = ("draft", "approved", "retired", "rejected")
# allowed moves: from -> to
MOVES = {("draft", "approved"), ("draft", "rejected"), ("approved", "retired"), ("approved", "draft"),
         ("retired", "draft"), ("rejected", "draft")}
RULE_TYPES = ("definition", "rule", "obligation", "decision_path", "lookup_table", "output_schema", "to_confirm", "note")
RULE_FIELDS = ("clause_id", "parent_clause_id", "section_title", "heading", "rule_type", "topic", "rule_text", "labels", "to_confirm", "refs")
TEMPLATE_FIELDS = ("template_code", "name", "select_when", "audience", "produced_by", "body")
REGION_NAMES = {"APAC-IN": "India", "EUR-UK": "United Kingdom", "AFR-SA": "South Africa"}


class PolicyDocError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


def _id(value: str, what: str = "document") -> str:
    if not UUID.match(value or ""):
        raise PolicyDocError(404, f"Unknown {what}")
    return value


def _doc(doc_id: str) -> dict[str, Any]:
    row = db.one("select * from policy_documents where id = %s", (_id(doc_id),))
    if not row:
        raise PolicyDocError(404, "Unknown document")
    return row


def _draft(doc_id: str) -> dict[str, Any]:
    d = _doc(doc_id)
    if d["status"] != "draft":
        raise PolicyDocError(409, f"{d['document_code']} {d['version']} is {d['status']}. Move it back to draft to change it.")
    return d


def _recount(doc_id: str) -> None:
    db.execute("""update policy_documents set rule_count = (select count(*) from policy_rules where document_id = %s),
                     template_count = (select count(*) from policy_templates where document_id = %s) where id = %s""", (doc_id, doc_id, doc_id))


# ----------------------------------------------------------------------------- documents
def list_documents() -> list[dict[str, Any]]:
    rows = db.query(
        """select d.id, d.region_code, d.document_code, d.document_type, d.title, d.version, d.file_name, d.file_format, d.file_size,
                  d.status, d.ingestion_status, d.ingestion_error, d.rule_count, d.template_count, d.review_errors, d.review_warnings,
                  d.created_at, d.approved_at, d.file_path is not null as has_file,
                  coalesce(pa.display_name, pa.email) as approved_by_name, d.client_id, c.name as bank_name, c.country_code
             from policy_documents d left join profiles pa on pa.user_id = d.approved_by left join clients c on c.id = d.client_id
            order by c.name, d.document_code, d.created_at desc""")
    for r in rows:
        r["region_name"] = REGION_NAMES.get(r["region_code"], r["region_code"])
    return rows


SUFFIX = {"GB": "UK", "ZA": "SA", "IN": "IN"}             # document code suffix per bank country (CFP-UK, CFP-SA, CFP-IN)
FOLDER = {"GB": "UK", "ZA": "SA", "IN": "INDIA"}          # storage folder of the original files


def _bank_row(r: dict[str, Any]) -> dict[str, Any]:
    from .purple_fabric import LOGIN_REGIONS
    cc = (r.get("country_code") or "").strip().upper()
    region = ((r.get("settings") or {}).get("region_code") or LOGIN_REGIONS.get(cc) or "").upper()
    return {"client_id": str(r["id"]), "name": r["name"], "country_code": cc, "currency": (r.get("currency") or "").strip(),
            "region_code": region, "region_name": REGION_NAMES.get(region, region), "suffix": SUFFIX.get(cc, cc), "folder": FOLDER.get(cc, cc)}


def banks() -> list[dict[str, Any]]:
    """The banks a policy document can belong to. A document's code ends in its bank's suffix (-SA, -IN, -UK, or
    the country of a newer bank); since 014 two banks of one region can each keep their own documents."""
    return [_bank_row(r) for r in db.query("select id, name, country_code, currency, settings from clients where is_active order by name")]


def _bank(client_id: str) -> dict[str, Any]:
    r = db.one("select id, name, country_code, currency, settings from clients where id = %s and is_active", (_id(client_id, "bank"),))
    if not r:
        raise PolicyDocError(404, "Unknown bank")
    b = _bank_row(r)
    if not re.fullmatch(r"[A-Z]{2,5}-[A-Z]{2}", b["region_code"]):
        raise PolicyDocError(422, f"{b['name']} has no region code; add one to the bank first")
    return b


def add_bank(name: str, country_code: str, currency: str, region_code: str) -> dict[str, Any]:
    """A new bank (client) for its policies: fraud suite, active, its region code kept in its settings."""
    from .purple_fabric import LOGIN_REGIONS
    name, cc, cur, region = (name or "").strip(), (country_code or "").strip().upper(), (currency or "").strip().upper(), (region_code or "").strip().upper()
    if len(name) < 2:
        raise PolicyDocError(422, "Give the bank a name")
    if not re.fullmatch(r"[A-Z]{2}", cc):
        raise PolicyDocError(422, "Country: two letters, e.g. AE")
    if not re.fullmatch(r"[A-Z]{3}", cur):
        raise PolicyDocError(422, "Currency: three letters, e.g. AED")
    region = region or LOGIN_REGIONS.get(cc, "")
    if not re.fullmatch(r"[A-Z]{2,5}-[A-Z]{2}", region):
        raise PolicyDocError(422, "Region code: like MEA-AE (area, a dash, the country)")
    if db.one("select 1 from clients where lower(name) = lower(%s)", (name,)):
        raise PolicyDocError(409, "A bank with this name already exists")
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:34] or "bank"
    if db.one("select 1 from clients where slug = %s", (slug,)):
        slug = f"{slug}-{cc.lower()}"
    row = db.one("""insert into clients (slug, name, country_code, currency, suites, settings, is_active)
                    values (%s, %s, %s, %s, %s, jsonb_build_object('region_code', %s::text), true)
                    returning id, name, country_code, currency, settings""", (slug, name, cc, cur, ["fraud"], region))
    return _bank_row(row)


def document(doc_id: str) -> dict[str, Any]:
    d = _doc(doc_id)
    d["region_name"] = REGION_NAMES.get(d["region_code"], d["region_code"])
    bank = db.one("select name from clients where id = %s", (d["client_id"],)) if d.get("client_id") else None
    d["bank_name"] = (bank or {}).get("name")
    rules = db.query("""select id, seq, clause_id, parent_clause_id, section_title, heading, rule_type, topic, rule_text, labels, to_confirm, refs
                          from policy_rules where document_id = %s order by seq""", (doc_id,))
    templates = db.query("""select id, template_code, name, select_when, audience, produced_by, body, variables, fields
                              from policy_templates where document_id = %s order by template_code""", (doc_id,))
    return {"document": d, "rules": rules, "templates": templates, "rule_types": list(RULE_TYPES)}


def upload(data: bytes, file_name: str, code: str = "", version: str = "", user_id: str | None = None, client_id: str | None = None) -> dict[str, Any]:
    bank = _bank(client_id) if client_id else None
    try:
        out = core.ingest(data, file_name, code, version, bank=bank)
    except core.IngestError as exc:
        raise PolicyDocError(exc.status, str(exc))
    if user_id:
        try:
            db.execute("update policy_documents set uploaded_by = %s where id = %s", (user_id, out["document_id"]))
        except Exception:  # noqa: BLE001 - who uploaded is a nice-to-have; the document is stored
            pass
    bank = db.one("select c.name from policy_documents d join clients c on c.id = d.client_id where d.id = %s", (out["document_id"],))
    out["bank_name"] = (bank or {}).get("name")
    return out


def set_status(doc_id: str, to: str, user_id: str | None) -> dict[str, Any]:
    d = _doc(doc_id)
    if to not in STATUSES:
        raise PolicyDocError(422, f"Unknown status '{to}'")
    if (d["status"], to) not in MOVES:
        raise PolicyDocError(409, f"A {d['status']} document cannot be moved to {to}")
    retired = []
    if to == "approved":
        if d["ingestion_status"] != "succeeded":
            raise PolicyDocError(409, "The upload of this document did not finish, so it cannot be approved")
        # only this bank's earlier version: two banks in one region each keep their own approved document
        retired = db.query("""update policy_documents set status = 'retired' where client_id = %s and document_code = %s
                                 and status = 'approved' and id <> %s returning document_code, version""", (d["client_id"], d["document_code"], doc_id))
        db.execute("update policy_documents set status = 'approved', approved_by = %s, approved_at = now() where id = %s", (user_id, doc_id))
    else:
        db.execute("update policy_documents set status = %s where id = %s", (to, doc_id))
    return {"document": _doc(doc_id), "retired": retired}


def delete_document(doc_id: str) -> dict[str, Any]:
    d = _doc(doc_id)
    if d["status"] not in ("draft", "rejected"):
        raise PolicyDocError(409, f"Only a draft or rejected document can be deleted; this one is {d['status']}. Retire it instead.")
    db.execute("delete from policy_documents where id = %s", (doc_id,))     # rules and templates go with it (on delete cascade)
    if d.get("file_path"):
        try:
            core.Storage().remove(d["file_path"])
        except Exception:  # noqa: BLE001 - the rows are gone; a stray file is harmless
            pass
    return {"document_code": d["document_code"], "version": d["version"]}


def file_link(doc_id: str) -> str:
    try:
        return core.file_link(_id(doc_id))
    except core.IngestError as exc:
        raise PolicyDocError(exc.status, str(exc))


# ----------------------------------------------------------------------------- rules and templates
def _text_list(v: Any) -> list[str]:
    if v is None:
        return []
    if isinstance(v, list):
        return [str(x).strip() for x in v if str(x).strip()]
    return [x.strip() for x in str(v).split(",") if x.strip()]


def _rule_values(values: dict[str, Any], partial: bool) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k in RULE_FIELDS:
        if k not in values:
            continue
        v = values[k]
        if k in ("labels", "refs"):
            v = _text_list(v)
        elif k == "to_confirm":
            v = bool(v) if not isinstance(v, str) else v.lower() in ("true", "yes", "1")
        else:
            v = (str(v).strip() if v is not None else None) or None
        out[k] = v
    if "rule_type" in out and out["rule_type"] not in RULE_TYPES:
        raise PolicyDocError(422, "Choose a rule type: " + ", ".join(RULE_TYPES))
    if not partial or "rule_text" in out:
        if not out.get("rule_text"):
            raise PolicyDocError(422, "The rule text is required")
    if not partial:
        out.setdefault("rule_type", "rule")
        out["topic"] = out.get("topic") or "general"
    elif "topic" in out and not out["topic"]:
        out["topic"] = "general"
    return out


def _template_values(values: dict[str, Any], partial: bool) -> dict[str, Any]:
    out = {k: ((str(values[k]).strip() or None) if values[k] is not None else None) for k in TEMPLATE_FIELDS if k in values}
    for need in ("template_code", "name"):
        if (not partial or need in out) and not out.get(need):
            raise PolicyDocError(422, f"The template {need.replace('_', ' ')} is required")
    return out


def _unique_error(exc: Exception, what: str) -> PolicyDocError | None:
    text = str(exc)
    if "policy_templates_document_id_template_code_key" in text:
        return PolicyDocError(409, "This document already has a template with that code")
    if "duplicate key" in text:
        return PolicyDocError(409, f"That {what} clashes with one already in the document")
    return None


def add_rule(doc_id: str, values: dict[str, Any], after_seq: int | None = None) -> dict[str, Any]:
    d = _draft(doc_id)
    v = _rule_values(values, partial=False)
    top = (db.one("select coalesce(max(seq), 0) as n from policy_rules where document_id = %s", (doc_id,)) or {}).get("n") or 0
    if after_seq is not None and after_seq < top:
        # make room after the given rule: shift the later ones by one, from the end so (document_id, seq) stays unique
        db.execute("update policy_rules set seq = -seq - 1 where document_id = %s and seq > %s", (doc_id, after_seq))
        db.execute("update policy_rules set seq = -seq where document_id = %s and seq < 0", (doc_id,))
        seq = after_seq + 1
    else:
        seq = top + 1
    row = db.one(
        """insert into policy_rules (document_id, region_code, seq, clause_id, parent_clause_id, section_title, heading, rule_type,
                                     topic, rule_text, rule_data, labels, to_confirm, refs)
           values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, '{}'::jsonb, %s, %s, %s) returning id""",
        (doc_id, d["region_code"], seq, v.get("clause_id"), v.get("parent_clause_id"), v.get("section_title"), v.get("heading"),
         v["rule_type"], v["topic"], v["rule_text"], v.get("labels") or [], bool(v.get("to_confirm")), v.get("refs") or []))
    _recount(doc_id)
    return db.one("select * from policy_rules where id = %s", (row["id"],))


def update_rule(doc_id: str, rule_id: str, values: dict[str, Any]) -> dict[str, Any]:
    _draft(doc_id)
    v = _rule_values(values, partial=True)
    if not v:
        raise PolicyDocError(422, "Nothing to change")
    sets = ", ".join(f"{k} = %s" for k in v)
    n = db.execute(f"update policy_rules set {sets} where id = %s and document_id = %s", (*v.values(), _id(rule_id, "rule"), doc_id))
    if not n:
        raise PolicyDocError(404, "Unknown rule")
    return db.one("select * from policy_rules where id = %s", (rule_id,))


def delete_rule(doc_id: str, rule_id: str) -> dict[str, Any]:
    _draft(doc_id)
    row = db.one("delete from policy_rules where id = %s and document_id = %s returning clause_id, heading", (_id(rule_id, "rule"), doc_id))
    if not row:
        raise PolicyDocError(404, "Unknown rule")
    _recount(doc_id)
    return row


def add_template(doc_id: str, values: dict[str, Any]) -> dict[str, Any]:
    d = _draft(doc_id)
    v = _template_values(values, partial=False)
    try:
        row = db.one(
            """insert into policy_templates (document_id, region_code, template_code, name, select_when, audience, produced_by, body,
                                             variables, fields, meta)
               values (%s, %s, %s, %s, %s, %s, %s, %s, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb) returning id""",
            (doc_id, d["region_code"], v["template_code"], v["name"], v.get("select_when"), v.get("audience"), v.get("produced_by"), v.get("body")))
    except Exception as exc:  # noqa: BLE001
        raise _unique_error(exc, "template") or exc
    _recount(doc_id)
    return db.one("select * from policy_templates where id = %s", (row["id"],))


def update_template(doc_id: str, template_id: str, values: dict[str, Any]) -> dict[str, Any]:
    _draft(doc_id)
    v = _template_values(values, partial=True)
    if not v:
        raise PolicyDocError(422, "Nothing to change")
    sets = ", ".join(f"{k} = %s" for k in v)
    try:
        n = db.execute(f"update policy_templates set {sets} where id = %s and document_id = %s", (*v.values(), _id(template_id, "template"), doc_id))
    except Exception as exc:  # noqa: BLE001
        raise _unique_error(exc, "template") or exc
    if not n:
        raise PolicyDocError(404, "Unknown template")
    return db.one("select * from policy_templates where id = %s", (template_id,))


def delete_template(doc_id: str, template_id: str) -> dict[str, Any]:
    _draft(doc_id)
    row = db.one("delete from policy_templates where id = %s and document_id = %s returning template_code, name", (_id(template_id, "template"), doc_id))
    if not row:
        raise PolicyDocError(404, "Unknown template")
    _recount(doc_id)
    return row
