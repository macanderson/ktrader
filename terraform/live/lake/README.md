# The lake: Parquet in a bucket, and the ClickHouse server that asks it

`terraform/run.sh lake plan`, then `terraform/run.sh lake apply`.

| File                    | Holds                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `main.tf`               | The bucket `ktrader-lake-…`: `v1/<table>/date=/hour=/` and `v1-sealed/`                       |
| `server.tf`             | The machine, its role, the four alarms                                                        |
| `ask.tf`                | Who may ask the lake: a Session Manager document and a policy for each of two logins          |
| `boot.sh.tpl`           | First boot: fetches `commit` of this repository and runs `server/install.sh`                  |
| `server/`               | What runs on the machine. `install.sh` can run again at any time                              |
| `tests/lake.tftest.hcl` | `terraform test`: the files, planned against a made-up AWS                                    |
| `tests/boot.sh`         | A first boot from an empty disk on a made-up machine, with the real ClickHouse                |
| `tests/stand-in/`       | Stands in for `apps/lake` in `tests/boot.sh` while the checkout has no loader with a `health` |

**The decision** (the owner, 31 December 2026): every recorded row is kept as Parquet in S3, and one ClickHouse
server asks it in SQL. Parquet is the lasting copy. The newest 3 to 6 months also lie on the server's own fast
disk, older rows are read from the bucket through ClickHouse. So losing the server loses nothing.
The session that built this could not reserve a number for a decision record: whoever can, runs
`node scripts/adr.mjs new` with this paragraph and replaces it by the record's path.

One `i8g.2xlarge` with Amazon Linux 2023 in the network of `../platform`: 8 processors, 64 GB, one fast disk of
1,875 GB that comes with the machine. No port is open, there is no SSH key, and ClickHouse listens on 127.0.0.1
only. The way in is Session Manager. The role lists and reads the tape's and the market's bucket, reads and
writes the lake, sends numbers to CloudWatch, and is refused every parameter, the bot's keys among them.

## Before the first apply

1. `../platform` is applied: the network is read from it. `../market` too, when its bucket is to be read.
2. `commit.auto.tfvars` beside `main.tf` has two lines. `hold_days = <days>` says how long new days stay shut for
   `author` (`apps/lake/door/README.md`): take the hold that `apps/recorder/README.md` names.
   `commit = "<40 letters>"` names a commit of main that holds `apps/lake` and `server/` here. Without the file a plan stops and says so. A commit without the program in
   `apps/lake` fails at the first boot with a message, and leaves a machine with nothing on it.
3. `bash terraform/live/lake/tests/boot.sh` passes on that commit: it then runs the real program.

```bash
terraform/run.sh lake apply
aws ssm start-session --region us-east-2 --target "$(terraform/run.sh lake output -raw machine)"
sudo journalctl -u cloud-final -n 5     # ends with: The lake's server is ready: lake health is ok.
```

## Start the loader

The first boot does not start it, and no later start of the machine does on a disk that was made anew. Such a
disk holds no table, and the loader would convert every raw file again: that is days of work, and reading raw
files that are older than a month costs $30 a TB. Say what comes first, then switch it on:

```bash
sudo runuser -u ktrader-lake -- lake rebuild   # only when the bucket holds Parquet already
sudo rm -f /var/lib/ktrader-lake-disk/new && sudo systemctl enable --now ktrader-lake
journalctl -u ktrader-lake -f
```

After that it comes back by itself with every restart of the machine.

## What the machine gives the program, and what it asks of it

`/usr/local/bin/lake` is `server/lake.sh`: it sets the names below and starts the program that `install.sh`
built from `apps/lake` with `go build .`. The loader's unit `ktrader-lake.service` runs `lake load` as the user
`ktrader-lake`.

| Name                                     | Is                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------- |
| `LAKE_BUCKET`                            | Where Parquet goes                                                        |
| `TAPE_BUCKET`, `MARKET_BUCKET`           | The raw files of Kalshi and of the price sources. Read only               |
| `REGION`, `AWS_REGION`                   | `us-east-2`                                                               |
| `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` | The login `loader` of ClickHouse                                          |
| `HOLD_DAYS`                              | For the door only                                                         |
| `LAKE_DIR`                               | A folder of the loader's own on the small disk. In the loader's unit only |

ClickHouse answers on `127.0.0.1`, port 9000 for its own protocol and 8123 for HTTP, and only with a
password. The program uses `loader`: it may do everything with tables and nothing with logins. ClickHouse
reads S3 with the machine's role when a bucket is written as
`https://<bucket>.s3.us-east-2.amazonaws.com/<key>`: the role is tied to that form (`server/clickhouse.xml`).

The logins `author`, `judge` and `loader`, and which rows each may read: `apps/lake/door/README.md`. `install.sh` makes
their passwords once, in `/etc/ktrader/login/`: only root reads them, `ktrader-lake` the loader's, and `lake-author` and
`lake-judge` each their own ("Who may ask"). `ktrader-lake-door`
runs the door after every start of ClickHouse and once an hour, and then copies the log of reads to `log/reads/` in the
bucket. A table that the program just made stays shut for `author` and `judge` until then.

What the machine asks of the program:

- `lake health` ends with 0 when all is well, also on a disk without any table, and otherwise with something
  else. It prints one JSON object with two numbers. `behindMinutes`: how many minutes the newest row in
  ClickHouse lies behind the newest raw file. `unknownFields`: how many fields no table has a column for,
  counted over a span that the program picks. The alarm rings while it is above 0.
- `lake load` goes on until it is told to stop. An exit with 78 means a wrong setting, and it is not started again.

`server/heartbeat.sh` asks once a minute, and `tests/boot.sh` fails when the answer has another form.

## Who may ask

`apps/lake/ask/lake ask "<sql>"` asks from a cloud session, and `apps/lake/ask/README.md` says how it travels.
The role that a caller comes with decides its login, and nothing in its command does:

| Policy                    | May start the document    | Which runs as | Reads as |
| ------------------------- | ------------------------- | ------------- | -------- |
| `ktrader-lake-ask-author` | `ktrader-lake-ask-author` | `lake-author` | `author` |
| `ktrader-lake-ask-judge`  | `ktrader-lake-ask-judge`  | `lake-judge`  | `judge`  |

A policy allows a session on this machine with its one document, and the machine's id. It allows no session
without a document, so no shell, and no login is `loader`. A role with both policies reads as `author`.

`lake ask` answers nobody on a machine without the list of the series that are kept shut:
`/etc/ktrader/sealed.tsv`, which both users read (`apps/lake/ask/README.md`, "Sealed rows"). The list is a
file of `macanderson/ktrader-data` and no part of this repository. Nothing in this root puts it on the
machine: `install.sh` cannot have it, and `tests/boot.sh` copies a made-up one there.

This root gives neither policy to anybody. Attach `ktrader-lake-ask-author` to the role that cloud sessions
come with, and `ktrader-lake-ask-judge` to the role of the runner that does first readings of a study and
gives back numbers, where those roles are made: `terraform/run.sh lake output ask_policies` has both names.
A role that can already start any session on this machine (`ssm:StartSession` without a document) is root
there and reads everything: keep that to the role that applies this root.

## Do something on the machine

```bash
aws ssm start-session --region us-east-2 --target "$(terraform/run.sh lake output -raw machine)"
sudo lake health
sudo lake ask "SELECT count() FROM lake.trades" --purpose "<what for, 20 characters or more>"   # as `author`
sudo clickhouse-client                         # as `default`, with every right: not for a study
sudo systemctl restart ktrader-lake-door         # after a new table, or a new HOLD_DAYS in /etc/ktrader/lake.conf
sudo journalctl -u ktrader-lake -u ktrader-lake-heartbeat -u clickhouse-server -n 50
```

**Change what runs there:** merge it, and on the machine:

```bash
cd /opt/ktrader && sudo git fetch -q --depth 1 https://github.com/macanderson/ktrader.git <commit> &&
  sudo git checkout -q FETCH_HEAD && sudo bash terraform/live/lake/server/install.sh
sudo systemctl restart ktrader-lake            # for a new loader
```

`install.sh` restarts nothing and says when ClickHouse needs a restart, for a setting or for a new version
(`clickhouse=` at its top). Put the commit into `commit.auto.tfvars` too: it counts for the next new machine.
A new `commit` alone changes no machine.

## The fast disk

It keeps its files over a restart and loses them when the machine stops, changes its type or is made anew.
So nothing lives only there. At every start `server/disk.sh` mounts it at `/var/lib/clickhouse`, before
ClickHouse. When it is empty it gets a file system and leaves the note `/var/lib/ktrader-lake-disk/new`, and
the loader waits ("Start the loader"). Tables and views that were made with SQL are gone then:
`lake rebuild` has to make them all. The logins come back by themselves, with the same passwords.

## When it is unwell

Four alarms mail the owner, each once more when it is over. `server/heartbeat.sh` sends their numbers.

- **`ktrader-lake-silent`**: no sign of life for five of ten minutes. `journalctl -u ktrader-lake-heartbeat -n 20`
  has the reason, `sudo lake health` names the problems. A door that failed also ends here:
  `journalctl -u ktrader-lake-door -n 20`. ClickHouse: `systemctl status clickhouse-server`,
  `ls /var/log/clickhouse-server`. No session either: the machine is gone. `terraform/run.sh lake apply`
  makes a new one, then "Start the loader" with `lake rebuild`. The recorders write to their own bucket
  meanwhile, and nothing is lost.
- **`ktrader-lake-behind`**: the newest row is more than 30 minutes old. `systemctl status ktrader-lake`, then
  its log. It also rings on a new machine until the loader has caught up.
- **`ktrader-lake-disk`**: the fast disk is more than 80% full. Keep fewer months in the fast tables: older
  rows stay in the bucket and can still be asked.
- **`ktrader-lake-unknown-fields`**: a source sent a field that no table has a column for. It is in the column
  `extra`, and nothing is lost. Give it a column in `apps/lake/sql`.

## What it costs

Prices of 31 December 2026 for us-east-2, a month: the machine about $501. Its small disk, 50 GB, $4. One IPv4
address, about $4. Four alarms and four numbers a minute, about $2. The bucket: $23 a TB in a file's first
month, then $4, and $30 for each TB that is read from the older ones.
