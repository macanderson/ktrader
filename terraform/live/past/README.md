# The machine that fetches Kalshi's past

One small machine with the program of `apps/lake/past`: every trade since June 2021, then one-minute
candles. It writes to `rest/v1/` of the market bucket, and the lake's loader turns those files into rows of
`trades` and `candles_1m`. Order books of the past are not here, because Kalshi gives none
(`docs/recorded-data.md`).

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
  1 July 2021 were Kalshi's own volume to the contract.
- The candles of a market and day cost 50 tokens when they are old: 3 markets a second. **How many markets trade
  on a day was not counted**, so the log of the first days says how long the year takes. When that is too long,
  take the walk out, or give it a shorter time under a new name.

Where each walk is: `for f in /etc/ktrader-past/*.env; do (set -a; . $f; echo $PAST_NAME; ktrader-past status); done`
as root on the machine.

## What it costs

About $31 a month while it is there: $25 for the machine, $4 for its address, $2 for its disk. So the trades cost
about $3. 1,000 real trades took 35 KB, so all of them take about 100 GB: $2.30 a month. Writing some 60,000 files is
under a dollar. Decided on 2 January 2027 by the agent that built this (no ADR: it can be destroyed at any time).

## Days that are kept shut

Nothing from 6 December 2026 on is fetched (`shut_from` in `main.tf`), and a plan with a later day fails. Those
days hold Bitcoin markets that no study may read before the January test has run, and a raw file has no seal. Once
its result is on main of `ktrader-data`, move `shut_from` to 2026-12-31 and add a walk `trades-2612` from
2026-12-06 to 2026-12-31. The tape has every trade after that.

## When it is silent

`ktrader-past-silent` mails the owner when a walk has failed or has stored nothing for a day. Nothing is lost:
each walk goes on with the hour or day after its last whole one. `journalctl -u ktrader-past-heartbeat -n 5` names
the walk, and `journalctl -u ktrader-past@<walk> -n 50` has the reason. Exit code 78 is a wrong setting. A machine
that gives no session is made anew: `terraform/run.sh past apply -replace=aws_instance.past`.

## When it has ended

`ktrader-past-finished` mails the owner once. Look at a few days with `past check`
(`apps/lake/past/README.md`, "The check"), then take the machine away. The files stay, they are in another root:

```bash
terraform/run.sh past destroy
```
