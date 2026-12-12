---
name: data-analysis
description: Analyzes data files and logs — CSV, JSON, Excel, Parquet, SQLite, log files — by writing small scripts to load, clean, summarize, query and chart them, and reports findings with numbers. Use when asked questions about a dataset or logs, to compute statistics, find patterns or anomalies, convert between data formats, or make a chart.
---

# Analyzing data

Compute answers with code; never estimate numbers by reading rows.

## 1. Look before you compute

- Check the size first (`wc -l`, file size) and read only the first lines (read_file with a line range).
- Identify the format, delimiter, encoding, header row, column types, units, timestamps and timezones, and how
  missing values are written.
- Restate the question in terms of columns and filters before writing code.

## 2. Use a script, in the scratch folder

- Write scripts and intermediate files to the scratch folder (`$CODEPILOT_SCRATCH`); refer to the data by full path.
- Python with pandas is the usual choice when available (`python -c "import pandas"` to check); otherwise use the
  standard library (`csv`, `json`, `sqlite3`), Node.js, or command-line tools (`jq` for JSON, `sqlite3`, `awk`).
- Don't install packages without asking. Stream or read in chunks when the file is large.
- Print compact results (counts, aggregates, the top N rows), not whole datasets.

## 3. Clean deliberately

Handle missing values, duplicates, inconsistent spelling or case, mixed types and outliers explicitly, and report how
many rows each step changed or dropped. Never silently drop data.

## 4. Analyze

- Start with shape and distributions: row counts, value counts, min/max/mean/median, nulls per column.
- Group, filter and join to answer the question; sanity-check totals against the raw row count.
- For logs: parse timestamps and levels, count errors by type and over time, and look at the first occurrence and what
  happened just before it.

## 5. Charts

When a chart helps, make it with matplotlib (or the available library), save it as a PNG in the scratch folder, and
look at it with read_file if the model can see images. Label axes and units. Save charts into the workspace only if
the user asked for them.

## Report

The answer first, with the key numbers; then how you computed it (the filters and assumptions), data quality issues
you found, and the script's path so the user can re-run it.
