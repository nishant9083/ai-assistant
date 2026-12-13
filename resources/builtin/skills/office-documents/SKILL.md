---
name: office-documents
description: Reads, creates and edits Microsoft Office files — Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) — and converts between them, PDF, CSV and Markdown. Use whenever a task involves a .docx, .xlsx, .xlsm or .pptx file, a spreadsheet to analyze or produce, or a report or slide deck to generate.
---

# Word, Excel and PowerPoint

## Reading: scripts/office.py (no packages needed)

Run with Python from run_command, by the full path the skill tool showed:

| Command                                                                                         | Gives                                                                                |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `python <skill>/scripts/office.py read file.docx`                                               | The document as Markdown: headings, lists, tables                                    |
| `python <skill>/scripts/office.py read file.xlsx [--sheet Sales] [--max-rows 200] [--formulas]` | Each sheet as a table; dates as dates; `--formulas` shows formulas with their values |
| `python <skill>/scripts/office.py sheets file.xlsx`                                             | The sheets and their sizes — start here for big workbooks                            |
| `python <skill>/scripts/office.py csv file.xlsx DIR [--sheet Sales]`                            | One CSV per sheet, for analysis (see the data-analysis skill)                        |
| `python <skill>/scripts/office.py read file.pptx [--notes]`                                     | The text of each slide, its tables, and speaker notes                                |

It uses only Python's standard library, so it works everywhere Python does. Formula values are the ones Excel last
saved; a file written by a program that doesn't compute formulas shows them empty — use `--formulas` to see them.
Old `.doc`, `.xls` and `.ppt` files must be converted first: `soffice --headless --convert-to docx file.doc` (LibreOffice).

## Creating and editing

Use the libraries below (check with `python -c "import docx, openpyxl, pptx"`; installing them needs the user's OK:
`python -m pip install python-docx openpyxl python-pptx`). In Node projects, the `docx`, `exceljs` and `pptxgenjs`
packages do the same. Examples are in [reference/libraries.md](reference/libraries.md).

- **Edit, don't rebuild**: open the existing file, change what was asked, save under a new name unless the user wants
  it replaced. Keep styles, formatting and other content intact.
- **Excel**: write formulas (`=SUM(B2:B10)`) rather than computed values when the sheet should stay live; set number
  formats for money, percentages and dates; freeze the header row; size columns to fit. openpyxl doesn't keep charts
  and images of existing files reliably: warn before editing a workbook that has them.
- **Word**: use the document's own styles (Heading 1, List Bullet, …) instead of manual formatting, so the result
  matches. For a long or richly formatted document, writing Markdown and converting with pandoc
  (`pandoc in.md -o out.docx --reference-doc template.docx`) is often simplest.
- **PowerPoint**: start from the user's template when there is one (its layouts and theme); keep slides short — a
  title and a few bullets — and put details in the notes.

Afterwards, read the result back with `office.py read` to check it, and for layout convert to PDF and look at a page:
`soffice --headless --convert-to pdf out.docx`, then render it with the pdf skill.

## Converting

| From → to                 | Tool                                                               |
| ------------------------- | ------------------------------------------------------------------ |
| docx/xlsx/pptx → PDF      | `soffice --headless --convert-to pdf file` (LibreOffice)           |
| Markdown ↔ docx           | `pandoc in.md -o out.docx` / `pandoc in.docx -t gfm -o out.md`     |
| xlsx → CSV                | `office.py csv`                                                    |
| CSV → xlsx                | openpyxl or pandas `to_excel` (adds formatting the CSV can't hold) |
| doc/xls/ppt → new formats | `soffice --headless --convert-to docx file` (or `xlsx`, `pptx`)    |

If a tool isn't installed, say which one would be needed rather than guessing a workaround.
