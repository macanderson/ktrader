# AWS as code

`terraform/run.sh plan`, then `terraform/run.sh apply`. It needs Terraform 1.17 and the AWS
profile `ktrader`. State lives in a bucket of the account, with S3's own lock. GitHub has
no access to AWS: CI only checks the format and the schema.

| File          | Holds                                                                     |
| ------------- | ------------------------------------------------------------------------- |
| `network.tf`  | One VPC with a public subnet per zone. No NAT, no inbound rule            |
| `tape.tf`     | The recorders of `apps/tape`: bucket, a role for each node, the machines  |
| `tape.sh.tpl` | First boot of a recorder: builds the pinned commit and starts the service |
| `alarms.tf`   | A mail when a recorder stops recording, and another when it is back       |

The server that runs the bot is still in CloudFormation (`apps/recorder/deploy/aws`,
`apps/bot/deploy/aws`). Nothing here touches it.

**Before the first apply:** the Kalshi key is in Parameter Store as
`/ktrader/recorder/KALSHI_API_KEY_ID` and `/ktrader/recorder/KALSHI_PRIVATE_KEY`, which
the recorder on the bot's server reads too. The addresses for the alarm are in
`/ktrader/alarm/emails`, separated by commas. Each one has to open the link that AWS sends
it, or nothing arrives. `run.sh` makes the state bucket on its first
run, also when that run is a `plan`.

**First apply:** create one node with its alarm, watch it for an hour, then create the rest.

```bash
terraform/run.sh apply -target='aws_instance.tape["a"]' -target=aws_vpc_endpoint.s3 \
  -target=aws_s3_bucket_public_access_block.tape -target=aws_s3_bucket_versioning.tape \
  -target=aws_s3_bucket_lifecycle_configuration.tape \
  -target='aws_cloudwatch_metric_alarm.tape["a"]' -target=aws_sns_topic_subscription.alarm
aws ssm start-session --target <instance id>    # then: curl -s 127.0.0.1:8788/health
terraform/run.sh apply
```

**Change a recorder:** edit `nodes` in `tape.tf`. `commit` is a commit on GitHub that
holds the `apps/tape` to run. A new `commit` or `type` replaces or restarts that machine,
so apply one node at a time with `-target='aws_instance.tape["a"]'`, and wait until
`/health` is ok before the next. The other one keeps recording meanwhile, and the alarm of the one
you change may ring.
