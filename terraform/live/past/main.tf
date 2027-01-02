# The machine that fetches what Kalshi still gives of the past: every trade, and one-minute candles
# (apps/lake/past). It writes to `rest/v1/` of the market bucket, where the lake's loader looks for it.
# A root of its own, so that an apply here cannot touch a recorder, the bot or the database. The machine
# keeps nothing that the bucket does not have, so it can be replaced or destroyed at any time.
# README.md has the switch-on, the order of the work and the cost.
terraform {
  required_version = "~> 1.17"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
  # run.sh adds the bucket.
  backend "s3" {
    key          = "past.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-2"
  default_tags {
    tags = { project = "ktrader", source = "terraform/live/past" }
  }
}

data "aws_caller_identity" "this" {}

variable "commit" {
  description = "The commit of main on GitHub whose apps/lake/past the machine builds. before.sh takes the newest one that changed that folder. Another one replaces the machine, and the walks go on where they were."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{40}$", var.commit))
    error_message = "commit must be the full id of a commit on GitHub."
  }
}

variable "alarm_topic" {
  description = "The topic that mails the owner when the walks stand still, and when they have ended. run.sh looks it up. Empty: no alarm."
  type        = string
  default     = ""
}

# Each walk has a part of the past and a part of Kalshi's 200 tokens a second of this address. One walk asks
# page after page and gets about 3.5 pages of 1,000 trades a second, 35 tokens, so several side by side are
# what makes it fast. The parts hold about as many trades each: nearly all were made in 2026.
# A walk waits until those in `after` have ended. Names and days of a walk that has begun never change: its
# document in the bucket goes by the name and knows its first day. More past is a new line.
variable "walks" {
  description = "The walks. Only tests/past.tftest.hcl names other ones: the defaults are what runs."
  type = map(object({
    from    = string
    to      = string
    tokens  = number
    candles = bool
    after   = list(string)
    # Beginnings of tickers whose candles are not asked.
    leave_out = optional(list(string), [])
  }))
  default = {
    "trades-2021" = { from = "2021-06-01", to = "2025-12-01", tokens = 16, candles = false, after = [] }
    "trades-2512" = { from = "2025-12-01", to = "2026-06-15", tokens = 36, candles = false, after = [] }
    "trades-2606" = { from = "2026-06-15", to = "2026-09-15", tokens = 36, candles = false, after = [] }
    "trades-2609" = { from = "2026-09-15", to = "2026-11-01", tokens = 36, candles = false, after = [] }
    "trades-2611" = { from = "2026-11-01", to = "2026-12-06", tokens = 36, candles = false, after = [] }
    # Candles are asked market by market, for the markets with a stored trade. KXMVE are the combos: 97 of 100
    # markets of 25 October 2026, with two trades each. With them that day alone takes a week ("How long candles
    # take" in apps/lake/past/README.md). Their trades are stored all the same.
    "candles-2512" = {
      from  = "2025-12-01", to = "2026-12-06", tokens = 180, candles = true,
      after = ["trades-2021", "trades-2512", "trades-2606", "trades-2609", "trades-2611"], leave_out = ["KXMVE"]
    }
  }
}

locals {
  region = "us-east-2"
  # Made in ../market, and only its name is used here.
  bucket = "ktrader-market-${data.aws_caller_identity.this.account_id}"
  # Bitcoin's short markets are kept shut from this day on until the January test has run (AGENTS.md of
  # macanderson/ktrader-data). Raw files have no seal of their own, so nothing of these days is fetched. The
  # recorders have every trade since 30 December 2026.
  shut_from = "2026-12-06"
  # What walks that can run side by side may spend together. Kalshi gives an address 200 a second.
  tokens = 180
}

# The network is made in ../platform. Read here, never changed. The machine gets an address of its own, and
# Kalshi counts requests without a key by address: neither the bots nor the recorders notice it.
data "aws_subnet" "public" {
  tags = { Name = "ktrader-public-a" }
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

data "aws_iam_policy_document" "past" {
  # The files of the walks, and their documents.
  statement {
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["arn:aws:s3:::${local.bucket}/rest/v1/*"]
  }
  # Without it S3 answers "denied" and not "no such file" for a file that is not there, and no walk could
  # begin. Not narrowed by prefix: that condition does not hold for a question about one file.
  statement {
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::${local.bucket}"]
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

resource "aws_iam_role" "past" {
  name               = "ktrader-past"
  assume_role_policy = data.aws_iam_policy_document.ec2.json
}

resource "aws_iam_role_policy" "past" {
  name   = "past"
  role   = aws_iam_role.past.id
  policy = data.aws_iam_policy_document.past.json
}

resource "aws_iam_role_policy_attachment" "sessions" {
  role       = aws_iam_role.past.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "past" {
  name = "ktrader-past"
  role = aws_iam_role.past.name
}

resource "aws_instance" "past" {
  ami = data.aws_ssm_parameter.linux.value
  # 4 GB: each walk remembers the id of every trade of the hour it is in, and a busy hour has over a million.
  instance_type          = "t4g.medium"
  subnet_id              = data.aws_subnet.public.id
  vpc_security_group_ids = [data.aws_security_group.outbound_only.id]
  iam_instance_profile   = aws_iam_instance_profile.past.name

  user_data_replace_on_change = true
  user_data = templatefile("${path.module}/boot.sh.tpl", {
    commit    = var.commit
    bucket    = local.bucket
    region    = local.region
    walks     = var.walks
    wait      = file("${path.module}/wait.sh")
    heartbeat = file("${path.module}/heartbeat.sh")
  })

  # AWS bills processor time above the machine's share, about $0.04 an hour of a core.
  credit_specification {
    cpu_credits = "unlimited"
  }
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  root_block_device {
    volume_type = "gp3"
    volume_size = 30
    encrypted   = true
  }
  tags = { Name = "ktrader-past" }

  lifecycle {
    ignore_changes = [ami]
    precondition {
      condition     = alltrue([for walk in values(var.walks) : timecmp("${walk.to}T00:00:00Z", "${local.shut_from}T00:00:00Z") <= 0])
      error_message = "A walk ends after ${local.shut_from}. Those days hold Bitcoin markets that stay shut until the January test has run: its result is on main of macanderson/ktrader-data. Move shut_from in the pull request that names it."
    }
    precondition {
      condition = alltrue([
        for name, walk in var.walks : walk.tokens + sum(concat([0], [
          for other, its in var.walks : its.tokens if other != name && !contains(walk.after, other) && !contains(its.after, name)
        ])) <= local.tokens
      ])
      error_message = "Walks that can run side by side spend more than ${local.tokens} tokens a second together, of the 200 that Kalshi gives this address."
    }
    precondition {
      condition     = alltrue(flatten([for walk in values(var.walks) : [for other in walk.after : contains(keys(var.walks), other)]]))
      error_message = "A walk waits for one that is not there, so it would wait for ever."
    }
  }
  depends_on = [aws_iam_role_policy.past, aws_iam_role_policy_attachment.sessions]
}

# heartbeat.sh says every five minutes that no walk has failed or stands still. Silence is the alarm.
resource "aws_cloudwatch_metric_alarm" "silent" {
  count               = var.alarm_topic == "" ? 0 : 1
  alarm_name          = "ktrader-past-silent"
  alarm_description   = "The walk through Kalshi's past trades has failed or stands still. Nothing is lost: Kalshi keeps the past. See \"When it is silent\" in terraform/live/past/README.md."
  evaluation_periods  = 6
  datapoints_to_alarm = 5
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
      dimensions  = { Node = "past" }
      period      = 300
      stat        = "Sum"
    }
  }
}

# The machine costs money until somebody takes it away, so its end is told too.
resource "aws_cloudwatch_metric_alarm" "finished" {
  count               = var.alarm_topic == "" ? 0 : 1
  alarm_name          = "ktrader-past-finished"
  alarm_description   = "Every walk through Kalshi's past has ended, and the machine has nothing more to do. \"When it has ended\" in terraform/live/past/README.md says what to check and how to take it away."
  namespace           = "ktrader/tape"
  metric_name         = "Finished"
  dimensions          = { Node = "past" }
  period              = 300
  statistic           = "Sum"
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarm_topic]
}

output "machine" {
  value = aws_instance.past.id
}
