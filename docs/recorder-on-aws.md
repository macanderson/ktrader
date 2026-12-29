# The recorder on AWS

One small server that runs the recorder all day (`apps/recorder/README.md`),
and a private bucket for the recordings. It takes over from the shifts on
Vercel (`docs/recorder-on-vercel.md`).

The server and its trial have run on real AWS since 28 December 2026. The
switch has not been made yet.

| What                                      | Where                                        |
| ----------------------------------------- | -------------------------------------------- |
| The server, `t4g.small`, 30 GB disk       | us-east-2 (Ohio), close to Kalshi            |
| Every finished hour                       | The S3 bucket `ktrader-recordings-<account>` |
| The Kalshi key and the Blob store's token | Parameter Store, encrypted                   |
| Health                                    | `GET /api/recorder/health`, as before        |

The recordings are in S3 only. The owner chose this on 28 December 2026, because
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

| What                | A month                                                          |
| ------------------- | ---------------------------------------------------------------- |
| Server, `t4g.small` | About $12.26. AWS has a free trial of this size with an end date |
| Public IPv4 address | About $3.65                                                      |
| Disk, 30 GB `gp3`   | About $2.40                                                      |
| Bucket, first month | About $0.023 for each GB stored                                  |
| Bucket, after that  | About $0.004 for each GB stored                                  |

After 30 days an hour's file moves to the class Glacier Instant Retrieval. It
opens as fast as before, but reading it costs about $0.03 for each GB, and AWS
bills at least 90 days in that class. Download old files once and read them from there,
instead of from the bucket again and again. Files under 1 MB and the trial do not
move.

The first three hours took 144, 157 and 178 MB. At that rate a month adds about
115 GB. That is about $2.65 for its first month and $0.46 for each month after.
Read the real size from the first full day.

The health report is about 43,000 small writes to the Blob store a month. At
Vercel's price of $5 a million that is about $0.22.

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
2. Remove `/api/cron/record` from `apps/web/vercel.json` and deploy. Leave
   `/api/cron/pack`: it still has to pack the last hours of the shifts.
3. On the next day, after 06:10 UTC, the last day of the shifts has its nightly
   line. Then remove `/api/cron/pack` too.

Between 1 and 2 both record, each into its own store, so neither can harm the
other. The days before the switch stay in the Blob store until they are copied.

**To read the recordings**, set `RECORDER_PRIMARY=s3:ktrader-recordings-<account>`,
`RECORDER_SECOND_COPY=none` and `AWS_REGION=us-east-2`, and use the `read`
command (`apps/recorder/README.md`).

**To go back:** `sudo systemctl disable --now ktrader-recorder` on the server,
put both jobs back into `apps/web/vercel.json` and deploy. Do it soon after the
switch or at the start of a day. While `recordings/server/health.json` lies in
the Blob store, the health page keeps talking about the server: delete it.

## Later

A change to the bucket in `apps/recorder/deploy/aws/stack.yaml` reaches AWS only
when the stack is updated. Make a change set first and read it. Keep `Commit` and
`ImageId` as they are ("Use existing value"), and `AlarmEmail` too once it is set:
an empty one removes the alarm. For a change to the bucket it may list
`Recordings` and `RecordingsPolicy` with `Replacement: False` and nothing else.
If it lists `Server`, stop: the recorder is running there, and the paper bot may be too
(`docs/bot-on-aws.md`).

A new version of the code, a commit that is on `main`:

```bash
sudo ktrader-recorder update <commit>
```

Do not change `Commit` or `ImageId` in the stack for this. The first restarts
the server without updating it, the second replaces it.

After changing a parameter, `sudo systemctl restart ktrader-recorder`. Security
updates of the system: `sudo dnf upgrade --releasever=latest`, then a restart
in a quiet minute, best during Kalshi's maintenance on Thursdays from 3:00 to
5:00 AM in New York.
