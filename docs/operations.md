# Running ktrader

What keeps an eye on what, what each part does when something fails, and what the
owner does when an alarm goes off. The details of each part are in its own document:
`docs/bot.md`, `docs/bot-on-aws.md`, `docs/recorder-on-aws.md`, and `docs/jobs.md`.

## What runs where

| Part               | Where                                            | What needs it                              |
| ------------------ | ------------------------------------------------ | ------------------------------------------ |
| The bot            | A small server on AWS, in a container            | Every trade                                |
| The recorder       | The same server or one of its own                | Recordings for studies. No trade needs it  |
| The web app        | Two servers on AWS. Vercel shows the pages       | The pages, the commands to the bot         |
| The scheduled jobs | One of those servers. `docs/jobs.md` lists them  | What was learned, the journal, the history |
| The documents      | A bucket in S3 (`terraform/live/data`)           | The bot's books, commands, status and log  |
| The database       | Postgres on a server of its own, the same folder | The journal and the bot's history          |
| Prices and orders  | Kalshi. Kraken and Bitstamp for prices           | Everything                                 |

The bot needs the server, the documents and Kalshi to trade. It goes on without the
web app, without the database and without the jobs. When the jobs do not learn, its server
does it for what the bots trade ("Learning in place of the web app" in `docs/bot.md`).

When the database or documents are lost or damaged: `docs/restore.md`.

## What watches what

| Watcher                                         | What it looks at                                                        | What it does                                                                    |
| ----------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| systemd on the server                           | The processes of the bot and the recorder                               | Starts the bot again after 2 seconds and the recorder after 10, not on exit 78  |
| The bot's sign of life, once a minute           | The age of the status of the bots in the store                          | Tells AWS only while all are fresh                                              |
| The messages of the bot's server, once a minute | What the bots say about their run , their permission, and why they halt | Sends an e-mail for each new event, one message each                            |
| The AWS alarm `NoHeartbeat`                     | The sign of life                                                        | Sends an e-mail after five minutes without one, and one when back               |
| The bot itself                                  | Its lease, its orders, its positions, the prices                        | See "When something fails"                                                      |
| The same server, every five minutes             | `/api/jobs/health` and the recorder's health                            | Sends an e-mail when two rounds in a row show trouble, and one when all is well |
| `GET /api/jobs/health`                          | The scheduled jobs, the journal, the results                            | Answers `200` when all is well and `503` when somebody should look              |
| `GET /api/recorder/health`                      | The recorder                                                            | Answers with what is wrong, one sentence each                                   |
| The recorder's nightly check                    | The files of the day before                                             | Writes one line, and sends it when `RECORDER_NOTIFY_URL` is set                 |
| The recorders of every market, once a minute    | Their own health pages                                                  | Tell AWS what the pages say                                                     |
| The AWS alarms `ktrader-tape-<node>-silent`     | That sign of life, for each recorder                                    | Send an e-mail after five bad minutes in ten, and one when back                 |

The two addresses answer to the owner's session, or to `Authorization: Bearer
<CRON_SECRET>`. They only answer. The bot's server asks them once it has the address and
the secret: "The jobs and the recorder" in `docs/bot-on-aws.md`.

The e-mails of the alarm and of the messages go to `AlarmEmail`, a setting of the stack. AWS sends a link
to a new address first, and nothing arrives until somebody has opened it. "The alarm"
in `docs/bot-on-aws.md` says how to try it without stopping the bot. Try it after every
change of the stack or of the address.

## When something fails

### The bot

| What happens                            | What the bot does                                                                                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| The process dies                        | The server starts it again, and it goes on with its books as soon as it is up                                                          |
| The whole server dies without a warning | The bot starts with the server and takes over its books once the lease has run out, 90 seconds at most                                 |
| Two copies run                          | The lease in the store lets one trade. The other one waits                                                                             |
| An update in the middle of a market     | The new version starts next to the old one and takes over the books and the run                                                        |
| An order gets no answer                 | It counts at its full size, and nothing else is sent to that market, until the exchange says what became of it                         |
| The store does not answer               | Nothing is sent that could not be saved first. It tries again at every look                                                            |
| The books are removed from the store    | The bot that runs writes them back with its next save. `docs/restore.md` has the rest                                                  |
| The bot has lost its books              | It checks the signal log from the newest checkpoint on and goes on after its last line. "The signal log" in `docs/bot.md`              |
| The database does not answer            | It trades on and saves the history later. It keeps up to 2,000 rows of each kind for that                                              |
| The settings are wrong (exit code 78)   | It is not started again. `sudo ktrader-bot status` names the setting                                                                   |
| A run ends by itself                    | You get a message, and the Bot page says why. "Limits and stops" and "Orders" in `docs/bot.md` list every reason and what happens next |

### Kalshi

| What happens                               | What ktrader does                                                                                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| The live connection drops                  | It connects again, after half a second at first and after 30 seconds at most                               |
| It stays open and says nothing             | After 25 seconds of silence it is cut and opened again. Kalshi sends a sign of life every 10 seconds       |
| A message is missing in between            | The order book is not trusted any more and is asked for again                                              |
| The live connection is gone for 10 seconds | Prices are read from the public addresses every few seconds. The limit on a price's age still holds        |
| "Too many requests"                        | It waits as long as Kalshi says, up to a minute, and has a budget of its own that stays below the limit    |
| Kalshi does not accept the key             | It asks once a minute. Prices are read from the public addresses, and no real order goes out               |
| A fee rule that ktrader does not know      | The market is not read, because a guess could make a losing trade look like a winning one                  |
| A market status that ktrader does not know | The market counts as paused                                                                                |
| The weekly maintenance                     | Thursdays from 3:00 to 5:00 AM in New York nothing trades. The minute job is late then, and that is normal |

### Prices

| What happens             | What ktrader does                                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Kraken or Bitstamp stops | The index is estimated from what is left, and the page names the source                                                                         |
| The official index stops | The estimate takes its place, and the health line says how old the last one is                                                                  |
| The clock is set back    | A bot goes by Kalshi's time and trades on. Elsewhere prices from before are thrown away, and the difference to Kalshi's clock is measured again |

Kalshi refuses every signed request whose time is more than 30 seconds off. The bots and
every live connection sign by Kalshi's time. Elsewhere a key that is suddenly refused can
be a wrong clock.

### The recorder

| What happens                               | What it does                                                                                       |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| It dies or is updated                      | It goes on in the same files. The seconds in between are written down as a gap                     |
| The disk is nearly full                    | It stops recording before a file is damaged, says so, and goes on by itself once there is room     |
| A store is down                            | Finished hours wait on the disk and are copied later. A file goes only when every copy was checked |
| The clock was far ahead and is right again | It stops and is started again with the right time                                                  |

### The jobs, the store and the database

| What happens                        | What the jobs do                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| A run fails or is cut off           | The next one goes on where it stopped. Every step can be repeated                       |
| Two runs of one job overlap         | One of them does the work                                                               |
| The jobs do not learn for hours     | The bot's server learns what the bots trade by. Everything else waits for the jobs      |
| The database is down                | The minutes wait in the store and are copied later                                      |
| The database holds 70% of its limit | `/api/jobs/health` answers `503` and says how full it is                                |
| The database is full                | Nothing more is copied. The minutes stay in the store and are copied once there is room |
| A result comes late                 | It is asked for again for three hours, and once more a day later                        |

## What to do when an alarm goes off

**A message from the bot's server**

"Messages" in `docs/bot-on-aws.md` lists each one, what it means, and what to do.

**"A ktrader bot has shown no sign of life for five minutes"**

1. Open the Bot page. It shows the last status and what the bot holds.
2. Open a shell on the server: EC2, Instances, Connect, Session Manager. Run
   `sudo ktrader-bot status`.
3. When it names a setting or a key, put that right in Parameter Store and run
   `sudo ktrader-bot restart`.
4. When the server does not answer, restart it in the EC2 console. The bot starts with
   it and goes on with the same books.
5. When the server is lost, make a new one ("How to set it up" in `docs/bot-on-aws.md`).
   The books are in the store and not on the server.
6. What the bot holds pays out at its result whether the bot runs or not. To sell
   before that, use Kalshi's own page.

**"Recorder a of every Kalshi market was not well for five of the last ten minutes"**

"When a recorder is silent" in `terraform/README.md` has the steps.

**"A scheduled job of the web app needs a look", or `/api/jobs/health` answers `503`**

1. Read `problems` in the answer. Each sentence names one job or one thing.
2. `The minute job is late` on a Thursday morning in New York: wait until after 5:00 AM.
3. Several jobs are late: look at the last deployment and at `request_error` and
   `job_run` in Vercel's log.
4. One job is late: run it by hand, see "Settings" in `docs/jobs.md`. Its answer says
   what is wrong.
5. The database fills up: see "What is stored where" in `docs/jobs.md`.

**"The paper bot hears Kalshi late", or another bot or a thread of paper bots does**

Up to ten bots on paper share a thread, and each bot with real money has its own. The mail about "the
paper bot" speaks for the thread of that bot only. One about "the thread paper-2 of paper bots" is about
all bots that it names. The message says for how
much of the time that thread had work and for how much it had a processor. `messagesFromKalshi` in
`ktrader bot_status` has the same numbers and the longest pause of the thread in the last hour. They are about
every connection of the thread, one for each series that its bots trade: one that is late is enough. A line that
is away or silent does not count as late.

1. Both near 100%: the thread has more to do than it can. Take bots on paper off the list, or
   give them a faster server.
2. Work near 100% and far less of a processor: something else on the server takes it, such as
   the recorder. `docker stats` and `top` on the server name it.
3. Both far below 100%: the messages were late before they reached the server, on one connection or on all. Look
   at Kalshi's status page.
   A bot in another thread that hears everything in time rules that out.

**"The bot with real money loses orders because saving takes too long", or another bot does**

An order lives three to four seconds, and the bot sends it only once the books and the signal log are
saved. On the server they go to its own disk first (`BOT_JOURNAL_DIR`). They wait for the storage (S3) all
the same once it has not confirmed the bot's lease for 55 seconds, which takes an outage of 25 seconds or
more, when the disk cannot be written to, and for a bot without a journal. So this is about the storage or
about the disk.

1. Open the Bot page, "How fast it is" on the History tab. "All saving" has how long orders waited, and the
   sentence above it how many were lost.
2. Look at the live log. `books_not_copied` means the storage: it was away or too slow, and `books_copied`
   says since when it is back. `journal_disk_failed` means the disk. `look_failed` has the error of books
   that could not be saved, `signal_log_failed` that of the log, and `lease_lost` names another process.
   `thread_paused` at the same moment means neither: the thread had too much to do (see the alarm above).
3. The storage: look at the status page of AWS for S3 in the bot's region, and whether the server reaches
   it at all. The bots buy again by themselves once it answers.
4. The disk: on the server, `df -h` and `iostat -x 5` show one that is full or busy, and `docker stats` what
   keeps it busy.

**"The books with real money differ from Kalshi's", or those on paper, or the cash of a bot does**

All bots trade on, and nothing corrects the books by itself. No mail says that it is over.

1. Open the Bot page, "Checked against Kalshi" on the History tab. It has both sides of each
   difference. The day is compared again every hour for three days, so what only came late
   goes away.
2. "The web app's key does not find" orders: the read key on Vercel is locked to one subaccount
   and a bot trades in another. Set `KALSHI_API_KEY_ID` and `KALSHI_PRIVATE_KEY` there to a
   read-only key for all accounts and deploy again.
3. "Profit of the run on this day" differs: the bot of that run went by another result than the one that
   Kalshi published, or never got one. The market is named when it can only be one.
4. A payout or a result is missing on ktrader's side: the repair job looks for it a day later
   ("The repair job" in `docs/jobs.md`), and the next look after that agrees.

**"The bot's server learns in place of the web app"**

The bots are well, and nothing is urgent. The minute job has learned nothing for a day and a
half, or the nights job has missed two nights, and the bot's server learns in its place. The
rest of what the named job does waits, so the pages show old results. Take the steps for "A
scheduled job of the web app needs a look". When its runs end well all the same, look at what
they answer in Vercel's log: `problem` in `did.learning` of the minute job, and in `did` of the
nights job. The job goes on where the bot's server stopped. For the nights job the message that
the web app learns again comes after the next midnight UTC, because the night of today is there
already.

**"What the bots have learned is old or gone"**

The minute job of the web app learns from every contract that has finished ("The minute
job" in `docs/jobs.md`), and the bot's server does it when that job is hours late. What they
learn are the weights by which the bot trusts its own odds, and they are what follows an edge
that slips. Once a minute the bot reads them and how far the learning has come. When that is
more than a day and a half behind for contracts that a bot trades, the bot writes it to its
log once an hour, where the Bot page shows it, and the server sends a message. It does the
same when the learning goes on and no finished market has taught anything for a whole UTC day
on which contracts closed. The bot trades on with the weights that it has.

1. Look at `minute` and at `freshness` in the answer of `/api/jobs/health`, and at the last
   runs of `/api/cron/minute` in Vercel's log.
2. Look for "tried to learn in place of the web app" in the live log of a paper bot on the
   Bot page. The line says why the bot's server could not do it.
3. When one of them learns again, it catches up by itself, day by day.
4. "Gone or damaged": the document is made again from the last 45 days.
5. "No finished market has taught anything": the jobs run, but the series gives them nothing.
   Look whether Kalshi lists finished markets of the series with trades, and whether its
   answer still has the form that `createBarsLoader` in `packages/live/src/bars.ts` reads.
   It asks for 15-minute markets by ticker, and leaves out a market without volume or quotes.
6. "The nightly numbers": a strategy goes by numbers that the nights job makes ("The
   nights job" in `docs/jobs.md`). "There are none yet": such a strategy buys nothing until
   they are there. A coin that is new takes the job several runs. "Nights old": the bot
   trades on with them. Look at `nights` in the answer of `/api/jobs/health`, and run
   `/api/cron/nights` by hand, see "Settings" in `docs/jobs.md`. Each run goes on where the
   last one stopped.

**"The bot's server has too little memory to learn"**

A job of the web app has learned nothing for hours, and the process that does it on the bot's
server ran out of memory. The bots trade on with the weights that they have.

1. Take the steps for "A scheduled job of the web app needs a look". Once the job learns
   again, nothing else is needed.
2. "How much memory it has" in `docs/bot-on-aws.md` says for how many bots it is enough, and
   what more of them need.

**"The recorder needs a look", or `/api/recorder/health` names a problem**

1. On the server, run `sudo ktrader-recorder health`, then
   `journalctl -u ktrader-recorder -n 50`.
2. The disk is full: `sudo docker system df` shows what Docker holds, and `df -h` the rest.
3. After a change of a key, `sudo systemctl restart ktrader-recorder`.

**No answer at all from an address**

The web app is down. The bot does not need it. Look at Vercel's status page and at the
last deployment, and go back to the one before when that one broke it.

## The lock for saved Kalshi keys

People can save a Kalshi key of their own in the settings (`docs/tenants.md`, "A person's own Kalshi key"). Until the lock is
set the page checks a key and keeps none. The lock is a pair of X25519 keys. Make it once, on your own machine:

```bash
node -e 'const c=require("node:crypto"),k=c.generateKeyPairSync("x25519",{publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}}),b=t=>Buffer.from(t).toString("base64");require("node:fs").writeFileSync("vault-private.txt",b(k.privateKey),{mode:0o600,flag:"wx"});console.log(b(k.publicKey))'
```

1. What it prints is the public half. Set it as `VAULT_PUBLIC_KEY` wherever the web app answers `/api`: the parameter
   `/ktrader/web/VAULT_PUBLIC_KEY`, and the same in Vercel's settings. Then start the web app again.
2. The file `vault-private.txt` is the private half. Put its content into the parameter `/ktrader/bot/VAULT_PRIVATE_KEY`, a
   `SecureString`, in the console and not with a command. Then delete the file. Nothing reads it yet.
3. Never give the private half to the web app, to Vercel or to the database. Whoever has it and a copy of the database can open every saved key.

With another lock, the keys that are saved already no longer open, and everybody has to add theirs again. So does a lost private half.

## What needs a person from time to time

| What                                                         | How often          | How                                                                                  |
| ------------------------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------ |
| Updates of the server's system                               | Every month        | "Security updates" in `docs/bot-on-aws.md`                                           |
| New versions of packages, actions, base images and providers | Every week         | Dependabot's pull requests (`.github/dependabot.yml`), CI, then an update of the bot |
| The check "Image scan" is red on `main`                      | When it happens    | The top of `.github/checks/image-holes.sh`                                           |
| A newer Node (`.nvmrc`), before its updates end              | By 30 April 2029   | One pull request. `.github/checks/repository.test.mjs` names the places              |
| A newer system, before Amazon Linux 2023 ends                | By 30 June 2029    | `ImageId` of the stacks of the bot and the recorder, and `terraform`                 |
| A try of the alarm                                           | Every three months | "The alarm" in `docs/bot-on-aws.md`                                                  |
| The payment cards at AWS and Vercel                          | Before they expire | On each provider's billing page                                                      |
| A new key for Kalshi or the store                            | When it changes    | Parameter Store and Vercel's settings, then a restart of both processes              |
| Reading the paper bot's results against its test             | Every month        | The Strategies page                                                                  |
| A check of every line of the signal log                      | Once a year        | "Reading every line" in `docs/bot.md`                                                |
