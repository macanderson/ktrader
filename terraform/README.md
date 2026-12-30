# AWS as code

`terraform/run.sh plan`, then `terraform/run.sh apply`. It needs Terraform 1.17 and the AWS
profile `ktrader`. State lives in a bucket of the account, with S3's own lock. GitHub has
no access to AWS: CI only checks the format and the schema.

| File          | Holds                                                                     |
| ------------- | ------------------------------------------------------------------------- |
| `network.tf`  | One VPC with a public subnet per zone. No NAT, no inbound rule            |
| `tape.tf`     | The recorders of `apps/tape`: bucket, a role for each node, the machines  |
| `tape.sh.tpl` | First boot of a recorder: builds the pinned commit and starts the service |

The server that runs the bot is still in CloudFormation (`apps/recorder/deploy/aws`,
`apps/bot/deploy/aws`). Nothing here touches it.

**Change a recorder:** edit `nodes` in `tape.tf`. A new `commit` or `type` replaces or
restarts that machine, so apply one node at a time with `-target='aws_instance.tape["a"]'`,
and wait until `/health` is ok before the next. The other one keeps recording meanwhile.
