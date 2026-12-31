# The recorder of Kraken and Bitstamp: `tape coins` in apps/tape. It reads public feeds and has no key of anybody.
locals {
  region = "us-east-2"
  coins  = "BTC,ETH,SOL,XRP"
  # The version of apps/tape that the machine builds. Another one replaces the machine: a gap of a few minutes.
  commit = "99f5c533a436e2bc93089a7b6ac86eb0d971a59f"
}

# The network is made in ../platform. Read here, never changed.
data "aws_subnet" "public" {
  tags = { Name = "ktrader-public-c" }
}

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

data "aws_iam_policy_document" "coins" {
  statement {
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.market.arn}/live/v1/*"]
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
    effect    = "Deny"
    actions   = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"]
    resources = ["*"]
  }
}

resource "aws_iam_role" "coins" {
  name               = "ktrader-coins"
  assume_role_policy = data.aws_iam_policy_document.ec2.json
}

resource "aws_iam_role_policy" "coins" {
  name   = "coins"
  role   = aws_iam_role.coins.id
  policy = data.aws_iam_policy_document.coins.json
}

resource "aws_iam_role_policy_attachment" "sessions" {
  role       = aws_iam_role.coins.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "coins" {
  name = "ktrader-coins"
  role = aws_iam_role.coins.name
}

resource "aws_instance" "coins" {
  ami                    = data.aws_ssm_parameter.linux.value
  instance_type          = "t4g.small"
  subnet_id              = data.aws_subnet.public.id
  vpc_security_group_ids = [data.aws_security_group.outbound_only.id]
  iam_instance_profile   = aws_iam_instance_profile.coins.name

  user_data_replace_on_change = true
  user_data = templatefile("${path.module}/coins.sh.tpl", {
    commit    = local.commit
    bucket    = aws_s3_bucket.market.id
    region    = local.region
    coins     = local.coins
    heartbeat = file("${path.module}/../platform/tape-heartbeat.sh")
  })

  # A burst of trades must not slow it down. AWS bills the extra processor time, about $0.04 an hour of a core.
  credit_specification {
    cpu_credits = "unlimited"
  }
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  # Holds about three days of files when the bucket does not answer.
  root_block_device {
    volume_type = "gp3"
    volume_size = 30
    encrypted   = true
  }
  tags = { Name = "ktrader-coins" }

  lifecycle {
    # A new image of the system must not replace a machine that records.
    ignore_changes = [ami]
    precondition {
      condition     = can(regex("^[0-9a-f]{40}$", local.commit))
      error_message = "commit must be the full id of a commit on GitHub."
    }
  }
  depends_on = [aws_iam_role_policy.coins, aws_iam_role_policy_attachment.sessions]
}

# As for the recorders of Kalshi in ../platform/tape.tf: silence is the alarm.
resource "aws_cloudwatch_metric_alarm" "coins_silent" {
  count               = var.alarm_topic == "" ? 0 : 1
  alarm_name          = "ktrader-coins-silent"
  alarm_description   = "The recorder of Kraken's and Bitstamp's order books was not well for ten of the last fifteen minutes. What it misses cannot be had again for free. See \"The coins\" in apps/tape/README.md."
  evaluation_periods  = 15
  datapoints_to_alarm = 10
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [var.alarm_topic]
  ok_actions          = [var.alarm_topic]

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
      dimensions  = { Node = "coins" }
      period      = 60
      stat        = "Sum"
    }
  }
}

output "machine" {
  value = aws_instance.coins.id
}
