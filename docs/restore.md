# Bring things back after a loss

What exists twice, what is lost at most, and the steps for each loss. CI tries them on made-up
machines: `terraform/live/data/tests/restore.sh` has `ktrader-restore`, the copy of single rows, a new
machine and a new disk, on the real Postgres and pgBackRest, and
`packages/db/src/restore-documents.test.ts` has the documents. The steps in AWS itself no check can try.

## What is kept where

| What                                                                              | Where                                                                   | Copies                                                                                                                 | Lost at most                                                                                    |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Runs, orders, fills, the journal, rules, experiments, settings                    | Postgres on the database server (`terraform/live/data`)                 | Every change in S3, a backup every day, kept 35 days. The newest one is restored every Monday                          | The last minute                                                                                 |
| The bots' books, leases, commands and signal logs, what was learned, the datasets | The bucket of documents (`docs/jobs.md`)                                | S3 keeps what was overwritten or deleted for 35 days                                                                   | Nothing, when it is noticed in time                                                             |
| The newest moments of the books                                                   | The disk of the bot's server                                            | The bucket, right after each save ("The journal" in `docs/bot-on-aws.md`)                                              | Real money: nothing, Kalshi is asked. Paper: the orders of that moment. Lines of the signal log |
| Recordings of markets and prices                                                  | Buckets of their own (`terraform/README.md`, `docs/recorder-on-aws.md`) | S3 keeps old versions. Not of the past trades of the price sources (`terraform/live/market`): they can be loaded again | What a recorder had not sent yet                                                                |
| Keys and passwords                                                                | Parameter Store                                                         | AWS keeps older values of a parameter, and nothing of one that was deleted                                             | A deleted key is made anew where it came from                                                   |
| The machines themselves                                                           | `terraform/`, and CloudFormation for the bot's server                   | The repository. Terraform's state is in a bucket that keeps old versions                                               | Nothing                                                                                         |

All of it is in one AWS account and one region. There is no copy outside: when the account is lost,
the repositories and what Kalshi knows are left.

## First: the bots

**While the documents do not answer**, a bot buys and sells until its lease has less than 35 seconds
left, so for 55 seconds at most after the last save that the bucket confirmed. From then on it sends no
new order, and no sale at a stop either: each order waits until the bucket has its books. Nothing is
sent that is not saved. What it holds pays out at Kalshi whether it runs or not.

**When they answer again**, it goes on by itself with the same run and the same books. One that
died meanwhile goes on from its disk, and without the disk it asks Kalshi for every order since the
last copy before it takes the lease. Nobody has to do anything.

**When somebody removed `state.json`** of a bot that runs, the bot writes it back with its next save.
When its signal log went too, it begins a new one, and the books and the run go on.
When it is overwritten with books from another process, the bot takes that process for the new holder,
stops, and goes on from those older books once their lease is over. So never write there while it runs.

**While the database does not answer**, a bot trades on and keeps up to 2,000 rows of each kind for
the history. They are saved once it is back. What is older stays in the signal log.

| What holds                                                        | The test                                                                             |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Opens nothing without a lease, goes on with the same run          | `apps/bot/src/journal.test.ts`, "a process that runs while the shared store is away" |
| Sells at its stop with 35 seconds of its lease left, not later    | The same                                                                             |
| Writes its books back when they were removed, with its log or not | The same                                                                             |
| Goes on from books that were brought back                         | `packages/db/src/journal-store.test.ts`, "books that are brought back"               |
| Dies with its disk or without, and no order is lost or sent twice | The same, "a process with a journal"                                                 |
| Two processes never trade at once                                 | `apps/bot/src/handover.test.ts`, `packages/db/src/journal-store.test.ts`             |
| Saves the history once the database is back                       | `apps/bot/src/safety.test.ts`, "the history"                                         |
| Takes what Kalshi shows where its books differ                    | `apps/bot/src/resilience.test.ts`, "what the exchange holds"                         |

So a loss of the database is no reason to stop a bot. A bot is stopped only to put its own documents back.

## The order

1. Stop what goes on doing the damage. The jobs: `KTRADER_JOBS=off` in `/etc/ktrader/web.env` on the
   machine that has `on`, then `sudo systemctl restart ktrader-web`. New versions, on both machines:
   `sudo systemctl stop ktrader-web-follow.timer`.
2. The documents of the bots, then the bots: they need nothing else.
3. The database, then its tables: `sudo ktrader-web migrate` on one machine.
4. The web app, on both machines: `sudo systemctl restart ktrader-web`. Look at the Bot page and the Journal page.
5. The jobs last, because they write into both: `KTRADER_JOBS=on` on one machine, restart, and start the
   timer of step 1 again on both. `GET /api/jobs/health` has to name no problem after an hour.

"The jobs run on one machine" in `terraform/live/backend/README.md` says which machine, and how to open a shell there.

## The database

A shell on its server: `terraform/live/data/README.md`. Every time is UTC. When the server does not know `ktrader-restore`, it
runs an older `server/`: "Change what runs there" in that file brings the newer one, without a restart of Postgres.

### Rows were deleted or overwritten, or a migration was wrong

The database stays as it is, and the rows come from a second one beside it. Nothing that was written since is lost.
This needs as much free disk as the database has, and a tenth more.

```bash
sudo ktrader-restore beside '2027-01-15 12:00'     # a moment before the damage
sudo -u postgres psql -h /srv/postgres/beside -p 5434 -d ktrader
```

Look there for what is missing. To put back the rows of one table that are not there any more:

```bash
sudo -u postgres psql -h /srv/postgres/beside -p 5434 -d ktrader -c "copy ktrader.saved_rules to stdout" |
  sudo -u postgres psql -d ktrader -v ON_ERROR_STOP=1 -c "create temp table back (like ktrader.saved_rules)" \
    -c "copy back from stdin" -c "insert into ktrader.saved_rules select * from back on conflict do nothing"
sudo ktrader-restore beside-done
```

Rows that are there with wrong values need an `update` from `back` in place of the last command. After a migration
that dropped or changed a column, first merge a new migration that makes it again. Never edit the wrong one: it was applied.

### The whole database has to go back

Only when the damage is everywhere. What was written after that moment is gone from the database.

```bash
sudo ktrader-restore whole '2027-01-15 12:00'      # without a time: up to the last change in S3
```

It keeps the files from before in `/srv/postgres/main-before-<time>`, and puts them back by itself when something
fails. Remove them once somebody has looked at the result.

Was it the wrong moment? Run it again with another one, or look with `beside` first. Every moment since the oldest
backup can be asked for, also one between the first moment and the restore: it brings what the database held at that time.
Never put `main-before-<time>` back by hand: later restores would follow the state that was left.

Then:

- **The tables are older than the code**, when a migration came after that moment: step 3 of "The order" applies it
  again. When it was that migration that did the damage, correct it first, and update to the commit that has the correction.
- **The journal** of the last 8 hours fills up again once its progress is removed, because the minutes are still among the
  documents: `aws s3 rm "s3://$DOCUMENTS_BUCKET/journal-progress.json"` while the jobs are off. What is older stays in
  `journal-archive/`, and the pages do not show it.
- **Runs, orders and fills** that a bot saved after that moment are missing in the history. Its books, its signal log and
  Kalshi have them.
- **A paper run that was deleted after that moment** is back. Delete it again.
- **A password that was changed** is the old one again.

### The server is lost, its disk is not

```bash
aws ec2 modify-instance-attribute --region us-east-2 --no-disable-api-termination --instance-id "$(terraform/run.sh data output -raw machine)"
terraform/run.sh data apply -replace=aws_instance.database
```

Run them on the newest `main`, and first look that `bash .github/checks/database-commit.sh` passes there. The new machine
installs the `server/` of the `commit` in `main.tf`, not the one of your checkout, and an old one knows no restore: on
an empty disk it makes an empty database. The check compares the two, and says what to do when they differ.

The new machine takes the disk, and the name `db.ktrader.internal` leads to it. Nothing is lost, and no client needs a change.

### The disk is lost

Terraform makes a new disk when the old one is gone from AWS. When it is there and damaged, let Terraform forget it
first, so that it stays for a look: `terraform/run.sh data state rm aws_ebs_volume.database`. Then the check and the two commands above.

The new machine finds an empty disk and a backup in S3, and brings back everything that reached S3 before it starts
(`server/install.sh`). It never starts an empty database in its place: when S3 does not answer, it ends and says so, and
`sudo bash /opt/ktrader/terraform/live/data/server/install.sh` tries again.

The new disk has a new certificate authority, so every client refuses the server until it knows the new one:

1. On both machines of the web app:

   ```bash
   aws ssm get-parameter --region us-east-2 --name /ktrader/database/CA --query Parameter.Value --output text |
     sudo tee /etc/ktrader/ca/ca.pem
   sudo systemctl restart ktrader-web
   ```

2. For the bots: put the same certificate into `/ktrader/bot/DATABASE_CA`, and `sudo ktrader-bot restart` on their server.
   They trade meanwhile, so this can wait for a quiet minute, but not for 2,000 orders.

## The documents

`packages/db/scripts/restore-documents.ts` brings documents back to how they were at a moment. It runs where a login
of AWS may read old versions, such as the owner's: the servers' roles may not. First it only says what it would do.

```bash
export AWS_REGION=us-east-2 DOCUMENTS_BUCKET=<the bucket>
pnpm --filter @ktrader/db exec tsx scripts/restore-documents.ts '2027-01-15T12:00:00Z' trust/ model/
pnpm --filter @ktrader/db exec tsx scripts/restore-documents.ts '2027-01-15T12:00:00Z' trust/ model/ --do
```

It adds versions and destroys none, so it can be taken back with a later moment. Stop who writes these documents
first: `docs/jobs.md`, "What is stored where", names the writer of each. Take what belongs together in one command:

| Lost                        | Name                                                                         |
| --------------------------- | ---------------------------------------------------------------------------- |
| What was learned            | `trust/ strategies/ model/ jobs/`                                            |
| The datasets                | `datasets/ jobs/`                                                            |
| The models over variables   | `variables/models/ variables/model-stamps/`                                  |
| The journal                 | `journal/ journal-archive/ journal-packed/ journal-progress.json`            |
| A bot's books               | `state.json` and `signals/` of its folder, as below                          |
| What the owner set a bot to | `control.json` of its folder. It also brings back whether it was switched on |

### The books of a bot

The folders are in `docs/bot.md`, "The documents". The folder of the paper bot holds those of all others, so name
`state.json` and `signals/` and never the folder.

**Only the copy in the bucket was removed or damaged:**

- A bot that wrote `state.json` back and trades on needs nothing. Do not bring back its old log: the new one has files
  of the same names. The old lines stay among the old versions for 35 days.
- A bot that was off, or that ended because it could not read its books: leave the disk alone. Do the steps without step 3,
  and in step 4 name only what was damaged, as it was right before the damage. Nothing is lost, because the disk's copy
  has what the bucket lacks.

**The books themselves were wrong, or the bot went on from older ones:** do every step.

1. Switch the bot off on the Bots page and keep what it holds, so that it does not trade before somebody has looked. Without the
   web app, on the bot's server: `sudo ktrader-bot run stop real hold`, or `paper`.
2. There: `sudo ktrader-bot stop`. It ends every bot of the server. Each cancels what waits, holds its positions, and gives its
   lease up only once the bucket has its books.
3. Put the disk's copy aside: `sudo mv /var/lib/ktrader-bot-journal /var/lib/ktrader-bot-journal-before`. Else it wins as the
   newer one, and the log of step 4 does not fit it. The next start makes the folder again.
4. Bring `bot/<folder>/state.json bot/<folder>/signals/` back to one moment before the damage. They have to come from the
   same moment: a log that does not end where the books say is put aside, and a new one begins.
5. `sudo ktrader-bot start`. With real money the bot asks Kalshi for every order since those books were saved before it takes them
   over. The live log on the Bot page says `books_recovered` and how many were missing. A bot that is off sends nothing.
6. Check it: **Check every line** under **Signal log** has to pass. `sudo ktrader-web call books` on the machine with the jobs compares
   the books with Kalshi's, and "Checked against Kalshi" on the History tab shows both sides.
7. Start the bot. Before its first order it compares its positions and its cash with Kalshi once more, and where they differ it
   takes what Kalshi has ("After an error" in `docs/bot.md`).

Paper orders after that moment are gone, because no exchange knows them. A bot whose books cannot be brought back at all starts
new ones when `state.json` is removed while it is stopped. Its signal log goes on after its last line.

## Try it

The database's server restores its newest backup every Monday, and its alarm goes off when that has not worked for 8 days.
`sudo systemctl start ktrader-restore-test` does it now, and `sudo ktrader-restore beside` shows the result. Neither touches
the database that runs.
