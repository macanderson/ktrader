# The files, planned against a made-up AWS: `terraform test`. It needs no account.
# tests/boot.sh is the other half: it runs server/ on a machine that is made up too.
mock_provider "aws" {
  # A made-up policy is no JSON, and the roles and the bucket refuse that.
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_security_group" {
    defaults = { id = "sg-0123456789abcdef0" }
  }
}

variables {
  commit = "0123456789abcdef0123456789abcdef01234567"
  # Made up, like the commit.
  hold_days = 3
}

run "the_lake_is_private_and_keeps_what_was_overwritten" {
  command = plan
  assert {
    condition     = aws_s3_bucket.lake.bucket == "ktrader-lake-123456789012"
    error_message = "The contract of the lanes names the bucket: ktrader-lake-<account>."
  }
  assert {
    condition = (
      aws_s3_bucket_public_access_block.lake.block_public_acls &&
      aws_s3_bucket_public_access_block.lake.ignore_public_acls &&
      aws_s3_bucket_public_access_block.lake.block_public_policy &&
      aws_s3_bucket_public_access_block.lake.restrict_public_buckets
    )
    error_message = "Kalshi's data may not be republished, and sealed rows lie here too. The bucket has to stay private."
  }
  assert {
    condition     = aws_s3_bucket_versioning.lake.versioning_configuration[0].status == "Enabled"
    error_message = "An overwritten or deleted file has to come back."
  }
  assert {
    condition = anytrue([
      for rule in aws_s3_bucket_lifecycle_configuration.lake.rule :
      rule.status == "Enabled" && rule.filter[0].prefix == "" &&
      one(rule.transition).days == 30 && one(rule.transition).storage_class == "GLACIER_IR"
      if length(rule.transition) > 0
    ])
    error_message = "Every file moves to GLACIER_IR after 30 days, v1/ and v1-sealed/ alike, as the tape has it."
  }
}

run "the_machine_is_the_one_the_spec_names_and_nobody_can_knock" {
  command = plan
  assert {
    condition     = aws_instance.lake.instance_type == "i8g.2xlarge"
    error_message = "The spec names i8g.2xlarge: 8 processors, 64 GB and 1.9 TB of fast disk."
  }
  assert {
    condition = (
      aws_instance.lake.vpc_security_group_ids == toset(["sg-0123456789abcdef0"]) &&
      data.aws_security_group.outbound_only.name == "ktrader-outbound-only" &&
      length(regexall("key_name|resource \"aws_(vpc_)?security_group|ingress", file("${path.module}/server.tf"))) == 0
    )
    error_message = "No open port and no SSH key: the only group is ktrader-outbound-only of ../platform, which lets nothing in, and the way in is Session Manager."
  }
  assert {
    condition     = aws_iam_role_policy_attachment.sessions.policy_arn == "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
    error_message = "Without this policy nobody gets a session, and `lake ask` has no way in."
  }
  assert {
    condition = (
      aws_instance.lake.metadata_options[0].http_tokens == "required" &&
      aws_instance.lake.metadata_options[0].http_put_response_hop_limit == 1 &&
      aws_instance.lake.root_block_device[0].encrypted
    )
    error_message = "The role's keys are for the machine alone, and its disk is encrypted."
  }
}

# Only what is allowed counts in the first four. `local.allowed` in server.tf lists it, one right at a time.
run "the_role_reads_the_recordings_and_writes_the_lake_only" {
  command = plan
  override_resource {
    target          = aws_s3_bucket.lake
    override_during = plan
    values          = { arn = "arn:aws:s3:::ktrader-lake-123456789012" }
  }
  assert {
    condition = alltrue([
      for bucket in ["ktrader-tape-123456789012", "ktrader-market-123456789012"] : (
        contains(local.allowed, "s3:GetObject arn:aws:s3:::${bucket}/*") &&
        contains(local.allowed, "s3:ListBucket arn:aws:s3:::${bucket}")
      )
    ])
    error_message = "The loader lists and reads the raw files of the tape and of the market bucket."
  }
  assert {
    condition = alltrue([
      for right in local.allowed : contains(["s3:GetObject", "s3:ListBucket"], split(" ", right)[0])
      if startswith(right, "s3:") && !strcontains(right, " arn:aws:s3:::ktrader-lake-123456789012")
    ])
    error_message = "Raw files stay unchanged for good: outside the lake the role may only list and read."
  }
  assert {
    condition = alltrue([
      for action in ["s3:GetObject", "s3:PutObject"] :
      contains(local.allowed, "${action} arn:aws:s3:::ktrader-lake-123456789012/*")
    ])
    error_message = "The loader writes Parquet into the lake, and ClickHouse reads it there."
  }
  assert {
    condition = alltrue([
      for right in local.allowed : contains(
        ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListBucket", "cloudwatch:PutMetricData"],
        split(" ", right)[0]
      )
    ])
    error_message = "No right to delete a version, to change a bucket, or to read a parameter or a secret: whoever takes the machine over cannot destroy the lake, and finds no key."
  }
  assert {
    condition = anytrue([
      for s in data.aws_iam_policy_document.lake.statement :
      s.effect == "Deny" && s.resources == toset(["*"]) && s.not_resources == null &&
      length(setsubtract(["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"], s.actions)) == 0
    ])
    error_message = "AWS's own policy for sessions allows every parameter, the bot's keys among them. The role has to refuse them all."
  }
  assert {
    condition = anytrue([
      for s in data.aws_iam_policy_document.lake.statement :
      contains(s.actions, "cloudwatch:PutMetricData") && one(s.condition).values == tolist(["ktrader/lake"])
    ])
    error_message = "Without this right no sign of life arrives."
  }
}

run "the_owner_hears_of_all_four" {
  command = plan
  variables {
    alarm_topic = "arn:aws:sns:us-east-2:123456789012:alarms"
  }
  assert {
    condition     = toset(keys(aws_cloudwatch_metric_alarm.lake)) == toset(["behind", "disk", "unknown-fields"]) && length(aws_cloudwatch_metric_alarm.silent) == 1
    error_message = "The spec names four alarms: silent, behind, disk, unknown fields."
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.silent[0].treat_missing_data == "breaching" &&
      aws_cloudwatch_metric_alarm.silent[0].alarm_actions == toset([var.alarm_topic]) &&
      aws_cloudwatch_metric_alarm.silent[0].ok_actions == toset([var.alarm_topic]) &&
      one(flatten([for q in aws_cloudwatch_metric_alarm.silent[0].metric_query : [for m in q.metric : "${m.namespace} ${m.metric_name}"]])) == "ktrader/lake Heartbeat"
    )
    error_message = "Silence is the alarm, so that a machine that is gone is heard of too."
  }
  assert {
    condition = alltrue([
      for alarm in aws_cloudwatch_metric_alarm.lake : (
        alarm.alarm_actions == toset([var.alarm_topic]) && alarm.ok_actions == toset([var.alarm_topic]) &&
        alarm.namespace == "ktrader/lake" && alarm.treat_missing_data == "notBreaching"
      )
    ])
    error_message = "Each alarm mails the owner, and once more when it is over. A machine that is gone rings `silent` alone."
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.lake["behind"].metric_name == "BehindMinutes" &&
      aws_cloudwatch_metric_alarm.lake["behind"].threshold == 30 &&
      aws_cloudwatch_metric_alarm.lake["behind"].comparison_operator == "GreaterThanThreshold" &&
      aws_cloudwatch_metric_alarm.lake["disk"].metric_name == "DiskUsedPercent" &&
      aws_cloudwatch_metric_alarm.lake["disk"].threshold == 80 &&
      aws_cloudwatch_metric_alarm.lake["disk"].comparison_operator == "GreaterThanThreshold" &&
      aws_cloudwatch_metric_alarm.lake["unknown-fields"].metric_name == "UnknownFields" &&
      aws_cloudwatch_metric_alarm.lake["unknown-fields"].threshold == 0 &&
      aws_cloudwatch_metric_alarm.lake["unknown-fields"].comparison_operator == "GreaterThanThreshold"
    )
    error_message = "Behind by more than 30 minutes, disk above 80%, and any field that no table has a column for."
  }
  # The names that the alarms wait for are the names that the machine sends.
  assert {
    condition = alltrue([
      for name in ["Heartbeat", "BehindMinutes", "DiskUsedPercent", "UnknownFields"] :
      strcontains(file("${path.module}/server/heartbeat.sh"), "MetricName=${name},")
    ])
    error_message = "server/heartbeat.sh has to send each number under the name that its alarm reads."
  }
}

run "without_an_address_there_is_no_alarm" {
  command = plan
  assert {
    condition     = length(aws_cloudwatch_metric_alarm.silent) + length(aws_cloudwatch_metric_alarm.lake) == 0
    error_message = "An alarm that nobody gets only costs money."
  }
}

run "the_first_boot_installs_this_commit_with_the_names_of_the_buckets" {
  command = plan
  override_resource {
    target          = aws_s3_bucket.lake
    override_during = plan
    values          = { id = "ktrader-lake-123456789012" }
  }
  assert {
    condition = (
      strcontains(aws_instance.lake.user_data, "git fetch -q --depth 1 https://github.com/macanderson/ktrader.git ${var.commit}\n") &&
      strcontains(aws_instance.lake.user_data, "\nbash terraform/live/lake/server/install.sh\n")
    )
    error_message = "The first boot fetches the commit and runs server/install.sh from it."
  }
  assert {
    condition = alltrue([
      for line in ["REGION=us-east-2", "LAKE_BUCKET=ktrader-lake-123456789012", "TAPE_BUCKET=ktrader-tape-123456789012", "MARKET_BUCKET=ktrader-market-123456789012", "HOLD_DAYS=3"] :
      strcontains(aws_instance.lake.user_data, "\n${line}\n")
    ])
    error_message = "The machine learns the buckets and the hold from /etc/ktrader/lake.conf. The repository is public and never names the account."
  }
}

run "a_commit_is_a_whole_commit" {
  command = plan
  variables {
    commit = "main"
  }
  expect_failures = [var.commit]
}

run "a_hold_is_a_whole_number_of_days" {
  command = plan
  variables {
    hold_days = 2.5
  }
  expect_failures = [var.hold_days]
}

run "clickhouse_is_pinned_and_listens_to_this_machine_only" {
  command = plan
  assert {
    condition     = can(regex("(?m)^clickhouse=[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+$", file("${path.module}/server/install.sh")))
    error_message = "server/install.sh names one exact version of ClickHouse. A new one is a change that somebody reads."
  }
  assert {
    condition = (
      strcontains(file("${path.module}/server/clickhouse.xml"), "<listen_host replace=\"replace\">127.0.0.1</listen_host>") &&
      !strcontains(file("${path.module}/server/clickhouse.xml"), "0.0.0.0") &&
      !strcontains(file("${path.module}/server/clickhouse.xml"), "<listen_host>::</listen_host>")
    )
    error_message = "ClickHouse answers on 127.0.0.1 only. tests/boot.sh looks at the ports of a machine that runs."
  }
  assert {
    condition = (
      length(regexall("<use_environment_credentials>true</use_environment_credentials>", file("${path.module}/server/clickhouse.xml"))) == 3 &&
      !can(regex("access_key_id|secret_access_key", file("${path.module}/server/clickhouse.xml")))
    )
    error_message = "ClickHouse reads S3 with the machine's own role, for each of the three buckets, and no key is written down."
  }
}
