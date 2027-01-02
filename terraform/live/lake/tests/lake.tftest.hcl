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
  sealed    = "../../../apps/lake/ask/made-up-sealed.tsv"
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
      for right in local.allowed : contains([
        "s3:GetObject arn:aws:s3:::ktrader-documents-123456789012/lake/v1/*",
        "s3:ListBucket arn:aws:s3:::ktrader-documents-123456789012",
        "s3:PutObject arn:aws:s3:::ktrader-documents-123456789012/lake/health.json"
      ], right) if strcontains(right, "documents")
    ]) && length([for right in local.allowed : right if strcontains(right, "documents")]) == 3
    error_message = "Of the app's documents the machine reads only the files that were made for it, below lake/v1/, and writes only how it is."
  }
  assert {
    condition = alltrue([
      for right in local.allowed : contains(["s3:GetObject", "s3:ListBucket"], split(" ", right)[0])
      if startswith(right, "s3:") && !strcontains(right, " arn:aws:s3:::ktrader-lake-123456789012") &&
      !contains(["s3:PutObject arn:aws:s3:::ktrader-tape-123456789012/rest/v1/*", "s3:PutObject arn:aws:s3:::ktrader-documents-123456789012/lake/health.json"], right)
    ])
    error_message = "Raw files stay unchanged for good: outside the lake the role may only list and read, and add the files of the reference recorder and its own word of how it is."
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

# The nightly job of the variables: packages/live/src/variables/nightly.ts.
run "the_job_of_the_variables_reads_as_judge_and_writes_its_tallies_alone" {
  command = plan
  assert {
    condition = (
      length(data.aws_iam_policy_document.variables_trust.statement) == 1 &&
      alltrue([
        for s in data.aws_iam_policy_document.variables_trust.statement : (
          s.actions == toset(["sts:AssumeRoleWithWebIdentity"]) &&
          { for c in s.condition : c.variable => "${c.test} ${join(",", c.values)}" } == {
            "token.actions.githubusercontent.com:aud" = "StringEquals sts.amazonaws.com"
            "token.actions.githubusercontent.com:sub" = "StringEquals repo:macanderson@542881/ktrader-data@1514730454:ref:refs/heads/main"
          }
        )
      ])
    )
    error_message = "Only a workflow of ktrader-data on its branch main keeps tallies: whoever takes this role reads the lake as judge."
  }
  assert {
    condition = (
      { for s in data.aws_iam_policy_document.variables.statement : one(s.actions) => s.resources } == {
        "s3:GetObject"  = toset(["arn:aws:s3:::ktrader-documents-123456789012/lake/health.json", "arn:aws:s3:::ktrader-documents-123456789012/variables/*"])
        "s3:PutObject"  = toset(["arn:aws:s3:::ktrader-documents-123456789012/variables/status.json", "arn:aws:s3:::ktrader-documents-123456789012/variables/tallies/*"])
        "s3:ListBucket" = toset(["arn:aws:s3:::ktrader-documents-123456789012"])
      }
    )
    error_message = "It reads how the lake is and writes its own folder: no other document of the app, and nothing it could delete."
  }
}

# `lake ask`: apps/lake/ask/ask.test.mjs runs the document's command. Here: who may start it.
run "a_role_asks_as_the_login_of_its_policy_and_gets_no_shell" {
  command = plan
  override_resource {
    target          = aws_instance.lake
    override_during = plan
    values          = { arn = "arn:aws:ec2:us-east-2:123456789012:instance/i-0123456789abcdef0" }
  }
  assert {
    condition = alltrue([
      for login in ["author", "judge"] : (
        aws_ssm_document.ask[login].name == "ktrader-lake-ask-${login}" &&
        aws_ssm_document.ask[login].document_type == "Session" &&
        jsondecode(aws_ssm_document.ask[login].content).properties.linux.commands == "runuser -u lake-${login} -- /usr/local/libexec/ktrader-lake-ask/answer.sh {{ request }}" &&
        jsondecode(aws_ssm_document.ask[login].content).parameters.request.allowedPattern == "^1(\\.[A-Za-z0-9+/=]*){4,}$"
      )
    ])
    error_message = "Each document runs the lake's own program as the user of its login, and lets a request through only when nothing in it means anything to a shell."
  }
  assert {
    condition = alltrue([
      for login in ["author", "judge"] : anytrue([
        for s in data.aws_iam_policy_document.ask[login].statement : (
          s.actions == toset(["ssm:StartSession"]) &&
          s.resources == toset([
            "arn:aws:ec2:us-east-2:123456789012:instance/i-0123456789abcdef0",
            "arn:aws:ssm:us-east-2:123456789012:document/ktrader-lake-ask-${login}",
          ]) &&
          one(s.condition).variable == "ssm:SessionDocumentAccessCheck" && one(s.condition).values == tolist(["true"])
        )
      ])
    ])
    error_message = "A policy starts a session on the lake's machine with the document of its own login, and the document is checked: a session without one is a shell that can become root."
  }
  assert {
    condition = alltrue(flatten([
      for login in ["author", "judge"] : [
        for s in data.aws_iam_policy_document.ask[login].statement : (
          coalesce(s.effect, "Allow") == "Allow" &&
          length(setsubtract(s.actions, ["ssm:StartSession", "ssmmessages:OpenDataChannel", "ssm:TerminateSession", "ssm:ResumeSession", "ec2:DescribeInstances"])) == 0 &&
          (contains(s.actions, "ssm:StartSession") ? length([for r in s.resources : r if strcontains(r, "*")]) == 0 : true) &&
          (contains(s.actions, "ec2:DescribeInstances") ? s.actions == toset(["ec2:DescribeInstances"]) : s.resources != toset(["*"]))
        )
      ]
    ]))
    error_message = "Whoever asks gets its own session and the machine's id, and nothing else: no command, no parameter, no bucket, and no session on another machine or with another document."
  }
  assert {
    condition = (
      toset(keys(aws_iam_policy.ask)) == toset(["author", "judge"]) &&
      alltrue([for login in ["author", "judge"] : aws_iam_role_policy_attachment.ask[login].role == "ktrader-lake-${login}"]) &&
      length(regexall("resource \"aws_iam_[a-z_]*(attachment|role_policy|user|group)\"", file("${path.module}/ask.tf"))) == 1
    )
    error_message = "There is a role for each login with the policy of that login alone, and nobody else gets either."
  }
  # A statement without a condition would let in whoever the account lets take roles: right for `author` alone.
  assert {
    condition = (
      length(data.aws_iam_policy_document.ask_trust["author"].statement) == 1 &&
      length(data.aws_iam_policy_document.ask_trust["judge"].statement) == 2 &&
      alltrue([
        for s in data.aws_iam_policy_document.ask_trust["judge"].statement : (
          s.actions == toset(["sts:AssumeRoleWithWebIdentity"])
          ? { for c in s.condition : c.variable => "${c.test} ${join(",", c.values)}" } == {
            "token.actions.githubusercontent.com:aud" = "StringEquals sts.amazonaws.com"
            "token.actions.githubusercontent.com:sub" = "StringEquals repo:macanderson@542881/ktrader-data@1514730454:ref:refs/heads/main"
          }
          : s.actions == toset(["sts:AssumeRole"]) && { for c in s.condition : c.variable => "${c.test} ${join(",", c.values)}" } == {
            "sts:RoleSessionName" = "StringEquals ktrader-lake-check"
          }
        )
      ])
    )
    error_message = "Only a workflow of ktrader-data on its branch main reads as judge, and the check of up.mjs under its own name. No session does."
  }
  assert {
    condition = alltrue([
      for text in ["useradd --system --user-group --no-create-home --home-dir / --shell /sbin/nologin \"lake-$login\"", "chown \"root:lake-$login\" \"/etc/ktrader/login/$login\"", "apps/lake/ask/{lake,answer.sh,sealed-list.sh} /usr/local/libexec/ktrader-lake-ask/"] :
      strcontains(file("${path.module}/server/install.sh"), text)
    ])
    error_message = "server/install.sh makes the users that the documents name, gives each its own password alone, and puts the program where the documents look for it. tests/boot.sh runs it."
  }
}

run "the_owner_hears_of_all_five" {
  command = plan
  variables {
    alarm_topic = "arn:aws:sns:us-east-2:123456789012:alarms"
  }
  assert {
    condition     = toset(keys(aws_cloudwatch_metric_alarm.lake)) == toset(["behind", "disk", "reference", "unknown-fields"]) && length(aws_cloudwatch_metric_alarm.silent) == 1
    error_message = "The spec names four alarms: silent, behind, disk, unknown fields. The fifth is for the reference recorder on the same machine."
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
      aws_cloudwatch_metric_alarm.lake["unknown-fields"].comparison_operator == "GreaterThanThreshold" &&
      aws_cloudwatch_metric_alarm.lake["reference"].metric_name == "ReferenceUnwell" &&
      aws_cloudwatch_metric_alarm.lake["reference"].threshold == 0
    )
    error_message = "Behind by more than 30 minutes, disk above 80%, and any field that no table has a column for."
  }
  # The names that the alarms wait for are the names that the machine sends.
  assert {
    condition = alltrue([
      for name in ["Heartbeat", "BehindMinutes", "DiskUsedPercent", "UnknownFields", "ReferenceUnwell"] :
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

# The list: by name and hash, so that no line of it stands in a plan, which a log may show.
run "the_list_of_sealed_series_lies_in_the_bucket_and_in_no_plan" {
  command = plan
  override_resource {
    target          = aws_s3_bucket.lake
    override_during = plan
    values          = { id = "ktrader-lake-123456789012" }
  }
  assert {
    condition = (
      aws_s3_object.sealed.bucket == "ktrader-lake-123456789012" && aws_s3_object.sealed.key == "server/sealed.tsv" &&
      aws_s3_object.sealed.source == var.sealed && aws_s3_object.sealed.source_hash == filemd5(var.sealed) &&
      aws_s3_object.sealed.content == null && aws_s3_object.sealed.content_base64 == null &&
      strcontains(file("${path.module}/server/seal.sh"), "s3://$LAKE_BUCKET/server/sealed.tsv")
    )
    error_message = "server/seal.sh fetches the list from where it is put, and the plan names the file and never its lines."
  }
  assert {
    condition     = strcontains(file("${path.module}/server.tf"), "aws_s3_object.sealed]")
    error_message = "The first boot asks for the list, so it has to lie there before the machine is made."
  }
  assert {
    condition     = can(regex("(?m)^hold_days = 28$", file("${path.module}/hold.auto.tfvars")))
    error_message = "28 whole days: the owner's setting."
  }
}

run "without_a_list_nothing_is_planned" {
  command = plan
  variables {
    sealed = "no-such-file.tsv"
  }
  expect_failures = [var.sealed]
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
  # The tests of apps/lake run in the ClickHouse of this file.
  assert {
    condition     = strcontains(file("${path.module}/server/install.sh"), "\nclickhouse=${split(" ", file("${path.module}/../../../apps/lake/sql/clickhouse-version.txt"))[0]}\n")
    error_message = "server/install.sh and apps/lake/sql/clickhouse-version.txt name two versions of ClickHouse. The server has to run what the tests ran in."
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
      length(regexall("<use_environment_credentials>true</use_environment_credentials>", file("${path.module}/server/clickhouse.xml"))) == 4 &&
      !can(regex("access_key_id|secret_access_key", file("${path.module}/server/clickhouse.xml")))
    )
    error_message = "ClickHouse reads S3 with the machine's own role, for each of the four buckets, and no key is written down."
  }
}
