"""Reviewer diff: rules stored by the Rules Ingestion Agent vs the uploaded document. Read-only.

Run (from the project root):
    python db/review_ingestion.py INDIA/Card-Fraud-Policy.docx --region APAC-IN --code CFP-IN --version 2.1
    python db/review_ingestion.py ... --out review_CFP-IN_2.1.txt      # also save the report

Reads SUPABASE_DB_URL from db/.env. Needs: pip install python-docx psycopg2-binary
Exit code 0 = no errors, 1 = errors found, 2 = could not run.

Checks
  1. Wording   - every line / cell of every stored row appears word for word in the document
                 (catches "Framework B" for "Framework A", "scheme - card" for "scheme-card").
  2. Coverage  - every paragraph and table cell of the document is stored in some row (or is a heading).
  3. Clauses   - every clause number printed in the document is a clause_id or parent; no invented numbers.
  4. Rows      - seq 1..N without gaps, parent_clause_id, heading scope, labels / to_confirm, refs,
                 rule_type / topic values, lookup_table row counts, obligation deadline numbers.
  5. Templates - (DT documents) template codes match the document; every body line is printed in it.
"""
import argparse
import difflib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
RULE_TYPES = {"definition", "rule", "obligation", "decision_path", "lookup_table", "output_schema", "to_confirm", "note"}
TOPICS = {"scope", "authority", "shadow_credit", "recognition", "determination", "communication", "vulnerability",
          "recovery", "containment", "escalation", "to_confirm", "aml_reporting", "complaints", "output_schema",
          "statuses", "liability", "quick_reference", "sources", "other_instruments", "general", "scheme", "template"}
ANY_CID = re.compile(r"\b(?:CFP|RI|SR|DT)(?:-(?:IN|UK|SA))?-[0-9A-Z]+(?:\.[0-9A-Z]+|\([a-z]\))*")
DOC_CODE = re.compile(r"\b(?:CFP|RI|SR|DT)(?:-(?:IN|UK|SA))?\b(?!-[0-9A-Z])")   # a bare document code, e.g. DT-IN


def any_refs(text):
    return set(ANY_CID.findall(text)) | set(DOC_CODE.findall(text))
def header_not_stored(header):
    """Tables whose header line is not stored as text (prompt): one row per table row (to-confirm, obligations),
    and template Variable | Kind | Required and Field | Definition tables."""
    h = [norm(c).lower() for c in header]
    has = lambda w: any(w in c for c in h)                       # noqa: E731
    if len(h) >= 2 and (h[0].startswith("clause") or h[0].startswith("item")) and "question" in h[1]:
        return True
    if (has("obligation") and has("status")) or (has("status") and has("deadline")) or \
            (h and h[0].startswith("output") and has("status")):
        return True
    return h[:3] == ["variable", "kind", "required"] or h[:2] == ["field", "definition"]
MARKERS = {"TO CONFIRM": "TO CONFIRM", "VERIFIED": "VERIFIED", "SIMPLIFIED": "SIMPLIFIED",
           "[internal-policy-only]": "internal-policy-only"}


# ---------------------------------------------------------------- text helpers
def norm(s):
    """Collapse whitespace (incl. no-break space) - the only change the prompt allows."""
    return re.sub(r"\s+", " ", (s or "").replace(" ", " ")).strip()


def word_diff(a, b):
    """Words that differ between stored text a and printed text b."""
    wa, wb = a.split(" "), b.split(" ")
    out = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, wa, wb, autojunk=False).get_opcodes():
        if op != "equal":
            out.append(f"stored [{' '.join(wa[i1:i2])}]  document [{' '.join(wb[j1:j2])}]")
    return out


# ---------------------------------------------------------------- document
def read_docx(path):
    """Return the document as an ordered list of blocks: ('p', text) or ('t', [[cell, ...], ...])."""
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph
    d = docx.Document(path)
    blocks = []
    for el in d.element.body.iterchildren():
        tag = el.tag.rsplit("}", 1)[-1]
        if tag == "p":
            t = norm(Paragraph(el, d).text)
            if t:
                blocks.append(("p", t))
        elif tag == "tbl":
            rows = []
            for r in Table(el, d).rows:
                cells, seen = [], set()
                for c in r.cells:              # merged cells repeat - keep each once
                    if id(c._tc) in seen:
                        continue
                    seen.add(id(c._tc))
                    lines = [norm(x) for p in c.paragraphs for x in p.text.split("\n")]   # soft breaks = lines
                    cells.append("\n".join(x for x in lines if x))
                rows.append(cells)
            blocks.append(("t", rows))
    return blocks


class Doc:
    def __init__(self, path, code):
        self.code = code
        cid = re.escape(code) + r"-[0-9A-Z]+(?:\.[0-9A-Z]+|\([a-z]\))*"
        self.re_cid = re.compile(cid)
        self.re_lead = re.compile(r"^(" + cid + r")(?:\s*[·—–]|\s+-)?\s*(.*)$")
        self.re_section = re.compile(r"^(" + re.escape(code) + r"-[0-9A-Z]+)\s*(?:·|—|–|\s-)\s*(.+)$")
        all_blocks = read_docx(path)
        # body = from the first top-level section heading up to "Document control"
        start = next((i for i, b in enumerate(all_blocks) if b[0] == "p" and self.re_section.match(b[1])), 0)
        body = []
        for b in all_blocks[start:]:
            if b[0] == "p" and re.match(r"^(" + cid + r"\s*(·|—|–|\s-)\s*)?document control\b", b[1], re.I):
                break
            if b[0] == "p" and re.match(r"^.{3,80} · \d+$", b[1]):   # page footer "Card Scheme Dispute Rules · 2"
                continue
            body.append(b)
        self.blocks = body
        # every printed piece of text: paragraphs (without leading clause number) and table cell lines
        self.pieces = []               # (kind, text, clause_id_or_None)
        self.headings = {}             # heading title -> set of clause ids (None for unnumbered); titles can repeat
        self.clause_ids = []           # clause numbers printed at the start of a paragraph
        for i, (kind, val) in enumerate(body):
            if kind == "p":
                m = self.re_lead.match(val)
                cid, rest = (m.group(1), m.group(2)) if m else (None, val)
                if cid:
                    self.clause_ids.append(cid)
                nxt = body[i + 1] if i + 1 < len(body) else None
                if self._is_heading(rest, nxt, numbered=bool(cid)):
                    self.headings.setdefault(self._strip_marks(rest), set()).add(cid)
                    self.headings.setdefault(rest, set()).add(cid)
                self.pieces.append(("p", rest, cid))
                if rest != val:
                    self.pieces.append(("p", val, cid))
                # paragraph break inside a sentence: the prompt joins it to the row above with one space
                prev = body[i - 1] if i else None
                if prev and prev[0] == "p" and re.match(r"^[a-z]", val) and not prev[1].endswith((".", ":", ";")):
                    pm = self.re_lead.match(prev[1])
                    self.pieces.append(("j", (pm.group(2) if pm else prev[1]) + " " + val, None))
            else:
                skip_header = bool(val) and header_not_stored(val[0])
                for ri, row in enumerate(val):
                    for cell in row:
                        if "\n" in cell and len(row) > 1:     # multi-column cell: line break written as a space
                            self.pieces.append(("j", cell.replace("\n", " "), None))
                        for line in cell.split("\n"):
                            if line:
                                self.pieces.append(("h" if ri == 0 and skip_header else "c", line, None))
        self.corpus = "\n".join(p[1] for p in self.pieces)

    @staticmethod
    def _strip_marks(t):
        t = re.sub(r"[✅⚠▣]", "", t)
        t = re.sub(r"\s*[—·-]?\s*(TO CONFIRM|VERIFIED|SIMPLIFIED)(\s*\([^)]*\))?", "", t)
        return norm(t.strip(" ·—"))

    @staticmethod
    def _is_heading(text, nxt, numbered):
        if (not text or len(text.split()) > 14 or text.endswith((".", ":", ";", ",", "}", "{"))
                or text.startswith(("•", "{", '"'))):
            return False
        if re.match(r"^(\d+|[a-z])[.)]\s", text):
            return False
        if nxt is not None and nxt[0] == "p" and re.match(r"^(•|\d+\.\s|[a-z]\)\s)", nxt[1]):
            return False                    # short line introducing its own list = part of the clause
        return True if not numbered else True

    def find(self, text):
        """Exact match with a whole printed paragraph / line / cell (a shortened text is not a match)."""
        if not hasattr(self, "_exact"):
            self._exact = {norm(p[1]) for p in self.pieces}
        return norm(text) in self._exact

    def find_part(self, text):
        return norm(text) in self.corpus

    def closest(self, text, limit=1):
        t = norm(text)
        cands = [p[1] for p in self.pieces]
        best = sorted(cands, key=lambda c: difflib.SequenceMatcher(None, t, c, autojunk=False).ratio(), reverse=True)
        return best[:limit]


# ---------------------------------------------------------------- database
def load_env():
    p = os.path.join(HERE, ".env")
    if os.path.exists(p):
        for line in open(p, encoding="utf-8"):
            if "=" in line and not line.startswith("#"):
                k, v = line.strip().split("=", 1)
                os.environ.setdefault(k, v)


def fetch(region, code, version, status):
    import psycopg2
    import psycopg2.extras
    load_env()
    conn = psycopg2.connect(os.environ["SUPABASE_DB_URL"], connect_timeout=15)
    conn.set_session(readonly=True, autocommit=True)
    cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    sql = "select * from policy_documents where region_code=%s and document_code=%s and version=%s"
    args = [region, code, version]
    if status:
        sql += " and status=%s"
        args.append(status)
    cur.execute(sql, args)
    docs = cur.fetchall()
    if not docs:
        raise SystemExit(f"No policy_documents row for {region} {code} {version}" + (f" ({status})" if status else ""))
    d = docs[0]
    cur.execute("select * from policy_rules where document_id=%s order by seq", [d["id"]])
    rules = cur.fetchall()
    cur.execute("select * from policy_templates where document_id=%s order by template_code", [d["id"]])
    templates = cur.fetchall()
    conn.close()
    return d, rules, templates


# ---------------------------------------------------------------- checks
def parent_of(cid, code):
    rest = cid[len(code) + 1:] if cid.startswith(code + "-") else None
    if rest is None or re.fullmatch(r"[0-9A-Z]+", rest):
        return None
    return re.sub(r"(\.[0-9A-Z]+|\([a-z]\))$", "", cid)


def rule_pieces(r, doc):
    """Lines / cells of a stored row that must be printed in the document, each matched exactly.
    A line is first matched whole (JSON and IF lines contain ' | ' as text); a table line is matched cell by cell."""
    out = []
    for line in (r["rule_text"] or "").split("\n"):
        line = norm(line)
        if not line.strip("| ") or doc.find(line):      # empty / all-empty table row, or exact match
            continue
        if " | " in line or line.startswith("| ") or line.endswith(" |"):
            cells = [c for c in (norm(x) for x in re.split(r"(?:^|\s)\|(?:\s|$)", line)) if c]
            if r["rule_type"] in ("lookup_table", "obligation", "to_confirm") or all(doc.find(c) for c in cells):
                out += cells
                continue
        out.append(line)
    return out


def review(doc, meta, rules, templates, code):
    errors, warnings, info = [], [], []
    E = lambda sec, msg: errors.append((sec, msg))     # noqa: E731
    W = lambda sec, msg: warnings.append((sec, msg))   # noqa: E731

    info.append(f"document {meta['document_code']} {meta['version']}  status={meta['status']}  "
                f"ingestion={meta['ingestion_status']}  rules={len(rules)}  templates={len(templates)}")
    if meta.get("ingestion_error"):
        info.append(f"ingestion_error: {meta['ingestion_error']}")

    # 1. wording
    for r in rules:
        for p in rule_pieces(r, doc):
            if doc.find(p):
                continue
            best = doc.closest(p)[0]
            diffs = word_diff(p, best)
            what = "text shortened (part of a printed paragraph)" if doc.find_part(p) else "text not in document"
            msg = f"seq {r['seq']} {r['clause_id']}: {what}\n      stored:   {p[:300]}"
            msg += f"\n      document: {best[:300]}"
            for d in diffs[:6]:
                msg += f"\n      - {d}"
            E("1 wording", msg)

    # 2. coverage
    stored = [norm(r["rule_text"]) for r in rules]
    for r in rules:
        stored += [norm(x) for x in (r["rule_text"] or "").split("\n")]
        stored += [norm(x) for x in re.split(r"\n| \| ", r["rule_text"] or "")]
    for t in templates:
        stored += [norm(t.get("name")), norm(t.get("body"))]
        stored += [norm(x) for x in (t.get("body") or "").split("\n")]
        stored += [norm(x) for x in re.findall(r'"((?:[^"\\]|\\.)*)"',
                                                json.dumps([t.get("variables"), t.get("fields"), t.get("meta")],
                                                           ensure_ascii=False))]
    stored_corpus = "\n".join(s for s in stored if s)
    head_vals = {norm(r.get("heading")) for r in rules} | {norm(r.get("section_title")) for r in rules}
    seen = set()
    for kind, text, cid in doc.pieces:
        t = norm(text)
        if not t or t in seen or kind in ("h", "j"):   # table header of row tables / joined variants
            continue
        seen.add(t)
        if t in stored_corpus or t in head_vals or Doc._strip_marks(t) in head_vals:
            continue
        if doc.re_section.match(t) or (cid and t == cid):
            continue
        if cid and any(cid == x["template_code"] for x in templates):   # template title line (name stored)
            continue
        if kind == "p" and t.startswith((code + "-")):       # the clause-number form was also added; skip twin
            continue
        if re.fullmatch(r"(STATUS|Document control).*", t):
            continue
        E("2 coverage", f"{'paragraph' if kind == 'p' else 'table cell'} not stored ({cid or 'no number'}): {t[:200]}")

    # 3. clause numbers
    stored_ids = {r["clause_id"] for r in rules} | {r["parent_clause_id"] for r in rules if r["parent_clause_id"]}
    stored_ids |= {t["template_code"] for t in templates}      # template sections live in policy_templates
    for cid in dict.fromkeys(doc.clause_ids):
        if cid not in stored_ids and not any(s.startswith(cid + ".") or s.startswith(cid + "(") for s in stored_ids):
            E("3 clauses", f"{cid} is printed in the document but no row has it as clause_id")
    printed = set(doc.clause_ids) | set(doc.re_cid.findall(doc.corpus))
    for r in rules:
        if r["clause_id"] not in printed:
            E("3 clauses", f"seq {r['seq']}: clause_id {r['clause_id']} is not printed in the document")

    # 4. rows
    seqs = [r["seq"] for r in rules]
    if seqs != list(range(1, len(seqs) + 1)):
        E("4 rows", f"seq is not 1..{len(seqs)} without gaps: missing "
          f"{sorted(set(range(1, max(seqs or [0]) + 1)) - set(seqs))[:20]}")
    for r in rules:
        s, cid = r["seq"], r["clause_id"]
        exp = parent_of(cid, code)
        if r["parent_clause_id"] != exp:
            E("4 rows", f"seq {s} {cid}: parent_clause_id {r['parent_clause_id']!r}, expected {exp!r}")
        if r["rule_type"] not in RULE_TYPES:
            E("4 rows", f"seq {s} {cid}: rule_type {r['rule_type']!r} not allowed")
        if r["topic"] not in TOPICS:
            W("4 rows", f"seq {s} {cid}: topic {r['topic']!r} not in the prompt list")
        h = norm(r.get("heading"))
        if h:
            hids = doc.headings.get(h)
            if not hids:
                W("4 rows", f"seq {s} {cid}: heading {h!r} is not a heading line in the document")
            elif None not in hids and not any(cid == x or cid.startswith(x + ".") or cid.startswith(x + "(")
                                              for x in hids):
                E("4 rows", f"seq {s} {cid}: heading {h!r} belongs to {', '.join(sorted(hids))} and does not cover {cid}")
        text = r["rule_text"] or ""
        found = sorted(v for k, v in MARKERS.items() if k in text)
        labels = sorted(r["labels"] or [])
        if any(x not in labels for x in found):
            E("4 rows", f"seq {s} {cid}: text has markers {found} but labels are {labels}")
        if any(x not in MARKERS.values() for x in labels):
            E("4 rows", f"seq {s} {cid}: label not in the allowed list: {labels}")
        want_tc = "TO CONFIRM" in labels or r["rule_type"] == "to_confirm"
        if bool(r["to_confirm"]) != want_tc:
            E("4 rows", f"seq {s} {cid}: to_confirm={r['to_confirm']} but labels/rule_type say {want_tc}")
        refs_exp = set(ANY_CID.findall(text)) - {cid}
        refs = set(r["refs"] or [])
        if refs_exp - refs:
            W("4 rows", f"seq {s} {cid}: refs missing {sorted(refs_exp - refs)}")
        extra = refs - any_refs(text) - {cid}
        if extra:
            W("4 rows", f"seq {s} {cid}: refs not in text {sorted(extra)}")
        data = r.get("rule_data") or {}
        if r["rule_type"] == "lookup_table":
            lines = [x for x in text.split("\n") if x.strip()]
            if len(data.get("rows") or []) != max(len(lines) - 1, 0):
                E("4 rows", f"seq {s} {cid}: rule_data has {len(data.get('rows') or [])} rows, text has {len(lines) - 1}")
        if r["rule_type"] == "obligation":
            dv = data.get("deadline_value")
            if dv is not None and not re.search(r"\b" + re.escape(str(dv)) + r"\b", text):
                E("4 rows", f"seq {s} {cid}: deadline_value {dv} is not printed in the row")
        if r["rule_type"] == "definition" and not data.get("term"):
            W("4 rows", f"seq {s} {cid}: definition without rule_data.term")

    # 5. templates
    if code.startswith("DT"):
        doc_codes = set(re.findall(re.escape(code) + r"-\d{2}\b", doc.corpus))
        st_codes = {t["template_code"] for t in templates}
        for c in sorted(doc_codes - st_codes):
            E("5 templates", f"{c} is in the document but not in policy_templates")
        for c in sorted(st_codes - doc_codes):
            E("5 templates", f"{c} is in policy_templates but not in the document")
        for t in templates:
            for line in (t.get("body") or "").split("\n"):
                if norm(line) and not doc.find(line):
                    best = doc.closest(line)[0]
                    msg = f"{t['template_code']}: body line not in document\n      stored:   {norm(line)[:300]}"
                    msg += f"\n      document: {best[:300]}"
                    for d in word_diff(norm(line), best)[:6]:
                        msg += f"\n      - {d}"
                    E("5 templates", msg)
        for r in rules:
            if re.fullmatch(re.escape(code) + r"-\d{2}", r["clause_id"]) and r["clause_id"] in st_codes:
                E("5 templates", f"seq {r['seq']}: template section {r['clause_id']} also stored in policy_rules")
    return errors, warnings, info


def main():
    ap = argparse.ArgumentParser(description="Compare stored policy rules with the uploaded document (read-only).")
    ap.add_argument("docx")
    ap.add_argument("--region", required=True, choices=["APAC-IN", "EUR-UK", "AFR-SA"])
    ap.add_argument("--code", required=True, help="document code, e.g. CFP-IN, RI-UK, SR, DT-SA")
    ap.add_argument("--version", required=True)
    ap.add_argument("--status", default=None, help="draft / approved ... (default: any)")
    ap.add_argument("--out", help="also write the report to this file")
    a = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    try:
        doc = Doc(a.docx, a.code)
        meta, rules, templates = fetch(a.region, a.code, a.version, a.status)
    except SystemExit as e:
        print(e)
        return 2
    errors, warnings, info = review(doc, meta, rules, templates, a.code)

    lines = [f"Rules ingestion review - {a.docx}", *info, ""]
    for title, items in (("ERRORS", errors), ("WARNINGS", warnings)):
        lines.append(f"== {title}: {len(items)}")
        last = None
        for sec, msg in items:
            if sec != last:
                lines.append(f"-- {sec}")
                last = sec
            lines.append(f"  * {msg}")
        lines.append("")
    lines.append("RESULT: " + ("PASS - no errors" if not errors else f"FAIL - {len(errors)} errors") +
                 f", {len(warnings)} warnings")
    report = "\n".join(lines)
    print(report)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(report + "\n")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
