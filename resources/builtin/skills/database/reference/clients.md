# Database command line clients

Run them non-interactively: pass the query on the command line, never open an interactive prompt. Take connection
details from the project's configuration; pass passwords through the client's environment variable, not on the
command line, and don't echo them.

## PostgreSQL — psql

```bash
psql "$DATABASE_URL" -c "\dt"                       # tables
psql "$DATABASE_URL" -c "\d+ orders"                # columns, indexes, constraints
psql "$DATABASE_URL" -c "SELECT * FROM orders LIMIT 5"
psql "$DATABASE_URL" -At -F ',' -c "SELECT …"       # unaligned CSV-like output
psql "$DATABASE_URL" -c "EXPLAIN ANALYZE SELECT …"
psql -h localhost -U app -d app -c "…"              # password via PGPASSWORD or ~/.pgpass
```

## MySQL / MariaDB — mysql

```bash
mysql -h 127.0.0.1 -u app -p"$MYSQL_PWD" app -e "SHOW TABLES"
mysql … app -e "SHOW CREATE TABLE orders\G"
mysql … app -e "DESCRIBE orders"
mysql … app --batch -e "SELECT * FROM orders LIMIT 5"     # tab-separated
mysql … app -e "EXPLAIN FORMAT=TREE SELECT …"
```

(`MYSQL_PWD` set in the environment is read automatically; then leave out `-p`.)

## SQL Server — sqlcmd

```bash
sqlcmd -S localhost -U sa -d app -Q "SELECT name FROM sys.tables"
sqlcmd -S localhost -U sa -d app -Q "EXEC sp_help 'dbo.orders'"
sqlcmd -S localhost -U sa -d app -Q "SELECT TOP 5 * FROM dbo.orders" -W -s ","
```

(Password via the `SQLCMDPASSWORD` environment variable.)

## MongoDB — mongosh

```bash
mongosh "$MONGODB_URI" --quiet --eval "db.getCollectionNames()"
mongosh "$MONGODB_URI" --quiet --eval "db.orders.findOne()"
mongosh "$MONGODB_URI" --quiet --eval "db.orders.countDocuments({ status: 'open' })"
mongosh "$MONGODB_URI" --quiet --eval "JSON.stringify(db.orders.find({}).limit(5).toArray())"
mongosh "$MONGODB_URI" --quiet --eval "db.orders.find({ userId: 1 }).explain('executionStats')"
```

## Redis — redis-cli

```bash
redis-cli -u "$REDIS_URL" --scan --pattern "session:*" | head
redis-cli -u "$REDIS_URL" TYPE key
redis-cli -u "$REDIS_URL" GET key
```

Avoid `KEYS *` on a large or shared Redis: use `--scan`.

## In Docker

`docker compose ps` to find the service, then run the client inside it:
`docker compose exec -T db psql -U app -d app -c "\dt"` (`-T`: no TTY, for non-interactive use).
