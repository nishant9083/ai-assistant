#!/usr/bin/env python3
"""PDF toolkit for CodePilot's pdf skill.

Uses PyMuPDF (import name fitz / pymupdf) when it is installed, otherwise pypdf; tables can also come from pdfplumber.
Run `python pdf.py --help` or `python pdf.py <command> --help`.

Commands: info, text, tables, fields, fill, merge, split, pages, rotate, render, images
"""
import argparse
import csv
import json
import os
import sys

import warnings

with warnings.catch_warnings():
    # some PyMuPDF versions warn about the old `fitz` name on import: noise in the output
    warnings.simplefilter("ignore")
    try:
        import pymupdf as fitz  # PyMuPDF >= 1.24
    except ImportError:
        try:
            import fitz  # older PyMuPDF
        except ImportError:
            fitz = None
try:
    import pypdf
    import logging

    # pypdf logs harmless notes such as "Font dictionary for /Helv not found" while filling forms
    logging.getLogger("pypdf").setLevel(logging.ERROR)
except ImportError:
    pypdf = None

INSTALL = (
    "Install one of them first (ask the user before installing):\n"
    "  python -m pip install pymupdf      # everything: text, tables, forms, rendering\n"
    "  python -m pip install pypdf        # text, forms, merge/split/rotate (no tables or rendering)"
)


def fail(msg, code=1):
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(code)


def need(*backends):
    """Exit with install instructions unless one of the named backends is available."""
    have = {"fitz": fitz, "pypdf": pypdf}
    if not any(have.get(b) for b in backends):
        names = " or ".join({"fitz": "PyMuPDF", "pypdf": "pypdf", "pdfplumber": "pdfplumber"}[b] for b in backends)
        fail(f"this command needs {names}, which is not installed.\n{INSTALL}", 3)


def parse_pages(spec, count):
    """'1-3,5,8-' -> zero-based page indexes, in the order given. None -> all pages."""
    if not spec:
        return list(range(count))
    out = []
    for part in spec.replace(" ", "").split(","):
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            start = int(a) if a else 1
            end = int(b) if b else count
        else:
            start = end = int(part)
        if start < 1 or end > count or start > end:
            fail(f"page range '{part}' is outside 1-{count}")
        out.extend(range(start - 1, end))
    return out


def open_doc(path, password=None):
    if not os.path.isfile(path):
        fail(f"file not found: {path}")
    locked = "the password is wrong" if password else "the PDF is encrypted; pass --password before the command"
    if fitz:
        doc = fitz.open(path)
        if doc.needs_pass and not doc.authenticate(password or ""):
            fail(locked)
        return doc
    reader = pypdf.PdfReader(path)
    if reader.is_encrypted and not reader.decrypt(password or ""):
        fail(locked)
    return reader


def page_count(doc):
    return doc.page_count if fitz else len(doc.pages)


def ensure_dir(d):
    os.makedirs(d, exist_ok=True)
    return d


# ---------------------------------------------------------------- info


def cmd_info(a):
    need("fitz", "pypdf")
    doc = open_doc(a.file, a.password)
    n = page_count(doc)
    print(f"file: {a.file} ({os.path.getsize(a.file):,} bytes)")
    print(f"pages: {n}")
    if fitz:
        meta = {k: v for k, v in (doc.metadata or {}).items() if v}
        p = doc[0].rect if n else None
        fields = sum(len(list(pg.widgets() or [])) for pg in doc)
        toc = doc.get_toc()
        chars = sum(len(doc[i].get_text("text").strip()) for i in range(min(n, 3)))
        print(f"encrypted: {doc.is_encrypted}")
        if p:
            print(f"page size: {p.width:.0f} x {p.height:.0f} pt ({p.width / 72 * 25.4:.0f} x {p.height / 72 * 25.4:.0f} mm)")
        print(f"form fields: {fields}")
        print(f"outline entries: {len(toc)}")
    else:
        meta = {k.lstrip("/"): str(v) for k, v in (doc.metadata or {}).items() if v}
        box = doc.pages[0].mediabox if n else None
        fields = len(doc.get_fields() or {})
        chars = sum(len((doc.pages[i].extract_text() or "").strip()) for i in range(min(n, 3)))
        print(f"encrypted: {doc.is_encrypted}")
        if box:
            print(f"page size: {float(box.width):.0f} x {float(box.height):.0f} pt")
        print(f"form fields: {fields}")
    for k, v in meta.items():
        print(f"{k}: {v}")
    if n and chars == 0:
        print("text layer: none on the first pages — probably scanned. Use `render` and look at the images, or OCR (see the skill).")
    else:
        print(f"text layer: yes ({chars} characters on the first {min(n, 3)} page(s))")


# ---------------------------------------------------------------- text


def cmd_text(a):
    need("fitz", "pypdf")
    doc = open_doc(a.file, a.password)
    pages = parse_pages(a.pages, page_count(doc))
    total = 0
    out = open(a.out, "w", encoding="utf-8") if a.out else sys.stdout
    try:
        for i in pages:
            if fitz:
                text = doc[i].get_text("text", sort=a.layout)
            else:
                text = doc.pages[i].extract_text(extraction_mode="layout" if a.layout else "plain") or ""
            total += len(text.strip())
            out.write(f"--- page {i + 1} ---\n{text.rstrip()}\n\n")
    finally:
        if a.out:
            out.close()
    if a.out:
        print(f"wrote the text of {len(pages)} page(s) to {a.out} ({total:,} characters)")
    if total == 0:
        print("note: no text found — the pages are probably scanned images. Use `render` to look at them, or OCR.", file=sys.stderr)


# ---------------------------------------------------------------- tables


def extract_tables(path, pages_spec, password, strategy="lines"):
    """[(page number, rows)] using PyMuPDF's find_tables, or pdfplumber."""
    if fitz and hasattr(fitz.Page, "find_tables"):
        doc = open_doc(path, password)
        found = []
        for i in parse_pages(pages_spec, doc.page_count):
            for t in doc[i].find_tables(strategy=strategy).tables:
                found.append((i + 1, t.extract()))
        return found
    try:
        import pdfplumber
    except ImportError:
        fail(
            "tables need PyMuPDF (1.23 or newer) or pdfplumber.\n"
            "Install one (ask the user first): python -m pip install pymupdf   or   python -m pip install pdfplumber",
            3,
        )
    found = []
    with pdfplumber.open(path, password=password or "") as pdf:
        for i in parse_pages(pages_spec, len(pdf.pages)):
            settings = {"vertical_strategy": strategy, "horizontal_strategy": strategy}
            for rows in pdf.pages[i].extract_tables(settings):
                found.append((i + 1, rows))
    return found


def cell(v):
    return "" if v is None else str(v).replace("\n", " ").strip()


def cmd_tables(a):
    tables = extract_tables(a.file, a.pages, a.password, a.strategy)
    if not tables:
        print("No tables found. For tables drawn without lines try --strategy text, or read the text with `text --layout`.")
        return
    if a.csv:
        ensure_dir(a.csv)
    for n, (page, rows) in enumerate(tables, 1):
        rows = [[cell(c) for c in r] for r in rows if r and any(c not in (None, "") for c in r)]
        if not rows:
            continue
        if a.csv:
            name = os.path.join(a.csv, f"table_{n:02d}_page{page}.csv")
            with open(name, "w", newline="", encoding="utf-8") as f:
                csv.writer(f).writerows(rows)
            print(f"table {n} (page {page}, {len(rows)} rows) -> {name}")
            continue
        width = max(len(r) for r in rows)
        rows = [r + [""] * (width - len(r)) for r in rows]
        print(f"### Table {n} (page {page}, {len(rows)} rows)\n")
        print("| " + " | ".join(rows[0]) + " |")
        print("|" + "---|" * width)
        for r in rows[1:]:
            print("| " + " | ".join(c.replace("|", "\\|") for c in r) + " |")
        print()


# ---------------------------------------------------------------- forms


def list_fields(path, password):
    if fitz:
        doc = open_doc(path, password)
        out = []
        for page in doc:
            for w in page.widgets() or []:
                f = {"name": w.field_name, "type": w.field_type_string, "value": w.field_value, "page": page.number + 1}
                if w.field_type_string in ("CheckBox", "RadioButton"):
                    f["on_value"] = w.on_state() if hasattr(w, "on_state") else True
                if w.choice_values:
                    f["choices"] = w.choice_values
                if w.field_label:
                    f["label"] = w.field_label
                out.append(f)
        return out
    reader = open_doc(path, password)
    out = []
    for name, fld in (reader.get_fields() or {}).items():
        f = {"name": name, "type": {"/Tx": "Text", "/Btn": "Button", "/Ch": "Choice", "/Sig": "Signature"}.get(fld.get("/FT"), str(fld.get("/FT"))), "value": fld.get("/V")}
        if fld.get("/_States_"):
            f["states"] = [s for s in fld["/_States_"]]
        if fld.get("/Opt"):
            f["choices"] = [str(o) for o in fld["/Opt"]]
        out.append(f)
    return out


def cmd_fields(a):
    need("fitz", "pypdf")
    fields = list_fields(a.file, a.password)
    if not fields:
        print("This PDF has no fillable form fields. To fill it anyway, add text at positions with PyMuPDF (see reference/forms.md).")
        return
    print(json.dumps(fields, indent=2, ensure_ascii=False, default=str))


def cmd_fill(a):
    need("fitz", "pypdf")
    with open(a.data, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        fail("the data file must be a JSON object: {\"field name\": value, ...}")
    filled = set()
    if fitz:
        doc = open_doc(a.file, a.password)
        for page in doc:
            for w in page.widgets() or []:
                if w.field_name not in data:
                    continue
                v = data[w.field_name]
                if w.field_type_string in ("CheckBox", "RadioButton"):
                    on = w.on_state() if hasattr(w, "on_state") else True
                    w.field_value = on if v in (True, "true", "yes", "on", 1, on) else "Off"
                else:
                    w.field_value = "" if v is None else str(v)
                w.update()
                filled.add(w.field_name)
        if a.flatten:
            if hasattr(doc, "bake"):
                doc.bake()
            else:
                print("warning: this PyMuPDF has no bake(); the form was not flattened", file=sys.stderr)
        doc.save(a.out, garbage=3, deflate=True)
    else:
        reader = open_doc(a.file, a.password)
        writer = pypdf.PdfWriter(clone_from=reader)
        names = set((reader.get_fields() or {}).keys())
        values = {k: ("" if v is None else ("/Yes" if v is True else "/Off" if v is False else str(v))) for k, v in data.items()}
        for page in writer.pages:
            writer.update_page_form_field_values(page, values, auto_regenerate=False)
        writer.set_need_appearances_writer(True)
        if a.flatten:
            print("warning: flattening needs PyMuPDF; the form stays editable", file=sys.stderr)
        with open(a.out, "wb") as f:
            writer.write(f)
        filled = names & set(data)
    missing = sorted(set(data) - filled)
    print(f"filled {len(filled)} field(s) -> {a.out}")
    if missing:
        print(f"not found in the form: {', '.join(missing)} (run `fields` for the exact names)")


# ---------------------------------------------------------------- page operations


def cmd_merge(a):
    need("fitz", "pypdf")
    if fitz:
        out = fitz.open()
        for p in a.inputs:
            with fitz.open(p) as src:
                out.insert_pdf(src)
        out.save(a.out, garbage=3, deflate=True)
        n = out.page_count
    else:
        w = pypdf.PdfWriter()
        for p in a.inputs:
            w.append(p)
        with open(a.out, "wb") as f:
            w.write(f)
        n = len(w.pages)
    print(f"merged {len(a.inputs)} file(s), {n} pages -> {a.out}")


def write_pages(src_path, indexes, out_path, password, rotate=0):
    if fitz:
        src = open_doc(src_path, password)
        out = fitz.open()
        for i in indexes:
            out.insert_pdf(src, from_page=i, to_page=i)
            if rotate:
                pg = out[-1]
                pg.set_rotation((pg.rotation + rotate) % 360)
        out.save(out_path, garbage=3, deflate=True)
    else:
        reader = open_doc(src_path, password)
        w = pypdf.PdfWriter()
        for i in indexes:
            w.add_page(reader.pages[i])
            if rotate:
                w.pages[-1].rotate(rotate)
        with open(out_path, "wb") as f:
            w.write(f)


def cmd_split(a):
    need("fitz", "pypdf")
    n = page_count(open_doc(a.file, a.password))
    ensure_dir(a.outdir)
    base = os.path.splitext(os.path.basename(a.file))[0]
    step = max(1, a.every)
    for start in range(0, n, step):
        idx = list(range(start, min(n, start + step)))
        name = os.path.join(a.outdir, f"{base}_p{start + 1:03d}" + (f"-{idx[-1] + 1:03d}" if len(idx) > 1 else "") + ".pdf")
        write_pages(a.file, idx, name, a.password)
    print(f"split {n} pages into {(n + step - 1) // step} file(s) in {a.outdir}")


def cmd_pages(a):
    need("fitz", "pypdf")
    idx = parse_pages(a.range, page_count(open_doc(a.file, a.password)))
    write_pages(a.file, idx, a.out, a.password)
    print(f"wrote {len(idx)} page(s) -> {a.out}")


def cmd_rotate(a):
    need("fitz", "pypdf")
    if a.degrees % 90:
        fail("degrees must be a multiple of 90")
    n = page_count(open_doc(a.file, a.password))
    chosen = set(parse_pages(a.pages, n))
    if fitz:
        doc = open_doc(a.file, a.password)
        for i in chosen:
            doc[i].set_rotation((doc[i].rotation + a.degrees) % 360)
        doc.save(a.out, garbage=3, deflate=True)
    else:
        reader = open_doc(a.file, a.password)
        w = pypdf.PdfWriter(clone_from=reader)
        for i in chosen:
            w.pages[i].rotate(a.degrees)
        with open(a.out, "wb") as f:
            w.write(f)
    print(f"rotated {len(chosen)} page(s) by {a.degrees} -> {a.out}")


# ---------------------------------------------------------------- render & images (PyMuPDF)


def cmd_render(a):
    if not fitz:
        fail(
            "rendering needs PyMuPDF (python -m pip install pymupdf — ask the user first).\n"
            "Alternative without Python packages: poppler's `pdftoppm -png -r 110 file.pdf outprefix`.",
            3,
        )
    doc = open_doc(a.file, a.password)
    ensure_dir(a.outdir)
    for i in parse_pages(a.pages or "1-3", doc.page_count):
        name = os.path.join(a.outdir, f"page_{i + 1:03d}.png")
        doc[i].get_pixmap(dpi=a.dpi).save(name)
        print(name)


def cmd_images(a):
    if not fitz:
        fail("extracting images needs PyMuPDF (python -m pip install pymupdf — ask the user first), or poppler's `pdfimages -png`.", 3)
    doc = open_doc(a.file, a.password)
    ensure_dir(a.outdir)
    seen = set()
    count = 0
    for i in parse_pages(a.pages, doc.page_count):
        for img in doc[i].get_images(full=True):
            xref = img[0]
            if xref in seen:
                continue
            seen.add(xref)
            info = doc.extract_image(xref)
            if info["width"] < a.min_size or info["height"] < a.min_size:
                continue
            count += 1
            name = os.path.join(a.outdir, f"page{i + 1:03d}_img{count:03d}.{info['ext']}")
            with open(name, "wb") as f:
                f.write(info["image"])
            print(f"{name} ({info['width']}x{info['height']})")
    if not count:
        print("No embedded images found (vector drawings are not images: use `render` instead).")


# ---------------------------------------------------------------- main


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--password", help="password of an encrypted PDF")
    sub = p.add_subparsers(dest="cmd", required=True)
    pages_help = 'pages like "1-3,5" or "8-" (1-based; default all)'

    s = sub.add_parser("info", help="page count, size, metadata, form fields, whether there is a text layer")
    s.add_argument("file")
    s.set_defaults(func=cmd_info)

    s = sub.add_parser("text", help="extract the text, page by page")
    s.add_argument("file")
    s.add_argument("--pages", help=pages_help)
    s.add_argument("--layout", action="store_true", help="keep the reading order / column layout")
    s.add_argument("--out", help="write to this file instead of printing")
    s.set_defaults(func=cmd_text)

    s = sub.add_parser("tables", help="extract tables as Markdown or CSV files")
    s.add_argument("file")
    s.add_argument("--pages", help=pages_help)
    s.add_argument("--csv", metavar="DIR", help="write one CSV per table into DIR")
    s.add_argument(
        "--strategy",
        choices=["lines", "text"],
        default="lines",
        help="find tables by their ruling lines (default) or by text alignment (tables without lines)",
    )
    s.set_defaults(func=cmd_tables)

    s = sub.add_parser("fields", help="list the fillable form fields as JSON")
    s.add_argument("file")
    s.set_defaults(func=cmd_fields)

    s = sub.add_parser("fill", help="fill form fields from a JSON object {name: value}")
    s.add_argument("file")
    s.add_argument("data", help="JSON file with the values")
    s.add_argument("out")
    s.add_argument("--flatten", action="store_true", help="make the filled form non-editable (PyMuPDF)")
    s.set_defaults(func=cmd_fill)

    s = sub.add_parser("merge", help="merge PDFs in the given order")
    s.add_argument("out")
    s.add_argument("inputs", nargs="+")
    s.set_defaults(func=cmd_merge)

    s = sub.add_parser("split", help="split into one file per page (or per N pages)")
    s.add_argument("file")
    s.add_argument("outdir")
    s.add_argument("--every", type=int, default=1, help="pages per file (default 1)")
    s.set_defaults(func=cmd_split)

    s = sub.add_parser("pages", help="extract or reorder pages into a new PDF")
    s.add_argument("file")
    s.add_argument("range", help='pages in the order wanted, e.g. "3,1-2" or "5-"')
    s.add_argument("out")
    s.set_defaults(func=cmd_pages)

    s = sub.add_parser("rotate", help="rotate pages")
    s.add_argument("file")
    s.add_argument("degrees", type=int, help="90, 180 or 270 (clockwise)")
    s.add_argument("out")
    s.add_argument("--pages", help=pages_help)
    s.set_defaults(func=cmd_rotate)

    s = sub.add_parser("render", help="render pages to PNG images (to look at them; PyMuPDF)")
    s.add_argument("file")
    s.add_argument("outdir")
    s.add_argument("--pages", help='pages to render (default "1-3")')
    s.add_argument("--dpi", type=int, default=110)
    s.set_defaults(func=cmd_render)

    s = sub.add_parser("images", help="extract embedded images (PyMuPDF)")
    s.add_argument("file")
    s.add_argument("outdir")
    s.add_argument("--pages", help=pages_help)
    s.add_argument("--min-size", type=int, default=32, help="skip images smaller than this many pixels (default 32)")
    s.set_defaults(func=cmd_images)

    a = p.parse_args()
    try:
        a.func(a)
    except BrokenPipeError:
        pass
    except Exception as e:  # report library errors briefly instead of a traceback
        fail(f"{type(e).__name__}: {e}")


if __name__ == "__main__":
    main()
