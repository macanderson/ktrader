# The AWS setup of the platform

An AWS CDK app in TypeScript. CDK turns code into CloudFormation templates, and
CloudFormation makes what they describe. It sets up staging and production in
us-east-2 (Ohio), close to Kalshi, in the owner's own ktrader account and never
in an Oxagen account.

Nothing here has been deployed or tried on real AWS yet. Only the owner deploys:
[RUNBOOK.md](RUNBOOK.md) has the steps, the costs and the database's region.

This is a project of its own with its own lockfile, so nothing here changes the
rest of the repository. The recorder and the paper bot keep their own stacks
(`docs/recorder-on-aws.md`, `docs/bot-on-aws.md`).

## Stacks

| Stack                              | What it holds                                                             |
| ---------------------------------- | ------------------------------------------------------------------------- |
| `ktrader-shared`                   | The image store. The sign-in for Vercel and for the release job on GitHub |
| `ktrader-<environment>-foundation` | The network, all rules about who may connect to whom, the keys, two roles |
| `ktrader-<environment>-services`   | Valkey, the engine, the stream, the bot and the load balancer             |

The foundation comes before the services, because the secrets are encrypted with
a key from it. Both environments use one image store, so production runs exactly
what was tried on staging.

## Files

| File                      | What it does                                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `src/settings.ts`         | Sizes, counts, names and the list of secrets. Most changes happen here                                                       |
| `src/shared-stack.ts`     | `ktrader-shared`                                                                                                             |
| `src/foundation-stack.ts` | The foundation, with the policy of the customers' key                                                                        |
| `src/services-stack.ts`   | The services                                                                                                                 |
| `test/platform.test.ts`   | Checks the finished templates: who can encrypt and decrypt, what the internet reaches, what each service can read, and so on |

`.github/workflows/infra.yml` runs lint, types, tests and `cdk synth` for every
change, without any AWS account.

## What a service gets

A service needs these in its environment. Every secret is a parameter with the
same name, at `/ktrader/<environment>/<service>/<name>`.

| Name                                      | Who gets it | What it is                                                                          |
| ----------------------------------------- | ----------- | ----------------------------------------------------------------------------------- |
| `KTRADER_ENVIRONMENT`                     | All         | `staging` or `production`                                                           |
| `VALKEY_URL`                              | All         | Valkey's address, `rediss://host:6379`, without the password                        |
| `VALKEY_AUTH_TOKEN`                       | All         | Valkey's password                                                                   |
| `DATABASE_URL`                            | All         | Neon. Each service has a parameter of its own                                       |
| `KALSHI_API_KEY_ID`, `KALSHI_PRIVATE_KEY` | Engine, bot | A Kalshi key that can only read                                                     |
| `BLOB_READ_WRITE_TOKEN`                   | Bot         | The file store for the bot's books, as today                                        |
| `STREAM_TOKEN_PUBLIC_KEY`                 | Stream      | The public half of the key with which the web app makes the tokens of its customers |
| `STREAM_PORT`                             | Stream      | 8080. The health check is `GET /healthz`                                            |
| `CONTRACT_PACKAGES`                       | Engine, bot | The name of the private package with the paid models. Only the engine reads it yet  |
| `VAULT_KMS_KEY_ID`                        | Bot         | The KMS key that opens a customer's Kalshi key                                      |

To add a secret, add its name to `SECRETS` in `src/settings.ts`, and make the
parameter before you deploy. A task does not start while one is missing.

The disk of a container is read-only, except 64 MB of memory at `/tmp`. When a
task has to end it gets `SIGTERM`. A bot then has 120 seconds to cancel its waiting
orders, the most that Fargate allows. The others have 30.

## Customers' Kalshi keys

- The web app encrypts with `kms:Encrypt` and the encryption context
  `{ accountId, connectionId }`. Both names are needed and no other is accepted.
  KMS takes up to 4,096 bytes, which is enough for a Kalshi key file.
- The bot decrypts with the same context, and only from inside the network.
- Nobody else can do either, administrators included. The key's own policy
  decides this alone. An administrator can still change that policy, and
  CloudTrail, AWS's record of every action, writes that down.

## Choices

- **Which bytes run** is named by the image's hash, a code made from its content.
  A tag could be moved to another image. A hash cannot.
- **Nothing scales by itself.** The counts are in `src/settings.ts`.
- **Records are not in the logs.** Logs go after 30 days, and a flood of them may
  lose lines so that it never holds up an order. What a customer or a regulator
  may ask for belongs in Postgres.
- **The load balancer writes no access log**, because an address may carry a
  customer's access token.
- **Valkey refuses new data when it is full.** The usual setting would drop old
  data without a word, and a lease could be among it.
