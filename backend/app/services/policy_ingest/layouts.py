"""Generic layouts for policy documents.

The reader (reader.py) understands the original layout, where every clause starts with its full number
(for example "CFP-IN-3.4 ..."). Banks print the same kind of rules in many other ways. This module recognises
those layouts and produces exactly the same rule rows (same columns, clause IDs, sections, headings, tables and
labels), so nothing downstream changes. The wording is copied as printed; nothing is summarised or invented.

Layouts recognised (chosen automatically by what the document contains):
  canonical  "CFP-IN-3.4 text"                               -> handled by reader.Extractor (unchanged)
  sign       "Chapter 3: Title" + "§3.4 text"
  short      "Part 3 - Title" + "3.4 Heading" + text below
  reference  "3. Title" + question / text + "Reference: CFP-IN-3.4"
  register   a table with a Ref column (Ref | Subject | Requirement | Confirm | Notes)
  numbered   any document whose sections and clauses are numbered "3" / "3.4" in some other way

The document code is found wherever it is printed (cover line, reference table, clause references, "CFP/IN/1.1"),
or from the title and region ("Card Fraud Policy" + "India" -> CFP-IN).
"""
import re

from . import reader as RD

CODE_TOKEN = re.compile(r"\b(CFP|RI|SR|DT)\s*[-/]\s*(IN|UK|SA)\b")
TYPE_WORDS = [("CFP", ("card fraud policy", "fraud policy")),
              ("RI", ("regulatory instrument",)),
              ("SR", ("dispute rules", "scheme rules", "chargeback rules", "scheme dispute")),
              ("DT", ("document templates", "template library"))]
REGION_WORDS = [("IN", ("apac-in", "india")), ("UK", ("eur-uk", "united kingdom")), ("SA", ("afr-sa", "south africa"))]
CONFIRM_FORMS = [r"\(\s*subject to confirmation\s*\)", r"\(\s*†\s*\)", r"†",
                 r"[\(\[]\s*TBC\s*[\)\]]", r"[\(\[]\s*to be confirmed\s*[\)\]]", r"confirmation status\s*:\s*pending"]
INTERNAL_FORMS = [r"[\(\[]\s*internal[- ]policy[- ]only\s*[\)\]]",
                  r"(?:applies to|restricted|scope|status)\s*:\s*internal[- ]policy[- ]only"]
STOP = re.compile(r"^(?:part\s*[—–-]+\s*[·:]?\s*)?(document control|document information|about this document|"
                  r"document details)\b", re.I)
DEFINITION_WORDS = ("definition", "key terms", "glossary", "interpretation")
TERMINAL = (".", ":", ";", "?", "!", ")", "]", "”", '"')
SEC_WORD = re.compile(r"^(?:part|chapter|section)\s+(\d{1,2})\s*(?:[:.·—–]|\s-)\s*(.+)$", re.I)
SEC_NUM = re.compile(r"^(\d{1,2})[.)]\s+([A-Z][^.?]{2,90})$")
NUM = r"\d{1,2}(?:\.\d{1,3}[A-Z]?|\([a-z]\))*"
SIGN = re.compile(r"^§\s*(" + NUM + r")\.?\s+(.+)$")
SHORT = re.compile(r"^(\d{1,2}(?:\.\d{1,3}[A-Z]?|\([a-z]\))+)\.?\s+(.+)$")
LIST_START = re.compile(r"^(•|–|-\s|\([a-z0-9]{1,3}\)\s|[a-z]\)\s|\d+\)\s)")
FOOTER = re.compile(r"(\bpage\s+\d+(\s+of\s+\d+)?\s*$)|(^\d+\s*$)", re.I)


def norm(s):
    return RD.norm(s or "")


def texts_of(blocks):
    for k, v in blocks:
        if k == "p":
            yield v
        else:
            for row in v:
                yield " | ".join(norm(c) for c in row)


def code_of(token):
    m = CODE_TOKEN.search(token)
    return (m.group(1) + "-" + m.group(2)) if m else None


# ------------------------------------------------------------------ document facts
def detect_facts(blocks):
    """Code, version and title wherever they are printed. Returns a dict; values may be None."""
    texts = [t for t in texts_of(blocks) if t]
    counts = {}
    for i, t in enumerate(texts):
        for m in CODE_TOKEN.finditer(t):
            c = m.group(1) + "-" + m.group(2)
            weight = 1
            after = t[m.end():m.end() + 2]
            if re.match(r"\s*[-/]\s*\d", after):
                weight = 2                                      # printed as a clause prefix: CFP-IN-3.4, CFP/IN/3.4
            before = t[max(0, m.start() - 40):m.start()].lower()
            if i < 60 and re.search(r"(policy reference|document code|reference|\bref\b|\bpolicy\b|edition of)\s*[:|]?\s*$",
                                    before):
                weight = 25                                     # named as the document's own reference
            counts[c] = counts.get(c, 0) + weight
    code = max(counts, key=counts.get) if counts else None
    head = " ".join(texts[:40]).lower()
    if not code:
        typ = next((c for c, words in TYPE_WORDS if any(w in head for w in words)), None)
        reg = next((r for r, words in REGION_WORDS if any(w in head for w in words)), None)
        code = typ + "-" + reg if typ and reg else None
    version = None
    for t in texts[:120]:
        m = (re.search(r"\bversion\s*(?:[:|]|\bno\.?)?\s*v?(\d+(?:\.\d+)+)\b", t, re.I) or
             re.search(r"\bv(\d+\.\d+)\b", t))
        if m:
            version = m.group(1)
            break
    title = next((t for k, t in blocks[:6] if k == "p" and len(t) < 160), None)
    return {"code": code, "version": version, "title": title}


# ------------------------------------------------------------------ layout choice
def layout_of(blocks, code):
    paras = [v for k, v in blocks if k == "p"]
    cp = re.escape(code)
    score = {
        "canonical": sum(1 for t in paras if re.match(cp + r"-\d", t)),
        "sign": sum(1 for t in paras if SIGN.match(t)),
        "short": sum(1 for t in paras if SHORT.match(t)),
        "reference": sum(1 for t in paras if re.match(r"^(?:reference|ref|clause|source)\s*[:.]\s*" + cp + r"\s*[-/]\s*\d",
                                                      t, re.I)),
        "register": sum(len(v) for k, v in blocks if k == "t" and register_columns(v) is not None),
    }
    best = max(score, key=score.get)
    if score[best] < 3:
        return "numbered" if score["short"] + score["sign"] > 0 else None
    if best != "canonical" and score["canonical"] >= score[best]:
        best = "canonical"
    return best


# ------------------------------------------------------------------ helpers
def heading_like(text):
    return (bool(text) and len(text.split()) <= 14 and not text.endswith((".", ";", ",", ":"))
            and not LIST_START.match(text))


def has_confirm(text):
    return (bool(re.search(r"\bTO CONFIRM\b", text or ""))          # upper case only: "Clauses to confirm" is a title
            or any(re.search(f, text or "", re.I) for f in CONFIRM_FORMS))


def major(num):
    return re.match(r"\d+", num).group(0)


def clean_num(num):
    return re.sub(r"\s+", "", num).rstrip(".")


def maybe_transpose(rows):
    """Tables printed sideways (labels down the first column) are turned the usual way round."""
    if len(rows) < 2:
        return rows
    width = max(len(r) for r in rows)
    first = [norm(r[0]) for r in rows]
    if (width > len(rows) and len(rows) <= 4 and width >= 3 and
            all(f and re.search(r"[A-Za-z]", f) and len(f.split()) <= 6 for f in first) and len(set(first)) == len(first)):
        return [[(r[i] if i < len(r) else "") for r in rows] for i in range(width)]
    return rows


def cell_lines(text):
    """Lines of a table cell or block, with wrapped lines joined back and embedded "Row - a = b; c = d" tables split
    out. Returns (lines, table_rows or None)."""
    raw = []
    for line in (text or "").split("\n"):
        raw += [p for p in re.split(r"\s+(?=Row\s+[—–-]\s)", line) if p.strip()]
    lines = []
    for line in raw:
        line = line.strip()
        starts = re.match(r"^(Row\s+[—–-]\s|•|–|\([a-z0-9]{1,3}\)\s|[a-z]\)\s)", line)
        if lines and not starts and not lines[-1].endswith(TERMINAL[:5]):
            lines[-1] += " " + line
        else:
            lines.append(line)
    rows, head, text = [], None, []
    for line in lines:
        m = re.match(r"^Row\s+[—–-]\s+(.*)$", line)
        if not m:
            text.append(line)
            continue
        pairs = [p.split("=", 1) for p in re.split(r";\s*(?=[^;=]{1,60}=)", m.group(1)) if "=" in p]
        keys = [norm(k) for k, _ in pairs]
        if head is None:
            head = keys
            rows.append(head)
        rows.append([norm(v) for _, v in pairs])
    return text, (rows if rows else None)


def confirm_table(lines):
    """Lines such as "– Clause CFP-IN-3.3 — question for the client bank: ..." become a Clause | Question table."""
    rows, rest = [], []
    for line in lines:
        m = re.match(r"^[–•\-]?\s*clause\s+(\S+)\s*[—–-]+\s*(?:[^:]{0,40}:)?\s*(.+)$", line, re.I)
        if m:
            rows.append([m.group(1).rstrip(":"), m.group(2)])
        else:
            rest.append(line)
    return rest, ([["Clause", "Open question"]] + rows if rows else None)


# ------------------------------------------------------------------ units
class Unit:
    def __init__(self, sec, num, heading=None, group=None):
        self.sec, self.num, self.heading, self.group = sec, num, heading, group
        self.lines, self.tables, self.flagged, self.internal = [], [], False, False


def paragraph_units(blocks, code, mode, fmt):
    cp = re.escape(code)
    clause_re = {"sign": SIGN, "short": SHORT, "numbered": SHORT}.get(mode)
    ref_re = re.compile(r"^(?:reference|ref|clause|source)\s*[:.]\s*(" + cp + r")\s*[-/]\s*([0-9A-Z]+(?:\.[0-9A-Z]+|"
                        r"\([a-z]\))*)(.*)$", re.I)
    canon_sec = re.compile(r"^" + cp + r"[-/](\d{1,2})\s*(?:·|—|–|\s-)\s*(.+)$")
    paras = []
    for k, v in blocks:                                         # drop page footers; join lines a PDF wrapped
        if k == "p" and (FOOTER.search(v) and len(v) < 140):
            continue
        if (k == "p" and fmt == "pdf" and paras and paras[-1][0] == "p" and not paras[-1][1].endswith(TERMINAL)
                and not LIST_START.match(v) and not (clause_re and clause_re.match(v)) and not SEC_WORD.match(v)
                and not ref_re.match(v)):
            paras[-1] = ("p", paras[-1][1] + " " + v)
            continue
        paras.append((k, v))
    units, titles = [], {}
    sec, cur, group, stopped, started = None, None, None, False, False

    def close():
        nonlocal cur
        if cur is not None and (cur.lines or cur.tables):
            units.append(cur)
        cur = None

    for i, (k, v) in enumerate(paras):
        nxt = paras[i + 1] if i + 1 < len(paras) else None
        if k == "t":
            if not started or stopped:
                continue
            if cur is None:
                cur = Unit(sec, sec, group=group)
            cur.tables.append(v)
            continue
        ms = SEC_WORD.match(v) or canon_sec.match(v) or (SEC_NUM.match(v) if mode in ("reference", "short", "numbered")
                                                         else None)
        if ms and not (mode in ("short", "numbered") and SHORT.match(v)):
            close()
            sec, group, stopped, started = ms.group(1), None, False, True
            titles[sec] = RD.strip_marks(ms.group(2)).strip()
            continue
        if STOP.match(v):
            close()
            stopped = True
            continue
        if not started or stopped:
            continue
        if mode == "reference":
            m = ref_re.match(v)
            if m:
                if cur is None:
                    cur = Unit(sec, sec)
                cur.num = m.group(2)
                cur.flagged = cur.flagged or has_confirm(m.group(3))
                cur.internal = cur.internal or any(re.search(f, m.group(3), re.I) for f in INTERNAL_FORMS)
                close()
                continue
            if v.endswith("?") and len(v.split()) <= 30:
                close()
                cur = Unit(sec, None, heading=v)
                continue
        else:
            m = clause_re.match(v) if clause_re else None
            if m and (sec is None or mode == "sign" or major(clean_num(m.group(1))) == sec):
                close()
                num, rest = clean_num(m.group(1)), m.group(2).strip()
                usec = major(num)
                if mode != "sign" and heading_like(rest) and nxt is not None and (
                        nxt[0] == "t" or not (clause_re.match(nxt[1]) or SEC_WORD.match(nxt[1]))):
                    cur = Unit(usec, num, heading=RD.strip_marks(rest), group=group)
                else:
                    cur = Unit(usec, num, group=group)
                    cur.lines.append(rest)
                continue
            if (heading_like(v) and not v.endswith("?") and nxt is not None and nxt[0] == "p"
                    and clause_re and clause_re.match(nxt[1])):
                close()
                group = v
                continue
        if cur is None:
            cur = Unit(sec, sec, group=group)
        cur.lines.append(v)
    close()
    for u in units:
        u.title = titles.get(u.sec)
        if mode == "reference" and u.num is None:
            u.num = u.sec
    return units


def register_columns(rows):
    for hi, row in enumerate(rows[:3]):
        names = [norm(c).lower() for c in row]
        ref = next((i for i, n in enumerate(names) if n in ("ref", "ref.", "reference", "clause", "id", "no.", "no")), None)
        text = next((i for i, n in enumerate(names) if re.search(r"requirement|rule|text|description|statement|policy|"
                                                                 r"detail|control", n)), None)
        if ref is not None and text is not None and len(row) >= 3:
            subj = next((i for i, n in enumerate(names) if re.search(r"subject|title|heading|topic|name", n)), None)
            conf = next((i for i, n in enumerate(names) if re.search(r"confirm|tbc|pending", n)), None)
            note = next((i for i, n in enumerate(names) if re.search(r"note|comment|remark", n)), None)
            return {"header": hi, "ref": ref, "text": text, "subject": subj, "confirm": conf, "notes": note}
    return None


def register_units(blocks, code):
    units, titles, sec, stopped = [], {}, None, False
    for k, v in blocks:
        if k != "t":
            continue
        cols = register_columns(v)
        if cols is None:
            continue
        for row in v[cols["header"] + 1:]:
            cells = [c or "" for c in row]
            filled = [norm(c) for c in cells if norm(c)]
            if not filled:
                continue
            first = filled[0]
            ref = norm(cells[cols["ref"]]) if cols["ref"] < len(cells) else ""
            if len(filled) == 1 or not re.search(r"\d", ref):
                m = SEC_WORD.match(first)
                if m:
                    sec, stopped = m.group(1), False
                    titles[sec] = m.group(2).strip()
                elif STOP.match(first) or re.match(r"^part\s*[—–-]", first, re.I):
                    stopped = True
                continue
            if stopped:
                continue
            m = re.search(r"(\d{1,2}(?:\s*\.\s*\d{1,3}[A-Z]?|\([a-z]\))*)\s*$", re.sub(r"^.*?(?:" + re.escape(code)
                                                                                    + r"|[A-Z]{2,4}[-/][A-Z]{2})[-/ ]*",
                                                                                    "", ref))
            if not m:
                continue
            num = clean_num(m.group(1))
            u = Unit(major(num), num)
            if cols["subject"] is not None and cols["subject"] < len(cells):
                u.heading = norm(cells[cols["subject"]]) or None
            lines, tbl = cell_lines(cells[cols["text"]] if cols["text"] < len(cells) else "")
            note = norm(cells[cols["notes"]]) if cols["notes"] is not None and cols["notes"] < len(cells) else ""
            if re.fullmatch(r"internal[- ]policy[- ]only\.?", note, re.I):
                u.internal = True                               # a label in the notes column, not rule wording
            elif re.fullmatch(r"(to confirm|tbc|pending confirmation)\.?", note, re.I):
                u.flagged = True
            elif note:
                lines.append(note)
            u.lines = lines
            if tbl:
                u.tables.append(tbl)
            conf = norm(cells[cols["confirm"]]).lower() if cols["confirm"] is not None and cols["confirm"] < len(cells) else ""
            u.flagged = u.flagged or conf in ("yes", "y", "true", "pending", "tbc", "to confirm")
            units.append(u)
    for u in units:
        u.title = titles.get(u.sec)
    return units


# ------------------------------------------------------------------ rows
def build_rows(units, code):
    ex = RD.Extractor([], code)
    ex.sec = ex.sec_title = ex.nh = ex.uh = ex.uh_base = ex.last_cid = None
    ex.sec_labels = []
    flagged, internal = set(), set()
    for u in units:
        sec_id = code + "-" + u.sec
        if ex.sec != sec_id:
            ex.sec, ex.sec_title, ex.sec_labels = sec_id, u.title or ex.sec_title, []
            ex.outline.append(sec_id)
        cid = code + "-" + u.num
        ex.outline.append(cid)
        ex.last_cid, ex.uh_base = cid, None
        ex.nh = (cid, u.heading, []) if u.heading else None
        ex.uh = (u.group, []) if (u.group and not u.heading) else None
        lines = list(u.lines)
        tables = [maybe_transpose(t) for t in u.tables]
        if "confirm" in ((u.title or "") + " " + (u.heading or "")).lower():
            lines, ct = confirm_table(lines)
            if ct:
                tables.append(ct)
        text = "\n".join(l for l in lines if l)
        if text:
            context = " ".join(x for x in (u.group, u.title) if x).lower()
            if any(w in context for w in DEFINITION_WORDS):
                term = u.heading or text.split(". ", 1)[0]
                ex.add(cid, text, "definition", {"term": term})
            else:
                ex.add(cid, text, "rule")
        for t in tables:
            ex.tables += 1
            ex.table(t)
        if u.flagged:
            flagged.add(cid)
        if u.internal:
            internal.add(cid)
    ex.finish_rows()
    for r in ex.rows:
        if r["clause_id"] in flagged or has_confirm(r["rule_text"]):
            if "TO CONFIRM" not in r["labels"]:
                r["labels"].append("TO CONFIRM")
            r["to_confirm"] = True
        if (r["clause_id"] in internal or any(re.search(f, r["rule_text"] or "", re.I) for f in INTERNAL_FORMS))                 and "internal-policy-only" not in r["labels"]:
            r["labels"].append("internal-policy-only")
    return ex


def plain_units(blocks, code, fmt):
    """Documents with no clause numbers at all: each heading starts a section and every paragraph under it is a
    clause, numbered in order (the numbers are generated and marked as such). Tables belong to the clause above."""
    paras = []
    for k, v in blocks:
        if k == "p" and FOOTER.search(v) and len(v) < 140:
            continue
        if (k == "p" and fmt == "pdf" and paras and paras[-1][0] == "p" and not paras[-1][1].endswith(TERMINAL)
                and not LIST_START.match(v) and not heading_like(v)):
            paras[-1] = ("p", paras[-1][1] + " " + v)
            continue
        paras.append((k, v))
    units, sec, n, cur, stopped = [], 0, 0, None, False
    for i, (k, v) in enumerate(paras):
        nxt = paras[i + 1] if i + 1 < len(paras) else None
        if k == "t":
            if sec and not stopped:
                if cur is None:
                    n += 1
                    cur = Unit(str(sec), f"{sec}.{n}")
                    units.append(cur)
                cur.tables.append(v)
            continue
        starts_section = (heading_like(v) and nxt is not None and
                          (nxt[0] == "t" or nxt[1].endswith(TERMINAL) or LIST_START.match(nxt[1])) and
                          not re.search(r"\bversion\b|" + re.escape(code), v, re.I))
        if STOP.match(v):
            stopped = True
            continue
        if starts_section:
            sec, n, cur, stopped = sec + 1, 0, None, False
            title = RD.strip_marks(v).strip()
            units.append(("title", str(sec), title))
            continue
        if not sec or stopped:
            continue                                            # cover page before the first heading
        if LIST_START.match(v) and cur is not None:
            cur.lines.append(v)
            continue
        n += 1
        cur = Unit(str(sec), f"{sec}.{n}")
        cur.lines.append(v)
        cur.generated = True
        units.append(cur)
    titles = {u[1]: u[2] for u in units if isinstance(u, tuple)}
    out = [u for u in units if not isinstance(u, tuple)]
    for u in out:
        u.title = titles.get(u.sec)
        u.generated = True
    return out


def extract(blocks, code, fmt):
    """Rule rows for a non-canonical layout, or None when the document uses the original layout (reader.Extractor)."""
    mode = layout_of(blocks, code)
    if mode == "canonical":
        return None, mode
    if mode is None:
        units = plain_units(blocks, code, fmt)
        if not units:
            return None, mode
        ex = build_rows(units, code)
        for r in ex.rows:
            r["rule_data"] = dict(r.get("rule_data") or {}, number_generated=True)
        return ex, "plain"
    units = register_units(blocks, code) if mode == "register" else paragraph_units(blocks, code, mode, fmt)
    return build_rows(units, code), mode


# ------------------------------------------------------------------ check (any format, any layout)
def check(rows, blocks):
    """Every stored rule text must be found in the document word for word (tables cell by cell)."""
    doc = re.sub(r"\s+", " ", " ".join(t for t in texts_of(blocks) if not (FOOTER.search(t) and len(t) < 140))).lower()
    doc_cells = re.sub(r"\s+", " ", " ".join(c for k, v in blocks if k == "t" for r in v for c in r)).lower()
    errors = []
    for r in rows:
        for piece in re.split(r"\n| \| ", r["rule_text"] or ""):
            p = re.sub(r"\s+", " ", piece).strip().lower()
            if len(p) > 3 and p not in doc and p not in doc_cells:
                errors.append((r["clause_id"], "text not found in the file: " + piece[:120]))
    return errors
