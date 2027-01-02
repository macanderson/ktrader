# The door of the lake

Everybody who reads the lake uses one of three logins of ClickHouse. The door makes them, and says which rows
each may read. So a strategy is written on old days, and judged on days that its author could not see.

**Decision of 31 December 2026** (the session that built it, for ktrader-data#251, as the contract of the lanes
says: `notes/platform/all-data/SPEC.md` there, "The door"): row policies and rights inside ClickHouse, and no
program in front of it. No ADR number: cloud session.

| Login    | Reads                                                                                | Writes |
| -------- | ------------------------------------------------------------------------------------ | ------ |
| `author` | Open tables whole. Held tables only up to the days that ended `HOLD_DAYS` ago        | no     |
| `judge`  | Every table whole                                                                    | no     |
| `loader` | Everything, sealed rows too. It fills the lake, and no study or person reads with it | yes    |

- **Held** is every table that the list at the top of `door.sql` does not name. A table that nobody thought of is shut.
- **Whole days in UTC**, by `recv_ns`. With 28, a day opens at 0:00 UTC of the 29th day after it. A line whose
  time nobody could read has `recv_ns` 0 and no day: in a held table it stays shut for `author`.
- **Files that are to be sorted again**: neither `author` nor `judge` reads a row of a file that
  `lake_load.unsorted` names. The loader keeps that table (`../hidden.go`). On a new disk it has one row, the empty
  name, and nobody reads anything until a loader has looked. So a table made by hand from other tables of the lake
  has to keep the column `src_key`: without it nobody can tell which of its rows wait.
- **Sealed rows** lie in the database `lake_sealed`. `author` and `judge` have no right there at all. Outside `lake` they
  have one right, to read the names in `lake_load.unsorted`, because the policies ask it.
- **A purpose with every read**: the setting `log_comment`, 20 characters or more, an issue, plan or run and why.
  Without it a read ends with a message.
- **Every read is logged**: `lake_log.reads` has the time, login, purpose, question, tables, rows and error,
  also of a read that was refused. Nobody can switch it off. `author` and `judge` cannot read it.
- **No other way in**: `author` and `judge` have the right to read tables and nothing else, so not `s3()`,
  `url()` or `file()`, no table of their own, no setting.

## What it can open

- Tables of the database `lake` whose engine is a `MergeTree` or `S3`. Each gets its policies first and the right to
  read after that. `<table>_fast` and `<table>_older` count as `<table>`.
- Views with `SQL SECURITY INVOKER`, which is ClickHouse's own choice when a view names none: they pass on the
  policies of the tables below. A view with `DEFINER` would go past them and stays shut.
- A view over the function `s3()` cannot be read by either login. Make a table with `ENGINE = S3` and a view over that.
- Whatever else lies in `lake` stays shut, and `door.sh` names it on every run.

## Run it

On the server it runs by itself after every start of ClickHouse and once an hour (`terraform/live/lake`,
`ktrader-lake-door`). **A new table is shut until it has run**: `sudo systemctl restart ktrader-lake-door` after making one.
The head of `door.sh` has what it needs. It is safe at any time, and reads that run go on.

`log.sh` copies the log to `log/reads/date=<UTC>/` in the lake's bucket: today and the two days before, each time.
What was logged since the last copy is lost with the server's disk.

```bash
CLICKHOUSE=<path of the program> node --test apps/lake/door/door.test.mjs   # 20 seconds, made-up rows only
```

`DOOR=<path>` tries another `door.sh` with the same test. When you change `door.sql`, break it on purpose once and see the
test fail. A new kind of table, view or login gets its case there first.

## What it does not stop

- **Whoever is root on the server** can read every password and every row. Who may be `author` and who `judge` is
  decided by who may read `/etc/ktrader/login/`, so by the rights in AWS of whoever asks.
- **How many rows there are.** `system.tables` and `EXPLAIN ESTIMATE` tell `author` the size of a held table, of all days
  together or of one market. They show no row and no value of one.
- **Rows outside the lake**: a file in a commit, or a source on the web that a study reaches by itself.
- **What `judge` prints.** It may read held rows, so whatever runs with it gives back numbers and no rows.
