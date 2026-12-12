---
name: database
description: Works with databases safely — inspecting schemas, writing and optimizing SQL queries, creating and running migrations with the project's tool, and debugging data problems — for SQLite, PostgreSQL, MySQL/MariaDB, SQL Server and MongoDB. Use for any task involving database schema, queries, migrations, ORMs or data fixes.
---

# Databases

## Safety first

- Find out which database you are pointed at before running anything. Never run statements that change data or
  schema against a production or shared database; ask, and say exactly what would change.
- Read before you write: inspect the schema and sample the data. Use `SELECT … LIMIT` while exploring.
- Changes go through the project's migration tool, not ad-hoc DDL, so every environment gets them.
- For a data fix, first `SELECT` the rows the fix would touch and show the count; then run it in a transaction
  (`BEGIN; … ; COMMIT;`) and verify.
- Connection strings and passwords live in `.env` files and config: use them from there; never print them in your
  answer.

## Find the database and the tools

- Look at the project: ORM / migration configuration (Prisma `schema.prisma`, Django `settings.py`, Rails
  `database.yml`, SQLAlchemy/Alembic `alembic.ini`, TypeORM/Knex/Sequelize config, `docker-compose.yml` services),
  and the environment variables they read (`DATABASE_URL`, …).
- SQLite files (`*.db`, `*.sqlite`, `*.sqlite3`): `scripts/sqlite.py` in this skill (standard library only, opens
  read-only unless `--write`):

  ```bash
  python <skill>/scripts/sqlite.py tables app.db
  python <skill>/scripts/sqlite.py schema app.db orders
  python <skill>/scripts/sqlite.py sample app.db orders -n 10
  python <skill>/scripts/sqlite.py query app.db "SELECT status, COUNT(*) FROM orders GROUP BY status" [--csv out.csv]
  ```

- Server databases through their command line clients, non-interactively — see
  [reference/clients.md](reference/clients.md) for psql, mysql, sqlcmd and mongosh commands to list tables, describe
  them and run a query. When the database runs in Docker, run the client inside the container
  (`docker compose exec db psql -U app -d app -c "…"`).

## Writing queries

- Select the columns you need; join on keys; filter early; paginate large results.
- Always parameterize values from users in application code; never build SQL with string concatenation.
- NULL semantics: `= NULL` is never true (use `IS NULL`); `COUNT(col)` skips NULLs; `NOT IN` with a NULL in the list
  returns nothing.
- Check results against expectations: row counts, totals, and a few individual rows.

## Slow queries

`EXPLAIN` (or `EXPLAIN ANALYZE` on PostgreSQL / MySQL 8, `EXPLAIN QUERY PLAN` on SQLite) and look for full scans of
large tables, then add an index on the filtered / joined columns (through a migration). In application code, look for
N+1 queries (a query inside a loop) and replace them with a join or a batched `IN (…)` query or the ORM's eager
loading.

## Migrations

Use the project's tool and its conventions: `npx prisma migrate dev --name x`, `python manage.py makemigrations`,
`alembic revision --autogenerate -m "x"` (review the generated file!), `rails g migration`, `npx knex migrate:make`,
Flyway/Liquibase files. Make migrations reversible where the tool supports it; for big tables, add columns as nullable
first, backfill, then add constraints. Run them against the local development database only, and run the tests.
