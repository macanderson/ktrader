locals {
  # Each node records everything, on 8 cores: Kalshi, and the prices of coins.tf. Two zones, so that no single
  # failure leaves a gap. One version for both: up.mjs brings them to it one after the other.
  nodes = {
    a = { zone = "a", type = "c8g.2xlarge" }
    b = { zone = "b", type = "c8g.2xlarge" }
  }
  # The version of apps/tape that the machines build, a commit on GitHub.
  commit = "d3f7537f7eb8e0f227f63d68f9f988906ecdcb3e"
}

variable "alarm_topic" {
  description = "The topic that mails the owner when a recorder is silent. run.sh looks it up. Empty: no alarm."
  type        = string
  default     = ""
}

resource "aws_s3_bucket" "tape" {
  bucket = "ktrader-tape-${local.account}"
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "tape" {
  bucket                  = aws_s3_bucket.tape.id
  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = true
  restrict_public_buckets = true
}

# An overwritten or deleted file can be brought back.
resource "aws_s3_bucket_versioning" "tape" {
  bucket = aws_s3_bucket.tape.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "tape" {
  bucket = aws_s3_bucket.tape.id
  rule {
    id     = "cheaper-after-three-days"
    status = "Enabled"
    filter {
      prefix = "tape/"
    }
    # Same speed to read. In us-east-2 a GB costs $0.023 a month at first and $0.004 after
    # this, and reading it nothing at first and $0.03 after this. The move costs $0.02 for
    # 1,000 files. Whatever leaves AWS, old or new, costs up to $0.09 a GB on top.
    # Three days and not thirty: the lake has read a file minutes after it came, and studies ask the lake.
    # Both nodes stay readable at once: the lake fills a gap of one from the other, also when it converts again.
    transition {
      days          = 3
      storage_class = "GLACIER_IR"
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 2
    }
  }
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

resource "aws_iam_role" "tape" {
  for_each           = local.nodes
  name               = "ktrader-tape-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.ec2.json
}

resource "aws_iam_role_policy_attachment" "tape_sessions" {
  for_each   = local.nodes
  role       = aws_iam_role.tape[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "tape" {
  for_each = local.nodes
  statement {
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.tape.arn}/tape/v1/node=${each.key}/*", "${local.market_arn}/live/v1/node=${each.key}/*"]
  }
  statement {
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter/ktrader/recorder/KALSHI_*"]
  }
  statement {
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = ["ktrader/tape"]
    }
  }
  # AWS's own policy for sessions allows every parameter, the bot's keys among them.
  statement {
    effect        = "Deny"
    actions       = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"]
    not_resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter/ktrader/recorder/KALSHI_*"]
  }
}

resource "aws_iam_role_policy" "tape" {
  for_each = local.nodes
  name     = "tape"
  role     = aws_iam_role.tape[each.key].id
  policy   = data.aws_iam_policy_document.tape[each.key].json
}

resource "aws_iam_instance_profile" "tape" {
  for_each = local.nodes
  name     = "ktrader-tape-${each.key}"
  role     = aws_iam_role.tape[each.key].name
}

data "aws_ssm_parameter" "linux" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

resource "aws_instance" "tape" {
  for_each               = local.nodes
  ami                    = data.aws_ssm_parameter.linux.value
  instance_type          = each.value.type
  subnet_id              = aws_subnet.public[each.value.zone].id
  vpc_security_group_ids = [aws_security_group.outbound_only.id]
  iam_instance_profile   = aws_iam_instance_profile.tape[each.key].name
  ebs_optimized          = true

  user_data_replace_on_change = true
  user_data = templatefile("${path.module}/tape.sh.tpl", {
    node      = each.key
    commit    = local.commit
    bucket    = aws_s3_bucket.tape.id
    region    = local.region
    heartbeat = file("${path.module}/tape-heartbeat.sh")
    coins = templatefile("${path.module}/coins.sh.tpl", {
      node                     = each.key
      bucket                   = local.market_bucket
      region                   = local.region
      kraken_pairs             = join(",", var.kraken_pairs)
      bitstamp_pairs           = join(",", var.bitstamp_pairs)
      coinbase_pairs           = join(",", var.coinbase_pairs)
      coinbase_futures         = join(",", var.coinbase_futures)
      kraken_token_connections = var.kraken_token_connections
    })
  })

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  # Holds about a day of files when the bucket does not answer.
  root_block_device {
    volume_type = "gp3"
    volume_size = 100
    encrypted   = true
  }
  tags = { Name = "ktrader-tape-${each.key}" }

  lifecycle {
    # A new image of the system must not replace a machine that records.
    ignore_changes = [ami]
    precondition {
      condition     = can(regex("^[0-9a-f]{40}$", local.commit))
      error_message = "commit must be the full id of a commit on GitHub."
    }
    # The recorder ends with code 78 on a pair that is misspelt or named twice, and the old machine is gone by then.
    precondition {
      condition = (
        alltrue([for pair in var.kraken_pairs : can(regex("^[A-Za-z0-9.]+/[A-Z0-9]+$", pair))]) &&
        alltrue([for pair in var.bitstamp_pairs : can(regex("^[a-z0-9]+$", pair))]) &&
        alltrue([for pair in var.coinbase_pairs : can(regex("^[A-Z0-9]+-[A-Z]+$", pair))]) &&
        alltrue([for name in var.coinbase_futures : can(regex("^[A-Z0-9]+-[0-9]{2}[A-Z]{3}[0-9]{2}-CDE$", name))]) &&
        alltrue([for list in [var.kraken_pairs, var.bitstamp_pairs, var.coinbase_pairs, var.coinbase_futures] : length(distinct(list)) == length(list)])
      )
      error_message = "Spell a pair as its exchange does, once: BTC/USD for Kraken, btcusd for Bitstamp, BTC-USD for Coinbase. readCoinSettings in apps/tape/coins.go has the rule."
    }
    precondition {
      condition     = var.kraken_token_connections >= 0 && var.kraken_token_connections <= 99 && floor(var.kraken_token_connections) == var.kraken_token_connections
      error_message = "The recorder takes 0 to 99 connections for Kraken's tokens."
    }
  }
  depends_on = [
    aws_iam_role_policy.tape,
    aws_iam_role_policy_attachment.tape_sessions,
    aws_route_table_association.public,
  ]
}

# Silence is the alarm, so it also goes off when the whole machine is gone. Made like the
# bot's: `NoHeartbeat` in apps/recorder/deploy/aws/stack.yaml.
resource "aws_cloudwatch_metric_alarm" "tape_silent" {
  for_each          = var.alarm_topic == "" ? {} : local.nodes
  alarm_name        = "ktrader-tape-${each.key}-silent"
  alarm_description = "Recorder ${each.key} of every Kalshi market was not well for five of the last ten minutes. What it misses cannot be had again. If both recorders say so, data is being lost now. See \"When a recorder is silent\" in terraform/README.md."
  # Five of ten, so that a process that crashes again and again rings too.
  evaluation_periods  = 10
  datapoints_to_alarm = 5
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [var.alarm_topic]
  # And once more when it is back.
  ok_actions = [var.alarm_topic]

  # A missing minute counts as 0. Without this, CloudWatch looks further back for a minute
  # that has a value, and an old sign of life keeps the alarm calm for longer.
  metric_query {
    id          = "filled"
    expression  = "FILL(beats, 0)"
    label       = "Heartbeat"
    return_data = true
  }
  metric_query {
    id = "beats"
    metric {
      namespace   = "ktrader/tape"
      metric_name = "Heartbeat"
      dimensions  = { Node = each.key }
      period      = 60
      stat        = "Sum"
    }
  }
}

# Kalshi refuses a channel or many markets, a connection is nearly full, or a stream of the
# perpetual futures is silent: `refusals` in apps/tape/watch.go. Its own alarm: the one above
# has to stay free for a machine that stops.
resource "aws_cloudwatch_metric_alarm" "tape_incomplete" {
  for_each            = var.alarm_topic == "" ? {} : local.nodes
  alarm_name          = "ktrader-tape-${each.key}-incomplete"
  alarm_description   = "Recorder ${each.key} does not get everything from Kalshi, or soon will not: its health page says what. The rest is recorded. See \"When a recorder is silent\" in terraform/README.md."
  namespace           = "ktrader/tape"
  metric_name         = "Incomplete"
  dimensions          = { Node = each.key }
  period              = 60
  statistic           = "Sum"
  evaluation_periods  = 10
  datapoints_to_alarm = 5
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarm_topic]
  ok_actions          = [var.alarm_topic]
}

output "tape_nodes" {
  value = { for name, node in aws_instance.tape : name => node.id }
}
