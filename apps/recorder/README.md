# The recorder

Kalshi does not publish past order books. What is not recorded while it happens
is lost. The recorder is a small program that runs all the time on one server
near Kalshi and writes down what cannot be downloaded later.

It only reads. It uses a read-only Kalshi key and has no code that can place an
order.

## What it records

| What                                           | From                             | Stream            |
| ---------------------------------------------- | -------------------------------- | ----------------- |
| Every order book change and every trade        | Kalshi's socket                  | one per family    |
| News about each market: opened, closed, result | Kalshi's socket                  | the family's file |
| The official index of each coin, every second  | Kalshi's socket, which relays it | `INDEX`           |
| Best bid, best ask and last trade              | Kraken and Bitstamp              | `SPOT`            |
| Bitcoin's best prices with sizes, every trade  | Coinbase, spot and US future     | `FAST`            |

The families are the short markets that a bot may trade one day:

| Families                                                      | What they are                             |
| ------------------------------------------------------------- | ----------------------------------------- |
| `KXBTC15M`, `KXBTCD`, `KXBTC5M`                               | Bitcoin in 15 minutes, an hour, 5 minutes |
| `KXETH15M`, `KXSOL15M`, `KXXRP15M`                            | Ether, Solana and XRP in 15 minutes       |
| `KXDOGE15M`, `KXHYPE15M`, `KXZEC15M`, `KXBNB15M`, `KXNEAR15M` | Five more coins in 15 minutes             |
| `KXGOLD15M`, `KXSILVER15M`, `KXWTI15M`, `KXBRENT15M`          | Gold, silver and oil in 15 minutes        |
| `KXCRYPTOLEAD15M`                                             | Which coin rises most in 15 minutes       |

`RECORDER_FAMILIES` replaces the list. "More families" below has those that are
recorded only when it names them.

The index is that of BTC, ETH, SOL, XRP, DOGE, HYPE, ZEC, BNB and NEAR, which is
every coin with a family above. The exchange prices are those of the first four. The
prices that metals, energy, currencies, stock indexes and yields settle on are not recorded.

All but the coins rest: metals, energy and currencies from early Saturday to late
Sunday (UTC), most of them for an hour each evening too, stock indexes and yields
outside New York's day, and all of them on holidays. Such a family without an
open market is no fault. Health names no problem, its file for the hour holds no
market, a gap ends once Kalshi's list was read, and the nightly line says
`Expected: no market all day in KXGOLD15M`, with the name of every family that
rested. `rests` in `src/families.ts` tells them from the coins, where an empty
list is a fault at once.

A recorder that runs in shifts on Vercel keeps to the first six families and the
index of the first four coins, because everything costs there: see `docs/recorder-on-vercel.md`.

### The fast feeds

`src/fast/` records Coinbase Exchange's BTC-USD (`coinbase`) and the perpetual-style
future BIP-20DEC30-CDE of Coinbase Derivatives (`coinbase-derivatives`). They are for
research into which feed moves before Kalshi. No bot reads them.

- They run in a child process without Kalshi's key (`src/fast/process.ts`). It has its own
  lock, folder (`fast/` in `RECORDER_DATA_DIR`) and manifests. It starts again after a crash,
  and is ended when it says nothing for a minute. Its trouble is a note in health, never a problem.
- Limits (`LIMITS` in `src/fast/recorder.ts`): 50,000 messages in ten seconds, 256 MB an hour
  uncompressed, 2 GB in its folder, 16 MB waiting for the disk. It also stops when the disk has
  less than 2 GB more than `RECORDER_MIN_FREE_MB`. It then hangs up and marks a gap.
  `main.ts` ends the process above 400 MB of memory.
- Stored as `recordings/fast/<day>/<hour>.FAST.ndjson.gz`. `pnpm read` finds them by the stream `FAST`.
- A `quote` line is a change of the best prices or sizes, repeated every second. A `print` is a trade.
  `seenTs` is our time, from the same machine clock as Kalshi's lines. `ts` is the exchange's time of the
  event, `sentTs` its time of sending where it gives one.
- Coinbase Exchange sends its book in batches of 50 ms, so a spot quote can be up to 50 ms old. Trades
  are not batched there. Advanced Trade sends trades in batches.
- A message more than five seconds old when it is read ends the connection: its `seenTs` would be wrong.
- The nightly check and the nightly line do not cover them.

### More families

`MORE_FAMILIES` in `src/families.ts` are short markets that people trade too. They
are recorded only where `RECORDER_FAMILIES` names them, because each one costs
storage every month and the bots use the same disk. "More families on the server" in
`docs/recorder-on-aws.md` has the steps, and one of them waits for the owner's yes.

| Families                                                                                 | What they are                                 |
| ---------------------------------------------------------------------------------------- | --------------------------------------------- |
| `KXPLATINUM15M`, `KXPALLADIUM15M`, `KXCOPPER15M`, `KXNATGAS15M`                          | More metals and natural gas in 15 minutes     |
| `KXEURUSD15M`, `KXUSDJPY15M`, `KXGBPUSD15M`, `KXUSDCAD15M`, `KXAUDUSD15M`, `KXUSDMXN15M` | Currencies in 15 minutes                      |
| `KXINX15M`                                                                               | The S&P 500 in 15 minutes                     |
| `KX2YRRATE15M`, `KX5YRRATE15M`, `KX10YRRATE15M`, `KX30YRRATE15M`                         | Yields of US Treasuries in 15 minutes         |
| `KXETHD`, `KXSOLD`, `KXGOLDH`, `KXINXU`                                                  | Ether, Solana, gold and the S&P 500 each hour |

The setting replaces the whole list, and an order book that was not recorded cannot
be had later. So the line for all of them has the families above in front. Take away
single names of this table only:

```text
RECORDER_FAMILIES=KXBTC15M,KXBTCD,KXETH15M,KXSOL15M,KXXRP15M,KXCRYPTOLEAD15M,KXBTC5M,KXDOGE15M,KXHYPE15M,KXZEC15M,KXBNB15M,KXNEAR15M,KXGOLD15M,KXSILVER15M,KXWTI15M,KXBRENT15M,KXETHD,KXSOLD,KXNATGAS15M,KXCOPPER15M,KXPLATINUM15M,KXPALLADIUM15M,KXEURUSD15M,KXUSDJPY15M,KXGBPUSD15M,KXUSDCAD15M,KXAUDUSD15M,KXUSDMXN15M,KXINX15M,KX2YRRATE15M,KX5YRRATE15M,KX10YRRATE15M,KX30YRRATE15M,KXGOLDH,KXINXU
```

The last row are ladders: a new set of prices for every hour, most of which
nobody trades. For the hour that ends at 17:00 in New York, Ether and Solana have no
hourly contract: that of the day, or on Fridays that of the week, closes then under
the same name. Such a contract is recorded in its last hour only, from two minutes
before it (`recordedFrom` in `src/families.ts`), so every hour of the day has its
books. `MORE_FAMILIES` in the same file says which hourly ladders are left out and
why. `apps/tape` stores every market that Kalshi has, as raw frames.

Every line has two times: `ts`, the time the sender stamped, and `seenTs`, the
time the line arrived here ("The times of a line" below). Lines from Kalshi also have `sentTs`, the time
Kalshi sent the message, and `seq`, its number on the channel.

Prices from Gemini, Crypto.com and Bullish are never recorded. Their
terms do not allow what this project does with prices. The code refuses them in
five places: when the settings are read, when a feed is set up, when a line is
written, when a file is read and before the nightly line is sent. Tests cover
all five.

## What it writes

One file for each stream and hour (UTC, by arrival time), compressed with gzip
when the hour is over:

```
recordings/2026-12-28/2026-12-28T15.KXBTC15M.ndjson.gz
recordings/2026-12-28/2026-12-28T15.INDEX.ndjson.gz
recordings/2026-12-28/manifest.json
recordings/2026-12-28/nightly/report.json
```

Sorting the names sorts by time. Each file is lines of JSON. The first line is a
header: format version, stream, hour, recorder version and when the seal ends.
The last line is `end` with the number of lines before it. A file without `end`
stops short.

The kinds of lines (`t`):

| `t`        | What it is                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------- |
| `header`   | First line of a file                                                                          |
| `snapshot` | A whole order book. `src` is `kalshi`, `checkpoint` (our own copy of the book), or `handover` |
| `delta`    | One change to an order book, as Kalshi sent it                                                |
| `trade`    | One trade, as Kalshi sent it                                                                  |
| `market`   | News about a market or an event, as Kalshi sent it                                            |
| `follow`   | A market is recorded from here on                                                             |
| `unfollow` | A market is no longer recorded. A gap of its own ends here, without a `resume`                |
| `index`    | One reading of the official index, as Kalshi sent it, with the coin                           |
| `spot`     | Best bid, best ask and last trade on one exchange for one coin                                |
| `halt`     | An exchange stopped matching orders, or started again                                         |
| `clock`    | How far this machine's clock was off: see "The clock"                                         |
| `gap`      | Data is missing from `fromTs` on. It has a cause and sometimes a scope                        |
| `resume`   | The gap with the same `id` ended at `toTs`                                                    |
| `stop`     | The recorder was told to stop                                                                 |
| `end`      | Last line of a file                                                                           |

Both sides of every order book are YES prices. An offer to sell YES at 60 cents
is `0.6000` on the `no` side.

Each day has a manifest: every file with its size, its SHA-256, its line
counts, its gaps, the markets in it, when its seal ends and which copies are
confirmed. A manifest holds counts, never a price.

### The clock

Every `seenTs` comes from the clock of the machine that recorded. A `clock` line says how
far that clock was off. It stands in every stream's file: at the top, after each start of
the recorder, once a minute, and within a second after somebody set the clock.

```text
{"t":"clock","ts":null,"seenTs":1798856272029,"wallUs":1798856272029396,"monoUs":86458658431,"offsetUs":-0.353,"errorUs":108.183,"rootDelayUs":147.005,"rootDispersionUs":34.681,"source":"169.254.169.123","stratum":2,"synchronised":true,"refTs":1798856263929,"stepUs":null}
```

| Field                             | What it is. `Us` is microseconds, and null is unknown, never zero                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `wallUs`, `monoUs`                | When it was measured: our clock since 1970, and the monotonic clock since the machine started, which nobody can set                       |
| `offsetUs`                        | Our clock minus the true time. Above zero: ours is ahead. **True time of a line = `seenTs` - `offsetUs` / 1000**                          |
| `errorUs`                         | The true offset is at most this far from `offsetUs`: root dispersion plus half the root delay. It trusts the time source itself           |
| `rootDelayUs`, `rootDispersionUs` | The way to the reference clock and back, and the error that has added up on it                                                            |
| `source`, `stratum`               | The time server that is followed, and how many steps this machine is from a reference clock                                               |
| `synchronised`                    | Whether the clock follows a source. False: it runs free. Null: nobody answered                                                            |
| `refTs`                           | When the source was last compared with, epoch ms                                                                                          |
| `stepUs`                          | By how much somebody set the clock since the `clock` line before, above zero when forward. 0: nobody did. Null on the first line of a run |
| `why`                             | Only when `offsetUs` is null: the reason                                                                                                  |

- **Who measures.** chronyd keeps the server's time by Amazon's time source, slowly and
  without jumps. `src/clock/chrony.ts` asks it. The times of the lines are never corrected.
- **The line at the top of an hour** repeats the newest measurement. Its `wallUs` is older
  than its `seenTs`, by a minute at most.
- **A step** is found with both clocks (`src/clock/wall.ts`): they run at the same speed, so
  what lies between them changes only when somebody sets the wall clock. Right after one
  `offsetUs` is null until chronyd has looked at its source again, because its old answer no
  longer holds. One below 1 ms is noticed some seconds later, and one below 0.05 ms not at all.
  Times on both sides of a step do not compare. `seenTs` itself never goes
  back: after a step back it stands still until the clock has caught up.
- **No `clock` line in a file** means that nobody asked: a file of an older recorder, or one
  that was joined from shifts on Vercel. Nothing in it says the error, and no guess may be
  filled in. Only chronyd's own log of that machine was measured at the time
  (`/var/log/chrony/tracking.log`, one line for each look at its source, deleted after a
  week). `seenUs`, `tsUs` and `tradeTs` are missing in older files too.
- **Programs on the same server** use the same clock. So the lines hold for the times of the
  trading process too when it runs there: take the line with the nearest `wallUs` of any stream.
- The manifest has the worst of each hour: `stats.clock`.

### The times of a line

`seenTs` is when the message reached this program, before it was read, and `seenUs` the
microseconds after it. `ts` is the sender's own time. Where the sender has none it says so:

| Line                                                      | `ts`                                                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `delta`, `trade`, `market`                                | Kalshi's `ts_ms`, when it happened. Without one, `sentTs`                                         |
| `snapshot` with `src` `kalshi`                            | No time of its own: when Kalshi sent it, the same as `sentTs`                                     |
| `snapshot` with `src` `checkpoint` or `handover`          | The newest change that is in it. It did not arrive, so it has no `seenUs`                         |
| `index`                                                   | `time` in the message. Without one, `sentTs`                                                      |
| `spot`                                                    | The exchange's time of these best prices, with `tsUs`. A repeated line keeps it, so it can be old |
| `spot` that a trade on Bitstamp brought                   | As above. The trade's own time is `tradeTs` and `tradeUs`. Kraken says no time for its last trade |
| `quote`, `print`                                          | Coinbase's, with `tsUs`. Null for a whole book. The future also has `sentTs` with `sentUs`        |
| `halt`                                                    | Null: neither exchange says when                                                                  |
| `header`, `clock`, `follow`, `gap` and all others of ours | Null: nobody sent them                                                                            |

`sentTs` is when Kalshi sent the message. **`seenTs` minus `ts` or `sentTs` is not the error
of our clock.** It is our error, minus that of the sender's clock, plus the way of the
message and its wait on both sides. Only a `clock` line says our part of it.

### Nothing is lost quietly

- Every message goes to a write-ahead file on the local disk first. The file is
  flushed and synced every `RECORDER_FLUSH_MS` (200 ms). A crash loses at most
  that much.
- After a crash the next start cuts off a half-written line, marks the time
  since the last whole line as a gap and goes on in the same file.
- A gap is data. It has the time it began, the time it ended, the stream, a
  cause and sometimes a scope (one market, one coin, one exchange).
- When more is lost before a gap has ended, that is written down too. Another
  cause gets a gap of its own, and both end together. The same cause repeats the
  open gap's line, under its `id`, with the time the new loss began: no order
  book that was read again in between may be trusted after it. The nightly check
  counts gaps that overlap as one stretch and names every cause. Time inside
  Kalshi's weekly maintenance is expected, so no other gap counts it as lost.
  When the data stays away more than five minutes longer, that time is lost.
- After every gap the whole order book is read again from Kalshi and written as
  a `snapshot`. The gap ends only when every market of the family has a fresh
  book.
- Every new hour starts with the books as they stand, so one file is enough to
  rebuild them.
- Every five minutes (`RECORDER_VERIFY_SECONDS`) a fresh book from Kalshi is
  compared with ours. This catches a loss that Kalshi's numbering did not show.
- The two books can be from different moments. Kalshi's `clock` on them says so.
  An older one is compared with the changes since in it, and our own copy follows
  it in the file as a `checkpoint`. A newer one, or one with the same clock, is
  compared once the changes that it holds have come, at most a second later: one
  action can make several changes with one clock. Only a book that still differs is
  marked. Without a `clock` any difference is marked at once.
- Whoever rebuilds a book skips a `delta` whose `clock` is not above the one of
  the `snapshot` before it: that book has the change already (`src/replay.ts`).
  Unless its `ts` is more than a second after the one of the `snapshot`: Kalshi's
  clock can go down during maintenance, and the change is a new one then.
- What was marked stays marked. Nothing in a file can show later that the book
  was right.

The causes of a gap:

| Cause             | What happened                                                                |
| ----------------- | ---------------------------------------------------------------------------- |
| `lost connection` | The connection broke, or went silent                                         |
| `restart`         | The recorder was not running, or has just started                            |
| `sequence gap`    | Kalshi's numbering skipped a message                                         |
| `slow consumer`   | Kalshi closed a channel on us, or the disk could not keep up with writing    |
| `disk full`       | The disk was nearly full, so recording stopped                               |
| `book mismatch`   | Our copy of a book did not match a fresh one, or a change did not fit        |
| `maintenance`     | Kalshi's weekly maintenance, Thursdays 3:00 to 5:00 AM in New York. Expected |
| `quiet`           | The official index stopped coming though the connection was open             |
| `refused`         | Kalshi does not let this key read the channel                                |

### From a finished hour to two copies

1. The hour's write-ahead file is compressed under a temporary name and then
   renamed. A file under its final name is always complete.
2. The file is entered in the day's manifest.
3. It is copied to the primary store and to the second copy. Each store works
   on its own. A store that fails is tried again with longer and longer waits
   (2 seconds up to 5 minutes). Recording never waits for a copy.
4. Each copy is read back and its SHA-256 compared with the manifest.
5. The local file is deleted only when both copies are confirmed.

## The seal

The newest four weeks are sealed. An honest test needs fresh data that nobody
has looked at. Recording sealed data is fine. Reading it is not.

- A file is sealed until 28 days after its hour ended. The header of each file
  and the manifest say when.
- The rule itself is written in every manifest.
- Read recordings through `src/reader.ts` or the `read` command only. Both
  refuse a sealed file.
- To open a sealed file anyway, give a written reason of at least 20
  characters. The reason is logged and saved for good in the store, under
  `recordings/unsealed/`, before the first byte is read.
- Manifests and the nightly report hold counts only and are never sealed. What
  the nightly check fetched (minute prices, results, trades) is sealed like the
  hours.

One series stays shut for longer. The hours of Bitcoin's 15-minute contracts (KXBTC15M) from
6 December 2026 on belong to one test of the strategy, and no agent reads them until its result is
recorded. A command cannot tell an agent from a person, so `lines` and `book` refuse them to
everybody, with a reason as well. `packages/live/src/jobs/seal.ts` decides it, and `docs/jobs.md`,
"The sealed weeks", says how it is lifted.

Do not unseal a file to look at prices. Fixing a damaged file is a good reason.
Curiosity is not.

## What it costs

The smallest server that can run it, on AWS in Ohio (us-east-2), is about $5 a
month. `docs/recorder-on-aws.md` uses a larger one and lists its costs.

| What                               | About         |
| ---------------------------------- | ------------- |
| One `t4g.nano` server (0.5 GB RAM) | $3.10 a month |
| A 20 GB `gp3` disk                 | $1.60 a month |

The second copy costs extra if it is a second disk or a storage service. The
recorder itself needs little: memory stays flat at well under 300 MB, and the
local disk only holds the running hour and files that wait to be copied.

How much the stores grow depends on how busy the markets are and on how many
families are recorded. "What it costs" in `docs/recorder-on-aws.md` has the
measured size of an hour and of a month.

## Settings

Everything comes from the environment. Nothing secret is ever written to a
file by the recorder, shown in a log or sent in the nightly line.

| Variable                          | Needed     | Default                     | What it is                                                                                                      |
| --------------------------------- | ---------- | --------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `KALSHI_API_KEY_ID`               | yes        |                             | The ID of a read-only Kalshi API key                                                                            |
| `KALSHI_PRIVATE_KEY`              | yes        |                             | The key file's content. Easiest on one line: `base64 -w0 kalshi-key.pem`                                        |
| `RECORDER_PRIMARY`                | yes        |                             | Where finished files go: `folder:/a/mounted/disk`, `blob` or `s3:bucket/folder`                                 |
| `RECORDER_SECOND_COPY`            | yes        |                             | Where the second copy goes: `folder:/another/disk`, `blob`, `s3:bucket/folder`, or `none` to keep one copy only |
| `RECORDER_HEALTH_STORE`           | no         | the primary store           | Where the health report goes once a minute: `blob`, so that the web app can read it, or `none`                  |
| `BLOB_READ_WRITE_TOKEN`           | for `blob` |                             | The token of the project's private Blob store                                                                   |
| `AWS_REGION`                      | for `s3:`  |                             | The region of the bucket, such as `us-east-2`                                                                   |
| `RECORDER_COPY_FROM`              | no         | every hour                  | The first hour (UTC) to keep, such as `2027-01-02T00`. See "Taking over from another recorder"                  |
| `RECORDER_DATA_DIR`               | no         | `/var/lib/ktrader-recorder` | Local folder for write-ahead files, files that wait to be copied, the lock and the status files                 |
| `RECORDER_NOTIFY_URL`             | no         | none                        | A webhook that gets the nightly line as JSON                                                                    |
| `RECORDER_NOTIFY_TOPIC`           | no         | none                        | Set it for ntfy: the topic to publish to. Without it the body is Slack's                                        |
| `RECORDER_HEALTH_PORT`            | no         | `8787`                      | Port of the health endpoint on 127.0.0.1. `0` turns it off                                                      |
| `RECORDER_FLUSH_MS`               | no         | `200`                       | How often the write-ahead files are synced to disk. A crash loses at most this much                             |
| `RECORDER_MIN_FREE_MB`            | no         | `1024`                      | Below this much free disk, recording stops. It starts again at a quarter more                                   |
| `RECORDER_LOW_FREE_MB`            | no         | `20480`                     | Below this much free disk, health warns. Recording goes on                                                      |
| `RECORDER_VERIFY_SECONDS`         | no         | `300`                       | How often every book is compared with a fresh one from Kalshi. `0` for never                                    |
| `RECORDER_NIGHTLY_UTC_HOUR`       | no         | `6`                         | The hour (UTC) at which the day before is checked                                                               |
| `RECORDER_FAMILIES`               | no         | the sixteen of `FAMILIES`   | Contract families to record, with commas between them. It replaces the list: see "More families"                |
| `RECORDER_NIGHTLY_EXTRA_FAMILIES` | no         | none                        | Families whose minute prices and results the nightly check saves without recording them live                    |
| `RECORDER_INDEX_IDS`              | no         | see "Check on first run"    | Kalshi's name for each coin's index, such as `BTC=BRTI,ETH=ETHUSD_RTI`                                          |
| `RECORDER_REST_TOKENS_PER_SECOND` | no         | `30`                        | How fast Kalshi's REST API is asked, from 5 to 40. Kalshi allows 200 a second, and the project stays below 40   |

`memory` is also accepted for a store. It keeps nothing and is only for trying
things out.

Wrong settings are all listed at once when the recorder starts, each with what
to set. The recorder then ends with exit code 78, which tells systemd not to
start it again and again.

### The two copies

A folder is a mounted disk. `blob` is the project's private Blob store, the
same one the web app uses (`packages/db/src/blob.ts`). When the web app keeps its
documents in an S3 bucket (`DOCUMENTS_BUCKET`), it reads the health report there:
set `RECORDER_HEALTH_STORE` to `s3:` and that bucket, without a folder. Put the two copies in
two different places: two disks that do not fail together, or one disk and the
Blob store. The recorder refuses two settings that name the same place.

### S3

`s3:bucket` or `s3:bucket/folder` is a private S3 bucket (`src/s3.ts`). Set
`AWS_REGION` to the bucket's region. There is no setting for a key: on a server
in AWS the access comes from the server's role, and elsewhere from the usual
places AWS's own tools look in. The role needs `s3:PutObject`, `s3:GetObject`
and `s3:ListBucket`, and no right to delete.

### Taking over from another recorder

`RECORDER_COPY_FROM=2027-01-02T00` keeps the hours from that one on and throws
the earlier ones away. Start the server some minutes before the hour, and there
is no gap and no hour with two files. Use the first hour of a day (UTC),
because each day has one manifest and one recorder writes it.

## How to start it

### On AWS

`docs/recorder-on-aws.md` has the steps: a template for the server and the
bucket, a trial beside Vercel and the switch.

### On another server, with systemd

On a new server (Amazon Linux 2023 or Ubuntu) in us-east-2:

```bash
# Node
curl -fsSL https://rpm.nodesource.com/setup_26.x | sudo bash -   # or the deb script on Ubuntu
sudo dnf install -y nodejs git                                    # or apt-get

# chronyd keeps the clock right and says how far it is off. Amazon Linux has it already
sudo apt-get install -y chrony

# The code
sudo git clone https://github.com/<owner>/ktrader.git /opt/ktrader
cd /opt/ktrader
sudo npm install --global "$(node -p 'require("./package.json").packageManager')"
sudo pnpm install --frozen-lockfile --prod --filter "recorder..."

# A user that owns nothing but the recordings
sudo useradd --system --home-dir /var/lib/ktrader-recorder --shell /usr/sbin/nologin ktrader
sudo mkdir -p /mnt/recordings /mnt/recordings-copy
sudo chown ktrader:ktrader /mnt/recordings /mnt/recordings-copy

# The settings. Only root may read them.
sudo mkdir -p /etc/ktrader
sudo tee /etc/ktrader/recorder.env > /dev/null <<EOF
KALSHI_API_KEY_ID=<the key ID>
KALSHI_PRIVATE_KEY=$(base64 -w0 kalshi-key.pem)
RECORDER_PRIMARY=folder:/mnt/recordings
RECORDER_SECOND_COPY=folder:/mnt/recordings-copy
RECORDER_NOTIFY_URL=<your webhook>
EOF
sudo chmod 600 /etc/ktrader/recorder.env
shred -u kalshi-key.pem

# The service
sudo cp apps/recorder/deploy/ktrader-recorder.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now ktrader-recorder
```

In the unit, add each copy's folder to `ReadWritePaths`, such as
`ReadWritePaths=/var/lib/ktrader-recorder /mnt/recordings /mnt/recordings-copy`.
Check that `ExecStart` points at your `node` (`which node`).

Keep the server's clock right. The arrival times are only as good as the clock.
Amazon Linux syncs with the Amazon Time Sync Service by default.

`systemctl stop ktrader-recorder` sends SIGTERM. The recorder then writes a last
line to every file, syncs everything to disk, gives the lock back and ends with
exit code 0. The next start goes on in the same files and marks the time in
between as a gap.

### On Vercel, without a server

The recorder can also run as a relay of functions on Vercel, with no server to
look after. Every five minutes a function starts one shift (`src/shift`). A
shift is this recorder with the same feeds and the same lines, but without a
disk: it records for 11 minutes and puts what it heard into the Blob store
every 15 seconds. Two or three shifts record at any moment, each on its own.
Once an hour a second function joins their parts into the hourly files
described above and writes them to two Blob stores.

The files are the same. The reader, the seal, the replay and the nightly check
work on them unchanged, and tests prove it with this folder's own code. The one
new thing in a file is a `snapshot` line with `src: "handover"` and the name of
a shift: from there on the hour follows another shift's copy of that book. An
order book is never mixed from two shifts.

What is different from a server:

- A shift that dies loses up to 15 seconds, not 200 milliseconds. Another shift
  normally has them.
- The settings for a disk (`RECORDER_PRIMARY`, `RECORDER_SECOND_COPY`,
  `RECORDER_DATA_DIR`, `RECORDER_FLUSH_MS`, `RECORDER_MIN_FREE_MB`,
  `RECORDER_LOW_FREE_MB`, `RECORDER_HEALTH_PORT`) do nothing there. The second copy is a second Blob
  store, `RECORDER_SECOND_BLOB_TOKEN`.
- Health is `GET /api/recorder/health` in the web app, for the owner.
- It uses more connections to Kalshi: two for each shift.
- Nobody has measured what it costs. It may be more than a server.

`docs/recorder-on-vercel.md` has the whole of it: how to turn it on, the
limits and what it costs. Do not run a server and the shifts into the same store.

### In a container

Build from the root of the repository:

```bash
docker build -f apps/recorder/deploy/Dockerfile -t ktrader-recorder .

docker run -d --name ktrader-recorder --restart unless-stopped --stop-timeout 60 \
  --network host \
  --env-file /etc/ktrader/recorder.env \
  -e RECORDER_PRIMARY=folder:/recordings \
  -e RECORDER_SECOND_COPY=blob \
  -v ktrader-recorder-data:/var/lib/ktrader-recorder \
  -v /mnt/recordings:/recordings \
  ktrader-recorder
```

The container runs as the user `node` (uid 1000), so that user must be able to
write to the mounted folders. The local folder must be a volume: it holds the
write-ahead files, and they must outlive the container. With the host's network the
recorder can ask the host's chronyd about the clock. Without it every `clock` line says
unknown, and health warns of it.

### Only one at a time

A lock in `RECORDER_DATA_DIR` keeps two recorders from writing the same files.
A second one ends at once and says who holds the lock. A lock whose owner died
is taken over after 15 seconds. Two recorders with two data folders must also
have two different stores.

## How to check that it is healthy

```bash
curl -s http://127.0.0.1:8787/health          # 200 when all is well, 503 when not
cat /var/lib/ktrader-recorder/status/health.json
journalctl -u ktrader-recorder -f
```

The endpoint listens on 127.0.0.1 only. Nothing is offered to the network. The
answer and the file hold the same thing: whether it is recording, what is wrong
in plain sentences, when Kalshi, each index and each exchange were last heard,
free disk space, how many files wait for each copy, how far the clock is off and
when that was measured, and the last nightly line.
Times and counts only. No price, no ticker and no key.

The same report also goes to a store once a minute, as
`recordings/server/health.json`: to `RECORDER_HEALTH_STORE`, or to the primary
store when that is not set and the store is not a folder. The web app's
`GET /api/recorder/health` answers from the one in the Blob store. A report older than three minutes
counts as a server that is down.

A problem that lasts is also written to the log, once, and so is the moment
everything is fine again.

`warnings` names what somebody has to look at while the recording is whole: a disk that gets full
(`RECORDER_LOW_FREE_MB`, or full within a week at the pace of the last day), and a clock that is
off. `ok` stays true, so an update is not taken back for it. `system_health` and the log show
warnings like problems. "The disk" in `docs/recorder-on-aws.md` says how to
make it larger. `hours` in the stored report names the hours of today and yesterday that lie in the
store, for each stream: `system_health` looks there for hours that are missing.

When the disk is nearly full (`RECORDER_MIN_FREE_MB`), the recorder stops
recording and says so in the log and in health. It does not write half a line.
Free some space and it starts again by itself, with a `disk full` gap and fresh
order books.

During Kalshi's weekly maintenance (Thursdays, 3:00 to 5:00 AM in New York) the
connection is down. Health says that this is expected, and the gap's cause is
`maintenance`.

The clock is a warning in three cases. It does not stop the recording, and no other version mends it.

- It follows no time source.
- Nobody could say for three minutes how far it is off: three measurements in a row.
- Offset and error together are above 10 ms. Usual is below 1 ms. Kalshi's messages take
  0 to 3 ms to get here and those of the exchanges 20 to 60, so from about 10 ms on the
  tape can show the wrong one first. Time servers on the internet, which chronyd falls back
  to, are good to about 5 ms and do not ring.

## How to read a recorded hour

Set `RECORDER_PRIMARY` (and `RECORDER_SECOND_COPY`) as the recorder has them,
then:

```bash
# What was stored on a day, with sizes, gaps, copies and seals
pnpm --filter recorder read -- list 2026-11-20

# Every line of one hour of one stream
pnpm --filter recorder read -- lines KXBTC15M 2026-11-20T15

# One order book at one moment, rebuilt from snapshots and changes
pnpm --filter recorder read -- book KXBTC15M 2026-11-20T15 KXBTC15M-26NOV201515-15 2026-11-20T15:07:30Z

# The second copy instead of the primary one
pnpm --filter recorder read -- list 2026-11-20 --from second

# A sealed file, with a reason that is kept for good
pnpm --filter recorder read -- lines KXETH15M 2026-12-28T15 \
  --unseal "The checksum of this hour differs between the two copies." --who "<your name>"
```

`book` answers "not known exactly" for a moment inside a gap. It never guesses.

In code, use the reader. It checks the seal and the checksum, and it never
hands out a line from an exchange the project may not use:

```ts
import { readHour } from "./src/reader"
import { bookAt, replayBooks } from "./src/replay"
import { folderFiles } from "./src/stores"

const store = folderFiles("/mnt/recordings")
const hour = await readHour(store, "KXBTC15M", "2026-11-20T15", {
  now: Date.now(),
})

// One book at one moment. Null inside a gap.
const book = await bookAt(
  hour.lines(),
  ticker,
  Date.parse("2026-11-20T15:07:30Z"),
  hour.laterDoubts
)

// Or every book, line by line.
const replay = replayBooks()
for await (const line of hour.lines()) {
  replay.apply(line)
  // replay.book(ticker) is the exact book after this line, or null
}
```

`laterDoubts` are gaps that were only found in the next hour and reach back
into this one. Pass them on, or a book may be claimed for a time that is in
doubt.

## Fills against the recorded books

A fill on paper is an assumed one. `read fills` holds every order of a bot that filled against
the recorded books and trades (`src/fills.ts`), and prints sums: no market, no time, no order.

```bash
# The signal log of the bot, one line each. The lake gives only what is old enough (apps/lake/README.md)
apps/lake/ask/lake ask "SELECT body FROM bot_log WHERE bot = 'paper' AND type = 'signal_log' ORDER BY seq" \
  --format TSVRaw --purpose "<the plan, and why>" > /tmp/paper.jsonl

pnpm --filter recorder read -- fills paper /tmp/paper.jsonl
```

- `takenAtOnce`: how many of the contracts the book had on offer up to the limit of the order
  (`onOfferInTheBook`), and what the order paid above the book for those (`paidOverTheBook`, below zero
  when it paid less). On paper an offer counts once for all orders, until its price was gone.
- `waited.filledForSure`: as many contracts were traded as stood before the order and it got, or
  somebody traded or offered past its price. `onlyIfOthersLeft`: fewer were traded, so others
  before it must have left the line, which nobody can see. `nobodyTradedThere`: the fill has
  nothing to stand on.
- `bookNotKnown`: a gap, or before the first whole book. `arrivalNotKnown`: it waited, and the
  log does not say since when. With real money only the time that Kalshi gave counts (`exchangeTs`), which
  the log of an older bot lacks. Both are in no other number.
- When the log was changed under the bot, a new one begins at line 1. Lines of both are counted, but the lake
  can lack some of them (https://github.com/macanderson/ktrader/issues/533): look for `signal_log_restarted` in the live log first.
- `soldAtTheTarget` has the sales that waited at a profit target. A sale of any other kind has no
  signal in the log and is not here.
- `real` in place of `paper` is for the bot with real money. Its orders are in the recorded book, so
  nearly all of its fills have to be borne out: run it first, as the check of this check.

The book is the one right before the order arrived, by Kalshi's clock. What the order would have
moved, nobody knows. **It opens no sealed hour, and `--unseal` changes nothing about that**: an
order that needs one is counted in `notOpened`. Only those two bots may be asked about, because in
a blind test the time of an order is a signal.

## The nightly line

Each night at `RECORDER_NIGHTLY_UTC_HOUR` the recorder checks the day before
(UTC). It asks Kalshi's REST API for the markets of each family, their minute
prices and their official results, and saves them next to the day's files
under `recordings/<day>/nightly/`. Then it compares that with what was
recorded and sends one line.

Of most families that is every market. A ladder of "More families" has less, and
what is not there was not asked for:

- `<family>.candles.ndjson.gz` has no minute prices of a contract that nobody ever
  traded. In `KXETHD`, `KXSOLD` and `KXGOLDH` it has those of a contract of a day or
  a week only for the time in which it is recorded: its last hour and the two minutes
  before. So has `<family>.trades.ndjson.gz`.
- `<family>.markets.json.gz` has the untraded contracts with their results. In
  those three it has only what closed on the day or up to three hours after it, so
  a contract of a day or a week is in it on the day on which it closed.

The recorded trades of such a contract have to be all of its last hour. How many of
the two minutes before are there does not count: it traded already when the recorder
began to follow it.

`isLadder`, `horizonOf` and `recordedFrom` in `src/families.ts` decide this.

```
ktrader recorder 2026-12-27: complete. 192 files for 8 streams, two copies each.
ktrader recorder 2026-12-27: missing. KXBTC15M: hours 03 and 04 not recorded; 2 gaps, 14 min (lost connection). SPOT: bitstamp ETH was quiet for 9 min.
ktrader recorder 2026-12-27: missing. all 35 families: 1 gap, up to 46 s (restart). INDEX: 1 gap, 12 s (restart). … and more: see the report next to the day's files.
```

A line of more than 900 characters says once what many families share, such as the
gap after a restart. When that is not enough it leaves out the last families, never
`INDEX`, `SPOT`, `COPIES` or what was expected. The report has everything.

"Send" means two things. The line is written to
`<RECORDER_DATA_DIR>/status/nightly.txt` (and added to `nightly.log`). If
`RECORDER_NOTIFY_URL` is set, it is also posted there as JSON: `{"text": ...}`
for a Slack-style webhook, or `{"topic", "title", "message"}` for ntfy when
`RECORDER_NOTIFY_TOPIC` is set (use `https://ntfy.sh` as the URL). The line
holds names of families, hours and counts. It never holds a ticker, a price or
a secret. A line that would is not sent. A line that only says to read the
report goes out in its place.

The check only reads the manifests, which hold counts. It does not open the
sealed hours.

To run the check again by hand for one day, with the recorder's settings in
the environment:

```bash
pnpm --filter recorder nightly -- 2026-12-27          # prints the line
pnpm --filter recorder nightly -- 2026-12-27 --send   # and sends it
```

A run by hand asks Kalshi slowly, because the recorder is asking at the same
time. It does not change the stores. What it fetched goes to
`<RECORDER_DATA_DIR>/recheck/`.

### What to do when the line says something is missing

The full findings, with the tickers and hours they are about, are in
`recordings/<day>/nightly/report.json`. That file is never sealed.

| The line says                                              | What it means                                                                                                                                     | What to do                                                                                                                                                                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hours 03 and 04 not recorded`                             | No file for those hours. The recorder was not running                                                                                             | Look at `journalctl -u ktrader-recorder` for that time. Order books of those hours are lost. Minute prices and results are saved by the nightly check all the same                                                     |
| `nothing was recorded`                                     | A whole stream has no file for the day                                                                                                            | On the first day this is normal for the hours before the start. Otherwise check health                                                                                                                                 |
| `hour 07 stops short`                                      | The file was packed without its `end` line. The recorder never does that, not even after a crash: a crash shows as a gap with the cause `restart` | The file is damaged or incomplete. Compare it with the second copy                                                                                                                                                     |
| `2 gaps, 14 min (lost connection)`                         | Data is missing for that long. Books were read again after each gap                                                                               | Short gaps happen. Many of them, or `slow consumer`, mean the server or the network is too weak. `book mismatch` more than now and then is worth a look at the log: see below                                          |
| `3 markets never recorded`                                 | Kalshi lists markets that have no line in the files                                                                                               | Read `report.json` for which. If it is every market of a family, see "Check on first run": the family's name or the news channel may differ                                                                            |
| `1 market recorded that Kalshi does not list`              | Kalshi's list no longer has it                                                                                                                    | Harmless if rare. Kalshi sometimes removes a market                                                                                                                                                                    |
| `trades differ in 2 markets (5 trades fewer recorded ...)` | The recorded trades do not add up to Kalshi's list of trades                                                                                      | The official trades of those markets were saved in `nightly/<family>.trades.ndjson.gz`. If there was no gap at that time, tell whoever maintains the recorder                                                          |
| `1 recorded result differ from the official one`           | The result heard on the socket is not the official one                                                                                            | Trust the official one, which is saved in `nightly/<family>.markets.json.gz`. Kalshi may have corrected it                                                                                                             |
| `Kalshi lists no contracts of this family ...`             | Nothing under this name for more than a week                                                                                                      | Kalshi ended the family or renamed it. Look it up in `GET /series`, then change its name in `src/families.ts`. A family that only rests is under `Expected`                                                            |
| `no official index for ETH`                                | Not one reading for that coin                                                                                                                     | See "Check on first run": the index name is probably wrong. Set `RECORDER_INDEX_IDS`. Behind `Expected` it names a coin outside `COINS` in `src/families.ts`: Kalshi may not send its index, and nothing is to be done |
| `BTC has 97.2% of the day's seconds`                       | Readings of the index are missing                                                                                                                 | Compare with the gaps of `INDEX`. Without gaps, Kalshi did not send them. The gaps of a coin outside `COINS` are not counted there: read its files with `pnpm --filter recorder read`                                  |
| `no prices from kraken ETH`, `... was quiet for 9 min`     | An exchange sent nothing                                                                                                                          | Check the exchange's status page. If it never sends, the symbol may be wrong: see "Check on first run"                                                                                                                 |
| `5 files not yet in the second copy`                       | Copies are behind                                                                                                                                 | Check health for the reason: a disk that is not mounted, a wrong token. The files stay on the local disk until both copies are confirmed, so nothing is lost meanwhile                                                 |
| `Kalshi could not be asked ...`                            | The REST API failed during the check                                                                                                              | Run the check again by hand later                                                                                                                                                                                      |

### When a book did not match

Each `book mismatch` that a fresh book from Kalshi brings to light writes two
lines to the log. The second one comes a second later and holds counts, never a
price or a size:

```text
Counts for the order book of <market>. Levels only in ours: 1, only in Kalshi's: 0, with another size: 2. Changes since the last whole book: 5210, while waiting for this one: 3. Kalshi's number on the last change: 88120, on this book: 88121. Kalshi's clock on the last change: 4182057, on this book: 4182061. Changes in the 1 s after it: 4.
```

- **Both clocks the same:** ours was still another book a second later. A change
  was lost or counted wrongly, maybe one of several with this clock.
- **The clock on the book is higher:** it holds more changes than one action
  makes, or no change of this market came since the book before, which was higher
  too. Its changes do not reach us.
- **The clock on the book is lower:** even with the changes since, it is another
  book than ours.
- **Many markets at the same second:** look for one loss on the connection in
  the time since the comparison before.

A line `... fresh order books were from another moment than ours` counts the
books that differed only for that reason since the comparison before. No time is
marked for them.

A line `... fresh order books held the newest change` counts the books whose clock
was above that of the last change before them, and that differed in a few levels.
Kalshi puts the newest change into a book that somebody asks for and does not send
it as a change too (`OnlyInBook` in `src/contracts.ts` has the proof). The file
misses nothing: take the whole book as it stands. A study that counts single
changes finds this one only as the difference between that book and the one before.
Files that were recorded before this rule mark such a book as a gap `book mismatch`.

## Check on first run

This was built on a machine that cannot reach Kalshi, Kraken or Bitstamp. It
is tested against fakes that behave as the documentation and the rest of
ktrader say. The first live run is the first real test. These are the things
that could not be checked. Look at each one on the first day.

1. **The index of DOGE, HYPE, ZEC, BNB and NEAR.** The names are from Kalshi's
   documentation of the `cfbenchmarks_value` channel, which says that an index in its
   table may not be sent. Those of BTC, ETH, SOL and XRP do arrive. Look at `index` in
   health: a coin with `null` never came. For these five that is a line under `notes`
   and `ok` stays true, because their order books are recorded all the same.
   `RECORDER_INDEX_IDS` replaces the names.
2. **Nine index names in one subscription.** Four were taken. If Kalshi does not
   accept nine within 20 seconds, the recorder goes on with the first four, then two,
   then `BRTI` alone, and says so in the log and in health.
   Once Kalshi has accepted a list, all nine or a shorter one, a later refusal drops
   none of its names: the recorder goes on asking for them.
3. **The series names.** `KXETH15M`, `KXSOL15M`, `KXXRP15M` and
   `KXCRYPTOLEAD15M` were checked against Kalshi's public API
   (`GET /series/<name>`): Kalshi knows each of them as a 15-minute series. Those
   that came later were seen in Kalshi's public list, with trades. If Kalshi
   had nothing under a name for more than a week, the nightly line says "Kalshi
   lists no contracts of this family (check its name)".
4. **Finding new markets.** New markets are found two ways: through the
   `market_lifecycle_v2` channel (`market_ticker`, `event_type`, and
   `open_ts` and `close_ts` in seconds when present) and through
   `GET /markets` with `series_ticker`, `min_close_ts` and `max_close_ts`,
   read every five minutes and a minute before each close. The recorder does
   not parse tickers of the new families, so their format does not matter.
   In `KXETHD`, `KXSOLD` and `KXGOLDH` a contract that the news names without both
   times waits for the list: it can be one of a day, which is recorded only in its
   last hour.
   That the list accepts these filters together without a `status` was not
   checked. Rows are expected to have `ticker`, `open_time`, `close_time`,
   `status` and `result`.
5. **Reading a book again.** The recorder asks for whole books with
   `update_subscription` and the action `get_snapshot`, as the rest of ktrader
   does, and expects an `orderbook_snapshot` in the order of the channel.
6. **YES prices on both sides.** The book channel is subscribed with
   `use_yes_price: true`. The header of each file says `bookPrices: "yes"`.
   Compare one book with Kalshi's site.
7. **The goodbye book.** The fake exchange sends an empty book when a market
   is settled. The recorder does not treat that as a fault. If Kalshi behaves
   differently, expect a `book mismatch` gap at each settlement, which is
   harmless but noisy.
8. **Why a channel ends.** A channel that Kalshi closes while the connection
   stays open is recorded as `slow consumer`. Kalshi may close a channel for
   other reasons.
9. **Minute prices and volume.** The nightly check adds up `volume` of the
   one-minute candles and compares it with the recorded trades. It assumes a
   candle covers the minute that ends at its end time, and that block trades
   count the same way in both. A market whose volume differs is then checked
   trade by trade, so a wrong assumption costs requests, not truth.
10. **The rate budget.** The nightly check for all families needs many hundred
    requests. It runs at 30 tokens a second at most, together with the lists of
    markets, so it can take an hour. Watch the first night for "429" in the log.
    After a lost connection every family's list is read in the order of
    `RECORDER_FAMILIES`, so the gap of the last one ends minutes after that of the
    first.
11. **Kraken and Bitstamp for the other coins.** The symbols are `ETH/USD`,
    `SOL/USD` and `XRP/USD` on Kraken and the channels `order_book_ethusd`,
    `order_book_solusd` and `order_book_xrpusd` (and `live_trades_...`) on
    Bitstamp. They follow the Bitcoin ones, which the web app uses. Health
    shows when each last sent a price.
12. **The maintenance window.** Thursdays 3:00 to 5:00 AM in New York, five
    minutes more on each side. Outside it a lost connection counts as a
    problem.
13. **The webhook bodies.** `{"text": ...}` for Slack and
    `{"topic", "title", "message"}` for ntfy. Run
    `pnpm --filter recorder nightly -- <day> --send` once to see the line
    arrive.
14. **Large hours and the Blob store.** The Blob store's client gives each
    upload ten seconds and holds the file in memory. A very busy hour could
    be too big for that. The file then stays on the local disk and health and
    the nightly line say so. If it happens, make a folder the second copy.

## For those who change the code

| File                                          | What it does                                                                |
| --------------------------------------------- | --------------------------------------------------------------------------- |
| `src/main.ts`                                 | The process: settings, signals, exit codes                                  |
| `src/recorder.ts`                             | Puts everything together: feeds, files, copies, health, lock, nightly check |
| `src/kalshi-feed.ts`, `src/contracts.ts`      | Order books, trades and news from Kalshi. Gaps and fresh books              |
| `src/book-clock.ts`                           | Which of two messages about a book is newer                                 |
| `src/following.ts`                            | Which markets to record right now                                           |
| `src/index-feed.ts`, `src/spot-feed.ts`       | The official index, and prices from Kraken and Bitstamp                     |
| `src/clock/`                                  | How far the clock is off, whether somebody set it, and its microseconds     |
| `src/sources.ts`                              | The guard against exchanges the project may not use                         |
| `src/format.ts`                               | The lines, the names of files and the seal                                  |
| `src/journal.ts`                              | The write-ahead files                                                       |
| `src/pack.ts`, `src/archive.ts`               | Compressing an hour, the manifest, the two copies                           |
| `src/stores.ts`                               | A folder, the Blob store, memory                                            |
| `src/reader.ts`, `src/replay.ts`              | Reading with the seal. Rebuilding order books                               |
| `src/fills.ts`, `src/cli/read-fills.ts`       | Whether the recorded books bear out the fills of a bot                      |
| `src/nightly.ts`, `src/notify.ts`             | The nightly check and its one line                                          |
| `src/lock.ts`, `src/health.ts`, `src/disk.ts` | One recorder at a time, health, free disk space                             |
| `src/room.ts`, `src/stored-hours.ts`          | The warning before the disk is full. Which hours the store has              |
| `src/cli/`                                    | The `read` and `nightly` commands                                           |
| `deploy/`                                     | The Dockerfile and the systemd unit                                         |

Tests run against fakes: the fake Kalshi in
`packages/kalshi/src/testing/mock-exchange.ts`, fake sockets for the exchanges
and a fake Blob service. Among them:

- `src/kalshi-feed.test.ts` rebuilds order books from what was recorded and
  compares them with the fake exchange's true books at random moments, across
  lost connections, skipped messages and closed channels.
- `src/soak.test.ts` runs four days on a fake clock and proves that memory
  stays flat.
- `src/recorder.test.ts` runs the whole recorder: copies, lock, health, full
  disk, clean stop, restart, crash and the nightly line.

```bash
node_modules/.bin/turbo run lint typecheck test --filter recorder --ui=stream
```

Nothing recorded may be committed or published. Kalshi's data is for the
account holder's own use.
