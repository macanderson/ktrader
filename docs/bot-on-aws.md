# The paper bot on AWS

One small server that runs the paper bot (`docs/bot.md`) all day. It trades on
paper against live Kalshi prices. The Bot page sees it, because both use the
same Blob store and the same database.

Nothing here was tried on real AWS yet.

| What                                       | Where                                   |
| ------------------------------------------ | --------------------------------------- |
| The server, `t4g.small`, 20 GB disk        | us-east-2 (Ohio), close to Kalshi       |
| Books, commands, status and the signal log | The web app's private Vercel Blob store |
| Runs, orders, fills and the equity curve   | The web app's Neon database             |
| The keys                                   | Parameter Store, encrypted              |
| What it does right now                     | The Bot page, and `ktrader-bot status`  |

It is a server of its own, apart from the recorder's, so an update of one never
touches the other.

## What protects it

- It cannot trade real money. Real money is not connected in this version, and
  the server's script gives the bot four settings and no way to add one. A
  read-only key cannot place an order.
- The lease in the Blob store decides who trades. A second copy, wherever it
  runs, waits.
- Nothing can connect to the server. It has no open port and no SSH. A shell
  goes through AWS Session Manager.
- The keys are fetched at every start and live in memory (`/run`). They are not
  in the template, the image, Docker's files or a log.
- The container cannot get the server's AWS role, and that role cannot read the
  recorder's keys.
- Nothing on the disk is worth keeping. A new server goes on with the same books.

## What it costs

Public prices for us-east-2. Check them on the day you start.

| What                | A month                                                          |
| ------------------- | ---------------------------------------------------------------- |
| Server, `t4g.small` | About $12.26. AWS has a free trial of this size with an end date |
| Public IPv4 address | About $3.65                                                      |
| Disk, 20 GB `gp3`   | About $1.60                                                      |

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
Create parameter. Type **SecureString**, the key `alias/aws/ssm`. Make four:

| Name                                 | Value                                                                              |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| `/ktrader/bot/KALSHI_API_KEY_ID`     | The ID of a **read-only** Kalshi key, best one of its own                          |
| `/ktrader/bot/KALSHI_PRIVATE_KEY`    | The whole content of that key's file                                               |
| `/ktrader/bot/BLOB_READ_WRITE_TOKEN` | The read-write token of the web app's Blob store, `ktrader-state`                  |
| `/ktrader/bot/DATABASE_URL`          | The connection string of the web app's database, `ktrader-journal`, without quotes |

Use the console and not a command, so that no key ends up in a shell's history.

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
      --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64)"
```

The server installs itself in some minutes and starts the bot. The bot trades
nothing until you arm it on the Bot page.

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
- Memory: `sudo docker stats --no-stream`. The limit of 768 MB is a guess.

Then arm the bot on the Bot page. In a quiet hour, look at the signal log: only
a few signals should be refused because the price is too old.

## Later

**A new version**, a commit that is on `main`:

```bash
sudo ktrader-bot update <commit>
```

The old version trades while the new one is built and started next to it. Only
when the new one has read the books and waits for the lease is the old one told
to stop. It cancels what waits and gives the lease back, and the new one takes
it within some seconds. The run goes on. When the new one does not come up, the
old one goes on and the command says so.

Do not change `Commit` or `ImageId` in the stack for this. The first restarts
the server without updating it, the second replaces it.

**Changed keys:** change the parameter, then `sudo ktrader-bot restart`.

**Stop it:** the Bot page's stop is the right way to end trading.
`sudo ktrader-bot stop` ends the process, until `sudo ktrader-bot start` or
until the server starts again.

**When the bot is gone** the Bot page says that it is not running. The server
starts it again after any end, except wrong settings (exit code 78). Then
`sudo ktrader-bot status` says what is wrong. After a hard death the lease runs
out first, which takes up to 90 seconds.

**Security updates** of the system: `sudo dnf upgrade --releasever=latest`, then
a restart in a quiet minute, best during Kalshi's maintenance on Thursdays from
3:00 to 5:00 AM in New York.
