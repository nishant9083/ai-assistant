#!/usr/bin/env python3
"""Read Word, Excel and PowerPoint files with the Python standard library only (no packages needed).

  python office.py read <file.docx|.xlsx|.pptx> [--sheet NAME] [--max-rows N] [--formulas] [--notes]
  python office.py csv <file.xlsx> <outdir> [--sheet NAME]
  python office.py sheets <file.xlsx>

Word becomes Markdown (headings, lists, tables), Excel sheets become tables (dates converted, formulas on request),
PowerPoint becomes the text of each slide (and its speaker notes with --notes).
Old binary formats (.doc, .xls, .ppt) are not supported: convert them first, e.g.
  soffice --headless --convert-to docx file.doc
"""
import argparse
import csv
import datetime as dt
import os
import posixpath
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
}
R_ID = "{%s}id" % NS["r"]


def fail(msg, code=1):
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(code)


def xml(z, name):
    try:
        return ET.fromstring(z.read(name))
    except KeyError:
        return None


def rels(z, part):
    """Relationship id -> target path (resolved relative to the part)."""
    folder, base = posixpath.split(part)
    root = xml(z, posixpath.join(folder, "_rels", base + ".rels"))
    out = {}
    if root is None:
        return out
    for r in root.findall("rel:Relationship", NS):
        target = r.get("Target", "")
        out[r.get("Id")] = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join(folder, target))
    return out


def md_table(rows):
    if not rows:
        return ""
    width = max(len(r) for r in rows)
    rows = [[c.replace("|", "\\|").replace("\n", " ") for c in r] + [""] * (width - len(r)) for r in rows]
    lines = ["| " + " | ".join(rows[0]) + " |", "|" + "---|" * width]
    lines += ["| " + " | ".join(r) + " |" for r in rows[1:]]
    return "\n".join(lines)


# ---------------------------------------------------------------- Word


def w_text(el):
    parts = []
    for node in el.iter():
        tag = node.tag.split("}")[-1]
        if tag == "t" and node.text:
            parts.append(node.text)
        elif tag == "tab":
            parts.append("\t")
        elif tag in ("br", "cr"):
            parts.append("\n")
    return "".join(parts)


def read_docx(z, a):
    body = xml(z, "word/document.xml").find("w:body", NS)
    out = []
    for el in body:
        tag = el.tag.split("}")[-1]
        if tag == "p":
            text = w_text(el).strip()
            if not text:
                continue
            style = el.find("w:pPr/w:pStyle", NS)
            style = (style.get("{%s}val" % NS["w"]) if style is not None else "").lower()
            m = re.match(r"heading\s*(\d)", style)
            if style in ("title",):
                out.append(f"# {text}")
            elif m:
                out.append("#" * min(6, int(m.group(1)) + (1 if any(o.startswith("# ") for o in out) else 0)) + f" {text}")
            elif el.find("w:pPr/w:numPr", NS) is not None or "list" in style:
                level = el.find("w:pPr/w:numPr/w:ilvl", NS)
                indent = int(level.get("{%s}val" % NS["w"])) if level is not None else 0
                out.append("  " * indent + f"- {text}")
            else:
                out.append(text)
        elif tag == "tbl":
            rows = []
            for tr in el.findall("w:tr", NS):
                rows.append([" ".join(w_text(p).strip() for p in tc.findall(".//w:p", NS)).strip() for tc in tr.findall("w:tc", NS)])
            out.append(md_table(rows))
    # blank line between blocks, but keep list items together
    text = ""
    for i, block in enumerate(out):
        sep = "\n" if i and block.lstrip().startswith("- ") and out[i - 1].lstrip().startswith("- ") else "\n\n"
        text += (sep if i else "") + block
    print(text)


# ---------------------------------------------------------------- Excel

BUILTIN_DATE_FORMATS = set(range(14, 23)) | {45, 46, 47}


def col_index(ref):
    letters = re.match(r"[A-Z]+", ref).group(0)
    n = 0
    for ch in letters:
        n = n * 26 + ord(ch) - 64
    return n - 1


def workbook(z):
    wb = xml(z, "xl/workbook.xml")
    targets = rels(z, "xl/workbook.xml")
    sheets = [(s.get("name"), targets.get(s.get(R_ID))) for s in wb.findall("s:sheets/s:sheet", NS)]
    date1904 = (wb.find("s:workbookPr", NS) is not None) and wb.find("s:workbookPr", NS).get("date1904") in ("1", "true")
    shared = []
    sst = xml(z, "xl/sharedStrings.xml")
    if sst is not None:
        for si in sst.findall("s:si", NS):
            shared.append("".join(t.text or "" for t in si.iter("{%s}t" % NS["s"])))
    date_styles = set()
    styles = xml(z, "xl/styles.xml")
    if styles is not None:
        custom = {}
        for nf in styles.findall("s:numFmts/s:numFmt", NS):
            code = re.sub(r'"[^"]*"|\[[^\]]*\]', "", nf.get("formatCode", "").lower())
            custom[int(nf.get("numFmtId"))] = bool(re.search(r"[dmyhs]", code))
        for i, xf in enumerate(styles.findall("s:cellXfs/s:xf", NS)):
            fid = int(xf.get("numFmtId", "0"))
            if fid in BUILTIN_DATE_FORMATS or custom.get(fid):
                date_styles.add(i)
    return sheets, shared, date_styles, date1904


def to_date(v, date1904):
    base = dt.datetime(1904, 1, 1) if date1904 else dt.datetime(1899, 12, 30)
    d = base + dt.timedelta(days=float(v))
    return d.strftime("%Y-%m-%d") if d.hour == d.minute == d.second == 0 else d.strftime("%Y-%m-%d %H:%M:%S")


def sheet_rows(z, path, shared, date_styles, date1904, formulas=False, limit=None):
    root = xml(z, path)
    rows = []
    for row in root.iter("{%s}row" % NS["s"]):
        r = int(row.get("r", len(rows) + 1))
        if limit is not None and len(rows) >= limit:
            break
        values = {}
        for c in row.findall("s:c", NS):
            t = c.get("t", "n")
            v = c.find("s:v", NS)
            f = c.find("s:f", NS)
            raw = v.text if v is not None else None
            if t == "s" and raw is not None:
                val = shared[int(raw)]
            elif t == "inlineStr":
                val = "".join(x.text or "" for x in c.iter("{%s}t" % NS["s"]))
            elif t == "b":
                val = "TRUE" if raw == "1" else "FALSE"
            elif raw is None:
                val = ""
            elif t == "n" and int(c.get("s", "0")) in date_styles:
                try:
                    val = to_date(raw, date1904)
                except (ValueError, OverflowError):
                    val = raw
            else:
                val = raw
                if re.fullmatch(r"-?\d+\.\d{10,}", val):
                    val = repr(round(float(val), 10))
            if formulas and f is not None and f.text:
                val = f"={f.text}" + (f"  → {val}" if val != "" else "")
            values[col_index(c.get("r"))] = val
        if values:
            # keep empty rows between data rows so row numbers stay meaningful
            while len(rows) < r - 1 and rows:
                rows.append([])
            width = max(values) + 1
            rows.append([values.get(i, "") for i in range(width)])
    return rows


def pick_sheets(sheets, name):
    if not name:
        return sheets
    chosen = [s for s in sheets if s[0].lower() == name.lower()]
    if not chosen:
        fail(f"no sheet named {name!r}; sheets: {', '.join(s[0] for s in sheets)}")
    return chosen


def read_xlsx(z, a):
    sheets, shared, date_styles, date1904 = workbook(z)
    for name, path in pick_sheets(sheets, a.sheet):
        all_rows = sheet_rows(z, path, shared, date_styles, date1904, a.formulas)
        rows = all_rows[: a.max_rows]
        cols = max((len(r) for r in all_rows), default=0)
        print(f"## Sheet: {name} ({len(all_rows)} rows x {cols} columns)\n")
        if rows:
            print(md_table(rows))
        if len(all_rows) > len(rows):
            print(f"\n… {len(all_rows) - len(rows)} more rows (--max-rows, or `csv` to export everything)")
        print()


def cmd_sheets(a):
    with open_zip(a.file) as z:
        sheets, shared, date_styles, date1904 = workbook(z)
        for name, path in sheets:
            rows = sheet_rows(z, path, shared, date_styles, date1904)
            print(f"{name}: {len(rows)} rows x {max((len(r) for r in rows), default=0)} columns")


def cmd_csv(a):
    with open_zip(a.file) as z:
        sheets, shared, date_styles, date1904 = workbook(z)
        os.makedirs(a.outdir, exist_ok=True)
        for name, path in pick_sheets(sheets, a.sheet):
            rows = sheet_rows(z, path, shared, date_styles, date1904)
            out = os.path.join(a.outdir, re.sub(r"[^\w.-]+", "_", name) + ".csv")
            with open(out, "w", newline="", encoding="utf-8") as f:
                csv.writer(f).writerows(rows)
            print(f"{name}: {len(rows)} rows -> {out}")


# ---------------------------------------------------------------- PowerPoint


def a_paragraphs(el):
    out = []
    for p in el.iter("{%s}p" % NS["a"]):
        text = "".join(t.text or "" for t in p.iter("{%s}t" % NS["a"])).strip()
        if text:
            out.append(text)
    return out


def read_pptx(z, a):
    pres = xml(z, "ppt/presentation.xml")
    targets = rels(z, "ppt/presentation.xml")
    slides = [targets[s.get(R_ID)] for s in pres.findall("p:sldIdLst/p:sldId", NS)]
    for n, path in enumerate(slides, 1):
        slide = xml(z, path)
        title, body = None, []
        for sp in slide.iter("{%s}sp" % NS["p"]):
            ph = sp.find("p:nvSpPr/p:nvPr/p:ph", NS)
            paras = a_paragraphs(sp)
            if not paras:
                continue
            if title is None and ph is not None and ph.get("type") in ("title", "ctrTitle"):
                title = " ".join(paras)
            else:
                body.extend(paras)
        for tbl in slide.iter("{%s}tbl" % NS["a"]):
            rows = [[" ".join(a_paragraphs(tc)) for tc in tr.findall("a:tc", NS)] for tr in tbl.findall("a:tr", NS)]
            body.append(md_table(rows))
        print(f"## Slide {n}: {title or '(no title)'}")
        for b in body:
            print(b if b.startswith("|") else f"- {b}")
        if a.notes:
            for rid, target in rels(z, path).items():
                if "notesSlide" in target:
                    notes = [t for t in a_paragraphs(xml(z, target)) if not t.isdigit()]
                    if notes:
                        print("\nNotes: " + " ".join(notes))
        print()


# ---------------------------------------------------------------- main


def open_zip(path):
    if not os.path.isfile(path):
        fail(f"file not found: {path}")
    if not zipfile.is_zipfile(path):
        ext = os.path.splitext(path)[1].lower()
        fail(
            f"{path} is not an Office Open XML file"
            + (f" (old binary {ext} format: convert it with `soffice --headless --convert-to {ext[1:]}x {path}`)" if ext in (".doc", ".xls", ".ppt") else "")
        )
    return zipfile.ZipFile(path)


def cmd_read(a):
    with open_zip(a.file) as z:
        names = set(z.namelist())
        if "word/document.xml" in names:
            read_docx(z, a)
        elif "xl/workbook.xml" in names:
            read_xlsx(z, a)
        elif "ppt/presentation.xml" in names:
            read_pptx(z, a)
        else:
            fail("not a Word, Excel or PowerPoint file")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("read", help="print a .docx, .xlsx or .pptx as text / Markdown")
    s.add_argument("file")
    s.add_argument("--sheet", help="Excel: only this sheet")
    s.add_argument("--max-rows", type=int, default=50, help="Excel: rows per sheet to print (default 50)")
    s.add_argument("--formulas", action="store_true", help="Excel: show formulas with their values")
    s.add_argument("--notes", action="store_true", help="PowerPoint: include speaker notes")
    s.set_defaults(func=cmd_read)
    s = sub.add_parser("sheets", help="Excel: list the sheets and their sizes")
    s.add_argument("file")
    s.set_defaults(func=cmd_sheets)
    s = sub.add_parser("csv", help="Excel: export sheets to CSV files")
    s.add_argument("file")
    s.add_argument("outdir")
    s.add_argument("--sheet", help="only this sheet")
    s.set_defaults(func=cmd_csv)
    a = p.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass
    try:
        a.func(a)
    except BrokenPipeError:
        pass
    except (zipfile.BadZipFile, ET.ParseError, KeyError) as e:
        fail(f"could not read {a.file}: {type(e).__name__}: {e}")


if __name__ == "__main__":
    main()
