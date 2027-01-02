# AWS as code

`terraform/run.sh <folder> plan`, then the same with `apply`. The recorders of `live/platform` are changed with
`up.mjs` there, below. It needs Terraform 1.17 and the AWS
profile `ktrader`, or keys in the environment. Each folder of `live/` has a state of its own:

- `live/platform`: the recorders of every market. The rest of this page is about it.
- `live/stella`: Stella's server. `terraform/run.sh stella plan`, and `apps/stella/README.md`.
- `live/studies`: the machine that runs the studies of `ktrader-data`. `terraform/run.sh studies plan`, and
  `live/studies/README.md`.
- `live/data`: the database server and the buckets. `terraform/run.sh data plan`, and `live/data/README.md`.
- `live/market`: past trades of the price sources, and the recorder of their order books.
  `terraform/run.sh market plan`, and "The coins" in `apps/tape/README.md`.
- `live/past`: the machine that fetches Kalshi's past trades and candles. `terraform/run.sh past plan`, and
  `live/past/README.md`.
- `live/backend`: the web app as ktrader's backend, and the DNS records of its two addresses.
  `terraform/run.sh backend plan`, and `live/backend/README.md`.
- `live/frontend`: the project at Vercel that shows the pages. `terraform/run.sh frontend plan`.
- `live/cost`: the mail when all storage costs more than it may. `terraform/run.sh cost plan`, and `live/cost/README.md`.
- `live/lake`: every recorded row as Parquet, and the ClickHouse server that asks it.
  `node terraform/live/lake/up.mjs`, and `live/lake/README.md`.

State lives in a bucket of the account, with S3's own lock. The workflows of this repository
have no access to AWS: CI checks the format and the schema, and plans the files against a
made-up AWS (`tests/` in each of these folders). Two workflows of another repository have one right
each: `live/lake/README.md`, "Who may ask", and `live/studies/waker.tf`.

The files of `live/platform`:

| File                | Holds                                                                                |
| ------------------- | ------------------------------------------------------------------------------------ |
| `network.tf`        | One VPC with a public subnet per zone. No NAT, no inbound rule                       |
| `tape.tf`           | The recorders of `apps/tape`: bucket, a role for each node, the machines, the alarms |
| `tape.sh.tpl`       | First boot of a recorder: builds the pinned commit and starts the services           |
| `tape-heartbeat.sh` | A recorder's sign of life, once a minute, while its health page is ok                |
| `coins.tf`          | What both machines record beside Kalshi: Kraken, Bitstamp, Coinbase, and the alarms  |
| `coins.sh.tpl`      | The second recorder of each machine. Part of its first boot                          |
| `up.mjs`            | The upgrade: one machine, and the other only when the first holds every book again   |

The server that runs the bot is still in CloudFormation (`apps/recorder/deploy/aws`,
`apps/bot/deploy/aws`). Nothing here touches it.

**Before the first apply:** the Kalshi key is in Parameter Store as
`/ktrader/recorder/KALSHI_API_KEY_ID` and `/ktrader/recorder/KALSHI_PRIVATE_KEY`, which
the recorder on the bot's server reads too. `run.sh` makes the state bucket on its first
run, also when that run is a `plan`. The alarms mail the owner through the topic of the
bot's stack ("The alarm" in `docs/bot-on-aws.md`). `run.sh` looks it up, and says so when
there is none: then there are no alarms either.

**First apply:** create one node, watch it for an hour, then create the rest.

```bash
terraform/run.sh plan -out=/tmp/first -target='aws_instance.tape["a"]' -target=aws_vpc_endpoint.s3 \
  -target='aws_cloudwatch_metric_alarm.tape_silent["a"]' \
  -target='aws_cloudwatch_metric_alarm.tape_incomplete["a"]' \
  -target=aws_s3_bucket_public_access_block.tape -target=aws_s3_bucket_versioning.tape \
  -target=aws_s3_bucket_lifecycle_configuration.tape
terraform/run.sh apply /tmp/first
aws --profile ktrader --region us-east-2 ssm start-session --target <instance id>
# there: curl -s 127.0.0.1:8788/health
node terraform/live/platform/up.mjs go
```

**Change a recorder:** edit `live/platform/tape.tf`. `commit` is a commit on GitHub that holds the
`apps/tape` to run. A new `commit`, `type`, pair or setting makes the machines anew:

```bash
node terraform/live/platform/up.mjs      # how both are, and what would change
node terraform/live/platform/up.mjs go   # about three hours
```

It stops a recorder only while the other one holds every book, sends its last files, replaces it, and waits
until it holds every book too. Then it does the other. The lake fills what each missed from the other
(`apps/lake/fill.go`), and `lake holes <day>` on the lake's server lists what neither has. The lake has to run a
version that knows a new kind of file before the recorders write it. For this root
`run.sh apply` takes a saved plan and nothing else, and refuses one that touches both recorders.

**When the first machine goes wrong:** `up.mjs` ends with the reason, and the other machine was not touched and goes on
recording. What the first one misses the lake takes from the other, so there is time to mend it. To go back, put the commit
from before into `tape.tf` and run `up.mjs go` again: it makes only the machine anew that runs another commit. A commit from
before `/health/whole` was there cannot be judged and is refused. For that one, take `live/platform` of the commit on main
from before the change and replace the one machine with it: `plan -target='aws_instance.tape["a"]' -out=back.plan`, then
`apply back.plan`. A backlog of the lake does not hold up an upgrade: raw files wait in the bucket, and gaps are filled when
the lake gets to them.

## When a recorder is silent

Each of the two recorders of a node, `tape` and `coins`, has two alarms. What follows says 8788 and
`ktrader-tape`: for `coins` it is 8789 and `ktrader-coins`. `-silent` mails the owner when it was not well for five of the
last ten minutes, and once more when it is back. The other node records meanwhile, so
there is time, but no third one.

1. Open a session as above. `curl -s 127.0.0.1:8788/health` names the `problems`. On a
   Thursday morning in New York wait until after 5:00 AM: Kalshi works on its systems then.
2. No answer: `systemctl status ktrader-tape` and `journalctl -u ktrader-tape -n 100`. Exit
   code 78 is a wrong setting or key. Put it right, then `sudo systemctl restart ktrader-tape`.
3. No session either: make the machine anew. What it had not sent yet is lost.

   ```bash
   terraform/run.sh plan -out=/tmp/anew -replace='aws_instance.tape["a"]' -target='aws_instance.tape["a"]'
   terraform/run.sh apply /tmp/anew
   node terraform/live/platform/up.mjs   # until it says "well, with every book"
   ```

`-incomplete` means that a recorder does not get everything, or soon will not. The rest is
recorded. `curl -s 127.0.0.1:8788/health` names what it is under `missing`:

- Kalshi refuses a channel: switch one that this key may not read off.
- A connection is nearly full: set a higher `TAPE_BOOK_CONNECTIONS`, before Kalshi turns
  markets down.
- Kalshi refuses many markets, or a stream of the perpetual futures had nothing for three
  minutes: read `journalctl -u ktrader-tape -n 100`.

The settings are in `apps/tape/README.md`, and their place is `live/platform/tape.sh.tpl`. Both
machines are made from that file, and a change makes them anew. So apply it one node at a
time too, as under "Change a recorder".

To try an alarm, stop only the sign of life for seven minutes:
`sudo systemctl stop ktrader-tape-heartbeat.timer`, and later the same with `start`.

## What it costs

Public prices for us-east-2 on 30 December 2026, for both recorders together. Check them on
the day you start.

| What                                    | A month                           |
| --------------------------------------- | --------------------------------- |
| Two machines, `c8g.2xlarge`             | About $464                        |
| Two disks, 100 GB `gp3` each            | About $16                         |
| Two public IPv4 addresses               | About $7                          |
| About 1.5 million files, sent and moved | About $38                         |
| Eight alarms and what they read         | At most about $4                  |
| To keep a TB                            | $5.90 in its first month, then $4 |

Reading a TB costs nothing in its first three days and $30 after that, because it has moved to
cheaper storage. Whatever leaves AWS costs up to $90 a TB on top, so a study that reads
much runs on a machine in us-east-2. `bytesStored` on the health page shows how much comes in.
