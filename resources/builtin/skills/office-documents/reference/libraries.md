# Office libraries: examples

## Excel — openpyxl

```python
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

wb = Workbook()
ws = wb.active
ws.title = "Sales"
ws.append(["Date", "Region", "Amount"])
for row in rows:  # e.g. [datetime.date(2026, 1, 5), "EU", 1200.5]
    ws.append(row)
n = ws.max_row
ws.append(["Total", None, f"=SUM(C2:C{n})"])

for cell in ws[1]:
    cell.font = Font(bold=True)
    cell.fill = PatternFill("solid", fgColor="DDEBF7")
for r in ws.iter_rows(min_row=2, min_col=1, max_col=1):
    r[0].number_format = "yyyy-mm-dd"
for r in ws.iter_rows(min_row=2, min_col=3, max_col=3):
    r[0].number_format = "#,##0.00"
ws.freeze_panes = "A2"
ws.auto_filter.ref = f"A1:C{n}"
for col in ws.columns:
    width = max(len(str(c.value or "")) for c in col)
    ws.column_dimensions[get_column_letter(col[0].column)].width = min(50, width + 2)
wb.save("sales.xlsx")

# editing: load_workbook("in.xlsx") keeps formulas; load_workbook("in.xlsx", data_only=True) reads cached values
```

pandas: `pd.read_excel("in.xlsx", sheet_name=None)` (all sheets), `df.to_excel("out.xlsx", index=False)`; with
`pd.ExcelWriter(path, engine="openpyxl")` several frames go to several sheets.

Charts: `from openpyxl.chart import BarChart, Reference` — `chart.add_data(Reference(ws, min_col=3, min_row=1,
max_row=n), titles_from_data=True)`, `ws.add_chart(chart, "E2")`.

## Word — python-docx

```python
from docx import Document
from docx.shared import Pt, Cm

doc = Document()  # or Document("template.docx") to use its styles
doc.add_heading("Quarterly report", level=0)
doc.add_paragraph("Summary of results for Q1.")
doc.add_heading("Highlights", level=1)
for item in ["Revenue up 12%", "Two new customers"]:
    doc.add_paragraph(item, style="List Bullet")
table = doc.add_table(rows=1, cols=3, style="Light Grid Accent 1")
for cell, text in zip(table.rows[0].cells, ["Region", "Revenue", "Change"]):
    cell.text = text
for region, revenue, change in data:
    cells = table.add_row().cells
    cells[0].text, cells[1].text, cells[2].text = region, f"{revenue:,.0f}", f"{change:+.1%}"
doc.add_picture("chart.png", width=Cm(15))
doc.save("report.docx")
```

Editing: iterate `doc.paragraphs` and `doc.tables`; text lives in runs (`paragraph.runs`) — replacing a placeholder
that is split across runs needs joining them first. Keep the run's formatting by changing `run.text` rather than
re-creating paragraphs.

## PowerPoint — python-pptx

```python
from pptx import Presentation
from pptx.util import Inches, Pt

prs = Presentation()  # or Presentation("template.pptx")
slide = prs.slides.add_slide(prs.slide_layouts[1])  # 0 title, 1 title + content, 5 title only, 6 blank
slide.shapes.title.text = "Roadmap"
body = slide.placeholders[1].text_frame
body.text = "Q1: beta"
for line in ["Q2: launch", "Q3: integrations"]:
    body.add_paragraph().text = line
slide.notes_slide.notes_text_frame.text = "Mention pricing changes."

pic = prs.slides.add_slide(prs.slide_layouts[5])
pic.shapes.title.text = "Growth"
pic.shapes.add_picture("chart.png", Inches(1), Inches(1.5), width=Inches(8))
prs.save("deck.pptx")
```

Layout names of a template: `[l.name for l in prs.slide_layouts]`.

## Node.js

- Excel: `exceljs` (`new ExcelJS.Workbook()`, `worksheet.addRow`, `workbook.xlsx.writeFile`).
- Word: `docx` (`new Document({ sections: [{ children: [new Paragraph(...)] }] })`, `Packer.toBuffer`).
- PowerPoint: `pptxgenjs` (`pres.addSlide().addText(...)`, `pres.writeFile`).
