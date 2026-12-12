#!/usr/bin/env python3
"""Inspect and query SQLite databases with the Python standard library. Read-only unless --write is given.

  python sqlite.py tables  <db>                 tables and views with row counts
  python sqlite.py schema  <db> [table]          CREATE statements, columns, indexes, foreign keys
  python sqlite.py sample  <db> <table> [-n 5]   the first rows of a table
  python sqlite.py query   <db> "<SQL>" [--max 200] [--csv out.csv] [--write]
"""
import argparse
import csv
import os
import sqlite3
import sys


def fail(msg, code=1):
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(code)


def connect(path, write=False):
    if not os.path.isfile(path):
        fail(f"database not found: {path}")
    uri = "file:" + os.path.abspath(path).replace("\\", "/") + ("" if write else "?mode=ro")
    try:
        con = sqlite3.connect(uri, uri=True)
        con.execute("SELECT 1 FROM sqlite_master LIMIT 1")
    except sqlite3.DatabaseError as e:
        fail(f"{path} is not a readable SQLite database: {e}")
    return con


def quote(name):
    return '"' + name.replace('"', '""') + '"'


def show(rows, headers, max_rows):
    if not headers:
        return
    shown = rows[:max_rows]
    text = [[("NULL" if v is None else str(v)).replace("\n", " ")[:200] for v in r] for r in shown]
    widths = [min(60, max([len(h)] + [len(r[i]) for r in text])) for i, h in enumerate(headers)]
    print(" | ".join(h.ljust(w)[:w] for h, w in zip(headers, widths)))
    print("-+-".join("-" * w for w in widths))
    for r in text:
        print(" | ".join(v.ljust(w)[:w] for v, w in zip(r, widths)))
    more = f" (showing {len(shown)}; --max or --csv for more)" if len(rows) > len(shown) else ""
    print(f"({len(rows)} row{'s' if len(rows) != 1 else ''}{more})")


def cmd_tables(a):
    con = connect(a.db)
    items = con.execute("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name").fetchall()
    if not items:
        print("No tables.")
    for name, kind in items:
        try:
            n = con.execute(f"SELECT COUNT(*) FROM {quote(name)}").fetchone()[0]
        except sqlite3.DatabaseError as e:
            n = f"? ({e})"
        print(f"{kind:5} {name}: {n} rows")


def cmd_schema(a):
    con = connect(a.db)
    names = [a.table] if a.table else [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name")]
    for name in names:
        row = con.execute("SELECT sql FROM sqlite_master WHERE name = ?", (name,)).fetchone()
        if not row:
            fail(f"no table or view named {name!r}")
        print(f"-- {name}\n{row[0]};")
        cols = con.execute(f"PRAGMA table_info({quote(name)})").fetchall()
        if cols:
            print("-- columns: " + ", ".join(f"{c[1]} {c[2] or 'ANY'}{' PK' if c[5] else ''}{' NOT NULL' if c[3] else ''}" for c in cols))
        for fk in con.execute(f"PRAGMA foreign_key_list({quote(name)})").fetchall():
            print(f"-- foreign key: {fk[3]} -> {fk[2]}({fk[4]})")
        for idx in con.execute("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL", (name,)).fetchall():
            print(f"{idx[0]};")
        print()


def cmd_sample(a):
    con = connect(a.db)
    cur = con.execute(f"SELECT * FROM {quote(a.table)} LIMIT ?", (a.n,))
    show(cur.fetchall(), [d[0] for d in cur.description or []], a.n)


def cmd_query(a):
    con = connect(a.db, write=a.write)
    try:
        cur = con.execute(a.sql)
        rows = cur.fetchall()
        if a.write:
            con.commit()
    except sqlite3.OperationalError as e:
        if "readonly" in str(e).lower():
            fail("the database is opened read-only; this statement changes it. Re-run with --write once the user agreed.")
        fail(str(e))
    except sqlite3.DatabaseError as e:
        fail(str(e))
    headers = [d[0] for d in cur.description or []]
    if not headers:
        print(f"ok ({cur.rowcount if cur.rowcount >= 0 else 0} row(s) changed)")
        return
    if a.csv:
        with open(a.csv, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(headers)
            w.writerows(rows)
        print(f"{len(rows)} row(s) -> {a.csv}")
        return
    show(rows, headers, a.max)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("tables")
    s.add_argument("db")
    s.set_defaults(func=cmd_tables)
    s = sub.add_parser("schema")
    s.add_argument("db")
    s.add_argument("table", nargs="?")
    s.set_defaults(func=cmd_schema)
    s = sub.add_parser("sample")
    s.add_argument("db")
    s.add_argument("table")
    s.add_argument("-n", type=int, default=5)
    s.set_defaults(func=cmd_sample)
    s = sub.add_parser("query")
    s.add_argument("db")
    s.add_argument("sql")
    s.add_argument("--max", type=int, default=200, help="rows to print (default 200)")
    s.add_argument("--csv", help="write all rows to this CSV file")
    s.add_argument("--write", action="store_true", help="allow statements that change the database")
    s.set_defaults(func=cmd_query)
    a = p.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass
    a.func(a)


if __name__ == "__main__":
    main()
