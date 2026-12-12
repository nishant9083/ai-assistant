# PDF forms

## Fillable forms (AcroForm)

1. `python scripts/pdf.py fields form.pdf` lists every field: `name`, `type` (Text, CheckBox, RadioButton, ComboBox,
   ListBox, Signature), current `value`, `choices` for lists and `on_value` for checkboxes.
2. Write the values as JSON, using the exact names:

   ```json
   { "full_name": "Jane Doe", "date": "2026-01-31", "country": "Germany", "agree": true }
   ```

   - Text fields take strings. Dates and numbers are text too: use the format the form expects.
   - Checkboxes take `true` / `false`. Radio buttons take the `on_value` of the option to select.
   - Choice fields take one of the listed `choices`.

3. `python scripts/pdf.py fill form.pdf values.json filled.pdf` — add `--flatten` to make the result non-editable
   (when the user wants a final copy to send).
4. Verify: run `fields` on the output, or `render` the page and look at it.

Fields the script reports as "not found" have a different name in the form: check `fields` again (names are
case-sensitive and may contain dots for nested fields, e.g. `applicant.name`).

## Forms without fields (flat PDFs)

Write text onto the page at coordinates with PyMuPDF:

```python
import pymupdf  # or: import fitz as pymupdf

doc = pymupdf.open("form.pdf")
page = doc[0]
# find where the labels are, then write next to them
for label, value in {"Name:": "Jane Doe", "Date:": "2026-01-31"}.items():
    hits = page.search_for(label)
    if hits:
        r = hits[0]
        page.insert_text((r.x1 + 6, r.y1 - 2), value, fontsize=10)
doc.save("filled.pdf")
```

PDF coordinates are in points (1/72 inch) from the top-left in PyMuPDF. Render the page afterwards and look at it to
check the text sits where it should; adjust offsets and font size until it does.

## Signatures

Inserting an image of a signature is possible (`page.insert_image(rect, filename="sig.png")`). A cryptographic digital
signature needs dedicated tools (for example pyHanko) and the user's certificate: explain this rather than faking one.
