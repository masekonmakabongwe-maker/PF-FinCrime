"""CFDM_read_policy_document - Purple Fabric custom function (one file, standard library only).

Reads an uploaded rules / policy document completely and in order, and returns every clause, paragraph,
list, box and table as ready-made rows for the Rules Ingestion agent, which stores them with CFDM_DB_PF.
The wording is copied character for character from the file; nothing is summarised, guessed or added.

File types (detected from the file content, not the name)
  .docx  Word 2007+      exact
  .doc   Word 97-2003    exact (text, paragraphs, table cells and rows from the binary format)
  .pdf   PDF with text   best effort: lines, paragraphs and tables are rebuilt from positions on the page
                         (output "exact": false - run the review script before approval). Scanned PDFs are refused.

Inputs
  file           the uploaded file: base64 text, a data: URL, an http(s) link, a JSON object holding one of these
                 (content / data / base64 / file / url / value), or a file path on the server.
  document_code  optional, for example RI-IN, CFP-SA, SR, DT-UK. Read from the document when empty.
  batch          optional. Empty = overview (document facts, outline of every printed number, counts).
                 "rules:N" (or just N) = rules batch N as one JSON array ready for the RULES_JSON placeholder.
                 "templates:N" = templates batch N for TEMPLATES_JSON.  "all" = everything at once.
Outputs
  output         JSON text.   summary   one or two lines of plain text.
"""
import base64
import io
import json
import re
import struct
import zipfile
import zlib
from xml.etree import ElementTree as ET

VERSION = "2.5.1"
# Uploaded documents are read from Supabase Storage when only a file name / path is passed (for example
# "INDIA/Regulatory-Instruments.docx"). Paste the service_role key here in Purple Fabric only - never commit it.
SUPABASE_URL = "https://fosghrkebvjudcacraoy.supabase.co"
SUPABASE_SERVICE_KEY = ""
STORAGE_BUCKET = "PF_Fincrime_Bucket"
REGION_FOLDERS = {"IN": "INDIA", "UK": "UK", "SA": "SA"}
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
RULES_PER_BATCH = 20
TEMPLATES_PER_BATCH = 5
MARKERS = ["TO CONFIRM", "VERIFIED", "SIMPLIFIED", "internal-policy-only"]
ANY_CID = r"\b(?:CFP|RI|SR|DT)(?:-(?:IN|UK|SA))?-[0-9A-Z]+(?:\.[0-9A-Z]+|\([a-z]\))*"
LIST_ITEM = r"^(•|\d+\.\s|[a-z]\)\s)"
TOPICS = [
    ("scope", ["purpose", "scope", "definitions", "how to use"]),
    ("authority", ["roles", "authority"]),
    ("shadow_credit", ["shadow reversal", "shadow credit", "refund", "provisional"]),
    ("recognition", ["recognition", "deflection"]),
    ("determination", ["determination"]),
    ("communication", ["communication"]),
    ("vulnerability", ["vulnerability"]),
    ("recovery", ["recovery", "counterparty", "recall"]),
    ("containment", ["containment"]),
    ("escalation", ["escalation", "silence", "gaps"]),
    ("to_confirm", ["clauses to confirm", "items to confirm", "clauses requiring confirmation"]),
    ("aml_reporting", ["suspicious transaction", "money laundering", "pmla", "poca", "fic act", "str", "sar"]),
    ("complaints", ["ombudsman", "ombud", "complaint", "disp"]),
    ("output_schema", ["output record", "minimum output"]),
    ("statuses", ["obligation statuses"]),
    ("liability", ["framework", "liability", "unauthorised transactions", "consumer credit act",
                   "payment services regulations"]),
    ("quick_reference", ["quick reference"]),
    ("sources", ["sources"]),
    ("other_instruments", ["other instruments", "cybercrimes act", "popia", "joint standard"]),
]
DOC_TYPES = {"CFP": "card_fraud_policy", "RI": "regulatory_instruments", "SR": "scheme_dispute_rules",
             "DT": "document_templates"}


# ------------------------------------------------------------------ text helpers
def norm(s):
    return re.sub(r"\s+", " ", (s or "").replace(" ", " ")).strip()


def strip_marks(t):
    t = re.sub(r"[✅⚠▣]", "", t or "")
    t = re.sub(r"\s*[—·-]?\s*(TO CONFIRM|VERIFIED|SIMPLIFIED)(\s*\([^)]*\))?", "", t)
    return norm(t.strip(" ·—"))


def has_marker(m, text):
    """A printed marker. internal-policy-only counts only as the bracketed marker [internal-policy-only]; the bare
    words are also an obligation status value (owed / not-owed / ... / internal-policy-only), not a label."""
    text = text or ""
    return ("[" + m + "]" in text) if m == "internal-policy-only" else (m in text)


def markers_in(text):
    return [m for m in MARKERS if has_marker(m, text)]


def is_list_item(t):
    return bool(re.match(LIST_ITEM, t or ""))


def is_heading(text, nxt):
    """A short line without a full stop that introduces what follows (not a list item, not JSON)."""
    if (not text or len(text.split()) > 14 or text.endswith((".", ":", ";", ",", "}", "{"))
            or text.startswith(("•", "{", '"'))):
        return False
    if re.match(r"^(\d+|[a-z])[.)]\s", text):
        return False
    if nxt is not None and nxt[0] == "p" and is_list_item(nxt[1]):
        return False
    return True


# ------------------------------------------------------------------ reading the .docx
def run_text(r):
    out = []
    for ch in r:
        t = ch.tag
        if t == W + "t":
            out.append(ch.text or "")
        elif t in (W + "tab", W + "ptab"):
            out.append("\t")
        elif t == W + "br":
            if ch.get(W + "type") in (None, "textWrapping"):
                out.append("\n")
        elif t == W + "cr":
            out.append("\n")
        elif t == W + "noBreakHyphen":
            out.append("-")
    return "".join(out)


def para_text(p):
    """Text of a paragraph: its runs, and runs inside hyperlinks, inserts, smart tags, fields and content controls."""
    out = []
    for ch in p:
        t = ch.tag
        if t == W + "r":
            out.append(run_text(ch))
        elif t in (W + "hyperlink", W + "ins", W + "smartTag", W + "fldSimple", W + "customXml"):
            out.append(para_text(ch))
        elif t == W + "sdt":
            for c in ch:
                if c.tag == W + "sdtContent":
                    out.append(para_text(c))
    return "".join(out)


def cell_lines(tc):
    lines = []
    for p in tc:
        if p.tag == W + "p":
            for x in para_text(p).split("\n"):
                x = norm(x)
                if x:
                    lines.append(x)
    return "\n".join(lines)


def table_rows(tbl):
    rows, above = [], {}
    for tr in tbl:
        if tr.tag != W + "tr":
            continue
        cells, col, now = [], 0, {}
        for tc in tr:
            if tc.tag != W + "tc":
                continue
            span, vmerge = 1, None
            for pr in tc:
                if pr.tag == W + "tcPr":
                    for x in pr:
                        if x.tag == W + "gridSpan":
                            span = int(x.get(W + "val") or "1")
                        elif x.tag == W + "vMerge":
                            vmerge = x.get(W + "val") or "continue"
            text = above.get(col, "") if vmerge == "continue" else cell_lines(tc)
            cells.append(text)
            for k in range(span):
                now[col + k] = text
            col += span
        above = now
        rows.append(cells)
    return rows


def body_blocks(body):
    blocks = []
    for el in body:
        t = el.tag
        if t == W + "p":
            x = norm(para_text(el))
            if x:
                blocks.append(("p", x))
        elif t == W + "tbl":
            blocks.append(("t", table_rows(el)))
        elif t == W + "sdt":
            for c in el:
                if c.tag == W + "sdtContent":
                    blocks += body_blocks(c)
    return blocks


# Security fix F18 (zip bomb): a 4 MB upload can unpack to gigabytes. The sizes the zip declares are
# checked before anything is unpacked, and every read is capped again, so a file that lies is stopped too.
MAX_UNPACKED = 64 * 1024 * 1024          # all parts of a .docx together
MAX_PART = 32 * 1024 * 1024              # one part (word/document.xml) or one PDF stream
MAX_PDF_INFLATED = 128 * 1024 * 1024     # all PDF streams of one file together


def safe_zip(data):
    z = zipfile.ZipFile(io.BytesIO(data))
    infos = z.infolist()
    if len(infos) > 2000 or sum(i.file_size for i in infos) > MAX_UNPACKED:
        raise ValueError("the document unpacks to far more than a policy document can be; it was refused")
    return z


def zip_part(z, name):
    with z.open(name) as f:
        out = f.read(MAX_PART + 1)
    if len(out) > MAX_PART:
        raise ValueError("a part of the document is too large to read; it was refused")
    return out


def read_docx(data):
    z = safe_zip(data)
    root = ET.fromstring(zip_part(z, "word/document.xml"))
    body = root.find(W + "body")
    return body_blocks(body if body is not None else root)


# ------------------------------------------------------------------ reading a .pdf (best effort)
# Text, fonts and positions are read from the page content; lines and paragraphs are rebuilt from positions and
# tables from their drawn borders. Scanned (image-only) PDFs have no text and are reported as unreadable.
PDF_WS = b" \t\r\n\x0c\x00"
PDF_END = b" \t\r\n\x0c\x00/[]()<>{}%"
GLYPHS = {"space": " ", "hyphen": "-", "minus": "-", "endash": "–", "emdash": "—", "quoteright": "’",
          "quoteleft": "‘", "quotedblleft": "“", "quotedblright": "”", "quotesingle": "'", "quotedbl": '"',
          "bullet": "•", "periodcentered": "·", "middot": "·", "ellipsis": "…", "rupee": "₹", "sterling": "£",
          "nbspace": " ", "fi": "fi", "fl": "fl", "ff": "ff", "ffi": "ffi", "ffl": "ffl", "comma": ",",
          "period": ".", "colon": ":", "semicolon": ";", "parenleft": "(", "parenright": ")", "slash": "/",
          "ampersand": "&", "percent": "%", "zero": "0", "one": "1", "two": "2", "three": "3", "four": "4",
          "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9", "bracketleft": "[",
          "bracketright": "]", "underscore": "_", "equal": "=", "greater": ">", "less": "<", "plus": "+",
          "numbersign": "#", "question": "?", "exclam": "!", "at": "@", "dollar": "$", "asterisk": "*",
          "checkmark": "✓", "arrowright": "→"}


def pdf_ws(d, i):
    n = len(d)
    while i < n and (d[i] in PDF_WS or d[i] == 37):
        if d[i] == 37:                                  # % comment to end of line
            j = i
            while j < n and d[j] not in b"\r\n":
                j += 1
            i = j
        else:
            i += 1
    return i


def hex_bytes(h):
    """Hex digits -> bytes (written out: the built-in hex method is not allowed in Purple Fabric). An odd last digit counts as d0."""
    h = re.sub(rb"[^0-9A-Fa-f]", b"", h)
    if len(h) % 2:
        h += b"0"
    return bytes([int(h[k:k + 2], 16) for k in range(0, len(h), 2)])


def name_hex(m):
    return bytes([int(m.group(1), 16)])


def pdf_literal(d, i):
    """Literal string starting at '('; returns (bytes, index after ')')."""
    out, depth, i, n = bytearray(), 1, i + 1, len(d)
    esc = {110: 10, 114: 13, 116: 9, 98: 8, 102: 12, 40: 40, 41: 41, 92: 92}
    while i < n and depth > 0:
        c = d[i]
        if c == 92 and i + 1 < n:
            c2 = d[i + 1]
            if c2 in esc:
                out.append(esc[c2])
                i += 2
            elif 48 <= c2 <= 55:
                m = re.match(rb"[0-7]{1,3}", d[i + 1:i + 4])
                out.append(int(m.group(0), 8) & 255)
                i += 1 + len(m.group(0))
            elif c2 in b"\r\n":
                i += 3 if d[i + 1:i + 3] == b"\r\n" else 2
            else:
                out.append(c2)
                i += 2
            continue
        if c == 40:
            depth += 1
        elif c == 41:
            depth -= 1
            if depth == 0:
                return bytes(out), i + 1
        out.append(c)
        i += 1
    return bytes(out), i


def pdf_value(d, i):
    """Parse one PDF object at d[i]. Names -> str, strings -> bytes, references -> ('R', n)."""
    i = pdf_ws(d, i)
    if i >= len(d):
        return None, i
    c = d[i]
    if d[i:i + 2] == b"<<":
        i, out = i + 2, {}
        while True:
            i = pdf_ws(d, i)
            if i >= len(d) or d[i:i + 2] == b">>":
                return out, i + 2
            k, i = pdf_value(d, i)
            v, i = pdf_value(d, i)
            if isinstance(k, str):
                out[k] = v
    if c == 91:                                         # [
        i, out = i + 1, []
        while True:
            i = pdf_ws(d, i)
            if i >= len(d) or d[i] == 93:
                return out, i + 1
            v, i = pdf_value(d, i)
            out.append(v)
    if c == 40:
        return pdf_literal(d, i)
    if c == 60:                                         # <hex>
        j = d.find(b">", i)
        h = re.sub(rb"[^0-9A-Fa-f]", b"", d[i + 1:j])
        if len(h) % 2:
            h += b"0"
        return hex_bytes(h), j + 1
    if c == 47:                                         # /Name
        j = i + 1
        while j < len(d) and d[j] not in PDF_END:
            j += 1
        return re.sub(rb"#([0-9A-Fa-f]{2})", name_hex, d[i + 1:j]).decode("latin-1"), j
    m = re.match(rb"(\d+)\s+(\d+)\s+R(?![A-Za-z])", d[i:i + 32])
    if m:
        return ("R", int(m.group(1))), i + m.end()
    m = re.match(rb"[+-]?(\d+\.?\d*|\.\d+)", d[i:i + 32])
    if m:
        t = m.group(0)
        return (float(t) if b"." in t else int(t)), i + m.end()
    j = i
    while j < len(d) and d[j] not in PDF_END:
        j += 1
    word = d[i:j].decode("latin-1")
    if j == i:
        return None, i + 1
    return {"true": True, "false": False, "null": None}.get(word, word), j


class Pdf:
    def __init__(self, data):
        self.objs = {}
        for m in re.finditer(rb"(\d+)\s+(\d+)\s+obj\b", data):
            try:
                val, j = pdf_value(data, m.end())
            except Exception:
                continue
            raw = None
            k = pdf_ws(data, j)
            if data[k:k + 6] == b"stream":
                s = k + 6
                s += 2 if data[s:s + 2] == b"\r\n" else (1 if data[s:s + 1] in (b"\n", b"\r") else 0)
                ln = val.get("Length") if isinstance(val, dict) else None
                if isinstance(ln, int) and data[s + ln:s + ln + 20].lstrip().startswith(b"endstream"):
                    raw = data[s:s + ln]
                else:
                    e = data.find(b"endstream", s)
                    raw = data[s:e if e >= 0 else len(data)].rstrip(b"\r\n")
            self.objs[int(m.group(1))] = (val, raw)
        for num in list(self.objs):                     # objects packed in object streams (PDF 1.5+)
            val, raw = self.objs[num]
            if isinstance(val, dict) and val.get("Type") == "ObjStm" and raw is not None:
                dec = self.decode(val, raw)
                first = int(val.get("First") or 0)
                nums = [int(x) for x in re.findall(rb"\d+", dec[:first])]
                for k in range(0, len(nums) - 1, 2):
                    if nums[k] not in self.objs:
                        try:
                            v, j = pdf_value(dec, first + nums[k + 1])
                            self.objs[nums[k]] = (v, None)
                        except Exception:
                            pass

    def get(self, v):
        seen = 0
        while isinstance(v, tuple) and len(v) == 2 and v[0] == "R" and seen < 20:
            v = self.objs.get(v[1], (None, None))[0]
            seen += 1
        return v

    def stream(self, v):
        """Decoded stream of an indirect reference (or b'')."""
        if isinstance(v, tuple) and v[0] == "R" and v[1] in self.objs:
            val, raw = self.objs[v[1]]
            if raw is not None:
                return self.decode(val, raw)
        return b""

    def decode(self, val, raw):
        f = self.get(val.get("Filter")) if isinstance(val, dict) else None
        filters = f if isinstance(f, list) else ([f] if f else [])
        for name in filters:
            name = self.get(name)
            if name in ("FlateDecode", "Fl"):
                out = zlib.decompressobj().decompress(raw, MAX_PART + 1)    # also reads a cut-off stream, as before
                self.inflated = getattr(self, "inflated", 0) + len(out)
                if len(out) > MAX_PART or self.inflated > MAX_PDF_INFLATED:
                    raise ValueError("the PDF unpacks to far more than a policy document can be; it was refused")   # F18
                raw = out
            elif name in ("ASCIIHexDecode", "AHx"):
                h = re.sub(rb"[^0-9A-Fa-f]", b"", raw.split(b">")[0])
                raw = hex_bytes(h)
            elif name in ("ASCII85Decode", "A85"):
                raw = base64.a85decode(raw.strip().replace(b"<~", b"").split(b"~>")[0])
            elif name in ("LZWDecode", "LZW"):
                raw = lzw_decode(raw)
            else:
                return b""                              # images (DCT, JPX, CCITT ...) are not needed
        return raw

    def pages(self):
        root = None
        for num in sorted(self.objs):
            v = self.objs[num][0]
            if isinstance(v, dict) and v.get("Type") == "Catalog":
                root = v
        out = []
        if root is not None:
            self.walk(self.get(root.get("Pages")), {}, out, 0)
        if not out:
            for num in sorted(self.objs):
                v = self.objs[num][0]
                if isinstance(v, dict) and v.get("Type") == "Page":
                    out.append((v, {"Resources": v.get("Resources"), "MediaBox": v.get("MediaBox")}))
        return out

    def walk(self, node, inherited, out, depth):
        if not isinstance(node, dict) or depth > 50:
            return
        inh = dict(inherited)
        for k in ("Resources", "MediaBox"):
            if node.get(k) is not None:
                inh[k] = node.get(k)
        if node.get("Type") == "Page" or (node.get("Kids") is None and node.get("Contents") is not None):
            out.append((node, inh))
            return
        for kid in self.get(node.get("Kids")) or []:
            self.walk(self.get(kid), inh, out, depth + 1)


def lzw_decode(data):
    table = [bytes([k]) for k in range(256)] + [b"", b""]
    out, bits, nbits, prev, width = bytearray(), 0, 0, None, 9
    for byte in data:
        bits = (bits << 8) | byte
        nbits += 8
        while nbits >= width:
            nbits -= width
            code = (bits >> nbits) & ((1 << width) - 1)
            if code == 256:
                table, width, prev = table[:258], 9, None
                continue
            if code == 257:
                return bytes(out)
            if prev is None:
                entry = table[code]
            elif code < len(table):
                entry = table[code]
                table.append(prev + entry[:1])
            else:
                entry = prev + prev[:1]
                table.append(entry)
            out += entry
            prev = entry
            if len(table) >= (1 << width) - 1 and width < 12:
                width += 1
    return bytes(out)


def utf16(b):
    if len(b) % 2:
        b += b"\x00"
    return b.decode("utf-16-be", "replace")


class PdfFont:
    def __init__(self, pdf, fd):
        fd = pdf.get(fd) or {}
        self.two = fd.get("Subtype") == "Type0"
        self.map, self.widths, self.dw = {}, {}, 1000 if self.two else 500
        cm = pdf.stream(fd.get("ToUnicode"))
        if cm:
            self.read_cmap(cm)
        if self.two:
            desc = pdf.get((pdf.get(fd.get("DescendantFonts")) or [None])[0]) or {}
            self.dw = desc.get("DW") or 1000
            w, k = pdf.get(desc.get("W")) or [], 0
            while k < len(w):
                first = pdf.get(w[k])
                nxt = pdf.get(w[k + 1]) if k + 1 < len(w) else None
                if isinstance(nxt, list):
                    for j, x in enumerate(nxt):
                        self.widths[first + j] = pdf.get(x)
                    k += 2
                else:
                    for c in range(int(first), int(nxt or first) + 1):
                        self.widths[c] = pdf.get(w[k + 2]) if k + 2 < len(w) else self.dw
                    k += 3
        else:
            first = pdf.get(fd.get("FirstChar")) or 0
            for j, x in enumerate(pdf.get(fd.get("Widths")) or []):
                self.widths[first + j] = pdf.get(x)
            desc = pdf.get(fd.get("FontDescriptor")) or {}
            self.dw = pdf.get(desc.get("MissingWidth")) or 500
            enc = pdf.get(fd.get("Encoding"))
            self.base = "mac_roman" if enc == "MacRomanEncoding" else "cp1252"
            if isinstance(enc, dict):
                self.base = "mac_roman" if enc.get("BaseEncoding") == "MacRomanEncoding" else "cp1252"
                code = 0
                for item in pdf.get(enc.get("Differences")) or []:
                    item = pdf.get(item)
                    if isinstance(item, (int, float)):
                        code = int(item)
                    elif isinstance(item, str):
                        if code not in self.map:
                            self.map[code] = glyph_text(item)
                        code += 1

    def read_cmap(self, text):
        for block in re.findall(rb"begincodespacerange(.*?)endcodespacerange", text, re.S):
            if re.search(rb"<[0-9A-Fa-f]{4}>", block):
                self.two = True
        for block in re.findall(rb"beginbfchar(.*?)endbfchar", text, re.S):
            for a, b in re.findall(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>", block):
                self.map[int(a, 16)] = utf16(hex_bytes(b) if len(b) % 2 == 0 else b"")
        for block in re.findall(rb"beginbfrange(.*?)endbfrange", text, re.S):
            for a, b, rest in re.findall(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\[[^\]]*\]|<[0-9A-Fa-f]*>)", block):
                lo, hi = int(a, 16), int(b, 16)
                if rest.startswith(b"["):
                    for j, it in enumerate(re.findall(rb"<([0-9A-Fa-f]*)>", rest)):
                        self.map[lo + j] = utf16(hex_bytes(it))
                else:
                    base = int(rest[1:-1] or b"0", 16)
                    size = max(2, (len(rest) - 2) // 2)
                    for j in range(min(hi - lo + 1, 65536)):
                        self.map[lo + j] = utf16((base + j).to_bytes(size, "big"))

    def codes(self, s):
        if self.two:
            return [(s[k] << 8) | (s[k + 1] if k + 1 < len(s) else 0) for k in range(0, len(s), 2)]
        return list(s)

    def text(self, code):
        if code in self.map:
            return self.map[code]
        if self.two:
            return ""
        return bytes([code]).decode(self.base, "replace")

    def width(self, code):
        w = self.widths.get(code)
        return float(w if isinstance(w, (int, float)) else self.dw) / 1000.0


def glyph_text(name):
    if name in GLYPHS:
        return GLYPHS[name]
    m = re.fullmatch(r"uni([0-9A-Fa-f]{4})", name)
    if m:
        return chr(int(m.group(1), 16))
    if len(name) == 1:
        return name
    return ""


def mat(a, b):
    return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2],
            a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]]


def pdf_ops(d):
    """Tokenise a content stream into (operator, operands)."""
    ops, args, i, n = [], [], 0, len(d)
    while i < n:
        i = pdf_ws(d, i)
        if i >= n:
            continue
        c = d[i]
        if c in b"/(<[" or (c == 60):
            v, i = pdf_value(d, i)
            args.append(v)
            continue
        m = re.match(rb"[+-]?(\d+\.?\d*|\.\d+)", d[i:i + 32])
        if m and c in b"+-.0123456789":
            t = m.group(0)
            args.append(float(t))
            i += m.end()
            continue
        j = i
        while j < n and d[j] not in PDF_END:
            j += 1
        if j == i:
            i += 1
            continue
        op = d[i:j].decode("latin-1")
        i = j
        if op == "BI":                                  # inline image: skip its binary data
            k = d.find(b"ID", i)
            e = d.find(b"EI", k + 3)
            while e > 0 and not (d[e - 1:e] in (b" ", b"\n", b"\r") and (e + 2 >= n or d[e + 2] in PDF_WS)):
                e = d.find(b"EI", e + 2)
            i = e + 2 if e > 0 else n
            args = []
            continue
        ops.append((op, args))
        args = []
    return ops


def pdf_page(pdf, page, inh, fonts):
    """Text chunks and drawn segments of one page, in page coordinates."""
    res = pdf.get(inh.get("Resources")) or {}
    fdict = pdf.get(res.get("Font")) or {}
    contents = pdf.get(page.get("Contents"))
    refs = contents if isinstance(contents, list) else [page.get("Contents")]
    data = b"\n".join(pdf.stream(r) for r in refs)
    chunks, segs, marks, curve = [], [], [], False
    ctm, stack = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], []
    tm = tlm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]
    font, size, tc, tw, th, tl, rise = None, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0
    fill_white, stroke_white = False, False
    path, cur = [], None
    for op, a in pdf_ops(data):
        if op == "q":
            stack.append((ctm, font, size, tc, tw, th, tl, rise, fill_white, stroke_white))
        elif op == "Q" and stack:
            ctm, font, size, tc, tw, th, tl, rise, fill_white, stroke_white = stack.pop()
        elif op == "cm" and len(a) == 6:
            ctm = mat([float(x) for x in a], ctm)
        elif op == "BT":
            tm = tlm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]
        elif op == "Tf" and len(a) == 2:
            key = a[0]
            ref = fdict.get(key) if isinstance(fdict, dict) else None
            cache = str(ref)
            if cache not in fonts:
                fonts[cache] = PdfFont(pdf, ref)
            font, size = fonts[cache], float(a[1])
        elif op in ("Td", "TD") and len(a) == 2:
            tlm = mat([1.0, 0.0, 0.0, 1.0, float(a[0]), float(a[1])], tlm)
            tm = tlm
            if op == "TD":
                tl = -float(a[1])
        elif op == "Tm" and len(a) == 6:
            tm = tlm = [float(x) for x in a]
        elif op == "T*":
            tlm = mat([1.0, 0.0, 0.0, 1.0, 0.0, -tl], tlm)
            tm = tlm
        elif op == "Tc" and a:
            tc = float(a[0])
        elif op == "Tw" and a:
            tw = float(a[0])
        elif op == "Tz" and a:
            th = float(a[0]) / 100.0
        elif op == "TL" and a:
            tl = float(a[0])
        elif op == "Ts" and a:
            rise = float(a[0])
        elif op in ("Tj", "TJ", "'", '"') and font is not None:
            if op in ("'", '"'):
                if op == '"' and len(a) == 3:
                    tw, tc = float(a[0]), float(a[1])
                tlm = mat([1.0, 0.0, 0.0, 1.0, 0.0, -tl], tlm)
                tm = tlm
            items = a[-1] if (op == "TJ" and a and isinstance(a[-1], list)) else [a[-1] if a else b""]
            buf, start = "", None
            for it in items:
                if isinstance(it, (int, float)):
                    shift = -float(it) / 1000.0 * size * th
                    if abs(shift) > 0.18 * size and buf:
                        chunks.append(text_chunk(buf, start, tm, ctm, size, rise))
                        buf, start = "", None
                    tm = mat([1.0, 0.0, 0.0, 1.0, shift, 0.0], tm)
                    continue
                if not isinstance(it, bytes):
                    continue
                for code in font.codes(it):
                    if start is None:
                        start = tm
                    buf += font.text(code)
                    adv = (font.width(code) * size + tc + (tw if (code == 32 and not font.two) else 0.0)) * th
                    tm = mat([1.0, 0.0, 0.0, 1.0, adv, 0.0], tm)
            if buf:
                chunks.append(text_chunk(buf, start, tm, ctm, size, rise))
        elif op in ("g", "rg", "k", "sc", "scn"):
            fill_white = bool(a) and all(isinstance(x, float) and (x >= 0.99 if op != "k" else x <= 0.01) for x in a)
        elif op in ("G", "RG", "K", "SC", "SCN"):
            stroke_white = bool(a) and all(isinstance(x, float) and (x >= 0.99 if op != "K" else x <= 0.01) for x in a)
        elif op == "m" and len(a) == 2:
            cur = (float(a[0]), float(a[1]))
            path.append([cur])
        elif op == "l" and len(a) == 2 and path:
            cur = (float(a[0]), float(a[1]))
            path[-1].append(cur)
        elif op == "re" and len(a) == 4:
            x, y, w, h = [float(v) for v in a]
            path.append([(x, y), (x + w, y), (x + w, y + h), (x, y + h), (x, y)])
        elif op in ("c", "v", "y") and len(a) >= 4 and path:
            curve = True
            for k in range(0, len(a) - 1, 2):
                path[-1].append((float(a[k]), float(a[k + 1])))
        elif op in ("S", "s", "f", "F", "f*", "B", "B*", "b", "b*"):
            white = stroke_white if op in ("S", "s") else fill_white
            pts_all = [(p[0] * ctm[0] + p[1] * ctm[2] + ctm[4], p[0] * ctm[1] + p[1] * ctm[3] + ctm[5])
                       for poly in path for p in poly]
            if pts_all and op not in ("S", "s") and not white:   # a small filled shape: a drawn list bullet
                bx0, bx1 = min(p[0] for p in pts_all), max(p[0] for p in pts_all)
                by0, by1 = min(p[1] for p in pts_all), max(p[1] for p in pts_all)
                if 0.5 < bx1 - bx0 <= 7 and 0.5 < by1 - by0 <= 7:
                    marks.append(((bx0 + bx1) / 2, (by0 + by1) / 2))
            if curve:
                path, curve = [], False
            if not white:
                for poly in path:
                    pts = [(p[0] * ctm[0] + p[1] * ctm[2] + ctm[4], p[0] * ctm[1] + p[1] * ctm[3] + ctm[5]) for p in poly]
                    for k in range(len(pts) - 1):
                        segs.append((pts[k], pts[k + 1]))
                    if len(pts) == 4 and op not in ("S",):
                        segs.append((pts[-1], pts[0]))
            path = []
        elif op == "n":
            path, curve = [], False
    return chunks, segs, marks


def text_chunk(text, start, end, ctm, size, rise):
    s = mat([1.0, 0.0, 0.0, 1.0, 0.0, rise], mat(start, ctm))
    e = mat(end, ctm)
    scale = (abs(s[2] * s[2] + s[3] * s[3])) ** 0.5
    return {"text": text, "x0": s[4], "x1": e[4], "y": s[5], "size": abs(size * scale) or 1.0}


def segments_to_tables(segs):
    """Rectangles of drawn borders -> list of tables (bbox, row y lines, column x lines, vertical segments)."""
    hs, vs = [], []
    for p, q in segs:
        if abs(p[1] - q[1]) <= 1.5 and abs(p[0] - q[0]) > 3:
            hs.append((min(p[0], q[0]), max(p[0], q[0]), (p[1] + q[1]) / 2))
        elif abs(p[0] - q[0]) <= 1.5 and abs(p[1] - q[1]) > 3:
            vs.append(((p[0] + q[0]) / 2, min(p[1], q[1]), max(p[1], q[1])))
    items = [("h", h) for h in hs] + [("v", v) for v in vs]
    parent = list(range(len(items)))

    def find(k):
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k
    for a in range(len(items)):
        for b in range(a + 1, len(items)):
            ta, sa = items[a]
            tb, sb = items[b]
            if ta == tb:
                continue
            h, v = (sa, sb) if ta == "h" else (sb, sa)
            if h[0] - 2 <= v[0] <= h[1] + 2 and v[1] - 2 <= h[2] <= v[2] + 2:
                parent[find(a)] = find(b)
    groups = {}
    for k in range(len(items)):
        groups.setdefault(find(k), []).append(items[k])
    tables = []
    for g in groups.values():
        gh = [s for t, s in g if t == "h"]
        gv = [s for t, s in g if t == "v"]
        if len(gv) < 2 or not gh and len(gv) < 2:
            continue
        hy = [h[2] for h in gh]
        vtop, vbot = max(v[2] for v in gv), min(v[1] for v in gv)
        open_top = not hy or vtop > max(hy) + 2.5          # a box cut by a page break has no top / bottom line
        open_bottom = not hy or vbot < min(hy) - 2.5
        ys = cluster(sorted(hy + ([vtop] if open_top else []) + ([vbot] if open_bottom else []), reverse=True), 2.5)
        xs = cluster(sorted([v[0] for v in gv]), 2.5)
        if len(ys) < 2 or len(xs) < 2:
            continue
        tables.append({"x0": xs[0], "x1": xs[-1], "y0": ys[-1], "y1": ys[0], "ys": ys, "xs": xs, "vs": gv,
                       "open_top": open_top, "open_bottom": open_bottom})
    return tables


def cluster(values, tol):
    out = []
    for v in values:
        if not out or abs(v - out[-1]) > tol:
            out.append(v)
    return out


def chunk_lines(chunks):
    """Group chunks into text lines (top to bottom), joining pieces with a space where there is a visible gap."""
    lines = []
    for c in sorted(chunks, key=chunk_key):
        if lines and abs(lines[-1]["y"] - c["y"]) <= 0.35 * max(c["size"], lines[-1]["size"]):
            lines[-1]["parts"].append(c)
        else:
            lines.append({"y": c["y"], "size": c["size"], "parts": [c]})
    out = []
    for ln in lines:
        parts = sorted(ln["parts"], key=chunk_x)
        text, x1 = "", None
        for p in parts:
            gap = p["x0"] - x1 if x1 is not None else 0
            glued = text.endswith(("₹", "£", "$", "€", "(", "[", "{", "“", "‘")) or \
                p["text"].startswith((")", "]", "}", ",", ".", ";", ":", "”", "’")) or \
                (text.endswith(")") and p["text"].startswith("("))
            if text and gap > 0.22 * p["size"] and not glued and not text.endswith(" ") and not p["text"].startswith(" "):
                text += " "
            text += p["text"]
            x1 = p["x1"] if x1 is None else max(x1, p["x1"])
        if norm(text):
            out.append({"text": norm(text), "x0": parts[0]["x0"], "x1": x1, "y": ln["y"], "size": ln["size"]})
    return out


def chunk_key(c):
    return (-round(c["y"], 1), c["x0"])


def chunk_x(c):
    return c["x0"]


def join_wrapped(lines, right, width):
    """Visual lines of one text area -> paragraphs. A line continues the one above when the first word of the
    line would not have fitted at the end of the line above (the text wrapped); otherwise it starts a paragraph."""
    paras = []
    prev = None
    for ln in lines:
        new = prev is None
        if prev is not None:
            gap = prev["y"] - ln["y"]
            word = ln["text"].split(" ")[0]
            per_char = (ln["x1"] - ln["x0"]) / max(len(ln["text"]), 1)
            slack = right - 2 - prev["x1"]                      # room left at the end of the line above
            fits = slack >= 0.3 * ln["size"] + 1.2 * per_char * len(word)
            bullet = ln["text"].startswith("•") or bool(ln.get("bullet"))
            starts = bool(re.match(r"^(\d+\.\s|[a-z]\)\s|[A-Z]{2,3}(-[A-Z]{2})?-(\d|[A-Z]\b)|IF |ELSE|->)",
                                   ln["text"])) and slack >= 3 * per_char
            hyphen = bool(re.search(r"\S[-–—/]$", prev["text"]))   # broken right after a hyphen, dash or slash
            json_line = bool(re.match(r'^("[A-Za-z_]+":|[{}\[\]],?$)', ln["text"])) or prev["text"] in ("{", "[")
            clause_after_stop = gap < 0 and prev["text"].endswith((".", ":", ";")) and bool(
                re.match(r"^[A-Z]{2,3}(-[A-Z]{2})?-(\d|[A-Z]\b)", ln["text"]))
            closing = ln["text"][:1] in (")", "]", ".", ",", ";", ":")
            json_key = prev["text"].startswith('"') and prev["text"].endswith(":")
            far = width > 250 and slack > 0.3 * width           # a wide area: a line ending this early is a line end
            resized = abs(prev["size"] - ln["size"]) > 0.4      # a heading or a different text style
            new = (gap > 1.6 * max(prev["size"], ln["size"]) and gap > 0) or json_line or clause_after_stop or \
                resized or ((fits or starts or bullet or far) and not hyphen)
            new = new and not closing and not json_key
        if new:
            paras.append(ln["text"])
        elif re.search(r"\S[-–—/]$", paras[-1]) or paras[-1].endswith(("₹", "£", "$", "€", "(", "[", "{")) or \
                ln["text"][:1] in (")", "]", ".", ",", ";", ":"):
            paras[-1] += ln["text"]
        else:
            paras[-1] += " " + ln["text"]
        prev = ln
    return paras


def read_pdf(data):
    pdf = Pdf(data)
    pages = pdf.pages()
    if not pages:
        raise ValueError("no pages found in the PDF")
    fonts, page_items, all_lines = {}, [], []
    for page, inh in pages:
        chunks, segs, marks = pdf_page(pdf, page, inh, fonts)
        tables = segments_to_tables(segs)
        inside, outside = [], []
        for c in chunks:
            cx, cy = (c["x0"] + c["x1"]) / 2, c["y"] + 0.3 * c["size"]
            t = None
            for tb in tables:
                if tb["x0"] - 1 <= cx <= tb["x1"] + 1 and tb["y0"] - 1 <= cy <= tb["y1"] + 1:
                    t = tb
            if t is None:
                outside.append(c)
            else:
                t.setdefault("chunks", []).append(c)
        lines = chunk_lines(outside)
        for ln in lines:                                # a drawn bullet just left of the line starts a list item
            ln["bullet"] = any(0 < ln["x0"] - mx < 25 and abs(my - (ln["y"] + 0.3 * ln["size"])) < 0.6 * ln["size"]
                               for mx, my in marks)
        all_lines += lines
        page_items.append((lines, tables))
    if not all_lines and not any(t.get("chunks") for x, ts in page_items for t in ts):
        raise ValueError("the PDF has no readable text (it is probably a scanned image); upload a text PDF, "
                         ".docx or .doc")
    xs = sorted([ln["x1"] for ln in all_lines]) or [0]
    right = xs[int(len(xs) * 0.95) - 1 if len(xs) > 1 else 0]
    left = min([ln["x0"] for ln in all_lines] or [0])
    blocks, carry, last_table = [], [], None
    for lines, tables in page_items:
        events = [("l", ln["y"], ln) for ln in lines] + [("t", t["y1"], t) for t in tables]
        events.sort(key=event_key)
        first = True
        for kind, y, item in events:
            if kind == "l":
                carry.append(item)
                last_table = None
            else:
                blocks += [("p", p) for p in join_wrapped(carry, right, right - left)]
                rows = table_cells(item)
                cont = (first and not carry and last_table is not None and blocks and blocks[-1][0] == "t"
                        and rows and len(rows[0]) == len(blocks[-1][1][-1]))
                carry = []
                if rows and cont:                       # the same table continues on the next page
                    prev_rows = blocks[-1][1]
                    if last_table["open_bottom"] and item["open_top"]:
                        prev_rows[-1] = [(a + "\n" + b).strip("\n") for a, b in zip(prev_rows[-1], rows[0])]
                        rows = rows[1:]
                    prev_rows += rows
                elif rows:
                    blocks.append(("t", rows))
                last_table = item if rows else None
            first = False
    blocks += [("p", p) for p in join_wrapped(carry, right, right - left)]
    return [b for b in blocks if b[0] == "t" or norm(b[1])]


def event_key(e):
    return -e[1]


def table_cells(tb):
    ys, xs, vs = tb["ys"], tb["xs"], tb["vs"]
    chunks = tb.get("chunks", [])
    rows = []
    for r in range(len(ys) - 1):
        top, bot = ys[r], ys[r + 1]
        if top - bot < 3:
            continue
        mid = (top + bot) / 2
        bounds = [xs[0]]
        for x in xs[1:-1]:
            if any(abs(v[0] - x) <= 2.5 and v[1] - 1 <= mid <= v[2] + 1 for v in vs):
                bounds.append(x)
        bounds.append(xs[-1])
        cells = []
        for k in range(len(bounds) - 1):
            x0, x1 = bounds[k], bounds[k + 1]
            inc = [c for c in chunks if x0 - 1 <= (c["x0"] + c["x1"]) / 2 <= x1 + 1
                   and bot - 1 <= c["y"] + 0.3 * c["size"] <= top + 1]
            lines = chunk_lines(inc)
            cells.append("\n".join(join_wrapped(lines, x1 - 4, x1 - x0)))
        rows.append(cells)
    # a narrow empty column is a decoration (the coloured bar of a callout box), not a table column
    keep = []
    if rows and all(len(r) == len(rows[0]) for r in rows):
        widths = [xs[k + 1] - xs[k] for k in range(len(xs) - 1)] if len(xs) - 1 == len(rows[0]) else []
        for k in range(len(rows[0])):
            empty = all(not r[k] for r in rows)
            if not (empty and widths and widths[k] < 20):
                keep.append(k)
        if keep and len(keep) < len(rows[0]):
            rows = [[r[k] for k in keep] for r in rows]
    return [r for r in rows if any(r)]


# ------------------------------------------------------------------ reading a .doc (Word 97-2003 binary)
END_OF_CHAIN = 0xFFFFFFFA


def ole_streams(data):
    """Streams of an OLE compound file: {name: bytes}."""
    ssz = 1 << struct.unpack_from("<H", data, 30)[0]
    mssz = 1 << struct.unpack_from("<H", data, 32)[0]
    dir_start = struct.unpack_from("<I", data, 48)[0]
    cutoff = struct.unpack_from("<I", data, 56)[0]
    minifat_start = struct.unpack_from("<I", data, 60)[0]
    per = ssz // 4

    def sec(n):
        o = (n + 1) * ssz
        return data[o:o + ssz]
    fat_secs = [x for x in struct.unpack_from("<109I", data, 76) if x < END_OF_CHAIN]
    d, guard = struct.unpack_from("<I", data, 68)[0], 0
    while d < END_OF_CHAIN and guard < 100000:
        vals = struct.unpack("<%dI" % per, sec(d))
        fat_secs += [x for x in vals[:-1] if x < END_OF_CHAIN]
        d, guard = vals[-1], guard + 1
    fat = []
    for s in fat_secs:
        chunk = sec(s)
        if len(chunk) == ssz:
            fat += list(struct.unpack("<%dI" % per, chunk))

    def chain(start, table):
        out, seen = [], set()
        while start < END_OF_CHAIN and start < len(table) and start not in seen:
            seen.add(start)
            out.append(start)
            start = table[start]
        return out
    dirs = b"".join(sec(s) for s in chain(dir_start, fat))
    entries = []
    for o in range(0, len(dirs) - 127, 128):
        nlen = struct.unpack_from("<H", dirs, o + 64)[0]
        name = dirs[o:o + max(nlen - 2, 0)].decode("utf-16-le", "replace")
        entries.append((name, dirs[o + 66], struct.unpack_from("<I", dirs, o + 116)[0],
                        struct.unpack_from("<I", dirs, o + 120)[0]))
    root = [e for e in entries if e[1] == 5]
    ministream = b"".join(sec(s) for s in chain(root[0][2], fat)) if root else b""
    mraw = b"".join(sec(s) for s in chain(minifat_start, fat))
    minifat = list(struct.unpack("<%dI" % (len(mraw) // 4), mraw[:len(mraw) // 4 * 4]))
    out = {}
    for name, typ, start, size in entries:
        if typ != 2:
            continue
        if size < cutoff:
            buf = b"".join(ministream[s * mssz:(s + 1) * mssz] for s in chain(start, minifat))
        else:
            buf = b"".join(sec(s) for s in chain(start, fat))
        out[name] = buf[:size]
    return out


def sprm_size(sprm, grpprl, k):
    spra = (sprm >> 13) & 7
    if spra in (0, 1):
        return 1
    if spra in (2, 4, 5):
        return 2
    if spra == 3:
        return 4
    if spra == 7:
        return 3
    if sprm in (0xD608, 0xD606):                        # table definition: 2-byte length
        return 2 + struct.unpack_from("<H", grpprl, k)[0] - 1 if k + 2 <= len(grpprl) else len(grpprl) - k
    return 1 + (grpprl[k] if k < len(grpprl) else 0)


def papx_runs(wd, table, fc, lcb):
    """Paragraph property runs from the FKPs: list of (fc_start, fc_end, in_table, row_end)."""
    runs = []
    if lcb < 12:
        return runs
    n = (lcb - 4) // 8
    for j in range(n):
        pn = struct.unpack_from("<I", table, fc + (n + 1) * 4 + j * 4)[0] & 0x3FFFFF
        page = wd[pn * 512:pn * 512 + 512]
        if len(page) < 512:
            continue
        crun = page[511]
        rgfc = struct.unpack_from("<%dI" % (crun + 1), page, 0)
        for r in range(crun):
            boff = page[(crun + 1) * 4 + r * 13] * 2
            in_table, ttp = False, False
            if boff:
                cb = page[boff]
                if cb == 0:
                    grp = page[boff + 2:boff + 2 + 2 * page[boff + 1]]
                else:
                    grp = page[boff + 1:boff + 2 * cb]
                k = 2                                   # skip istd
                while k + 2 <= len(grp):
                    sprm = struct.unpack_from("<H", grp, k)[0]
                    size = sprm_size(sprm, grp, k + 2)
                    val = grp[k + 2] if k + 2 < len(grp) else 0
                    if sprm == 0x2416:
                        in_table = val == 1
                    elif sprm == 0x2417:
                        ttp = val == 1
                    k += 2 + size
            runs.append((rgfc[r], rgfc[r + 1], in_table, ttp))
    runs.sort()
    return runs


def read_doc(data):
    st = ole_streams(data)
    wd = st.get("WordDocument")
    if not wd:
        raise ValueError("the OLE file has no WordDocument stream (not a Word .doc)")
    ident, flags = struct.unpack_from("<H", wd, 0)[0], struct.unpack_from("<H", wd, 10)[0]
    if ident != 0xA5EC:
        raise ValueError("this .doc is from Word 6/95 or older and is not supported; save it as .docx")
    if flags & 0x0100:
        raise ValueError("the .doc file is password protected")
    table = st.get("1Table" if flags & 0x0200 else "0Table") or b""
    csw = struct.unpack_from("<H", wd, 32)[0]
    pos = 34 + csw * 2
    cslw = struct.unpack_from("<H", wd, pos)[0]
    ccp_text = struct.unpack_from("<I", wd, pos + 2 + 3 * 4)[0]
    base = pos + 2 + cslw * 4 + 2
    fc_clx, lcb_clx = struct.unpack_from("<II", wd, base + 33 * 8)
    fc_pap, lcb_pap = struct.unpack_from("<II", wd, base + 13 * 8)
    clx = table[fc_clx:fc_clx + lcb_clx]
    k, plc = 0, b""
    while k < len(clx):
        if clx[k] == 1:
            k += 3 + struct.unpack_from("<h", clx, k + 1)[0]
        elif clx[k] == 2:
            ln = struct.unpack_from("<I", clx, k + 1)[0]
            plc = clx[k + 5:k + 5 + ln]
            k = len(clx)
        else:
            k = len(clx)
    if not plc:
        raise ValueError("the .doc text table (piece table) was not found")
    n = (len(plc) - 4) // 12
    cps = struct.unpack_from("<%dI" % (n + 1), plc, 0)
    pieces, chars, cp_fc = [], [], []
    for j in range(n):
        fcv = struct.unpack_from("<I", plc, (n + 1) * 4 + j * 8 + 2)[0]
        packed = bool(fcv & 0x40000000)
        start = (fcv & 0x3FFFFFFF) // 2 if packed else fcv & 0x3FFFFFFF
        cnt = max(0, min(cps[j + 1], ccp_text) - cps[j])
        if cnt <= 0:
            continue
        raw = wd[start:start + (cnt if packed else 2 * cnt)]
        text = raw.decode("cp1252", "replace") if packed else raw.decode("utf-16-le", "replace")
        for c in range(len(text)):
            chars.append(text[c])
            cp_fc.append(start + (c if packed else 2 * c))
    runs = papx_runs(wd, table, fc_pap, lcb_pap)
    starts = [r[0] for r in runs]

    def props(fcx):
        lo, hi = 0, len(starts)
        while lo < hi:
            mid = (lo + hi) // 2
            if starts[mid] <= fcx:
                lo = mid + 1
            else:
                hi = mid
        if lo and runs[lo - 1][0] <= fcx < runs[lo - 1][1]:
            return runs[lo - 1][2], runs[lo - 1][3]
        return None, None
    blocks, rows, row, cell, cur, fields, prev_mark = [], [], [], [], [], [], ""
    for i in range(len(chars)):
        ch = chars[i]
        if ch == "\x13":
            fields.append("code")
            continue
        if ch == "\x14":
            if fields:
                fields[-1] = "result"
            continue
        if ch == "\x15":
            if fields:
                fields.pop()
            continue
        if any(f == "code" for f in fields):
            continue
        if ch in ("\r", "\x0c", "\x0e", "\x07"):
            in_table, ttp = props(cp_fc[i])
            text = "".join(cur)
            cur = []
            if ch == "\x07":
                if ttp is None:                         # no paragraph properties: a mark right after a mark ends a row
                    ttp = prev_mark == "\x07" and not text and not cell
                if ttp:
                    if row:
                        rows.append(row)
                    row = []
                else:
                    row.append("\n".join(x for x in [norm(y) for y in "\n".join(cell + [text]).split("\n")] if x))
                    cell = []
            elif in_table:
                cell.append(text)
            else:
                if rows or row:
                    blocks.append(("t", rows + ([row] if row else [])))
                    rows, row = [], []
                if norm(text):
                    blocks.append(("p", norm(text)))
            prev_mark = ch
            continue
        if ch in ("\x01", "\x02", "\x05", "\x08", "\x1f"):
            continue
        cur.append({"\x0b": "\n", "\x1e": "-", "\xa0": " "}.get(ch, ch))
    if rows or row:
        blocks.append(("t", rows + ([row] if row else [])))
    if cur and norm("".join(cur)):
        blocks.append(("p", norm("".join(cur))))
    return blocks


# ------------------------------------------------------------------ document facts
def document_facts(blocks):
    facts = {"code": None, "version": None, "title": None}
    cover = [v for k, v in blocks[:8] if k == "p"]
    for i, (k, v) in enumerate(blocks):
        if k == "p" and re.search(r"document control\s*$", v, re.I) and i + 1 < len(blocks) and blocks[i + 1][0] == "t":
            for row in blocks[i + 1][1]:
                if len(row) >= 2 and row[0].strip().lower() == "reference" and not facts["code"]:
                    facts["code"] = norm(row[1])
                if len(row) >= 2 and row[0].strip().lower() == "version" and not facts["version"]:
                    m = re.search(r"\d+(?:\.\d+)*", row[1])
                    facts["version"] = m.group(0) if m else None
    for v in cover:
        m = re.match(r"^([A-Z]{2,3}(?:-[A-Z]{2})?) · ", v)
        if m and not facts["code"]:
            facts["code"] = m.group(1)
        m = re.search(r"Version (\d+(?:\.\d+)*)", v)
        if m and not facts["version"]:
            facts["version"] = m.group(1)
        if " — " in v and "·" not in v and not facts["title"]:
            facts["title"] = v
    if not facts["title"] and len(cover) > 1:
        facts["title"] = cover[1]
    return facts


def table_kind(header):
    h = [norm(c).lower() for c in header]

    def has(word):
        for c in h:
            if word in c:
                return True
        return False
    if len(h) >= 2 and (h[0].startswith("clause") or h[0].startswith("item")) and "question" in h[1]:
        return "to_confirm"
    if (has("obligation") and has("status")) or (has("status") and has("deadline")) or \
            (h and h[0].startswith("output") and has("status")):
        return "obligation"
    if len(h) >= 3 and ((h[0] == "step" and "question" in h[1]) or (h[0] == "#" and "gate" in h[1])):
        return "order"
    return "lookup"


def column_names(header):
    names, seen = [], {}
    for i, c in enumerate(header):
        n = norm(c) or "col_" + str(i + 1)
        if n in seen:
            seen[n] += 1
            n = n + "_" + str(seen[n])
        else:
            seen[n] = 1
        names.append(n)
    return names


def flat_cell(c):
    return norm(c.replace("\n", " "))


def find_col(names, words):
    for n in names:
        for w in words:
            if w in n.lower():
                return n
    return None


def deadline_of(text):
    m = re.search(r"(\d+)\s*(working days?|calendar days?|business days?|days?|hours?)", text or "", re.I)
    if not m:
        return None, None
    unit = m.group(2).lower()
    for key, val in (("working", "working_days"), ("calendar", "calendar_days"), ("business", "business_days"),
                     ("hour", "hours"), ("day", "days")):
        if key in unit:
            return int(m.group(1)), val
    return int(m.group(1)), None


def branch_steps(lines):
    steps, cur = [], None
    for ln in lines:
        if cur is None or ln.startswith("ELSE"):
            i = ln.find("->")
            cur = {"step": len(steps) + 1, "if": norm(ln[:i]) if i >= 0 else ln, "then": norm(ln[i:]) if i >= 0 else ""}
            steps.append(cur)
        else:
            cur["then"] = norm(cur["then"] + " " + ln)
    return steps


# ------------------------------------------------------------------ extraction
class Extractor:
    def __init__(self, blocks, code):
        self.code = code
        cid = re.escape(code) + r"-[0-9A-Z]+(?:\.[0-9A-Z]+|\([a-z]\))*"
        self.p_cid = cid
        self.p_lead = r"^(" + cid + r")(?:\s*[·—–]|\s+-)?\s*(.*)$"
        self.p_section = r"^(" + re.escape(code) + r"-[0-9A-Z]+)\s*(?:·|—|–|\s-)\s*(.+)$"
        start = None
        for i, b in enumerate(blocks):
            if (start is None and b[0] == "p" and re.match(self.p_section, b[1])
                    and self.parent(re.match(self.p_section, b[1]).group(1)) is None):
                start = i
        body, stopped = [], False
        for b in blocks[start or 0:]:
            if b[0] == "p" and re.match(r"^(" + cid + r"\s*(·|—|–|\s-)\s*)?document control\b", b[1], re.I):
                stopped = True
            if stopped or (b[0] == "p" and re.match(r"^.{3,80} · \d+$", b[1])):
                continue
            body.append(b)
        self.blocks = body
        self.rows, self.templates, self.outline, self.tables = [], [], [], 0
        self.selection = {}

    def parent(self, cid):
        rest = cid[len(self.code) + 1:] if cid.startswith(self.code + "-") else None
        if rest is None or re.fullmatch(r"[0-9A-Z]+", rest):
            return None
        return re.sub(r"(\.[0-9A-Z]+|\([a-z]\))$", "", cid)

    def covers(self, hid, cid):
        return cid == hid or cid.startswith(hid + ".") or cid.startswith(hid + "(")

    def topic(self, section_title, rule_type):
        if self.code.startswith("DT"):
            return "template"
        st = (section_title or "").lower()
        if self.code.startswith("SR") and rule_type != "to_confirm" and "sources" not in st:
            return "scheme"
        for name, words in TOPICS:
            for w in words:
                if re.search(r"\b" + re.escape(w) + r"\b", st):
                    return name
        return "general"

    # --- row helpers
    def add(self, cid, text, rtype, data=None, labels=None):
        heading, hlabels = None, []
        if self.nh and self.covers(self.nh[0], cid):
            heading, hlabels = self.nh[1], self.nh[2]
        elif self.uh:
            heading, hlabels = self.uh[0], self.uh[1]
        row = {"seq": len(self.rows) + 1, "clause_id": cid, "parent_clause_id": self.parent(cid),
               "section_title": self.sec_title, "heading": heading, "rule_type": rtype,
               "topic": self.topic(self.sec_title, rtype), "rule_text": text, "rule_data": data or {},
               "labels": [], "to_confirm": False, "refs": [],
               "_inherit": list(self.sec_labels) + list(hlabels) + list(labels or [])}
        self.rows.append(row)
        return row

    def finish_rows(self):
        for r in self.rows:
            labs = []
            for m in MARKERS:
                if has_marker(m, r["rule_text"]) or m in r["_inherit"]:
                    labs.append(m)
            r.pop("_inherit")
            r["labels"] = labs
            r["to_confirm"] = "TO CONFIRM" in labs or r["rule_type"] == "to_confirm"
            refs = []
            for x in re.findall(ANY_CID, r["rule_text"]):
                if x != r["clause_id"] and x not in refs:
                    refs.append(x)
            r["refs"] = refs

    # --- the walk
    def run(self):
        self.sec = self.sec_title = None
        self.sec_labels, self.nh, self.uh = [], None, None
        self.last_cid = None
        self.uh_base = None
        self.tpl = None
        prev_kind = None
        blocks = self.blocks
        if self.code.startswith("DT"):
            self.read_selection()
        i = 0
        while i < len(blocks):
            kind, val = blocks[i]
            nxt = blocks[i + 1] if i + 1 < len(blocks) else None
            prev = blocks[i - 1] if i else None
            if kind == "t":
                self.tables += 1
                if self.tpl is not None:
                    self.template_table(val, prev)
                else:
                    self.table(val)
                prev_kind = "t"
                i += 1
                continue
            ms = re.match(self.p_section, val)
            if ms and self.parent(ms.group(1)) is None:
                self.close_template()
                self.sec = ms.group(1)
                self.sec_title = strip_marks(ms.group(2))
                self.sec_labels = markers_in(ms.group(2))
                self.nh = self.uh = None
                self.last_cid = self.sec
                self.uh_base = None
                self.outline.append(self.sec)
                m = re.fullmatch(re.escape(self.code) + r"-(\d{2})", self.sec)
                if self.code.startswith("DT") and m and int(m.group(1)) >= 1:
                    self.open_template(self.sec, ms.group(2))
                prev_kind = "h"
                i += 1
                continue
            if self.tpl is not None:
                self.template_para(val, nxt)
                i += 1
                continue
            base = self.uh_base or self.last_cid
            if val == "{":                                   # JSON layout printed as plain paragraphs
                lines, j, closed = [val], i + 1, False
                while not closed and j < len(blocks) and blocks[j][0] == "p":
                    lines.append(blocks[j][1])
                    closed = blocks[j][1].endswith("}")
                    j += 1
                text = "\n".join(lines)
                self.add(base, text, "output_schema", self.json_or_empty(text))
                prev_kind = "row"
                i = j
                continue
            m = re.match(self.p_lead, val)
            cid, rest = (m.group(1), m.group(2)) if m else (None, val)
            if (prev and prev[0] == "p" and prev_kind == "row" and re.match(r"^[a-z]", val)
                    and not prev[1].endswith((".", ":", ";"))):
                self.rows[-1]["rule_text"] += " " + val          # paragraph break inside a sentence
                i += 1
                continue
            if is_list_item(val):
                if prev_kind == "row":
                    self.rows[-1]["rule_text"] += "\n" + val
                else:
                    self.add(base, val, "rule")
                prev_kind = "row"
                i += 1
                continue
            if cid:
                self.outline.append(cid)
            if is_heading(rest, nxt):
                if cid:
                    self.nh = (cid, strip_marks(rest), markers_in(rest))
                    self.uh = None
                    self.last_cid = cid
                    self.uh_base = None
                else:
                    self.uh_base = self.nh[0] if self.nh else self.sec
                    self.uh = (strip_marks(rest), markers_in(rest))
                    self.nh = None
                prev_kind = "h"
                i += 1
                continue
            if cid:
                if self.nh and not self.covers(self.nh[0], cid):
                    self.nh = None
                self.last_cid = cid
                self.uh_base = None
                if self.uh and self.uh[0].lower() == "definitions" and ". " in rest:
                    self.add(cid, rest, "definition", {"term": rest.split(". ", 1)[0]})
                else:
                    self.add(cid, rest, "rule")
            else:
                rtype = "rule" if re.search(r"\b(must|never|not|only|may|shall|required|always|do not|cannot)\b",
                                            val, re.I) else "note"
                self.add(base, val, rtype)
            prev_kind = "row"
            i += 1
        self.close_template()
        self.finish_rows()
        return self

    @staticmethod
    def json_or_empty(text):
        try:
            v = json.loads(text)
            return v if isinstance(v, dict) else {}
        except ValueError:
            return {}

    def table(self, rows):
        base = self.uh_base or self.last_cid
        if len(rows) == 1 and len(rows[0]) == 1:
            text = rows[0][0]
            if text.startswith("IF "):
                self.add(base, text, "decision_path", {"kind": "branch", "steps": branch_steps(text.split("\n"))})
            elif text.startswith("{"):
                self.add(base, text, "output_schema", self.json_or_empty(text))
            else:
                self.add(base, text, "rule")
            return
        header = rows[0] if rows else []
        names = column_names(header)
        kind = table_kind(header)
        body = rows[1:]
        if kind == "to_confirm":
            for r in body:
                cells = [flat_cell(c) for c in r]
                row = self.add(self.sec, " | ".join(cells), "to_confirm",
                               {"clause": cells[0] if cells else "", "question": cells[1] if len(cells) > 1 else ""})
                row["clause_id"], row["parent_clause_id"] = self.sec, None
            return
        if kind == "obligation":
            c_trig = find_col(names, ["trigger"])
            c_rule = find_col(names, ["rule", "detail"])
            c_stat = find_col(names, ["status", "treatment"])
            c_dead = find_col(names, ["deadline", "clock"])
            for r in body:
                cells = [flat_cell(c) for c in r]
                d = dict(zip(names, cells))
                dv, du = deadline_of(d.get(c_dead) or "")
                if dv is None:
                    dv, du = deadline_of(d.get(c_rule) or "")
                self.add(base, " | ".join(cells), "obligation", {
                    "obligation": cells[0] if cells else None, "trigger": d.get(c_trig) if c_trig else None,
                    "rule": d.get(c_rule) if c_rule else None, "status": d.get(c_stat) if c_stat else None,
                    "deadline": d.get(c_dead) if c_dead else None, "deadline_value": dv, "deadline_unit": du,
                    "row": d})
            return
        text = "\n".join(" | ".join(flat_cell(c) for c in r) for r in rows)
        if kind == "order":
            steps = []
            for r in body:
                cells = [flat_cell(c) for c in r]
                steps.append({"step": len(steps) + 1, "check": " - ".join(cells[1:-1]), "see": cells[-1]})
            self.add(base, text, "decision_path", {"kind": "order", "steps": steps})
            return
        data = {"columns": names, "rows": [dict(zip(names, [flat_cell(c) for c in r])) for r in body]}
        self.add(base, text, "lookup_table", data)

    # --- templates (Document Templates documents)
    def read_selection(self):
        for kind, val in self.blocks:
            if kind != "t" or not val:
                continue
            names = column_names(val[0])
            c_prod = find_col(names, ["produced by"])
            if not c_prod:
                continue
            c_sel = find_col(names, ["case state", "select when"])
            c_aud = find_col(names, ["audience"])
            for r in val[1:]:
                d = dict(zip(names, [flat_cell(c) for c in r]))
                m = re.search(re.escape(self.code) + r"-\d{2}\b", " ".join(d.values()))
                if m and m.group(0) not in self.selection:
                    self.selection[m.group(0)] = {"select_when": d.get(c_sel) if c_sel else None,
                                                  "audience": d.get(c_aud) if c_aud else None,
                                                  "produced_by": d.get(c_prod)}

    def open_template(self, code, title):
        name = re.sub(r"\s+v\d+(?:\.\d+)*$", "", strip_marks(title))
        sel = self.selection.get(code, {})
        self.tpl = {"template_code": code, "name": name, "select_when": sel.get("select_when"),
                    "audience": sel.get("audience"), "produced_by": sel.get("produced_by"),
                    "body": [], "variables": [], "fields": [], "meta": {}}
        self.sub, self.sub_used = None, True

    def meta_add(self, key, text):
        m = self.tpl["meta"]
        m[key] = (m[key] + "\n" + text) if m.get(key) else text

    def use_sub(self):
        self.sub_used = True

    def new_sub(self, text):
        if self.sub and not self.sub_used and self.sub not in self.tpl["meta"]:
            self.tpl["meta"][self.sub] = ""
        self.sub, self.sub_used = text, False

    def template_para(self, val, nxt):
        low = val.lower()
        if re.search(r"\btrigger\b", low[:60]):
            self.meta_add("Trigger", val)
        elif low.startswith("approval"):
            self.meta_add("Approval", val)
        elif low.startswith("channel"):
            self.meta_add("Channel", val)
        elif low.startswith("gaps"):
            self.meta_add("Gaps", val)
        elif low.startswith("tipping-off"):
            self.meta_add("Tipping-off", val)
        elif low.startswith("status="):
            self.meta_add("Output", val)
        elif "____" in val:
            self.meta_add("Sign-off", val)
        elif not is_list_item(val) and is_heading(val, nxt):
            self.new_sub(val)
        else:
            self.meta_add(self.sub or "Notes", val)
            self.use_sub()

    def template_table(self, rows, prev):
        t = self.tpl
        if len(rows) == 1 and len(rows[0]) == 1:
            text = rows[0][0]
            if (self.sub and self.sub.lower().startswith("output contract")) or text.startswith("status="):
                self.meta_add(self.sub if self.sub and not self.sub_used else "Output", text)
                self.use_sub()
                return
            head = self.sub + "\n" if self.sub and not self.sub_used and prev and prev[0] == "p" and prev[1] == self.sub else ""
            t["body"].append(head + text)
            self.use_sub()
            return
        names = column_names(rows[0])
        low = [n.lower() for n in names]
        body = rows[1:]
        if low[:3] == ["variable", "kind", "required"]:
            for r in body:
                c = [flat_cell(x) for x in r] + ["", "", ""]
                t["variables"].append({"name": c[0], "kind": c[1], "required": c[2]})
        elif low[:2] == ["field", "definition"]:
            for r in body:
                c = [flat_cell(x) for x in r] + ["", ""]
                self.meta_add(c[0], c[1])
        else:
            for r in body:
                t["fields"].append(dict(zip(names, [flat_cell(x) for x in r])))
            if self.sub and not self.sub_used:
                self.tpl["meta"][self.sub] = ""
        self.use_sub()

    def close_template(self):
        if self.tpl is None:
            return
        t = self.tpl
        if self.sub and not self.sub_used and self.sub not in t["meta"]:
            t["meta"][self.sub] = ""
        t["body"] = "\n\n".join(t["body"]) or None
        if not t["variables"] and t["body"]:
            names = sorted(set(re.findall(r"\[([A-Z][A-Z0-9_]+)\]", t["body"]) +
                               re.findall(r"\{\{\s*([A-Za-z0-9_]+)\s*\}\}", t["body"])))
            t["variables"] = [{"name": n, "kind": "value", "required": "required"} for n in names]
        for key in ("select_when", "produced_by"):
            if not t[key]:
                for mk in t["meta"]:
                    if mk.lower() == key.replace("_", " "):
                        t[key] = t["meta"][mk]
        self.templates.append(t)
        self.tpl = None


# ------------------------------------------------------------------ batches for the SQL service
def sql_json(items):
    """One JSON array on one line; a colon followed by a letter, digit or underscore inside text becomes \\: ."""
    text = json.dumps(items, ensure_ascii=False)
    return re.sub(r":(?=[A-Za-z0-9_])", r"\\:", text)


def batches(items, size):
    return [items[k:k + size] for k in range(0, len(items), size)]


# ------------------------------------------------------------------ input handling
def file_bytes(v, depth=0, code=""):
    if depth > 5 or v is None:
        raise ValueError("no file received")
    if isinstance(v, (bytes, bytearray)):
        return bytes(v)
    if isinstance(v, dict):
        for k in FILE_KEYS:
            if v.get(k):
                return file_bytes(v[k], depth + 1, code)
        loc = v.get("file_location")
        if loc and str(loc) not in ("None", "null"):    # Purple Fabric file input: read the file where it is stored
            return location_file(str(loc), v)
        got = context_file(v)                           # or ask the platform for it by file_id / file_ref_id
        if got is not None:
            return file_bytes(got, depth + 1, code)
        shown = {}
        for k in v:
            shown[k] = str(v[k])[:300]
        raise ValueError("the file details have no content, link or file_location to read the file from. File "
                         "details received: " + json.dumps(shown, ensure_ascii=False) + ". " + describe_context())
    if not isinstance(v, (str, list)):                  # a platform file object
        try:
            return file_bytes(v.model_dump(), depth + 1, code)
        except Exception:
            pass
        found = object_file(v)
        if found is not None:
            return file_bytes(found, depth + 1, code)
    if isinstance(v, list):
        if not v:
            raise ValueError("empty file list")
        return file_bytes(v[0], depth + 1, code)
    s = str(v).strip()
    if s[:1] in ("{", "["):
        try:
            return file_bytes(json.loads(s), depth + 1, code)
        except ValueError:
            pass
    if s.startswith("data:") and "," in s:
        s = s.split(",", 1)[1]
    if s.startswith("http://") or s.startswith("https://"):
        import urllib.request
        with urllib.request.urlopen(s, timeout=60) as resp:
            return resp.read()
    compact = re.sub(r"\s+", "", s)
    if len(compact) > 100 and re.fullmatch(r"[A-Za-z0-9+/=_-]+", compact):
        try:
            raw = base64.b64decode(compact + "=" * (-len(compact) % 4), altchars=b"-_" if "-" in compact or "_" in compact else None)
            if raw:                                     # the file type is checked when the file is read
                return raw
        except ValueError:
            pass
    if re.match(r"^(dms-[\w-]+|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$", s):
        got = context_file({"file_ref_id": s, "file_id": s})   # an uploaded file's id passed as text (agent tools)
        if got is not None:
            return file_bytes(got, depth + 1, code)
        raise ValueError("the file id " + s + " was received, but the platform did not return the file for it. " +
                         describe_context())
    if s.lower().endswith((".docx", ".doc", ".pdf")):
        try:
            return io.FileIO(s).readall()          # a path on the server (no open() call)
        except Exception:
            pass
        got = context_file({"file_ref_id": s, "file_name": s})  # the platform's uploaded files, by name
        if got is not None:
            return file_bytes(got, depth + 1, code)
        if (SUPABASE_SERVICE_KEY or "").strip():
            return storage_file(s, code)           # a file uploaded to Supabase Storage
        raise ValueError("only the file name '" + s + "' was received; the platform did not return a file for this "
                         "name, and no Supabase Storage key is set. " + describe_context())
    raise ValueError("file is not base64 .docx / .doc / .pdf content, a data: URL, an http(s) link or a file name")


FILE_KEYS = ("content", "data", "base64", "content_base64", "b64", "bytes", "file", "blob", "url", "download_url",
             "signed_url", "file_url", "uri", "value", "path", "file_path", "local_path")


def object_file(v):
    """Content, link or path from a file object (attribute access only; a missing attribute is skipped)."""
    try:
        return v.read()
    except Exception:
        pass
    for k in ("content", "data", "bytes", "url", "download_url", "signed_url", "path", "file_path", "file", "value"):
        try:
            if k == "content":
                x = v.content
            elif k == "data":
                x = v.data
            elif k == "bytes":
                x = v.bytes
            elif k == "url":
                x = v.url
            elif k == "download_url":
                x = v.download_url
            elif k == "signed_url":
                x = v.signed_url
            elif k == "path":
                x = v.path
            elif k == "file_path":
                x = v.file_path
            elif k == "file":
                x = v.file
            else:
                x = v.value
            if x:
                return x
        except Exception:
            pass
    return None


PF_CONTEXT = {"value": None, "source": ""}                            # the context argument of main(), kept for file look-ups


def context_helper(ctx, name):
    """A helper on the platform context by name (attribute access only, no getattr)."""
    if isinstance(ctx, dict):
        return ctx.get(name)
    try:
        if name == "get_file":
            return ctx.get_file
        if name == "read_file":
            return ctx.read_file
        if name == "download_file":
            return ctx.download_file
        if name == "get_file_content":
            return ctx.get_file_content
        if name == "get_document":
            return ctx.get_document
        if name == "fetch_file":
            return ctx.fetch_file
        if name == "files":
            return ctx.files
    except Exception:
        return None
    return None


def context_file(info):
    """Ask the platform context for the uploaded file's content by file_id / file_ref_id."""
    ctx = PF_CONTEXT["value"]
    if ctx is None:
        return None
    ids = [str(info.get(k)) for k in ("file_ref_id", "file_id") if info.get(k)]
    for name in ("get_file", "read_file", "download_file", "get_file_content", "get_document", "fetch_file", "files"):
        h = context_helper(ctx, name)
        if h is None:
            continue
        for fid in ids:
            try:
                got = h.get(fid) if isinstance(h, dict) else h(fid)
            except Exception:
                got = None
            if got:
                PF_CONTEXT["source"] = "context." + name + "(" + ("file_ref_id" if fid.startswith("dms-") else "id") + ")"
                return got
    return None


def describe_context():
    ctx = PF_CONTEXT["value"]
    if ctx is None:
        return "The function context is empty."
    if isinstance(ctx, dict):
        return "Function context keys: " + ", ".join(str(k) for k in ctx)[:400]
    shown = ""
    try:
        shown = json.dumps(ctx.model_dump(), default=str)[:600]     # a platform object that can list its fields
    except Exception:
        shown = repr(ctx)[:600]
    return "Function context: " + shown


def location_file(loc, info):
    """Read a Purple Fabric uploaded file from its file_location: a web link, or a path on the server."""
    loc = loc.strip()
    if loc.startswith("http://") or loc.startswith("https://"):
        import urllib.request
        with urllib.request.urlopen(loc, timeout=60) as resp:
            return resp.read()
    if loc.startswith("file://"):
        loc = loc[7:]
    tried = []
    for p in (loc, "/" + loc.lstrip("/"), loc.lstrip("/")):
        if p in tried:
            continue
        tried.append(p)
        try:
            return io.FileIO(p).readall()
        except Exception:
            pass
    shown = {}
    for k in info:
        shown[k] = str(info[k])[:200]
    raise ValueError("the uploaded file could not be opened from its file_location; tried " + ", ".join(tried) +
                     ". File details received: " + json.dumps(shown, ensure_ascii=False))


def storage_paths(name, code):
    """Where an uploaded file may be in the bucket: the path as given, then inside the region folder."""
    name = name.strip().lstrip("/")
    prefix = STORAGE_BUCKET + "/"
    if name.startswith(prefix):
        name = name[len(prefix):]
    paths = [name]
    m = re.search(r"-(IN|UK|SA)$", code or "")
    folder = REGION_FOLDERS.get(m.group(1)) if m else ("SA" if code == "SR" else None)
    if folder and "/" not in name:
        paths.append(folder + "/" + name)
        if code:
            paths.append(folder + "/" + code + "/" + name)
    return paths


def storage_file(name, code):
    """Download an uploaded document from Supabase Storage (bucket STORAGE_BUCKET) with the service key."""
    import urllib.error
    import urllib.parse
    import urllib.request
    key = (SUPABASE_SERVICE_KEY or "").strip()
    if not key:
        raise ValueError("received the file name '" + name + "' - to read it from Supabase Storage, paste the "
                         "service_role key into SUPABASE_SERVICE_KEY in this function")
    tried = []
    for path in storage_paths(name, code):
        url = (SUPABASE_URL.rstrip("/") + "/storage/v1/object/" + urllib.parse.quote(STORAGE_BUCKET) + "/" +
               urllib.parse.quote(path))
        req = urllib.request.Request(url, headers={"apikey": key, "Authorization": "Bearer " + key})
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            tried.append(path + " (" + str(e.code) + ")")
    raise ValueError("file not found in Supabase Storage bucket " + STORAGE_BUCKET + "; tried " + ", ".join(tried) +
                     ". Upload it there, or pass the exact path in the bucket as the file name")


def read_inputs(inputs):
    vals = {}
    if isinstance(inputs, dict):
        vals = dict(inputs)
    elif isinstance(inputs, str):
        try:
            parsed = json.loads(inputs)
            vals = parsed if isinstance(parsed, dict) else {"file": inputs}
        except ValueError:
            vals = {"file": inputs}
    else:
        try:
            vals = dict(inputs.model_dump())
        except Exception:
            vals = {}
        for key in ("file", "document", "document_code", "batch", "request"):
            if key in vals:
                continue
            try:
                if key == "file":
                    vals[key] = inputs.file
                elif key == "document":
                    vals[key] = inputs.document
                elif key == "document_code":
                    vals[key] = inputs.document_code
                elif key == "batch":
                    vals[key] = inputs.batch
                else:
                    vals[key] = inputs.request
            except Exception:
                pass
    low = {}
    for k in vals:
        low[str(k).lower().replace(" ", "_")] = vals[k]
    own_file = low.get("file") not in (None, "")        # a separate file input (File type) is the real document
    for k in list(low):                                 # one text input holding "file=...; document_code=...; batch=..."
        v = low[k]
        if k != "file" and isinstance(v, str) and re.search(r"(^|[\s;&,]|\\n)(file|document_code|batch)\s*[=:]", v):
            for part in re.split(r"\\n|\r?\n|;|&", v):
                m = re.match(r"\s*([A-Za-z_ ]+?)\s*[=:]\s*(.*?)\s*$", part)
                key = m.group(1).lower().replace(" ", "_") if m else ""
                if m and m.group(2) and not (key == "file" and own_file):
                    low[key] = m.group(2).strip().strip("'\"")
            if k not in ("file", "document_code", "batch"):
                low.pop(k)
        elif k not in ("file", "document_code", "batch") and isinstance(v, str) and len(v) <= 60:
            # plain text such as "RI-IN" or "RI-IN rules:2": a document code and / or a batch
            for tok in re.split(r"[\s;,]+", v.strip()):
                if re.fullmatch(r"(?i)(overview|counts|all|(rules?|templates?):\d+)", tok):
                    low["batch"] = tok
                elif re.fullmatch(r"(?i)(CFP|RI|SR|DT)(-(IN|UK|SA))?", tok):
                    low["document_code"] = tok.upper()
            if low.get("document_code") or low.get("batch"):
                low.pop(k)
    f = low.get("file") or low.get("document") or low.get("request")
    if not f:                                           # an input with another name: file_name, doc, upload, ...
        for k in low:
            if ("file" in k or "doc" in k or "upload" in k or "attach" in k) and k != "document_code" and low[k]:
                f = low[k]
    if not f:                                           # any long value (a base64 file, a link, a file object)
        for k in low:
            v = low[k]
            if k not in ("document_code", "batch") and v and (not isinstance(v, str) or len(v) > 100):
                f = v
    return f, norm(str(low.get("document_code") or "")).upper(), norm(str(low.get("batch") or "")).lower()


def describe(v):
    s = str(v)
    return s[:60] + ("..." if len(s) > 60 else "")


def describe_inputs(inputs):
    """What the platform passed, for the error message: input names and the start of each value."""
    vals = None
    if isinstance(inputs, dict):
        vals = inputs
    else:
        try:
            vals = inputs.model_dump()
        except Exception:
            vals = None
    if isinstance(vals, dict):
        parts = []
        for k in vals:
            v = vals[k]
            parts.append(str(k) + "=" + (repr(v)[:80] if v is not None else "None") +
                         (" (" + str(len(v)) + " chars)" if isinstance(v, str) else ""))
        return "inputs received: " + ("; ".join(parts) or "none")
    return "inputs received: " + str(inputs)[:300]


# ------------------------------------------------------------------ entry point
def read_document(data):
    """Detect the file type from its first bytes and read it into blocks. Returns (blocks, format)."""
    if data[:4] == b"PK\x03\x04":
        names = safe_zip(data).namelist()
        if "word/document.xml" in names:
            return read_docx(data), "docx"
        raise ValueError("the zip file is not a Word .docx document")
    if data[:5] == b"%PDF-" or b"%PDF-" in data[:1024]:
        return read_pdf(data), "pdf"
    if data[:8] == b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1":
        return read_doc(data), "doc"
    if data[:5] == b"{\\rtf":
        raise ValueError("RTF files are not supported; save the document as .docx, .doc or .pdf")
    raise ValueError("unknown file type; supported are .docx, .doc and .pdf")


def process(data, code_in, batch):
    blocks, fmt = read_document(data)
    facts = document_facts(blocks)
    code = code_in or facts["code"]
    if not code:
        raise ValueError("document_code not given and not found in the document")
    if code == "SR-SA":
        code = "SR"
    ex = Extractor(blocks, code).run()
    rules, tpls = ex.rows, ex.templates
    rb, tb = batches(rules, RULES_PER_BATCH), batches(tpls, TEMPLATES_PER_BATCH)
    overview = {
        "function": "CFDM_read_policy_document", "version": VERSION, "file_format": fmt,
        "file_source": PF_CONTEXT.get("source") or "file input",
        "exact": fmt != "pdf",
        "note": ("Read from a PDF: lines, paragraphs and tables are rebuilt from positions on the page. Check the "
                 "draft with the review script before approval.") if fmt == "pdf" else "",
        "document_code": code, "document_type": DOC_TYPES.get(code.split("-")[0], "other"),
        "title": facts["title"], "printed_version": facts["version"], "code_printed_on_document": facts["code"],
        "outline": ex.outline, "printed_numbers": len(ex.outline), "tables": ex.tables,
        "rules": len(rules), "templates": len(tpls),
        "rule_batches": len(rb), "template_batches": len(tb),
        "how_to_use": "Call again with batch rules:1 .. rules:" + str(len(rb)) +
                      ("" if not tb else " and templates:1 .. templates:" + str(len(tb))) +
                      ". Put each returned 'json' text unchanged into RULES_JSON / TEMPLATES_JSON.",
    }
    line = (code + " " + str(facts["version"]) + ": " + str(len(rules)) + " rules in " + str(len(rb)) +
            " batches, " + str(len(tpls)) + " templates in " + str(len(tb)) + " batches, " +
            str(len(ex.outline)) + " printed numbers, " + str(ex.tables) + " tables.")
    if batch == "counts":                               # small overview for the ingestion agent
        return overview, line
    if batch in ("", "overview"):                       # full overview: every rule and template in full, with context
        overview["rules_full"] = [{"seq": r["seq"], "clause_id": r["clause_id"], "section": r["section_title"],
                                   "heading": r["heading"], "type": r["rule_type"], "labels": r["labels"],
                                   "text": r["rule_text"]} for r in rules]
        overview["templates_full"] = [{"template_code": t["template_code"], "name": t["name"],
                                       "select_when": t["select_when"], "produced_by": t["produced_by"],
                                       "body": t["body"]} for t in tpls]
        return overview, line + " Full text of every rule is in rules_full" + \
            (" and of every template in templates_full." if tpls else ".")
    if batch == "all":
        overview["rows"] = rules
        overview["template_rows"] = tpls
        overview["rule_batches_json"] = [sql_json(b) for b in rb]
        overview["template_batches_json"] = [sql_json(b) for b in tb]
        return overview, code + ": everything returned (" + str(len(rules)) + " rules, " + str(len(tpls)) + " templates)."
    m = re.fullmatch(r"(?:(rules?|templates?)\s*[: ]\s*)?(\d+)", batch)
    if not m:
        raise ValueError("batch must be empty, overview, counts, all, rules:N or templates:N; received '" + batch + "'")
    which = "templates" if (m.group(1) or "").startswith("template") else "rules"
    n = int(m.group(2))
    pool = tb if which == "templates" else rb
    if n < 1 or n > len(pool):
        raise ValueError(which + " batch " + str(n) + " does not exist; there are " + str(len(pool)))
    items = pool[n - 1]
    first = items[0]["seq"] if which == "rules" else items[0]["template_code"]
    last = items[-1]["seq"] if which == "rules" else items[-1]["template_code"]
    out = {"document_code": code, "batch": which + ":" + str(n), "of": len(pool), "count": len(items),
           "first": first, "last": last, "json": sql_json(items)}
    return out, (code + " " + which + " batch " + str(n) + " of " + str(len(pool)) + ": " + str(len(items)) +
                 " rows (" + str(first) + " to " + str(last) + ").")


def main(inputs, context=None):
    """Purple Fabric entry point. Never raises."""
    PF_CONTEXT["value"] = context
    PF_CONTEXT["source"] = ""
    try:
        f, code, batch = read_inputs(inputs)
        if f is None or f == "":
            raise ValueError("no file received; map the uploaded document to the input 'file'. " +
                             describe_inputs(inputs))
        try:
            data = file_bytes(f, 0, code)
        except Exception as e:
            raise ValueError("could not read the file (" + str(e) + "); received " + describe(f))
        out, summary = process(data, code, batch)
        return {"output": json.dumps(out, ensure_ascii=False), "summary": summary}
    except Exception as e:
        return {"output": json.dumps({"error": str(e), "function_version": VERSION}, ensure_ascii=False),
                "summary": "Could not read the document (reader " + VERSION + "): " + str(e)}
