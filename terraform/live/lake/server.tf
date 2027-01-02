# The ClickHouse server: one machine, reachable through Session Manager only. Its fast disk comes with the
# machine and is empty after a stop, so nothing lives only there: `lake rebuild` fills it from the bucket.
locals {
  # 8 processors, 64 GB, one NVMe disk of 1,875 GB. About $501 a month in us-east-2 (31 December 2026).
  type = "i8g.2xlarge"
  # Any zone that has the type will do: the buckets are in every zone. Another one makes a new machine.
  zone = "a"
}

# The network is made in ../platform. Read here, never changed.
data "aws_subnet" "public" {
  tags = { Name = "ktrader-public-${local.zone}" }
}

# HTTPS out, nothing in.
data "aws_security_group" "outbound_only" {
  name = "ktrader-outbound-only"
}

data "aws_ssm_parameter" "linux" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

data "aws_iam_policy_document" "ec2" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "lake" {
  # Raw files are only read: they stay unchanged for good.
  statement {
    actions   = ["s3:ListBucket"]
    resources = concat([for bucket in values(local.raw) : "arn:aws:s3:::${bucket}"], [aws_s3_bucket.lake.arn])
  }
  statement {
    actions   = ["s3:GetObject"]
    resources = concat([for bucket in values(local.raw) : "arn:aws:s3:::${bucket}/*"], ["arn:aws:s3:::${local.documents}/lake/v1/*"])
  }
  statement {
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::${local.documents}"]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["lake/v1/*"]
    }
  }
  # How the lake is, for `system_health` of the app: server/state.sh. This one document and no other.
  statement {
    actions   = ["s3:PutObject"]
    resources = ["arn:aws:s3:::${local.documents}/lake/health.json"]
  }
  # The recorder of reference data (server/units/ktrader-lake-reference.service) adds files of its own to the
  # tape's bucket, and only below this folder.
  statement {
    actions   = ["s3:PutObject"]
    resources = ["arn:aws:s3:::${local.raw.tape}/rest/v1/*"]
  }
  # No right to delete a version: a removed or overwritten file comes back for 30 days (main.tf).
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"]
    resources = ["${aws_s3_bucket.lake.arn}/*"]
  }
  statement {
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = ["ktrader/lake"]
    }
  }
  # AWS's own policy for sessions allows every parameter, the bot's keys among them. The lake needs none.
  statement {
    effect    = "Deny"
    actions   = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"]
    resources = ["*"]
  }
}

locals {
  # Every right of the policy above as "action resource". tests/lake.tftest.hcl reads it.
  allowed = flatten([
    for s in data.aws_iam_policy_document.lake.statement :
    [for pair in setproduct(s.actions, s.resources) : "${pair[0]} ${pair[1]}"] if s.effect != "Deny"
  ])
}

resource "aws_iam_role" "lake" {
  name               = "ktrader-lake"
  assume_role_policy = data.aws_iam_policy_document.ec2.json
}

resource "aws_iam_role_policy" "lake" {
  name   = "lake"
  role   = aws_iam_role.lake.id
  policy = data.aws_iam_policy_document.lake.json
}

resource "aws_iam_role_policy_attachment" "sessions" {
  role       = aws_iam_role.lake.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "lake" {
  name = "ktrader-lake"
  role = aws_iam_role.lake.name
}

resource "aws_instance" "lake" {
  ami                    = data.aws_ssm_parameter.linux.value
  instance_type          = local.type
  subnet_id              = data.aws_subnet.public.id
  vpc_security_group_ids = [data.aws_security_group.outbound_only.id]
  iam_instance_profile   = aws_iam_instance_profile.lake.name
  ebs_optimized          = true

  user_data = templatefile("${path.module}/boot.sh.tpl", {
    commit    = var.commit
    hold_days = var.hold_days
    region    = local.region
    lake      = aws_s3_bucket.lake.id
    tape      = local.raw.tape
    market    = local.raw.market
  })

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  # The system, ClickHouse's program and its logs. The tables are on the disk that comes with the machine.
  root_block_device {
    volume_type = "gp3"
    volume_size = 50
    encrypted   = true
  }
  tags = { Name = "ktrader-lake" }

  lifecycle {
    # Both count for a new machine only. A machine that runs gets a newer server/ as README.md says:
    # a new machine would have to fill its disk again.
    ignore_changes = [ami, user_data]
  }
  # The list lies in the bucket before the first boot asks for it.
  depends_on = [aws_iam_role_policy.lake, aws_iam_role_policy_attachment.sessions, aws_s3_object.sealed]
}

# Silence is the alarm, so it also goes off when the whole machine is gone. Made like the tape's:
# `tape_silent` in ../platform/tape.tf. server/heartbeat.sh sends the numbers, once a minute.
resource "aws_cloudwatch_metric_alarm" "silent" {
  count               = var.alarm_topic == "" ? 0 : 1
  alarm_name          = "ktrader-lake-silent"
  alarm_description   = "The lake's server was not well for five of the last ten minutes: ClickHouse or the loader does not answer, or the machine is gone. Nothing recorded is lost: the recorders write to their own bucket. See \"When it is unwell\" in terraform/live/lake/README.md."
  evaluation_periods  = 10
  datapoints_to_alarm = 5
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [var.alarm_topic]
  ok_actions          = [var.alarm_topic]

  # A missing minute counts as 0, like in ../platform/tape.tf.
  metric_query {
    id          = "filled"
    expression  = "FILL(beats, 0)"
    label       = "Heartbeat"
    return_data = true
  }
  metric_query {
    id = "beats"
    metric {
      namespace   = "ktrader/lake"
      metric_name = "Heartbeat"
      period      = 60
      stat        = "Sum"
    }
  }
}

locals {
  # Each has an alarm of its own: `silent` has to stay free for a machine that stops. A number that does not
  # arrive rings nothing here, because then `silent` rings.
  alarms = {
    behind = {
      metric = "BehindMinutes", above = 30, minutes = 10
      says   = "The newest row in ClickHouse is more than 30 minutes older than what the recorders wrote. Questions get old answers. The raw files are complete all the same."
    }
    disk = {
      metric = "DiskUsedPercent", above = 80, minutes = 10
      says   = "The fast disk of the lake's server is more than 80% full. When it is full, ClickHouse takes no new row."
    }
    # Kalshi's weekly work on its systems takes two hours, so four before anybody is woken.
    reference = {
      metric = "ReferenceUnwell", above = 0, minutes = 240
      says   = "For four hours the recorder of Kalshi's series, events and markets over REST was not well. It runs on the lake's server. New markets have no title and no rules in the lake until it is."
    }
    unknown-fields = {
      metric = "UnknownFields", above = 0, minutes = 1
      says   = "A source sent a field that no table has a column for. It is kept in the column `extra`, and nothing is lost. Give it a column."
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "lake" {
  for_each            = var.alarm_topic == "" ? {} : local.alarms
  alarm_name          = "ktrader-lake-${each.key}"
  alarm_description   = "${each.value.says} See \"When it is unwell\" in terraform/live/lake/README.md."
  namespace           = "ktrader/lake"
  metric_name         = each.value.metric
  period              = 60
  statistic           = "Maximum"
  evaluation_periods  = each.value.minutes
  datapoints_to_alarm = each.value.minutes
  threshold           = each.value.above
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarm_topic]
  ok_actions          = [var.alarm_topic]
}

output "machine" {
  value = aws_instance.lake.id
}
