# Stella's server

One machine on AWS for two things: many coding sessions at once, and the engine of the in-app
agent. Both are behind one address, `STELLA_URL`, and one password, `STELLA_TOKEN`.

A session is a checkout, a branch and a conversation of its own, and works through Stella's own
program (`stella run`). It writes code, pushes, opens a pull request and ends its turn. The server
then watches CI, conflicts and deploys, and wakes the session with what happened. A session can
start others with `coding-session`, and ask the owner something with `coding-session ask`. The question is
`question` of the session until somebody writes to it.

## Where things are

| File                     | Holds                                                                        |
| ------------------------ | ---------------------------------------------------------------------------- |
| `src/sessions.ts`        | The sessions: places, messages, stop, going on after a restart, waking       |
| `src/messages.ts`        | How messages get into a turn: in its prompt, or while it runs                |
| `src/turn.ts`            | One turn of `stella`, and what its events mean                               |
| `src/cost.ts`            | What an answer counts, also when nobody said its cost                        |
| `src/watch.ts`           | What GitHub says about a pull request: checks, conflict, deploys             |
| `src/checkout.ts`        | A session's checkout, made again from its branch when it is gone             |
| `src/door.ts`            | The two doors: one with the password behind CloudFront, one for the sessions |
| `src/github.ts`          | Signs in as the GitHub App, a new key every hour                             |
| `src/issues.ts`          | `POST /issues`: GitHub issues for the in-app agent                           |
| `src/issues-github.ts`   | Its requests to GitHub, with a token for the issues of one repository        |
| `src/secrets.ts`         | Keys from Parameter Store, read again every minute                           |
| `src/prompt.ts`          | What a new session is told                                                   |
| `bin/coding-session.mjs` | The command with which a session starts and reads others, and asks the owner |
| `deploy/`                | The machine: `install.sh` makes it, `update.sh` renews it, `units/` runs it  |
| `terraform/live/stella`  | Machine, disk, network, rights, CloudFront, alarm                            |

`packages/agent/src/sessions.ts` has the types and the web app's side of the door.

## Who may what on the machine

| User     | Is            | Can                                                                      |
| -------- | ------------- | ------------------------------------------------------------------------ |
| `coding` | The server    | Read the keys in Parameter Store, start and stop work as `stella`        |
| `stella` | Every session | Its checkouts and its home. GitHub as the app. No root, no rights in AWS |

A command in a session can read the key of the model, because Stella runs as the same user. So that
key gets a limit of its own at the provider. All sessions share one user: they are one owner's work
and not separated from each other. Hooks and tools that a repository brings run only when its owner
is in `CODING_TRUSTED`.

## Decisions without a record

They wait for a record in `docs/adr`. Both: 31 December 2026, decided by an agent and not by the
owner, no ADR number: cloud session.

- **A turn ends after 55 minutes** (`CODING_TURN_MINUTES`). Before, a hung turn kept its place and
  its checkout for ever. The number is not from ktrader: it is Stella's own limit for a work turn,
  `DEFAULT_WORK_TURN_TIMEOUT_SECS` (3300) in `crates/stella-cli` at v0.9.539.
- **An answer without a reported cost counts at the purse's cautious price** (`assumedCost` in
  `packages/agent/src/claude.ts`). Stella sends `cost_usd: 0` when it knows no price, so free and
  unknown look the same here. A model that is really free is therefore counted too dear.

## Set it up

1. `terraform/run.sh stella apply`, with Terraform 1.17 and rights in AWS. CloudFront takes about
   15 minutes. Then `curl "$(terraform/run.sh stella output -raw url)/healthz"` answers.
2. **A GitHub App** for Stella to act as. The app that runs today is `k-trader-shepherd`,
   installed on the owner's account. Open this address, press Create, then "Generate a private
   key", and install the app on the repositories that it may work on:

   ```text
   https://github.com/settings/apps/new?name=ktrader-stella&url=https://github.com/macanderson/ktrader&webhook_active=false&contents=write&pull_requests=write&issues=write&actions=write&workflows=write&checks=read&statuses=read&deployments=read
   ```

3. **The keys.** The server sees a new value within a minute.

   ```bash
   put() { aws ssm put-parameter --region us-east-2 --overwrite --type SecureString --name "/ktrader/stella/$1" --value "$2"; }
   put GITHUB_APP_ID 123456                  # "App ID" on the app's page
   put GITHUB_APP_KEY file://the-app.pem     # the file from "Generate a private key"
   read -rs KEY && put ANTHROPIC_API_KEY "$KEY"
   ```

   `OPENROUTER_API_KEY` works the same way for models named `openrouter/…`. Anything else that
   sessions need goes to `env/<NAME>`: they find it as `<NAME>` in their shell.

4. **The web app** needs `STELLA_URL` (step 1) and `STELLA_TOKEN`:

   ```bash
   aws ssm get-parameter --region us-east-2 --with-decryption --name /ktrader/stella/STELLA_TOKEN --query Parameter.Value --output text
   ```

**Its name** is `host` in `terraform/live/stella/main.tf`. The same apply makes the certificate and
the DNS records at Vercel, so it needs `VERCEL_TOKEN` of the team `ktrader`. CloudFront's own name
(`terraform/run.sh stella output -raw cloudfront`) leads to the same door, for a day on which the
domain's DNS does not answer.

**A new password:** raise `value_wo_version` of `aws_ssm_parameter.token` and apply. Then
`sudo systemctl restart stella-engine` on the machine, and set `STELLA_TOKEN` in the web app.

## Change what runs

Merge the change, put the commit into `commit` in `terraform/live/stella/main.tf` and apply. The
machine takes it within five minutes. It is never replaced for that, and running turns go on after
the restart. Versions of the tools are in `deploy/install.sh`, the engine's in `deploy/engine.sh`.

Another `instance_type` stops the machine and starts it again. To make it anew, for a newer Ubuntu
or after a fault: `terraform/run.sh stella apply -replace=aws_instance.stella`. The disk with the
sessions moves to the new one, and CloudFront follows. The server is silent for about four minutes,
and the whole apply takes about 12.

## When a turn hangs

`CODING_TURN_MINUTES` in `deploy/units/stella.service` ends a turn that runs longer. Its session is
then `failed` with "The turn timed out", its place goes to the next one, and `tidy` may delete its
checkout. A message lets it go on where it stopped.

## When it is silent

The alarm comes when `/healthz` failed or a disk was 95% full for ten of fifteen minutes.

```bash
aws ssm start-session --region us-east-2 --target "$(terraform/run.sh stella output -raw machine)"
curl -s 127.0.0.1:8090/healthz; df -h / /srv/stella
systemctl status stella stella-engine; journalctl -u stella -u stella-engine -n 100
journalctl -u cloud-final        # the first boot
journalctl -u stella-update      # a new version
```

A full disk: the checkout of a session goes three days after its last turn (`tidy` in
`src/sessions.ts`). `/srv/stella/home` holds the caches of all sessions, and they can go any time.

## What it costs

Public prices for us-east-2 on 31 December 2026, a month:

| What                             | About |
| -------------------------------- | ----- |
| The machine, `t4g.xlarge`        | $98   |
| Two disks, 140 GB `gp3` together | $11   |
| One public IPv4 address          | $4    |

The models come on top, and each session shows what it spent. An answer whose cost nobody reported
counts at a cautious price, and `isCostReported` of the session is false from then on.
