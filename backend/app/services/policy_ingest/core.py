"""Policy ingestion - core logic (no web code here). Moved into PF FinCrime from the separate
policy-ingest service (code/policy-ingest/lib/ingest_core.py); the platform admin's Bank policies screen uses it.

One upload:  read the file -> extract every rule / template (reader.py, no LLM) -> keep the original file in Supabase
Storage -> store policy_documents / policy_rules / policy_templates as a DRAFT in one transaction -> run the review
check (.docx) and record its counts.

reader.py is a copy of policy-reader/purple_fabric_read_policy_document.py and review.py a copy of
db/review_ingestion.py (the tests check that the copies are identical).
"""
import json
import os
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request

from . import layouts as LY
from . import reader as RD

MAX_BYTES = 4 * 1024 * 1024                      # Vercel accepts request bodies up to ~4.5 MB
REGIONS = {"IN": ("APAC-IN", "INDIA", "IN"), "UK": ("EUR-UK", "UK", "GB"), "SA": ("AFR-SA", "SA", "ZA")}
MIME = {"docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "doc": "application/msword", "pdf": "application/pdf"}


class IngestError(Exception):
    """A problem the user can fix (shown on the page). status = HTTP status."""

    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


# ------------------------------------------------------------------ settings
# In PF FinCrime the settings come from backend/.env through app.config (SUPABASE_URL, SUPABASE_SERVICE_KEY,
# STORAGE_BUCKET; the database is DATABASE_URL), not from a .env of this package.
_SETTING_FIELDS = {"SUPABASE_URL": "supabase_url", "SUPABASE_SERVICE_KEY": "supabase_service_key",
                   "STORAGE_BUCKET": "storage_bucket", "SUPABASE_DB_URL": "database_url"}


def setting(name, default=None):
    from ...config import get_settings
    v = getattr(get_settings(), _SETTING_FIELDS.get(name, name.lower()), None) or os.environ.get(name) or default
    if v in (None, ""):
        raise IngestError("server setting " + name + " is missing", 500)
    return v


def connect():
    import psycopg2
    return psycopg2.connect(setting("SUPABASE_DB_URL"), connect_timeout=15)


# ------------------------------------------------------------------ Supabase Storage
class Storage:
    """Private bucket access with the service key (server side only)."""

    def __init__(self):
        self.url = setting("SUPABASE_URL", "https://fosghrkebvjudcacraoy.supabase.co").rstrip("/") + "/storage/v1"
        self.key = setting("SUPABASE_SERVICE_KEY").strip().strip("'\"")
        self.bucket = setting("STORAGE_BUCKET", "PF_Fincrime_Bucket").strip().strip("'\"")

    def _call(self, method, path, body=None, headers=None):
        # new-style keys (sb_secret_...) are not JWTs: send them only as apikey (Supabase then authorises the call);
        # legacy service_role keys are JWTs and also go in the Authorization header
        h = {"apikey": self.key}
        if not self.key.startswith("sb_"):
            h["Authorization"] = "Bearer " + self.key
        h.update(headers or {})
        req = urllib.request.Request(self.url + path, data=body, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            raise IngestError("file storage error " + str(e.code) + ": " + e.read().decode("utf-8", "replace")[:300],
                              502)

    def _obj(self, path):
        return "/" + urllib.parse.quote(self.bucket) + "/" + urllib.parse.quote(path)

    def put(self, path, data, mime):
        self._call("POST", "/object" + self._obj(path), data, {"Content-Type": mime, "x-upsert": "true"})

    def remove(self, path):
        body = json.dumps({"prefixes": [path]}).encode()
        self._call("DELETE", "/object/" + urllib.parse.quote(self.bucket), body, {"Content-Type": "application/json"})

    def signed_url(self, path, seconds=600):
        body = json.dumps({"expiresIn": seconds}).encode()
        out = json.loads(self._call("POST", "/object/sign" + self._obj(path), body,
                                    {"Content-Type": "application/json"}))
        return self.url + (out.get("signedURL") or out.get("signedUrl"))


# ------------------------------------------------------------------ extraction
def clean_name(name):
    name = os.path.basename((name or "").replace("\\", "/")).strip() or "document"
    return re.sub(r"[^A-Za-z0-9._ ()-]+", "_", name)[:120]


def region_of(code):
    if code == "SR":                                  # South Africa card scheme dispute rules
        return REGIONS["SA"]
    m = re.search(r"-(IN|UK|SA)$", code or "")
    if not m:
        raise IngestError("cannot tell the region from the document code '" + code + "'; expected a code ending in "
                          "-IN, -UK or -SA (or SR)")
    return REGIONS[m.group(1)]


def extract(data, file_name, code_in="", version_in="", bank=None):
    """bank (PF FinCrime): {"client_id", "suffix", "region_code", "folder"} of the bank chosen on the upload; the
    document code must end in the bank's suffix (-SA, -IN, -UK, or the new bank's country), and the document is
    stored for that bank. Without a bank the region (and its one bank) is read from the code as before."""
    """Read and extract. Returns a dict with everything needed to store the document."""
    if not data:
        raise IngestError("the file is empty")
    if len(data) > MAX_BYTES:
        raise IngestError("the file is larger than 4 MB")
    try:
        blocks, fmt = RD.read_document(data)
    except Exception as e:
        raise IngestError("could not read the file: " + str(e))
    facts = RD.document_facts(blocks)
    found = LY.detect_facts(blocks)                       # any layout: cover lines, tables, clause references, title
    facts = {k: facts.get(k) or found.get(k) for k in ("code", "version", "title")}
    code = RD.norm(code_in).upper().replace("/", "-") or facts["code"]
    version = RD.norm(version_in) or facts["version"]
    if not code:
        raise IngestError("the document code was not found in the file; type it in (for example RI-IN)")
    if code == "SR-SA":
        code = "SR"
    if bank:
        if code in ("CFP", "RI", "DT") or (code == "SR" and bank["suffix"] != "SA"):
            code = code + "-" + bank["suffix"]                # a bare code is the chosen bank's
        m = re.fullmatch(r"(CFP|RI|SR|DT)(?:-([A-Z]{2}))?", code)
        if not m:
            raise IngestError("unknown document code '" + code + "'; expected CFP / RI / SR / DT, e.g. CFP-" + bank["suffix"])
        if (m.group(2) or "SA") != bank["suffix"]:
            raise IngestError("the document code " + code + " is not for the chosen bank; its documents end in -" + bank["suffix"]
                              + " (e.g. CFP-" + bank["suffix"] + "). Choose the right bank or correct the code.")
    elif not re.fullmatch(r"(CFP|RI|SR|DT)(-(IN|UK|SA))?", code):
        raise IngestError("unknown document code '" + code + "'; expected CFP / RI / SR / DT with -IN, -UK or -SA")
    if not version:
        raise IngestError("the version was not found in the file; type it in (for example 2.1)")
    region, folder, country = (bank["region_code"], bank["folder"], None) if bank else region_of(code)
    ex, layout = LY.extract(blocks, code, fmt)
    if ex is None:                                        # the original layout: unchanged path
        ex, layout = RD.Extractor(blocks, code).run(), "canonical"
    if not ex.rows and not ex.templates:
        raise IngestError("no numbered sections or clauses of " + code + " were recognised in the file - "
                          "is this the right document?")
    name = clean_name(file_name)
    return {"code": code, "version": version, "region": region, "country": country, "client_id": (bank or {}).get("client_id"), "format": fmt,
            "title": facts["title"] or name, "doc_type": RD.DOC_TYPES.get(code.split("-")[0], "other"),
            "file_name": name, "file_path": folder + "/" + code + "/" + version + "/" + name, "size": len(data),
            "rules": ex.rows, "templates": ex.templates, "outline": ex.outline, "tables": ex.tables,
            "code_printed": facts["code"], "version_printed": facts["version"], "layout": layout,
            "blocks": blocks}


# ------------------------------------------------------------------ database
SQL_RULES = """insert into policy_rules (document_id, region_code, seq, clause_id, parent_clause_id, section_title,
 heading, rule_type, topic, rule_text, rule_data, labels, to_confirm, refs)
select %s, %s, r.seq, r.clause_id, r.parent_clause_id, r.section_title, r.heading, r.rule_type,
 coalesce(r.topic, 'general'), r.rule_text, coalesce(r.rule_data, jsonb_build_object()),
 coalesce(r.labels, array[]::text[]), coalesce(r.to_confirm, false), coalesce(r.refs, array[]::text[])
from jsonb_to_recordset(%s::jsonb) as r(seq int, clause_id text, parent_clause_id text, section_title text,
 heading text, rule_type text, topic text, rule_text text, rule_data jsonb, labels text[], to_confirm boolean,
 refs text[])"""
SQL_TEMPLATES = """insert into policy_templates (document_id, region_code, template_code, name, select_when, audience,
 produced_by, body, variables, fields, meta)
select %s, %s, r.template_code, r.name, r.select_when, r.audience, r.produced_by, r.body,
 coalesce(r.variables, jsonb_build_array()), coalesce(r.fields, jsonb_build_array()), coalesce(r.meta, jsonb_build_object())
from jsonb_to_recordset(%s::jsonb) as r(template_code text, name text, select_when text, audience text,
 produced_by text, body text, variables jsonb, fields jsonb, meta jsonb)"""


def store(conn, x, storage, commit=True):
    """Keep the file and store the draft. Refuses a document that is approved / retired / rejected.
    Returns (document id, replaced_draft)."""
    cur = conn.cursor()
    if x.get("client_id"):
        cur.execute("select id, status, file_path from policy_documents where client_id=%s and document_code=%s "
                    "and version=%s for update", [x["client_id"], x["code"], x["version"]])
    else:
        cur.execute("select id, status, file_path from policy_documents where region_code=%s and document_code=%s "
                    "and version=%s for update", [x["region"], x["code"], x["version"]])
    old = cur.fetchone()
    if old and old[1] != "draft":
        conn.rollback()
        raise IngestError(x["code"] + " " + x["version"] + " is already " + old[1] + " and cannot be replaced. "
                          "Upload a changed document with a new version number.", 409)
    storage.put(x["file_path"], x["data"], MIME[x["format"]])
    try:
        if old:                                       # a draft is replaced (its rules and templates go with it)
            cur.execute("delete from policy_documents where id=%s", [old[0]])
        cur.execute("""insert into policy_documents (client_id, region_code, document_code, document_type, title,
            version, file_name, status, ingestion_status, file_path, file_format, file_size)
            values (coalesce(%s::uuid, (select id from clients where country_code=%s limit 1)), %s, %s, %s, %s, %s, %s, 'draft', 'running',
            %s, %s, %s) returning id""",
                    [x.get("client_id"), x["country"], x["region"], x["code"], x["doc_type"], x["title"], x["version"], x["file_name"],
                     x["file_path"], x["format"], x["size"]])
        doc_id = cur.fetchone()[0]
        if x["rules"]:
            cur.execute(SQL_RULES, [doc_id, x["region"], json.dumps(x["rules"], ensure_ascii=False)])
        if x["templates"]:
            cur.execute(SQL_TEMPLATES, [doc_id, x["region"], json.dumps(x["templates"], ensure_ascii=False)])
        cur.execute("""update policy_documents set ingestion_status='succeeded', ingestion_error=%s,
            rule_count=(select count(*) from policy_rules where document_id=%s),
            template_count=(select count(*) from policy_templates where document_id=%s) where id=%s""",
                    ["read from PDF (best effort) - check the review before approval" if x["format"] == "pdf"
                     else None, doc_id, doc_id, doc_id])
        if commit:
            conn.commit()
    except Exception:
        conn.rollback()
        if not old or old[2] != x["file_path"]:      # do not leave a file behind that no document points to
            try:
                storage.remove(x["file_path"])
            except Exception:
                pass
        raise
    if commit and old and old[2] and old[2] != x["file_path"]:
        try:
            storage.remove(old[2])                    # the replaced draft's file under its old name
        except Exception:
            pass
    return doc_id, bool(old)


def stored_rows(conn, doc_id):
    import psycopg2.extras
    cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    cur.execute("select * from policy_documents where id=%s", [doc_id])
    meta = cur.fetchone()
    cur.execute("select * from policy_rules where document_id=%s order by seq", [doc_id])
    rules = cur.fetchall()
    cur.execute("select * from policy_templates where document_id=%s order by template_code", [doc_id])
    return meta, rules, cur.fetchall()


def run_review(conn, doc_id, x, commit=True):
    """Compare what is now in the database with the file (word for word, coverage, clause numbers, rows).
    The review reads .docx files; for .doc and .pdf it is not run."""
    if x["format"] != "docx" or x.get("layout", "canonical") != "canonical":
        errors = [(c, m) for c, m in LY.check(x["rules"], x["blocks"])]
        conn.cursor().execute("update policy_documents set review_errors=%s, review_warnings=%s where id=%s",
                              [len(errors), 0, doc_id])
        if commit:
            conn.commit()
        return {"errors": len(errors), "warnings": 0, "layout": x.get("layout"),
                "items": [{"kind": "error", "section": c, "text": m} for c, m in errors[:50]]}
    from . import review as RV
    meta, rules, templates = stored_rows(conn, doc_id)
    fd, path = tempfile.mkstemp(suffix=".docx")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(x["data"])
        errors, warnings, _ = RV.review(RV.Doc(path, x["code"]), meta, rules, templates, x["code"])
    finally:
        os.remove(path)
    conn.cursor().execute("update policy_documents set review_errors=%s, review_warnings=%s where id=%s",
                          [len(errors), len(warnings), doc_id])
    if commit:
        conn.commit()
    return {"errors": len(errors), "warnings": len(warnings),
            "items": [{"kind": "error", "section": s, "text": m} for s, m in errors[:50]] +
                     [{"kind": "warning", "section": s, "text": m} for s, m in warnings[:20]]}


def ingest(data, file_name, code_in="", version_in="", conn=None, storage=None, commit=True, bank=None):
    """The whole flow for one upload. Returns the result shown on the page."""
    x = extract(data, file_name, code_in, version_in, bank)
    x["data"] = data
    own = conn is None
    conn = conn or connect()
    try:
        doc_id, replaced = store(conn, x, storage or Storage(), commit)
        try:
            review = run_review(conn, doc_id, x, commit)
        except Exception as e:                        # the draft is stored; only the check could not run
            review = {"errors": None, "warnings": None, "items": [], "failed": str(e)[:300]}
    finally:
        if own:
            conn.close()
    numbers = list(dict.fromkeys(x["outline"]))
    return {"ok": True, "document_id": str(doc_id), "document_code": x["code"], "version": x["version"],
            "region_code": x["region"], "title": x["title"], "file_name": x["file_name"],
            "file_path": x["file_path"], "file_format": x["format"], "exact": x["format"] != "pdf",
            "replaced_draft": replaced, "layout": x["layout"], "rules": len(x["rules"]), "templates": len(x["templates"]),
            "printed_numbers": len(numbers), "tables": x["tables"], "status": "draft",
            "code_printed_on_document": x["code_printed"], "version_printed_on_document": x["version_printed"],
            "review": review}


def list_documents(conn=None):
    own = conn is None
    conn = conn or connect()
    try:
        cur = conn.cursor()
        cur.execute("""select id, region_code, document_code, version, title, status, ingestion_status, rule_count,
            template_count, file_name, file_path, file_format, review_errors, review_warnings, ingestion_error,
            created_at from policy_documents order by created_at desc limit 200""")
        cols = [c[0] for c in cur.description]
        out = []
        for row in cur.fetchall():
            d = dict(zip(cols, row))
            d["id"] = str(d["id"])
            d["created_at"] = d["created_at"].isoformat() if d["created_at"] else None
            out.append(d)
        return out
    finally:
        if own:
            conn.close()


def file_link(doc_id, conn=None, storage=None):
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", doc_id or ""):
        raise IngestError("unknown document", 404)
    own = conn is None
    conn = conn or connect()
    try:
        cur = conn.cursor()
        cur.execute("select file_path from policy_documents where id=%s", [doc_id])
        row = cur.fetchone()
    finally:
        if own:
            conn.close()
    if not row or not row[0]:
        raise IngestError("no stored file for this document", 404)
    return (storage or Storage()).signed_url(row[0])
