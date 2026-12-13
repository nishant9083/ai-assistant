---
name: pdf
description: Reads, extracts and edits PDF files — text and tables (to Markdown or CSV), filling forms, merging, splitting, reordering and rotating pages, rendering pages to images, extracting images, and creating PDFs from HTML, Markdown or code. Use whenever a task involves a .pdf file or producing one.
---

# PDF

## Reading: start with read_file

`read_file` opens PDFs directly: metadata and the text of the first pages, or the pages you ask for (`pages: "6-10"`);
with a model that can see images, scanned pages come as images. That is enough to read and summarize most PDFs. Use
the script below for everything else.

## The toolkit: scripts/pdf.py

Run it with Python from run_command, by the full path the skill tool showed (the `scripts/` folder of this skill):

```bash
python <skill folder>/scripts/pdf.py <command> [options]
```

| Command                                                     | Does                                                                    |
| ----------------------------------------------------------- | ----------------------------------------------------------------------- |
| `info file.pdf`                                             | Pages, size, metadata, form fields, and whether there is a text layer   |
| `text file.pdf [--pages 1-3] [--layout] [--out f]`          | Text page by page (`--layout` keeps columns in reading order)           |
| `tables file.pdf [--pages 2] [--csv DIR] [--strategy text]` | Tables as Markdown, or one CSV per table                                |
| `fields file.pdf`                                           | Fillable form fields as JSON (name, type, current value, choices)       |
| `fill file.pdf values.json out.pdf [--flatten]`             | Fill fields from `{"field name": value}`; checkboxes take true/false    |
| `merge out.pdf a.pdf b.pdf …`                               | Merge in order                                                          |
| `split file.pdf DIR [--every N]`                            | One file per page (or per N pages)                                      |
| `pages file.pdf "3,1-2,5-" out.pdf`                         | Extract and/or reorder pages                                            |
| `rotate file.pdf 90 out.pdf [--pages 2,4]`                  | Rotate pages clockwise                                                  |
| `render file.pdf DIR [--pages 1-3] [--dpi 110]`             | Pages as PNG, to look at layout, charts, scans (then read_file the PNG) |
| `images file.pdf DIR`                                       | Extract embedded images                                                 |

An encrypted PDF needs `--password X` before the command name.

The script uses **PyMuPDF** if installed (every command), else **pypdf** (all but tables, render and images; tables
can also use pdfplumber). If a command reports a missing package, tell the user which package and the
`python -m pip install …` command it printed, and ask before installing. Without Python packages, poppler's command
line tools also work if installed: `pdftotext -layout`, `pdftoppm -png`, `pdfimages`, `pdfunite`, `pdfseparate`.

## How to approach common tasks

- **Extract data** (invoices, statements, reports): `info` first; then `tables` for tabular data or `text --layout` for
  forms and key-value layouts. Check totals and row counts against the document; render a page to compare when in
  doubt. For many files, write a small loop script in the scratch folder that calls the toolkit or imports PyMuPDF.
- **Scanned PDFs** (`info` reports no text layer): render pages and read them with a vision model, or OCR them —
  `ocrmypdf in.pdf out.pdf` (adds a text layer) or `tesseract page.png out` if installed. Say that OCR text may contain
  errors.
- **Fill a form**: `fields` to get the exact names and the checkbox "on" values, write the values to a JSON file in
  the scratch folder, `fill`, then `fields` on the output (or `render`) to verify. PDFs without form fields: see
  [reference/forms.md](reference/forms.md).
- **Create a PDF**: see [reference/creating.md](reference/creating.md) — from HTML or Markdown with a headless browser
  (best for styled documents), or with code (reportlab / PyMuPDF) for generated reports.
- **Compare two PDFs**: extract the text of both with `text --out` and diff the files; render pages for visual changes.

Write intermediate files to the scratch folder; write the result the user asked for into the workspace.
