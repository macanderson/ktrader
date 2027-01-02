# The lake: Parquet in a bucket, and the ClickHouse server that asks it

`node terraform/live/lake/up.mjs` switches it on, updates it and checks it: "Switch it on".

| File                    | Holds                                                                                        |
| ----------------------- | -------------------------------------------------------------------------------------------- |
| `main.tf`               | The bucket `ktrader-lake-…`: `v1/<table>/date=/hour=/` and `v1-sealed/`                      |
| `server.tf`             | The machine, its role, the five alarms                                                       |
| `ask.tf`                | Who may ask the lake: a Session Manager document, a policy and a role for each of two logins |
| `hold.auto.tfvars`      | `hold_days`: how long new days stay shut for `author`                                        |
| `before.sh`             | What `../../run.sh` finds out before a plan: the commit, and the list of sealed series       |
| `up.mjs`                | The one command: apply, install, start, and every check on the server that runs              |
| `boot.sh.tpl`           | First boot: fetches `commit` of this repository and runs `server/install.sh`                 |
| `server/`               | What runs on the machine. `install.sh` can run again at any time, `verify.sh` has the checks |
| `tests/lake.tftest.hcl` | `terraform test`: the files, planned against a made-up AWS                                   |
| `tests/boot.sh`         | A first boot from an empty disk on a made-up machine, with the real ClickHouse and loader    |
| `tests/up.test.mjs`     | `up.mjs`, `before.sh` and `../../run.sh` with a made-up `aws` and `terraform`                |

**The decision** (the owner, 31 December 2026): every recorded row is kept as Parquet in S3, and one ClickHouse
server asks it in SQL. Parquet is the lasting copy. The newest 3 to 6 months also lie on the server's own fast
disk, older rows are read from the bucket through ClickHouse. So losing the server loses nothing.
The session that built this could not reserve a number for a decision record: whoever can, runs
`node scripts/adr.mjs new` with this paragraph and replaces it by the record's path.

One `i8g.2xlarge` with Amazon Linux 2023 in the network of `../platform`: 8 processors, 64 GB, one fast disk of
1,875 GB that comes with the machine. No port is open, there is no SSH key, and ClickHouse listens on 127.0.0.1
only. The way in is Session Manager. The role lists and reads the tape's and the market's bucket and `lake/v1/` of
the documents', reads and writes the lake, adds files below `rest/v1/` of the tape's bucket for the reference
recorder, sends numbers to CloudWatch, and is refused every parameter, the bot's keys among them.

## Switch it on

```bash
git fetch origin main && git checkout --detach origin/main
node terraform/live/lake/up.mjs                # the same again after every change that should run there
node terraform/live/lake/up.mjs check          # only the checks
```

**It needs**

- `aws`, `session-manager-plugin`, `terraform` 1.17, `jq`, `git` and Node (`.nvmrc`) on this computer. It says which is missing.
- AWS: the profile `ktrader` or keys in the environment, with the rights of an administrator of the account
  (it makes roles, a machine, a bucket, documents and alarms). `aws login --profile ktrader` signs in. As the
  account's root user all works but the two roles, which root cannot take: it then says so in the check.
- GitHub: a way to read the private `macanderson/ktrader-data`, as a checkout beside this one, at
  `KTRADER_DATA`, or through git's own login. The list of sealed series comes from its `main`.
- `../platform` applied: the network is read from it. `../market` too, when its bucket is to be read.

**It does**, and each step again does no harm: the provider that lets a workflow of GitHub sign in, once for
the account. The plan, which it refuses to apply when it deletes or replaces anything. The apply. This commit on
the machine (`server/update.sh`), which installs, fetches the list, runs the door and starts the loader
(`server/start.sh`): with a `lake rebuild` first when the bucket holds Parquet and the disk is empty. ClickHouse
restarts only for another version or other settings. Then the checks, a line for each, `pass` or `FAIL`: what
has to run does, with one loader; the list is the one that was applied; a second loader and a rebuild beside it
are refused; everything since 30 December 2026 is loaded and sorted as this commit sorts; `lake health`; the newest row is under 15 minutes old
for an hour on end; `lake check 2026-12-31`, and every whole day with `--every-day`; a query over that day of
all trades within 10 seconds, from the fast disk and from S3; `lake ask` as `author` and as `judge` through
Session Manager; a sealed row refused to both, by asking for a count; held rows for `judge` alone; the log of
reads; what a day takes, and whether 92 such days fit on the disk.

**All is well** when it ends with `All <n> checks pass. The lake is on.` and 0. It ends with 1 when a check
failed (the rest stands: solve the cause, then `check`) and with 2 when it could not get that far. The first
time the loader needs hours to come back to 30 December: `--hours <n>` says how long to wait, 48 when nothing
is said, and the command may be stopped and started again at any time.

Only the plan: `terraform/run.sh lake plan`.

## Start the loader

`up.mjs` does it. By hand, on the machine: `sudo ktrader-lake-start`. The first boot does not start it, and no later
start of the machine does on a disk that was made anew. Such a disk holds no table, and the loader would convert
every raw file again: that is days of work, and reading raw files that are older than a month costs $30 a TB. So
`ktrader-lake-start` looks into the bucket first, and makes the tables from Parquet when there is any. After that the
loader comes back by itself with every restart of the machine.

One program at a time writes: `lake load` and `lake rebuild` hold a lock, and a second one ends with 75 and says why
(`apps/lake/lock.go`). `sudo lake rebuild` stops the loader, makes every fast table anew, runs the door and starts
the loader again. When it fails the loader stays off until one went through.

## The list of sealed series

`/etc/ktrader/sealed.tsv` on the machine. Without it nothing is loaded and nobody is answered. It is a file of
`macanderson/ktrader-data` and stands nowhere in this repository. Its way: `before.sh` takes it from that repository's
`main` at each plan, refuses one with a fault and the made-up one, and keeps it in a file that only you can read.
Terraform puts that file into the lake's private bucket as `server/sealed.tsv`, and writes its name and hash into the
plan and the state, never a line. `ktrader-lake-seal` fetches it at every install, before every start of the loader and
every five minutes. A list with a fault is not taken, the one before stays, and `ktrader-lake-silent` rings.
**A changed list:** merge it in `ktrader-data`, then `terraform/run.sh lake apply`. Files with rows that a new line can
shut are read by nobody but the loader at once, and come back one by one as the loader has sorted them again, newest
first. The same holds after an update whose loader sorts better than the one before (`apps/lake/hidden.go`), and the
check of the backlog waits for it: `SELECT count() FROM lake_load.unsorted` as `loader` says how many are left.

Through the bucket and not through Parameter Store (decision of 1 January 2027, no ADR number: cloud session): the
machine reads that bucket anyway, and its role goes on without a right to any parameter.

## The recorder of reference data

`ktrader-lake-reference` (`apps/lake/reference`) runs here, because it needs an address that no other reader of Kalshi's
REST API shares, and this machine has one of its own (decision of 1 January 2027, no ADR number: cloud session). So start
no other reader of that API on this machine. It asks once in 700 ms and writes to `rest/v1/` in the tape's bucket.
`curl -s 127.0.0.1:8789/health` on the machine says how it is.

## What the machine gives the program, and what it asks of it

`/usr/local/bin/lake` is `server/lake.sh`: it sets the names below and starts the program that `install.sh`
built from `apps/lake` with `go build .`. The loader's unit `ktrader-lake.service` runs `lake load` as the user
`ktrader-lake`.

| Name                                     | Is                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------- |
| `LAKE_BUCKET`                            | Where Parquet goes                                                        |
| `TAPE_BUCKET`, `MARKET_BUCKET`           | The raw files of Kalshi and of the price sources. `lake load` only reads  |
| `DOCUMENTS_BUCKET`                       | Our bots' records, below `lake/v1/`. `server/lake.sh` makes the name      |
| `REGION`, `AWS_REGION`                   | `us-east-2`                                                               |
| `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` | The login `loader` of ClickHouse                                          |
| `HOLD_DAYS`                              | For the door only                                                         |
| `LAKE_FAST_DAYS`, `LAKE_FAST_BOOK_DAYS`  | How many days lie on the fast disk: `server/fast-days.conf`               |
| `LAKE_LOCK`                              | The file whose lock the one writer holds                                  |
| `LAKE_DIR`                               | A folder of the loader's own on the small disk. In the loader's unit only |

ClickHouse answers on `127.0.0.1`, port 9000 for its own protocol and 8123 for HTTP, and only with a
password. The program uses `loader`: it may do everything with tables and nothing with logins. ClickHouse
reads S3 with the machine's role when a bucket is written as
`https://<bucket>.s3.us-east-2.amazonaws.com/<key>`: the role is tied to that form (`server/clickhouse.xml`).

The logins `author`, `judge` and `loader`, and which rows each may read: `apps/lake/door/README.md`. `install.sh` makes
their passwords once, in `/etc/ktrader/login/`: only root reads them, `ktrader-lake` the loader's, and `lake-author` and
`lake-judge` each their own ("Who may ask"). `ktrader-lake-door`
runs the door after every start of ClickHouse and once an hour, and then copies the log of reads to `log/reads/` in the
bucket. A table that the program just made stays shut for `author` and `judge` until then, which is a minute at most:
`ktrader-lake-tables` looks for new ones and runs the door.

What the machine asks of the program:

- `lake health` ends with 0 when all is well, also on a disk without any table, and otherwise with something
  else. It prints one JSON object with two numbers. `behindMinutes`: how many minutes the newest row in
  ClickHouse lies behind the newest raw file. `unknownFields`: how many fields no table has a column for,
  counted over a span that the program picks. The alarm rings while it is above 0.
- `lake load` goes on until it is told to stop. An exit with 78 means a wrong setting, and it is not started again.

`server/heartbeat.sh` asks once a minute, and `tests/boot.sh` fails when the answer has another form.

**Is every day there, and whole?** Two timers answer that for the app's `system_health` (`lake`):

- `ktrader-lake-days`, once an hour: `lake check` of one finished day that nobody has counted yet, the newest first. It
  reads the day's raw files again, line by line, against the Parquet. The results stay in `/var/lib/ktrader-lake/days/`.
- `ktrader-lake-state`, every ten minutes: the days that are loaded, the days that were counted and `lake health`, as
  `lake/health.json` in the app's documents. `apps/web/server/capabilities/lake.ts` says from it what is wrong.

## Who may ask

`apps/lake/ask/lake ask "<sql>"` asks from a cloud session, and `apps/lake/ask/README.md` says how it travels.
The role that a caller comes with decides its login, and nothing in its command does:

| Role                  | Who may take it                                                                         | Reads as |
| --------------------- | --------------------------------------------------------------------------------------- | -------- |
| `ktrader-lake-author` | Whoever has a right to take roles in this account: sessions, studies, scans             | `author` |
| `ktrader-lake-judge`  | A workflow of `ktrader-data` on its branch `main`, through GitHub's sign-in. No session | `judge`  |

A third role, `ktrader-lake-variables`, reads as `judge` too and may write below `variables/` in the app's documents. The
same workflows can take it: the nightly job of the variables does (`variables-job.tf`).
`up.mjs` takes `ktrader-lake-judge` too, under the name `ktrader-lake-check`, for its two questions of a count.
`terraform/run.sh lake output ask_roles` has both addresses. Each role has one policy of the same name with `-ask-`: a
session on this machine with its login's document, and the machine's id. It allows no session without a document, so no
shell, and no login is `loader`. A role with both policies reads as `author`.

A role that can already start any session on this machine (`ssm:StartSession` without a document) is root
there and reads everything, and so does one that reads the bucket: keep both to the role that applies this root.

## Do something on the machine

```bash
aws ssm start-session --region us-east-2 --target "$(terraform/run.sh lake output -raw machine)"
sudo lake health
sudo lake ask "SELECT count() FROM lake.trades" --purpose "<what for, 20 characters or more>"   # as `author`
sudo clickhouse-client                         # as `default`, with every right: not for a study. A view that
                                               # reads the bucket wants: SETTINGS s3_allow_server_credentials_in_user_queries = 1
sudo ktrader-lake-verify                       # the checks of up.mjs, one at a time
sudo systemctl restart ktrader-lake-door       # after a new HOLD_DAYS in /etc/ktrader/lake.conf
sudo journalctl -u ktrader-lake -u ktrader-lake-heartbeat -u clickhouse-server -n 50
```

**Change what runs there:** merge it, and run `up.mjs` again. A new `commit` in a plan alone changes no machine.
Without this computer's tools, on the machine:

```bash
cd /opt/ktrader && sudo git fetch -q --depth 1 https://github.com/macanderson/ktrader.git <commit> &&
  sudo git checkout -q --force FETCH_HEAD && sudo bash terraform/live/lake/server/update.sh
```

`hold_days` reaches a machine only at its first boot: on one that runs change `/etc/ktrader/lake.conf` too.

## The fast disk

It keeps its files over a restart and loses them when the machine stops, changes its type or is made anew.
So nothing lives only there. At every start `server/disk.sh` mounts it at `/var/lib/clickhouse`, before
ClickHouse. When it is empty it gets a file system and leaves the note `/var/lib/ktrader-lake-disk/new`, and
the loader waits ("Start the loader"). Tables and views that were made with SQL are gone then, and
`lake rebuild` makes them all. The logins come back by themselves, with the same passwords.

`server/fast-days.conf` says how many days lie here: 92, and of the whole order book none until a day is measured.
The loader drops what is older. In the bucket every day stays for good.

## When it is unwell

Five alarms mail the owner, each once more when it is over. `server/heartbeat.sh` sends their numbers.

- **`ktrader-lake-silent`**: no sign of life for five of ten minutes. `journalctl -u ktrader-lake-heartbeat -n 20`
  has the reason, `sudo lake health` names the problems. A door that failed also ends here:
  `journalctl -u ktrader-lake-door -n 20`, and a list of sealed series that cannot be fetched:
  `journalctl -u ktrader-lake-seal -n 20`. ClickHouse: `systemctl status clickhouse-server`,
  `ls /var/log/clickhouse-server`. No session either: the machine is gone. `up.mjs` makes
  a new one and its tables. The recorders write to their own bucket
  meanwhile, and nothing is lost.
- **`ktrader-lake-behind`**: the newest row is more than 30 minutes old. `systemctl status ktrader-lake`, then
  its log. It also rings on a new machine until the loader has caught up.
- **`ktrader-lake-disk`**: the fast disk is more than 80% full. Keep fewer days in `server/fast-days.conf`: older
  rows stay in the bucket and can still be asked.
- **`ktrader-lake-unknown-fields`**: a source sent a field that no table has a column for. It is in the column
  `extra`, and nothing is lost. Give it a column in `apps/lake/sql`.

- **`ktrader-lake-reference`**: for four hours the recorder of reference data was not well.
  `journalctl -u ktrader-lake-reference -n 20`, and `apps/lake/reference/README.md`.

## What it costs

Prices of 31 December 2026 for us-east-2, a month: the machine about $501. Its small disk, 50 GB, $4. One IPv4
address, about $4. Five alarms and five numbers a minute, about $2. The roles, documents and
sessions cost nothing. The bucket: $23 a TB in a file's first
month, then $4, and $30 for each TB that is read from the older ones.
