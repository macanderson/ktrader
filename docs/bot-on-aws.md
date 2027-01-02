# The bot on AWS

One server that runs the bot (`docs/bot.md`) all day: the one with real money and
the one on paper, side by side. The web app sees both, because it uses the same Blob
store and the same database.

| What                                       | Where                                  |
| ------------------------------------------ | -------------------------------------- |
| The server, `c8g.xlarge`, 20 GB disk       | us-east-2 (Ohio), close to Kalshi      |
| Books, commands, status and the signal log | The web app's bucket in S3             |
| Runs, orders, fills and the equity curve   | The web app's Postgres                 |
| The keys                                   | Parameter Store, encrypted             |
| What it does right now                     | The Bot page, and `ktrader-bot status` |

It can have a server of its own, apart from the recorder's, so that an update of
one never touches the other. Or it shares the recorder's server, which costs
nothing more: see "On the recorder's server".

## How it is set up

- Each bot is off until it is started on the Bot page.
- The lease in the Blob store decides who trades. A second copy, wherever it
  runs, waits. Only a process that the service starts in the place of a dead one goes on
  at once: see "When the bot is gone".
- Nothing can connect to the server. It has no open port and no SSH. A shell
  goes through AWS Session Manager.
- The keys are fetched at every start and live in memory (`/run`). They are not
  in the template, the image, Docker's files or a log.
- The container cannot get the server's AWS role. On a server of its own that
  role cannot read the recorder's keys. On the recorder's server it can read both
  and nothing else.
- When the paper bot or one with real money shows no sign of life for five minutes, AWS sends an e-mail,
  and another one when it is back. The server itself sends one when a bot ends its run,
  halts, or starts again by itself: see "Messages".
- The newest books are on the server's encrypted disk for a moment before they are in
  the Blob store: see "The journal". A new server without that disk goes on all the same.

## What it costs

Public prices for us-east-2. Check them on the day you start.

| What                 | A month                                          |
| -------------------- | ------------------------------------------------ |
| Server, `c8g.xlarge` | About $116                                       |
| Public IPv4 address  | About $3.65                                      |
| Disk, 20 GB `gp3`    | About $1.60. The recorder's server has 230 GB    |
| The alarm            | At most about $0.83, less within AWS's free tier |

The alarm is one custom metric ($0.30), one alarm ($0.10) and about 43,000
requests ($0.01 for each 1,000). On the recorder's server it is the only cost. The
messages add nothing: AWS sends the first 1,000 e-mails of a month for free.

The bot also reads and writes the Blob store: about 17,000 reads and 6,000
writes a day when nothing happens, and more when it trades. Look at the usage
page of Vercel after the first day.

## How to set it up

Use the AWS account that is only for ktrader. Sign in with a profile named
`ktrader`, and check that the account number is the right one:

```bash
aws login --profile ktrader --region us-east-2
aws sts get-caller-identity --profile ktrader --query Account --output text
```

### 1. The keys

In the AWS console, region **us-east-2**: Systems Manager, Parameter Store,
Create parameter. Type **SecureString**, the key `alias/aws/ssm`. Make these:

| Name                                 | Value                                                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/ktrader/bot/KALSHI_API_KEY_ID`     | The ID of the Kalshi key. Real money needs one that may trade                                                                                     |
| `/ktrader/bot/KALSHI_PRIVATE_KEY`    | The whole content of that key's file                                                                                                              |
| `/ktrader/bot/BLOB_READ_WRITE_TOKEN` | The read-write token of the web app's Blob store, `ktrader-state`                                                                                 |
| `/ktrader/bot/DATABASE_URL`          | The address of the app's Postgres with the login `ktrader_runtime`, which cannot change a table (`packages/db/scripts/README.md`), without quotes |

Use the console and not a command, so that no key ends up in a shell's history.

To place real orders with another key than the one that reads the prices, make two more:
`/ktrader/bot/KALSHI_TRADE_API_KEY_ID` and `/ktrader/bot/KALSHI_TRADE_PRIVATE_KEY`. The bot
uses that pair for real orders when it is there.

Real orders go to the main account at Kalshi until another one is picked on the Bot page:
`docs/bot.md`, "A subaccount of its own". `/ktrader/bot/KALSHI_TRADE_SUBACCOUNT` names another one
to begin with. It is not needed.

When the web app keeps its documents in an S3 bucket (`DOCUMENTS_BUCKET` in
`docs/architecture.md`), make `/ktrader/bot/DOCUMENTS_BUCKET` with the bucket's name. The
bot then reads and writes there from its next start on, and
`/ktrader/bot/BLOB_READ_WRITE_TOKEN` is not needed. Before you make it:

- The bucket is in the server's region, and every document has been copied into it while
  neither the bot nor the web app wrote. Both change over together.
- The bot's version knows the bucket. An older one refuses to start with this parameter,
  so that it never trades by the old books.
- The role of the server may use the bucket, and the container reaches that role.
  `stack.yaml` keeps the container away from it with `HttpPutResponseHopLimit: 1`, and
  gives the role no bucket. So set the limit to 2 and give the role that one bucket.

A Postgres of our own has a certificate of a private authority. Put that certificate, never
its key, into `/ktrader/bot/DATABASE_CA` as PEM, together with the new
`/ktrader/bot/DATABASE_URL`. The bot then trusts that authority alone, and only under the name
in the address. A version from before this setting refuses the certificate and does not start.

### 2. The server

From the root of the repository, with `main` pushed:

```bash
aws cloudformation create-stack --profile ktrader --region us-east-2 \
  --stack-name ktrader-bot --enable-termination-protection \
  --capabilities CAPABILITY_IAM \
  --template-body file://apps/bot/deploy/aws/stack.yaml \
  --parameters \
    ParameterKey=Commit,ParameterValue="$(git rev-parse origin/main)" \
    ParameterKey=ImageId,ParameterValue="$(aws ssm get-parameter \
      --profile ktrader --region us-east-2 --query Parameter.Value --output text \
      --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64)" \
    ParameterKey=AlarmEmail,ParameterValue="you@example.com"
```

AWS sends a link to that address. Open it, or no alarm and no message ever arrives.

The server installs itself in some minutes and starts the bot. The bot trades
nothing until you start it on the Bot page. Until the first start with real money it
only reads your Kalshi account.

### 3. The first look

The Bot page should show the bot as off within half a minute of its start. For
more, open a shell on the server: EC2, Instances, `ktrader-bot`, Connect,
Session Manager.

```bash
sudo ktrader-bot status
```

- It says `Took the lease.` and `Prices arrive live from Kalshi.` When
  Kalshi does not accept the key, a line says so instead.
- What the installation said is in `/var/log/cloud-init-output.log`.
- Memory: `sudo docker stats --no-stream`. See "How much memory it has".

Then start the bot on the Bot page. In a quiet hour, look at the signal log: only
a few signals should be refused because the price is too old.

## How much memory it has

The container may use 2.5 GB (`--memory` in `ktrader-bot@.service`). That is more than twelve
bots with real money and fifty paper bots need in the tests:

| What                                                            | About  |
| --------------------------------------------------------------- | ------ |
| Each thread of ten paper bots                                   | 100 MB |
| Each bot with real money, in a thread of its own                | 40 MB  |
| The process that learns in place of the web app, while it works | 330 MB |
| The process with packages of contract types, once one is asked  | 370 MB |
| The process that makes what their models remember, once wanted  | 370 MB |

A paper bot more takes less than 1 MB of its thread and about a tenth of a second of a processor a
minute, measured with 28 of them on four series each.
These were measured with stand-ins for Kalshi and the store. On live prices the process needs
several times as much memory and processor time, so look at `docker stats` when bots are added.
Each thread has a price stream and an engine of its own, and what it costs follows the series that
its bots trade. On a `c8g.xlarge` and live prices, a thread with five series and 15 paper bots took
about 80% of a core, so ten paper bots share a thread. A
`c8g.xlarge` has about 7.7 GB for programs. Two bots during an update, the recorder, the system and
the sign of life fit into it. More needs a larger server first ("Another size of the server"), and
then a higher limit in the same file. `apps/bot/deploy/aws/memory.test.mjs` holds the sum. A new limit comes with the next
`ktrader-bot install` or `update`: a container that runs keeps the one that it was started with.

During an update two bots run at once for a minute or two. The second one starts only while 980
MB of memory and swap are free (`ROOM` in `ktrader-bot.sh`), which is what twelve bots with real
money and fifty paper bots take. With less, the update ends after a minute, says so, and the bot
that trades goes on. Then look at `free -m`: a server that the bot shares needs the swap file of
"On the recorder's server". When memory runs out, the process that learns is the first to go,
and no bot. The status of every bot then has `learnerOutOfMemoryTs`, the live log of the paper
bots says "Its process ran out of memory", and the server sends a message, once a day at most.

When the heap of the bot itself is full, Node ends the process, and systemd starts it again within
seconds. Both services pass `--ulimit core=0` for that: without it the system's crash handler
(`systemd-coredump`) works on a copy of the memory for up to five minutes, and the container can
neither end nor start again before. `journalctl -u 'ktrader-bot@*' | grep 'heap out of memory'`
shows whether it happened. Messages from Kalshi that come later and later before it are the sign of
a heap that is nearly full.

## On the recorder's server

The bot can run beside the recorder (`docs/recorder-on-aws.md`). The stack
`ktrader-recorder` then holds everything: do not create the stack `ktrader-bot`.
The keys are the same parameters under `/ktrader/bot/`.

Once, before the bot is installed:

- Add a swap file of 2 GB. During an update two bots run at once.
- Set the server's metadata hop limit to 1, so that the bot's container cannot
  get the server's role: EC2, Instances, Actions, Instance settings, Modify
  instance metadata options. The template does not set it.

Then, on the server, with a commit of `main` that passed CI:

```bash
sudo git -C /opt/ktrader fetch origin main
sudo git -C /opt/ktrader checkout --detach <commit>
sudo bash /opt/ktrader/apps/bot/deploy/aws/ktrader-bot.sh install
```

This does not restart the recorder. Both use the folder `/opt/ktrader`, so only one of
the two changes its version at a time, and the other one waits.

### Another size of the server

The size is `InstanceType` in the template of the stack that holds the server. A new size of the same
processor family (arm64) keeps the server, its disk and its role: AWS stops it and starts it again.
Nothing is recorded and no bot trades for some minutes. Whoever does it picks the time. Best is a quiet
minute of Kalshi's maintenance, on Thursdays from 3:00 to 5:00 AM in New York.

1. Put the new size into the template and `memory.test.mjs`, and merge that.
2. Make a change set as under "The alarm", with the addresses that are set
   (`ParameterKey=AlarmEmail,UsePreviousValue=true`, and the same for `AlarmCopyEmail`), and read it.
   `Server` may be listed with the replacement `False` or `Conditional`, for `InstanceType` alone. When it says
   `True`, or names `ImageId` or `UserData`, stop: the disk with the running hour would be left behind.
3. On the server: `sudo ktrader-bot stop`. The bots cancel what waits and hand over. Their runs
   stay on, and their places stay enabled, so they come back with the server.
4. Run the change set, and wait for `aws cloudformation wait stack-update-complete`. When AWS has no
   machine of the new size, the stack goes back to the old one by itself.
5. `sudo ktrader-bot status` and `sudo ktrader-recorder status`. Every run goes on as before.
6. The container gets a new memory limit with the next version of the bot, by the button on the Bot page.

Back to the old size: the same steps with the template from before. First lower the limit of the
container when it has more than the old server.

### The alarm

The stack makes the alarm when `AlarmEmail` is filled in. The server's part, a
sign of life once a minute, comes with `ktrader-bot install` or `update`. Bring
the bot up to date first, or the alarm goes off at once.

A change of the template reaches AWS only when the stack is updated. Make a
change set and read it before you run it:

```bash
aws cloudformation create-change-set --profile ktrader --region us-east-2 \
  --stack-name ktrader-recorder --change-set-name bot-alarm \
  --capabilities CAPABILITY_IAM \
  --template-body file://apps/recorder/deploy/aws/stack.yaml \
  --parameters \
    ParameterKey=Commit,UsePreviousValue=true \
    ParameterKey=ImageId,UsePreviousValue=true \
    ParameterKey=AlarmEmail,ParameterValue="you@example.com" \
    ParameterKey=AlarmCopyEmail,ParameterValue=""
aws cloudformation describe-change-set --profile ktrader --region us-east-2 \
  --stack-name ktrader-recorder --change-set-name bot-alarm \
  --query 'Changes[].ResourceChange.[Action,LogicalResourceId,Replacement]' --output text
```

It may add `Alarms`, `NoHeartbeat`, `Messages`, and `AlarmTopic`, and change `Role`, `Recordings` and
`RecordingsPolicy`, each with `False`. If it lists `Server`, stop: the recorder
and the bot run there. When it is as described here, run it:

```bash
aws cloudformation execute-change-set --profile ktrader --region us-east-2 \
  --stack-name ktrader-recorder --change-set-name bot-alarm
```

AWS then sends a link to the address. Open it. After that, `sudo ktrader-bot message` on
the server sends a message to try it out.

`AlarmCopyEmail` is a second address that gets the same messages, or empty. Each
address opens a link of its own before anything arrives there.

To try the alarm without stopping the bot, stop only the sign of life. The
message comes after five to seven minutes, and another one after the second
command:

```bash
sudo systemctl stop ktrader-bot-heartbeat.timer
sudo systemctl start ktrader-bot-heartbeat.timer
```

## The journal

The bot saves its books and the lines of its signal log before an order leaves. In the
Blob store that takes a few hundred milliseconds. So the service gives the container one
folder on the server's disk, `/var/lib/ktrader-bot-journal`, and names it in
`BOT_JOURNAL_DIR`. A save is done once the disk has it, and the copy to the Blob store
follows right after. The rest of the container's file system stays read-only. Without the
setting the bot saves in the Blob store first, as on any other computer.

- The lease stays in the Blob store. The bot opens nothing new unless the store has
  confirmed a lease that holds for at least 35 seconds more. With less than that, every
  save waits for the store.
- An order that only closes a position needs a confirmed lease that still holds. But its
  books are saved first, so a new one waits for the store as above. The time is measured on a
  steady clock too, so setting the computer's clock back gains nothing.
- When the store shows another holder, the bot stops opening and writes nothing there.
- After a crash the next process reads the last holder's file, if that is newer than the
  copy. Both places, a and b, share the folder.
- `place.<name>` in the folder has one line for each process that started in a place, since
  the server started: see "When the bot is gone".
- Without the old disk, or when it does not give the file back, the bot asks Kalshi for the
  orders it sent since the last copy and takes them in before it takes the lease. When
  Kalshi does not answer, it waits and asks again. Lines of the signal log that were never copied are lost with the disk, and so are
  paper orders, because no exchange knows them.
- When the disk cannot be written to, the bot says so and saves in the Blob store before
  each order, as it does without a journal. A full or broken disk does not keep it from
  starting either. Only a folder that is not the bot's to write to does (exit code 78).
- Going back to a version that does not know the journal is safe after a clean stop:
  then the Blob store has everything. After a crash, first start a version that knows it
  once. An older one would not see what was not copied yet.
- The server does not know this when it puts the version from before back by itself, after
  a new one did not trade. That matters on the first move to a version with a journal. So
  for ten minutes after it, every save waits for the Blob store, as without a journal.

The bot looks at once when a price of a market it follows changes, at the exact end of
each turn, and every quarter of a second in any case. For each order its log has one line
with the event `order_times`. The field `times` holds seven moments in milliseconds:

| Field          | When                                                                        |
| -------------- | --------------------------------------------------------------------------- |
| `indexTs`      | The second that the index reading in the odds describes. Empty without odds |
| `indexHeardTs` | That reading came in                                                        |
| `priceTs`      | The newest price that the decision could see came in                        |
| `decidedTs`    | The decision was made                                                       |
| `savedTs`      | The books with the order in them were saved                                 |
| `sentTs`       | The order was handed over to be sent                                        |
| `answeredTs`   | The exchange had said something of the order. Empty when it said nothing    |

The signal log keeps four of them for good: "From the index to each order" in `docs/bot.md`.

`packages/db/src/journal-store.ts` says at its top what happens in every case.

## Start and stop without the web app

From your own computer, when the Bot page is down or when you prefer a terminal:

```sh
pnpm bot:run status
pnpm bot:run start real          # until you stop it
pnpm bot:run start paper 8       # for 8 hours
pnpm bot:run stop real
pnpm bot:run stop paper sell     # and sell what it holds. "hold" keeps it
```

It runs on the server, inside the version that trades, and makes the same change as the
button on the Bot page. The strategy, the money settings, and the limits stay as they
are: they are chosen in the web app. A paper run goes on with its account and limits.
One that began under the lines of before is replaced by a new one, as on the Bot page,
and the command says so. On the server itself it is `sudo ktrader-bot run`.
The server gets both with the first move to a version that has them.

`pnpm bot:update <commit>` moves both bots to another version the same way.

## Messages

Once a minute the server reads what the bots say about themselves and compares it with
the minute before. It sends an e-mail to `AlarmEmail` for each thing that is new, one for
each event. It watches the two bots that are always there and every other one with real
money (`watchedBots` in `apps/bot/deploy/aws/heartbeat.mjs`). The other paper bots send no
messages: the Bot page shows how they are. Only when Kalshi's messages come late to one of their
threads does a message say so (`paperThreads` in the same file). Each message names the bot or the thread.

| Subject                                                       | What it means                                                                                                                          | What to do                                                                                          |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| has ended its run                                             | The run ended and you did not stop it. The message has the bot's reason                                                                | Start the bot again on the Bot page. After an error it may go on by itself, and the message says so |
| trades again                                                  | The bot started its next run by itself, or it had halted and goes on                                                                   | Nothing                                                                                             |
| has not come back yet                                         | The bot has tried for ten minutes to put the end of its run right, and goes on trying. The message has the reason                      | Look at the Bot page and at Kalshi's status page                                                    |
| keeps ending its runs                                         | It ended over an error again within an hour. This one message stands for all that follow, until a run has lasted an hour               | Look at the Bot page. The reason in the message comes back each time                                |
| ended a run and trades again                                  | Both of these within one minute                                                                                                        | Nothing                                                                                             |
| opens no new trades                                           | The bot has halted in the middle of a run, or it cannot read its books. The message has the reason                                     | Look at the Bot page                                                                                |
| has paused for the day                                        | The loss of the day reached your limit. It goes on by itself after midnight in New York. This comes once a day at most                 | Nothing                                                                                             |
| may trade for less than a day                                 | The permission to trade ends soon. One that lasts until you stop the bot has no end, and no such message                               | Start the bot again on the Bot page to let it go on                                                 |
| may no longer trade                                           | The permission has ended                                                                                                               | Start the bot again on the Bot page                                                                 |
| has no money where it trades                                  | All of the account's cash is on another of Kalshi's exchanges, and the bot does not move it. The message has the reason                | Move it on the page that the message names, or put the reason right. The bot goes on by itself      |
| hears Kalshi late                                             | Kalshi's messages came too late for more than a minute in all, so the bot may miss trades. Each further paper thread has its own       | "What to do when an alarm goes off" in `docs/operations.md`                                         |
| loses orders because saving takes too long                    | An order's time was over before the bot had saved it, so it bought nothing. Once a day at most for each bot                            | "What to do when an alarm goes off" in `docs/operations.md`                                         |
| hears Kalshi in time again                                    | None came late for an hour                                                                                                             | Nothing                                                                                             |
| the bots were started again                                   | The process ended without being told to, and the server started it again. If it keeps ending, the next one comes after a quiet hour    | Nothing. If it repeats, `sudo ktrader-bot status`                                                   |
| the bot's server has started again                            | The whole server has started again, and the bots with it                                                                               | Nothing                                                                                             |
| a new version of the bot is ready                             | See "New versions". Once a day at most, with what changed since the version that trades                                                | Press "Move both bots" on the Bot page when you want it                                             |
| the bots were not moved to the other version                  | A move did not work. The message says why                                                                                              | Try it again on the Bot page                                                                        |
| a scheduled job of the web app needs a look                   | A job is late, the database fills up, or the web app does not answer. See "The jobs and the recorder"                                  | "What to do when an alarm goes off" in `docs/operations.md`                                         |
| the recorder needs a look                                     | It records nothing, or it names a problem                                                                                              | The same place                                                                                      |
| the scheduled jobs are well again, the recorder is well again | What the last message about it named is over                                                                                           | Nothing                                                                                             |
| the books with real money, or on paper, differ from Kalshi's  | What ktrader booked for a day is not what Kalshi says. One message for each day. The bots trade on                                     | "What to do when an alarm goes off" in `docs/operations.md`                                         |
| the cash of a bot differs from Kalshi's                       | A bot with real money counts other cash than the account at Kalshi has for it, also while it holds nothing                             | The same place                                                                                      |
| an edge may have faded                                        | A sign of the watch has rung for a bot or for a series. The message says what it saw. Some come by chance, maybe more than you chose   | Open the bot in the app: "Signs of a fading edge" shows each sign. It trades on until you change it |
| a strategy's odds may lie too far from the price              | A sign of the watch has rung: the results lie part of the way from the strategy's odds to Kalshi's price. It can still earn            | The same place                                                                                      |
| a sign of the watch is in doubt                               | The same sign, earlier and less sure. Only when you chose that in the settings                                                         | Nothing yet                                                                                         |
| what the bots have learned is old or gone                     | Nothing was learned for a day and a half, or no finished market has taught anything for one day. The bots trade on. Needs no parameter | "What to do when an alarm goes off" in `docs/operations.md`                                         |
| the learning is up to date again                              | The learning has caught up                                                                                                             | Nothing                                                                                             |
| the bot's server learns in place of the web app               | The minute job has learned nothing for a day and a half, or the nights job missed two nights. The server does it. Needs no parameter   | "What to do when an alarm goes off" in `docs/operations.md`                                         |
| the web app learns again                                      | Its jobs have learned by themselves what the server did for them. The nights job shows that after the next midnight UTC                | Nothing                                                                                             |
| ALARM: ... `NoHeartbeat` ...                                  | From AWS itself: one of these bots has been silent for five minutes, or the server is gone                                             | "What to do when an alarm goes off" in `docs/operations.md`                                         |
| OK: ... `NoHeartbeat` ...                                     | From AWS itself: both show signs of life again                                                                                         | Nothing                                                                                             |

Your own stop, another strategy, and a new paper account send no message.

What was told is kept in `/var/lib/ktrader-bot` on the server. A message that AWS does not
take waits there and is sent a minute later. While no address is confirmed, nothing counts
as told, so what still stands arrives after you have opened the link. A new server knows
nothing of the old one and tells once more what stands still.

A version from before there were messages sends none, also after a way back to it. The
alarm works with every version.

`journalctl -u ktrader-bot-heartbeat -n 20` shows what was sent.

### The jobs and the recorder

Every five minutes the server also asks the web app how its scheduled jobs and the
recorder are doing (`/api/jobs/health` and `/api/recorder/health`). It needs two more
parameters for that, made like the keys above:

| Name                       | Value                                                          |
| -------------------------- | -------------------------------------------------------------- |
| `/ktrader/bot/WEB_ADDRESS` | The address of the web app, beginning with `https://`          |
| `/ktrader/bot/JOBS_SECRET` | The value of `CRON_SECRET` in the web app's settings on Vercel |

While one of them is missing, nobody asks the web app, and that is no error. No restart is
needed: the next round reads them. After a change of `CRON_SECRET`, change `JOBS_SECRET`
too. The bots do not need the web app, and nothing of this touches their trading.

The answer about the jobs also carries `news`: what the owner has to hear of once and what is no
fault of a job, such as a day whose books differ from Kalshi's, a bot that loses orders because saving
takes too long, or a sign of the watch that an edge
of a bot may have faded (`docs/shepherd.md`, section 2). Each comes once by its id, at the
first round that names it, in the words of the web app. None is ever called over, and none stops
a bot. It needs a version of the bots and of `ktrader-bot.sh` that knows it: an older one sends
nothing about it.

For the jobs and the recorder a message comes when two rounds in a row show the same
trouble, so after five to ten minutes. A deployment does not send one. It comes once, and
again only when another job is late as well. A job that was fine for two rounds counts as
another one when it is late again, also while a different one stays late. A round that cannot
see the jobs, because the web app is away, refuses or cannot read their records, is not one of
those two. A trouble that no job's name says, such as a full database, counts as fine only when
all is. "All is well" comes once all is. The minute job is late in Kalshi's maintenance every Thursday from 3:00
to 5:00 AM in New York, and that sends none. A `WEB_ADDRESS` that does not begin with
`https://` is never sent the secret, and is told of as a web app that does not answer.

When the recorder records for good on the same server, the server asks it directly. That
works without the two parameters and while the web app is down. Its trial is not watched.
What the last round said is in `/var/lib/ktrader-bot/health.json`, without the secret.
Under `speed` the file also has how late the numbers of each bot's turns were, for the last
24 hours: `real` and `paper`, null for a bot that has not measured anything. The times are
in milliseconds, and "How fast it is" in docs/bot.md explains them. `clockGapMs` is how many
milliseconds Kalshi's clock is ahead of the server's, null while they agree. The bots go by
Kalshi's time, so a gap costs them nothing.

## New versions

New versions reach the server by themselves, and the bot moves when you say so.

1. When a commit on `main` has passed every check, CI pushes the bot's image to
   `ghcr.io/macanderson/ktrader-bot:<commit>`. An image that is there is the proof
   that its commit passed. GitHub gets no access to AWS.
2. Once a minute the server looks at `main` (`ktrader-bot-releases.timer`). It fetches
   the newest image that changes something about the bot and puts it into the place
   that is free. It writes what it found into `bot/<owner>/release.json`.
3. The Bot page says that a new version is ready. Its window lists the changes and any
   new strategy version, with what each bot trades now. Each bot keeps its strategy unless
   you pick another one there. One whose strategies change before the move has ended keeps
   those, and the page says so then.
4. "Move both bots" writes your click into the same document, and the server sees it
   within a minute. It starts the new version next to the old one, as described below,
   and then waits until both bots are seen trading in it. When one of them does not
   within three minutes, the old version is started again and the page says so. While file storage
   does not answer, nobody can tell, so the new version stays and the next look decides.

A message says that a new version is ready, once a day at most (`newsOfVersion` in
`apps/bot/deploy/aws/messages.mjs`). The first one is told at once. Those that come within a
day after that message wait, and then one message names the newest, with what changed since
the version that trades. It names each change, up to 300 (`facts` in `ktrader-bot.sh`), and
the Bot page the newest 20. A commit that changes nothing the bot is made of (`PARTS` in
`ktrader-bot.sh`) is no new version. No other message waits for this one.

The page also shows which version trades, and can go back to the one before while its
image is still on the server. While the bot with real money is told to leave cash where it
is, it goes back only to a version that reads that setting. The page says so. A click that
the server has not seen after ten minutes does nothing any more.

A run that counts, such as the paper run, goes on over a move. When the new code would
trade its frozen rule differently, the bot buys nothing more in that run until it is
stopped and started again, and the page says so.

**Once, to set it up:** update the bot by hand to a commit that has these scripts. The
image has to be public, because the server fetches it without a login: on GitHub, the
package `ktrader-bot`, Package settings, Change visibility. Until then the page says
that the server cannot fetch new versions. CI warns about it too.

**When nothing new shows up**, the panel "Version" under Settings says why. On the server,
`journalctl -u ktrader-bot-releases -n 50` has the details.

**The public image has no private package.** It is public, and everybody can read what is in it. A
strategy that goes by the odds of ktrader's own package therefore buys nothing with it and
says so (`docs/bot.md`, "Strategies that go by a package"). Never add that package to this image, to
this repository or to a log of its CI. With the parameter `BOT_IMAGES` the server takes a private image with the
package instead, and everything above about the public one changes as `docs/bot-private-package.md` says.

**By hand.** On your own computer, in the folder of this repository:

```bash
pnpm bot:update <commit>
```

It finds the server and runs `sudo ktrader-bot update <commit>` there. It needs
the AWS CLI with the profile `ktrader`, and the Session Manager plugin
(`brew install --cask session-manager-plugin`). It is done when it says
`ktrader-bot: updated.` When both bots already trade that version, it says
`ktrader-bot: nothing to do.` and moves nothing.

When the bot is too old for the trading settings, the Bot page shows the command
for the server, with the commit that the web app runs. That commit is the one to
give here.

The old version trades while the new one is built and started next to it. Only
when the new one has read the books and waits for the lease is the old one told
to stop. It cancels what waits and gives the lease back, and the new one takes
it within some seconds. The run goes on. When the new one does not come up, the
old one goes on. When it comes up and does not trade, the old one is started again.
When there is no room for a second bot, none is started. The command says so in each case.

Afterwards, also when it did not work, look at all of it with one command on the server:

```bash
sudo ktrader-bot check
```

It changes nothing about the bots. It says whether one place runs and no other, whether the bot
on paper and the one with real money hold their leases, whether every line of every bot's signal
log adds up, and whether the recorder is well when it records for good on this server. What is
not as it should be stands in a line with `WRONG`, and the command then ends with 1. With a long
log it takes some minutes, and a second check waits for the first. The recorder's part is about now: what it missed during the update is
in its own log, `journalctl -u ktrader-recorder`.

An update touches the recorder in no way but one: both take their scripts from `/opt/ktrader`. Each
of the two checks out its own version there before it builds or installs, one after the other.

Do not change `Commit` or `ImageId` in the stack for this. The first restarts
the server without updating it, the second replaces it.

## Later

**Changed keys:** change the parameter, then `sudo ktrader-bot restart`.

**Stop it:** the Bot page's stop is the right way to end trading.
`sudo ktrader-bot stop` ends the process, until `sudo ktrader-bot start` or
until the server starts again.

**When the bot is gone** the Bot page says that it is not running. The server
starts it again two seconds after any end, except wrong settings (exit code 78). Then
`sudo ktrader-bot status` says what is wrong. The new process goes on with the books as
soon as it is up, also after a hard death: the service has ended the last process of the
place, a or b, so nobody waits for its lease (`BOT_PLACE`, `apps/bot/src/restart-place.ts`).
After a hard death of the whole server the lease runs out first, which takes up to 90
seconds, and so it does for a bot that starts anywhere else. Never set `BOT_PLACE` for a
process that you start by hand: it would push the service's one aside.

**Security updates** of the system: `sudo dnf upgrade --releasever=latest`, then
a restart in a quiet minute, best during Kalshi's maintenance on Thursdays from
3:00 to 5:00 AM in New York.
