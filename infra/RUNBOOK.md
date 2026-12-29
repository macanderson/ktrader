# How to deploy the platform

These steps set up staging and then production. Only the owner does this, in the
AWS account that is only for ktrader.

Nothing here was tried on real AWS yet. CI has built the templates and checked
them, but a first deployment always shows more. So start with staging.

## What you need

- Node 22 and pnpm, and in the folder `infra`: `pnpm install --frozen-lockfile`.
- The AWS command line, signed in to the ktrader account.
- A domain name of yours for the stream's address, such as `stream.example.com`.
- The three images: engine, stream and bot.

**Steps 1 to 3 can be done now. Step 5 has to wait** until the engine and the stream
have work to do. Today they only read their settings and end, and AWS takes a
deployment back when its tasks keep ending.

## 1. The account

```bash
aws login --profile ktrader --region us-east-2
```

```bash
aws sts get-caller-identity --profile ktrader --query Account --output text
```

Check that this is the ktrader account and **not an Oxagen account**. Stop if it is
any other. All commands below use the profile `ktrader`.

Then prepare the account, once. The first command makes the bucket and the roles
that CDK uses. The others make roles that AWS services need the first time.
"Has been taken" as an answer is fine.

```bash
pnpm cdk bootstrap --profile ktrader "aws://$(aws sts get-caller-identity --profile ktrader --query Account --output text)/us-east-2"
```

```bash
aws iam create-service-linked-role --profile ktrader --aws-service-name ecs.amazonaws.com
```

```bash
aws iam create-service-linked-role --profile ktrader --aws-service-name elasticloadbalancing.amazonaws.com
```

```bash
aws iam create-service-linked-role --profile ktrader --aws-service-name elasticache.amazonaws.com
```

AWS limits how many processors an account may use at once on Fargate, the service
that runs our containers. The [standard limit](https://docs.aws.amazon.com/general/latest/gr/ecs-service.html)
is 6 in each region, and a new account can start with less. Staging needs 2.5 and
production 8, and twice as much while a new version replaces an old one. That is 21
together. Read the limit:

```bash
aws service-quotas list-service-quotas --profile ktrader --region us-east-2 --service-code fargate --query "Quotas[?QuotaName=='Fargate On-Demand vCPU resource count'].Value" --output text
```

If it is below 32, ask for 32 in the console: Service Quotas, AWS Fargate, "Fargate
On-Demand vCPU resource count". Do it now, because AWS can take days to answer.
Staging needs at least 5. Without the higher limit, production's tasks do not all start and
CloudFormation takes the services back.

## 2. The shared stack and the foundation

CDK shows what it will change in permissions and asks before it goes on. Read it.

```bash
pnpm cdk deploy ktrader-shared --profile ktrader
```

```bash
pnpm cdk deploy ktrader-staging-foundation --profile ktrader
```

Keep what they print at the end: `ReleaseRoleArn`, `WebRoleArn` and
`CustomerKeyArn`. They contain the account number, so do not put them in this
repository, which is public.

## 3. The secrets and the certificate

In the AWS console, region **us-east-2**: Systems Manager, Parameter Store, Create
parameter. Use the console and not a command, so that no secret ends up in a
shell's history.

For the secrets, choose the type **SecureString** and the key
`alias/ktrader-staging-settings`. **Not** `alias/aws/ssm`: a service cannot read a
parameter that uses that key.

| Name                                              | Value                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------- |
| `/ktrader/staging/valkey/AUTH_TOKEN`              | A new password: 64 characters, only letters and numbers                         |
| `/ktrader/staging/engine/DATABASE_URL`            | The connection string for the engine                                            |
| `/ktrader/staging/engine/KALSHI_API_KEY_ID`       | The ID of a **read-only** Kalshi key                                            |
| `/ktrader/staging/engine/KALSHI_PRIVATE_KEY`      | The whole content of that key's file                                            |
| `/ktrader/staging/stream/DATABASE_URL`            | The connection string for the stream                                            |
| `/ktrader/staging/stream/STREAM_TOKEN_PUBLIC_KEY` | The public half of the web app's token key, in PEM form. Never the private half |
| `/ktrader/staging/bot/DATABASE_URL`               | The connection string for the bot                                               |
| `/ktrader/staging/bot/BLOB_READ_WRITE_TOKEN`      | The read-write token of a Blob store for staging only                           |
| `/ktrader/staging/bot/KALSHI_API_KEY_ID`          | The ID of a **read-only** Kalshi key, best one of its own                       |
| `/ktrader/staging/bot/KALSHI_PRIVATE_KEY`         | The whole content of that key's file                                            |

Staging needs a database of its own, never the one of production. `openssl rand -hex 32`
makes a good password.

If you change Valkey's password before step 5, the parameter gets a new version. Put that number
into `valkeyPasswordVersion` in `src/settings.ts` first. Otherwise Valkey starts with the old
password, the services with the new one, and none of them can sign in.

Then the certificate, which proves to browsers that the address is yours:

1. In the console, region us-east-2: Certificate Manager, Request, public
   certificate, for the stream's address. Choose DNS validation.
2. Add the record that it shows where your domain is managed, and wait for "Issued".
3. Make one more parameter, `/ktrader/staging/stream/CERTIFICATE_ARN`, with the
   type **String**. Its value is the certificate's ARN, its full name in AWS.

## 4. The images

The release job of the private repository `ktrader-contracts` adds the images. It
takes the role `ReleaseRoleArn` through GitHub, without any AWS key. AWS lets in
only that repository, and only a job that uses the GitHub environment named
`release`. In that repository's settings, make the environment, allow it for `main` only,
and give the job the role's ARN. Then run the job.

Read the hash of the newest image of each service:

```bash
for s in engine stream bot; do aws ecr describe-images --profile ktrader --region us-east-2 --repository-name ktrader/$s --query 'sort_by(imageDetails[?imageTags],&imagePushedAt)[-1].[imageTags[0],imageDigest]' --output text; done
```

## 5. The services

Put the three hashes in, each with `sha256:` in front:

```bash
pnpm cdk deploy ktrader-staging-services --profile ktrader --parameters engineDigest=sha256:... --parameters streamDigest=sha256:... --parameters botDigest=sha256:...
```

The first time takes about a quarter of an hour, most of it for Valkey. If a
service does not come up, CloudFormation takes everything back. The reason is in
CloudWatch, Log groups, `/ktrader/staging/<service>`, or in ECS under the service's
events.

## 6. The stream's address

The last command printed `StreamAddress`. Where your domain is managed, add a
CNAME record from the stream's address to it. Then check:

```bash
curl -i https://stream.example.com/healthz
```

## 7. The web app on Vercel

In the settings of the Vercel project, check that Secure Backend Access with OIDC
Federation is on, in **Team** mode. Then add these variables for **Preview**
(production's values later for **Production**). Neither is a secret, and the web
app never needs an AWS key.

| Name               | Value                                |
| ------------------ | ------------------------------------ |
| `AWS_ROLE_ARN`     | `WebRoleArn` from the foundation     |
| `VAULT_KMS_KEY_ID` | `CustomerKeyArn` from the foundation |

AWS knows the web app by the names of the Vercel team and project. If either gets
a new name or the project moves to another team, change `VERCEL` in
`src/settings.ts` first and deploy the shared stack and both foundations again.

## 8. The checks

- ECS shows two running tasks for each service.
- One engine says that it works and the other that it waits. Stop the first one in
  the console. The second takes over within seconds.
- Deploy again with another bot image. The log of the old bot shows that it
  canceled what waited before it ended.
- From a preview deployment, add a practice connection. The web app can store it. CloudTrail shows
  `Encrypt` by `ktrader-staging-web`.
- Two things have only been read about and not seen: that Fargate accepts the piece
  of memory at `/tmp`, and that the release job's name is written the way
  `RELEASE_SUBJECT` expects. If AWS refuses one, its message says which.

## 9. Production

Check first that the limit from step 1 is at least 32.

Repeat steps 2, 3, 5, 6 and 7 with `production` in place of `staging`. The shared stack
is there already. Use the hashes that you tried on staging. Production has its own
password, database, certificate and address.

This does not open anything to customers. That is up to the launch gates, which are
off, and real money needs settings that this setup does not contain.

# Later

**A new version.** Deploy the services with the new hash. A hash that you leave out
stays as it is:

```bash
pnpm cdk deploy ktrader-staging-services --profile ktrader --parameters botDigest=sha256:...
```

New tasks start next to the old ones. When a new one does not come up, AWS goes
back to the old version by itself. To go back later, deploy the old hash.

**A changed secret.** Change the parameter, then start the service again. Tasks
read their secrets only when they start:

```bash
aws ecs update-service --profile ktrader --region us-east-2 --cluster ktrader-staging --service engine --force-new-deployment
```

**A new Valkey password.** Do it in a quiet hour:

1. Change the parameter. This gives it a new version number.
2. Put that number into `valkeyPasswordVersion` in `src/settings.ts` and merge it.
3. Deploy the services, then start all three again as above.

Between these steps a task that starts may have the wrong password. It ends and is started again
until the two match. This was not tried yet.

AWS can keep the old password valid beside the new one. If the old one leaked, do all three steps
twice, each time with a new password. Valkey accepts two passwords at most, so the leaked one is
then gone.

**Another size.** Change `src/settings.ts`, look at `pnpm cdk diff`, merge, then deploy.

**Who used the customers' key.** CloudTrail, Event history, event source
`kms.amazonaws.com`. Each entry names the role, the account and the connection.

**Removing staging.** `pnpm cdk destroy ktrader-staging-services` ends most of the cost.
The foundation is protected and its keys stay, because without its key nothing that was
encrypted can be read again. **Never delete the customers' key of production.** Every
customer would have to connect their Kalshi account again.

# The database's region

**The Neon database runs in us-east-1 (Virginia), not in us-east-2 (Ohio).** Vercel's
list of its stores shows this for `ktrader-journal`, read on 28 December 2026. The
web app's functions run in the same place, `iad1`.

## The added delay

One question to the database and its answer take about **14 ms** more from Ohio than
they would inside Ohio ([CloudPing](https://www.cloudping.co/), the middle value of one day, read
on 28 December 2026). [AWS itself](https://aws.amazon.com/blogs/aws/now-open-aws-us-east-ohio-region/)
gave 12 ms when it opened the region in 2016.

An order is saved before it is sent, so each order waits for the database:

| How the bot saves an order                               | Round trips | Added delay for each order |
| -------------------------------------------------------- | ----------- | -------------------------- |
| One statement                                            | 1           | About 14 ms                |
| Begin, name the account, save, commit, one after another | 4           | About 56 ms                |

The engine also saves each signal before it publishes it, so the same delay comes
once more before a bot hears of a signal. These numbers are worked out and not measured. Measure
them on staging.

**Recommendation:** make staging's database in us-east-2 from the start, and move
the present one before the first customer, while it is small.

## The move

Neon cannot change the region of a database. A new one has to be made and the data
copied ([Neon's guide](https://neon.com/docs/import/migrate-neon-to-another-region)).

1. In Vercel, Storage, create a second Neon database in **us-east-2 (Ohio)**, with the same
   version of Postgres. Do not connect it to the project yet.
2. Stop everything that writes: turn off the cron jobs in the Vercel project's settings, and
   stop the bot. Write down how long you may take. The minute job records predictions, and those
   minutes are lost.
3. Copy. Use the connection strings **without** a pool, because `pg_dump` needs them. These lines ask for
   them, so they do not end up in the shell's history:

   ```bash
   read -rs "OLD?Old connection string: "; read -rs "NEW?New connection string: "
   ```

   Make the roles first, because the copy names them in its policies. This runs the part of the migration that makes them:

   ```bash
   sed '/^GRANT USAGE/,$d' packages/db/migrations/0005_platform_roles.sql | psql "$NEW" --set=ON_ERROR_STOP=1
   ```

   The policies also name the login that ran the migrations. If it has another name in the new database, make a role of that name there too.
   Copy and count with a login that gets around row-level security. `pg_dump` stops with any other. This says `t` for the right one:

   ```bash
   psql "$OLD" -Atc "select rolbypassrls from pg_roles where rolname = current_user"
   ```

   ```bash
   pg_dump --format=custom --no-owner --no-privileges "$OLD" | pg_restore --no-owner --no-privileges --exit-on-error --dbname "$NEW"
   ```

4. Give the roles their rights again. The copy leaves them out, and without them the app cannot read a table.
   Run `packages/db/scripts/logins.sql` on the new database, then copy the rights of our roles from the old one:

   ```bash
   psql "$NEW" --set=ON_ERROR_STOP=1 --file=packages/db/scripts/logins.sql
   ```

   ```bash
   pg_dump --schema-only --no-owner "$OLD" | grep -E '^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES) .* (TO|FROM) ktrader_' | psql "$NEW" --set=ON_ERROR_STOP=1 --single-transaction
   ```

   Compare the two lists of rights. This line shows nothing when they are the same:

   ```bash
   rights="select table_name, column_name, grantee, privilege_type from information_schema.column_privileges where table_schema = 'ktrader' and grantee like 'ktrader\_%' and grantee <> 'ktrader_migrator' union all select table_name, '', grantee, privilege_type from information_schema.table_privileges where table_schema = 'ktrader' and grantee like 'ktrader\_%' and grantee <> 'ktrader_migrator' order by 1, 2, 3, 4"; diff <(psql "$OLD" -Atc "$rights") <(psql "$NEW" -Atc "$rights")
   ```

   Then give the two logins their passwords, as `packages/db/scripts/README.md` says. Passwords are not copied either.

5. Count the rows of every table in both and compare them.
6. In Vercel, disconnect the old database from the project and connect the new one. In the project's
   settings, change the functions' region from `iad1` to `cle1`, which is the same place as us-east-2. Deploy again.
7. Change every `DATABASE_URL` parameter in AWS, the paper bot's too, and start those services again.
8. Turn the cron jobs on and look at the Journal page.
9. Keep the old database for a week, then delete that one database. Do **not** remove the Neon integration
   from Vercel: that deletes every database in it, also those of other projects.

The Blob store is in Virginia as well (`iad1`). The paper bot keeps its books there, so for it that delay stays.

# What it costs

Prices for us-east-2, read on **28 December 2026**, for a month of 730 hours. The
numbers come from [AWS's public price list](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-the-aws-price-list-bulk-api.html),
which feeds the pages linked here. Check them on the day you start.

| What                                            | Price                                                       | Price page                                                             | Staging  | Production |
| ----------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------- | -------- | ---------- |
| Engine, two tasks                               | $0.03238 for a processor-hour, $0.00356 for a GB-hour (ARM) | [Fargate](https://aws.amazon.com/fargate/pricing/)                     | $28.84   | $57.67     |
| Stream, two tasks                               | The same                                                    | [Fargate](https://aws.amazon.com/fargate/pricing/)                     | $14.42   | $57.67     |
| Bot, two tasks                                  | The same                                                    | [Fargate](https://aws.amazon.com/fargate/pricing/)                     | $28.84   | $115.34    |
| Valkey: one `t4g.micro`, or two `m7g.large`     | $0.0128 or $0.1264 an hour for each                         | [ElastiCache](https://aws.amazon.com/elasticache/pricing/)             | $9.34    | $184.54    |
| NAT gateways, the way out: one, or three        | $0.045 an hour for each                                     | [VPC](https://aws.amazon.com/vpc/pricing/)                             | $32.85   | $98.55     |
| Public IPv4 addresses: three, or six            | $0.005 an hour for each                                     | [VPC](https://aws.amazon.com/vpc/pricing/)                             | $10.95   | $21.90     |
| Load balancer                                   | $0.0225 an hour                                             | [Load balancing](https://aws.amazon.com/elasticloadbalancing/pricing/) | $16.43   | $16.43     |
| Load balancer, use of one unit                  | $0.008 an hour. One unit holds 3,000 open connections       | [Load balancing](https://aws.amazon.com/elasticloadbalancing/pricing/) | $5.84    | $5.84      |
| The way to KMS inside the network, in each zone | $0.01 an hour for each                                      | [PrivateLink](https://aws.amazon.com/privatelink/pricing/)             | $14.60   | $21.90     |
| Two KMS keys                                    | $1 a month for each                                         | [KMS](https://aws.amazon.com/kms/pricing/)                             | $2.00    | $2.00      |
| **Sum**                                         |                                                             |                                                                        | **$164** | **$582**   |

Together about **$746 a month**. That is before these, which depend on use:

| What                                        | Price                                                         | Price page                                                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Data through a NAT gateway                  | $0.045 for each GB, in and out                                | [VPC](https://aws.amazon.com/vpc/pricing/)                                                                                                     |
| Data to the internet                        | $0.09 for each GB after the free part                         | [EC2](https://aws.amazon.com/ec2/pricing/on-demand/)                                                                                           |
| Data between zones                          | $0.01 for each GB in each direction                           | [EC2](https://aws.amazon.com/ec2/pricing/on-demand/)                                                                                           |
| Logs, and the record of network connections | $0.50 for each GB written, $0.03 for each GB kept for a month | [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/)                                                                                       |
| Images                                      | $0.10 for each GB kept for a month                            | [ECR](https://aws.amazon.com/ecr/pricing/)                                                                                                     |
| Requests to KMS                             | $0.03 for 10,000                                              | [KMS](https://aws.amazon.com/kms/pricing/)                                                                                                     |
| New versions of a KMS key                   | $1 a month more after each of the first two yearly changes    | [KMS](https://aws.amazon.com/kms/pricing/)                                                                                                     |
| Parameters and public certificates          | Free                                                          | [Systems Manager](https://aws.amazon.com/systems-manager/pricing/), [Certificate Manager](https://aws.amazon.com/certificate-manager/pricing/) |

A deployment runs old and new tasks at the same time for some minutes, which costs cents. The
database, Vercel, the recorder and the paper bot are not in these numbers. For Neon see
[its price page](https://neon.com/pricing).
