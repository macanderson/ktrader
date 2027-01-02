# The recorder on AWS

One server that runs the recorder all day (`apps/recorder/README.md`),
and a private bucket for the recordings. It takes over from the shifts on
Vercel (`docs/recorder-on-vercel.md`).

| What                                      | Where                                        |
| ----------------------------------------- | -------------------------------------------- |
| The server, `c8g.xlarge`, 230 GB disk     | us-east-2 (Ohio), close to Kalshi            |
| Every finished hour                       | The S3 bucket `ktrader-recordings-<account>` |
| The Kalshi key and the Blob store's token | Parameter Store, encrypted                   |
| Health                                    | `GET /api/recorder/health`, as before        |

The recordings are in S3 only. The owner chose this, because
writing them to Vercel costs much more. S3 keeps each file in several data
centers, but it is one copy in one account: losing the account loses the
recordings.

The Blob store gets one small file, the health report, once a minute. The web app
reads it there. No page and no job reads the recordings themselves.

## What protects it

- Nothing can connect to the server. It has no open port and no SSH. A shell
  goes through AWS Session Manager.
- The server's role may add and read files in the bucket. It cannot delete one.
  Old versions of a file are kept for 30 days.
- The role reads the recorder's keys and those of the paper bot, which may run on
  the same server, and no other parameter.
- The keys are fetched at every start and live in memory (`/run`). They are not
  in the template, the image, Docker's files or a log.
- Deleting the stack leaves the bucket and the server's disk.

## What it costs

Public prices for us-east-2. Check them on the day you start.

| What                 | A month                         |
| -------------------- | ------------------------------- |
| Server, `c8g.xlarge` | About $116. The bots share it   |
| Public IPv4 address  | About $3.65                     |
| Disk, 230 GB `gp3`   | About $18.40                    |
| Bucket, first month  | About $0.023 for each GB stored |
| Bucket, after that   | About $0.004 for each GB stored |

After 30 days an hour's file moves to the class Glacier Instant Retrieval. It
opens as fast as before, but reading it costs about $0.03 for each GB, and AWS
bills at least 90 days in that class. Download old files once and read them from there,
instead of from the bucket again and again. Files under 1 MB and the trial do not
move.

With the sixteen families of `FAMILIES` in `apps/recorder/src/families.ts` a day is 6 to 7 GB,
about 200 GB a month. That is about $4.60 for its first month and $0.80 for each month after.
`docs/recorded-data.md` has the sizes and the costs of everything that ktrader stores.

The health report is about 43,000 small writes to the Blob store a month. At
Vercel's price of $5 a million that is about $0.22.

### More families on the server

An update adds no family by itself: those in `MORE_FAMILIES`, in the same file, are
recorded only when `/etc/ktrader/mode.env` names them. A name that a merge puts into
`FAMILIES` would be recorded within minutes ("New versions" below), so a new family
goes to `MORE_FAMILIES`.

1. Measure an hour as it is: the memory (`sudo docker stats --no-stream`), the size
   of the hour's files in the bucket, and the least `disk.freeMb` that health shows.
   An hour stays on the disk uncompressed until it is over, many times as large as
   the file that is stored. Below `RECORDER_MIN_FREE_MB` nothing at all is recorded,
   Bitcoin included, and the bots use the same disk.
2. Tell the owner what the families add a month, and go on only after a yes.
3. Put the line from "More families" in `apps/recorder/README.md` into the file. It
   replaces the list, so it is taken whole from the server's own copy. A family that
   is not in it is not recorded any more, and its order books cannot be had later:

   ```bash
   sudo sed -i '/^RECORDER_FAMILIES=/d' /etc/ktrader/mode.env
   sudo grep '^RECORDER_FAMILIES=' /opt/ktrader/apps/recorder/README.md | sudo tee -a /etc/ktrader/mode.env
   ```

   The second command shows 35 names. When it shows nothing, the server has a version
   from before `MORE_FAMILIES`, and nothing has changed.

4. In a quiet minute: `sudo systemctl restart ktrader-recorder`. It leaves a gap of
   some seconds in every family.
5. Measure an hour again while New York trades. When it comes near a limit, go back
   to the usual families: the first command of step 3, then step 4.

While the line is there, an update that changes a name in `src/families.ts` does not
reach the list: run steps 3 and 4 again. `ktrader-recorder trial` and
`ktrader-recorder live` write the file anew, without the line.

## The disk

The running hour lies on the disk uncompressed, in `live/wal`: 90 to 100 MB a minute on a
busy evening, 5 to 6 GB an hour. About 12 minutes after the hour it is packed into about
400 MB, copied to the bucket and removed. So free space falls for an hour and comes back, and
that is no leak. What counts is the least of each hour. Recording stops below
`RECORDER_MIN_FREE_MB`, and the bots on the server use the same disk.

Health warns before that, in `warnings`, which `system_health` shows as a problem: when less
than `RECORDER_LOW_FREE_MB` (20 GB) is left, or when the least free space of the last hour is so
much below that of a day before that the disk is full within seven days. `src/room.ts` in
`apps/recorder` has the rule. A warning does not stop an update.

It had 30 GB until 2 January 2027. The owner decided on that day that it gets 200 GB more (no ADR number: cloud
session), which adds about $16 a month. That is room for more than a day of recording that cannot be packed.

**Make it larger** while everything runs, without a restart. A disk can grow once in six hours,
and never shrink. Each 100 GB costs about $8 a month.

```bash
volume=$(aws ec2 describe-instances --region us-east-2 \
  --filters Name=tag:Name,Values=ktrader-recorder Name=instance-state-name,Values=running \
  --query 'Reservations[].Instances[].BlockDeviceMappings[].Ebs.VolumeId' --output text)
aws ec2 modify-volume --region us-east-2 --volume-id "$volume" --size 430
```

Then on the server, once the change is at least `optimizing`:

```bash
lsblk                          # which disk and which part hold /
sudo growpart /dev/nvme0n1 1
sudo xfs_growfs /
df -h /
```

**Never make it larger through `stack.yaml`.** The disk was grown in the way above, and the template
still says 30 GB. CloudFormation cannot grow the first disk of a server: a change of
`BlockDeviceMappings` replaces the server, with an empty disk, and the bots on it stop. So
leave `VolumeSize` alone, and when a change set lists `Server` with `Replacement: True`, do not run it.

## The limit

It is one server. A restart or an update leaves a gap of some seconds, and a
broken machine a gap until AWS or you start it again. The shifts on Vercel
overlap and do not have this weakness. Every gap is written down as one.

## How to set it up

Use an AWS account of your own that holds nothing else. Sign in to it with a
profile named `ktrader`, and check that the account number is the right one:

```bash
aws login --profile ktrader --region us-east-2
aws sts get-caller-identity --profile ktrader --query Account --output text
```

### 1. The keys

In the AWS console, region **us-east-2**: Systems Manager, Parameter Store,
Create parameter. Type **SecureString**, the key `alias/aws/ssm`. Make three:

| Name                                      | Value                                            |
| ----------------------------------------- | ------------------------------------------------ |
| `/ktrader/recorder/KALSHI_API_KEY_ID`     | The ID of a read-only Kalshi key, best a new one |
| `/ktrader/recorder/KALSHI_PRIVATE_KEY`    | The whole content of that key's file             |
| `/ktrader/recorder/BLOB_READ_WRITE_TOKEN` | The read-write token of the first Blob store     |

Use the console and not a command, so that no key ends up in a shell's history.

### 2. The server

From the root of the repository, with `main` pushed:

```bash
aws cloudformation create-stack --profile ktrader --region us-east-2 \
  --stack-name ktrader-recorder --enable-termination-protection \
  --capabilities CAPABILITY_IAM \
  --template-body file://apps/recorder/deploy/aws/stack.yaml \
  --parameters \
    ParameterKey=Commit,ParameterValue="$(git rev-parse origin/main)" \
    ParameterKey=ImageId,ParameterValue="$(aws ssm get-parameter \
      --profile ktrader --region us-east-2 --query Parameter.Value --output text \
      --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64)"
```

The server installs itself in some minutes and then waits. It records nothing
yet. Open a shell on it: EC2, Instances, `ktrader-recorder`, Connect, Session
Manager. What the installation said is in `/var/log/cloud-init-output.log`.

### 3. The trial

```bash
sudo ktrader-recorder trial
sudo ktrader-recorder health
```

This records beside Vercel, into the folder `trial` of the bucket only. The
recordings of the shifts are not touched. It adds two connections to Kalshi.
Let it run for a day. Then check:

- `ok` is true and `problems` is empty.
- "Check on first run" in `apps/recorder/README.md`.
- Memory: `sudo docker stats --no-stream`.
- The nightly line for the first full day.

### 4. The switch

A day has one manifest, and only one recorder may write it. So the server takes
over at the start of a day in UTC, which is 4:00 PM in Los Angeles in winter
and 5:00 PM in summer. At least ten minutes before that:

```bash
sudo ktrader-recorder live 2027-01-02T00
```

The server connects at once, so its books are whole when the day starts. What
it hears before that hour is thrown away. The shifts still record that time.

From then on the hours go to the bucket's folder `recordings`. The folder `trial`
stays as it is, and S3 deletes its files after 90 days.

After the day has started, and not before:

1. Look at `/api/recorder/health`. `server` is filled, `recording` is true. It
   also says that shifts still record. That is right for now.
2. Take the job `record` out, as below, and deploy. Leave `pack`: it still has to pack the last hours of the shifts.
3. On the next day, after 06:10 UTC, the last day of the shifts has its nightly
   line. Then take `pack` out too.

**To take a job out,** remove all of this in one pull request. If something stays, CI fails, and
`/api/jobs/health` would call the job late for ever:

- its line in `apps/web/jobs.json` and the one under `functions` in `apps/web/vercel.json`,
- its folder `apps/web/app/api/cron/<job>`, and the files of that folder in `EXCEPTIONS` in
  `packages/eslint-config/boundaries.js` (with the last of them that imports `recorder`, also `recorder` in
  `apps/web/package.json`),
- its name in `JOBS` (`packages/live/src/jobs/runs.ts`), in `LATE_AFTER_MS`
  (`packages/live/src/jobs/health.ts`) and in the `job` list of `job_run`
  (`packages/capabilities/src/registry.ts`),
- its row and the sentences about it in `docs/jobs.md`,
- what the tests say about it: `apps/web/app/api/cron/vercel.test.ts`,
  `packages/platform-tests/src/recorder-reads-only.test.ts`,
  `packages/live/src/jobs/health.test.ts` and `packages/eslint-config/boundaries.test.js`.

`packages/live/src/jobs/record` and `/api/recorder/health` stay: the health page of the server
needs them.

Between 1 and 2 both record, each into its own store, so neither can harm the
other. The days before the switch stay in the Blob store until they are copied.

**To read the recordings**, set `RECORDER_PRIMARY=s3:ktrader-recordings-<account>`,
`RECORDER_SECOND_COPY=none` and `AWS_REGION=us-east-2`, and use the `read`
command (`apps/recorder/README.md`).

**To go back:** `sudo systemctl disable --now ktrader-recorder` on the server,
revert the pull requests that took the jobs out, and deploy. Do it soon after the
switch or at the start of a day. While `recordings/server/health.json` lies in
the Blob store, the health page keeps talking about the server: delete it.

## New versions

A merge that changes the recorder reaches the server by itself. Any other merge restarts
nothing.

1. When a commit on `main` has passed every check, CI pushes the recorder's image to
   `ghcr.io/macanderson/ktrader-recorder`. An image that is there is the proof that its
   commit passed. GitHub gets no access to AWS. Fetching a public image costs nothing.
2. Each image has two names: `<commit>`, and `<commit>-<code>`. The code is a hash of the
   recorder joined with everything it loads into one program, and of how the server starts
   it (`apps/recorder/deploy/code.mjs`). A test, a page of the docs, or a change to a shared
   package that the recorder does not use leaves it as it is.
3. Once a minute the server looks at `main` (`ktrader-recorder-releases.timer`). It asks
   whether the newest commit that passed has the code that runs here. When it has, there is
   nothing to fetch. When it has not, the server fetches the image.
4. The new version first reads this server's settings, while the old one goes on. When it
   does not accept them, the old one is never stopped.
5. It starts in the second minute after a five-minute mark, when no contract opens or
   closes. The old one ends first, because two would write the same files. That leaves a
   gap of some seconds. The recorder writes it down as one, with the cause `restart`, and
   reads every order book again.
6. The server watches the new version for a little over a minute. It has to record, and it
   has to be healthy when the old one was. Otherwise the old one is started again, before
   the next five-minute mark. That version is not tried again, and the next one is.

A recorder that somebody has stopped stays stopped. The bot and the recorder use the same
folder and the same lock, so only one of them changes its version at a time.

**Once, to switch it on**, after the first image is there (on GitHub, the job "Hand the
recorder's image to its server" of the newest run on `main`):

1. Make the image public, because the server fetches it without a login: on GitHub, the
   package `ktrader-recorder`, Package settings, Change visibility. Until then CI warns
   about it, and so does the server's log.
2. On the server, bring the recorder to a commit that has these scripts. This restarts it,
   so do it in a quiet minute:

   ```bash
   sudo ktrader-recorder update <commit>
   ```

   It is done when it says `ktrader-recorder: updated.`

**When nothing new arrives**, `sudo ktrader-recorder status` says which version runs, what
waits or was refused, and what the last looks found.

**By hand**, `sudo ktrader-recorder update <commit>` takes any commit that is on `main`. It
restarts the recorder at once and looks after it in the same way. Whoever goes back to an
older commit stays there until something newer than the version they left is merged. The
same command tries a version again that did not work.

Do not change `Commit` or `ImageId` in the stack for this. The first restarts
the server without updating it, the second replaces it.

## Later

A change to the bucket in `apps/recorder/deploy/aws/stack.yaml` reaches AWS only
when the stack is updated. Make a change set first and read it. Keep `Commit` and
`ImageId` as they are ("Use existing value"), and both alarm addresses too once they are set:
an empty one removes the alarm. For a change to the bucket it may list
`Recordings` and `RecordingsPolicy` with `Replacement: False` and nothing else.
If it lists `Server`, stop: the recorder is running there, and the bots may be too. Only a new
size of the server may list it ("Another size of the server" in `docs/bot-on-aws.md`).

After changing a parameter, `sudo systemctl restart ktrader-recorder`. Security
updates of the system: `sudo dnf upgrade --releasever=latest`, then a restart
in a quiet minute, best during Kalshi's maintenance on Thursdays from 3:00 to
5:00 AM in New York.
