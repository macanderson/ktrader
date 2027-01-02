# The machine that fetches Kalshi's past

One small machine with the program of `apps/lake/past`: every trade since June 2021, then the one-minute
candles of December 2025 to 5 December 2026 for every market that is no combo. It writes to `rest/v1/` of the
market bucket, and the lake's loader turns those files into rows of `trades` and `candles_1m`. Order books of the
past are not here, because Kalshi gives none (`docs/recorded-data.md`).

| File                                        | Holds                                                                               |
| ------------------------------------------- | ----------------------------------------------------------------------------------- |
| `main.tf`                                   | The walks (`walks`), the role, the machine, two alarms                              |
| `boot.sh.tpl`                               | First boot: builds the program and starts one unit for each walk                    |
| `wait.sh`                                   | Before a walk starts: waits until the walks that it names have ended                |
| `heartbeat.sh`                              | Every five minutes: whether the walks go on, and whether all have ended             |
| `before.sh`                                 | What `../../run.sh` finds out before a plan: the newest commit that has the program |
| `tests/past.tftest.hcl`, `tests/scripts.sh` | The plan against a made-up AWS, and the two scripts with stand-ins                  |

## Switch it on

`live/platform` (the network) and `live/market` (the bucket) have to be there. From `main`:

```bash
terraform/run.sh past plan     # only new things: one machine, its role, two alarms
terraform/run.sh past apply
```

Then open a session (`aws --region us-east-2 ssm start-session --target <machine>`, the output names it). After
five minutes `journalctl -u 'ktrader-past@*' -n 20` has to show hours with their number of trades.

**Then, before the trades have ended** (two days): store the lists of a few days, as "A day that the check can
pass" says. Nothing waits for them, and a day without a list can never pass `past check`.

It asks Kalshi without a key from an address of its own, so neither a bot nor a recorder shares its
allowance. Never start another reader of Kalshi's REST API on it.

## How long it takes

Five walks fetch trades side by side, then one fetches candles. Worked out, not measured on the machine:

- About 2.8 billion trades from December 2025 to 5 December 2026, from samples of one day a month. At 1,000 a
  page and 14 pages a second for the four walks of that time that is **two to three days**. The time before
  has about 200 million and takes about as long with the fifth walk. The walks together hold every trade of every
  market until then, those of Bitcoin's 15-minute markets too.
- A page took 0.3 seconds from a cloud session on 2 January 2027. So one walk alone gets 3.5 pages a second, and
  more tokens do not make it faster. More walks do.
- Tried on 2 January 2027 in a container of Amazon Linux, with small days of 2021 and 2022 and a folder in place of
  the bucket: the boot took 84 seconds, the walk for candles began when the others had ended, and the contracts of
  1 July 2021 were Kalshi's own volume to the contract. With that day's list stored first and one market left out,
  `past check` ended with `ok`.
- Then the candles, about **five weeks**: half an hour to 5 hours for each of 371 days ("How long candles take" in
  `apps/lake/past/README.md` has the counts). December 2025 goes fastest and autumn 2026 slowest, so the first
  days say little about the rest. Combos are left out (`leave_out`): with them 25 October 2026 alone takes a week.
- A day's candles are in the bucket as soon as that day is done, so a study of early days need not wait for the end.

Where each walk is: `for f in /etc/ktrader-past/*.env; do (set -a; . $f; echo $PAST_NAME; ktrader-past status); done`
as root on the machine.

## What it costs

About $31 a month while it is there: $25 for the machine, $4 for its address, $2 for its disk. So the trades cost
about $3, and the candles about $35 more. 1,000 real trades took 35 KB, so all of them take about 100 GB: $2.30 a
month. A market's candles of a day took 2.4 KB (65 markets of 10 March 2026), so those of the year take about
25 GB: $0.60 a month. Writing some 60,000 files is under a dollar. Decided on
2 January 2027 by the agent that built this (no ADR: it can be destroyed at any time).

## Days that are kept shut

Nothing from 6 December 2026 on is fetched (`shut_from` in `main.tf`), and a plan with a later day fails. Those
days hold Bitcoin markets that no study may read before the January test has run, and a raw file has no seal. Once
its result is on main of `ktrader-data`, move `shut_from` to 2026-12-31 and add a walk `trades-2612` from
2026-12-06 to 2026-12-31. The tape has every trade after that.

## When it is silent

`ktrader-past-silent` mails the owner when a walk has failed, when Kalshi has not answered it for three hours, or
when it gets answers and has stored nothing: for a day with trades, for three days with candles. Nothing stored is
lost: each walk goes on with the hour or day after its last whole one. A day of candles that was not whole yet is
asked again from its start, up to five hours of requests. `journalctl -u ktrader-past-heartbeat -n 5` names
the walk, and `journalctl -u ktrader-past@<walk> -n 50` has the reason. Exit code 78 is a wrong setting. A machine
that gives no session is made anew: `terraform/run.sh past apply -replace=aws_instance.past`.

## A day that the check can pass

`past check` passes a day only when the list of its markets was stored **before** its candles were asked
(`apps/lake/past/README.md`, "The list of a day's markets"). Nothing in this root makes lists: they come from
`ref_markets` in the lake, so `live/lake` has to run and `apps/lake/reference` has to have read Kalshi's archive once.
Three days are enough to judge the walk. A list for every day makes the walk longer, by how much nobody has measured:
each market that was open and did not trade on the day costs a request too.

```bash
# On the lake's machine, as root (terraform/live/lake/README.md, "Do something on the machine"). Both databases: every
# row of Bitcoin's 15-minute markets that was received since 6 December is a sealed one. The list has tickers only.
for day in 2025-12-10 2026-06-16 2026-11-11; do
  for database in lake lake_sealed; do
    clickhouse-client --database $database --param_day=$day --s3_allow_server_credentials_in_user_queries 1 \
      --query "$(cat /opt/ktrader/apps/lake/past/sql/day_markets.sql)"
  done | sort -u > /tmp/date=$day.txt
  wc -l /tmp/date=$day.txt                                                   # 0: stop, the lake has no markets yet
  aws s3 cp /tmp/date=$day.txt s3://ktrader-lake-<account>/past-markets/     # all that this machine may write to
done
# On your own computer, as the role that applies this root:
aws s3 cp --recursive s3://ktrader-lake-<account>/past-markets/ s3://ktrader-market-<account>/rest/v1/_lists/past-markets/
```

**The candles were there first?** Store the list and ask the day again under a name of its own, on this machine as
root, when `candles-2512` has ended: they would share the address's tokens. It takes longer than the day took without a
list.

```bash
day=2026-06-16
(set -a; . /etc/ktrader-past/candles-2512.env
 PAST_NAME=again-$day PAST_DIR=/var/lib/ktrader-past/again-$day PAST_FROM=$day PAST_TO=$(date -d "$day + 1 day" +%F)
 ktrader-past run && ktrader-past check $day)
```

## When it has ended

`ktrader-past-finished` mails the owner once. On the machine, as root, check the three days with a list and a few
others, **before** the machine is gone:

```bash
(set -a; . /etc/ktrader-past/candles-2512.env; for day in 2025-12-10 2026-06-16 2026-11-11 2026-03-10; do ktrader-past check $day; done)
```

| Last line of a day                   | Means                                                                                                       |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `ok`                                 | The day is whole, combos apart: their trades are stored and compared with nothing                           |
| `NOT OK, for want of the list alone` | What every day without a list says. Its trades equal Kalshi's volume in each market that has a stored trade |
| `NOT OK. Run the day again`          | Something is missing or apart, and the lines above it say what. Ask the day again first, as above           |

With `ok` for the days that have a list and nothing worse than the second line for the others, take the machine
away. Without a single list that proof is not there: a market whose trades are all missing would not be seen. The
files stay, they are in another root:

```bash
terraform/run.sh past destroy
```
