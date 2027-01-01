# The recorder of Kraken and Bitstamp: `tape coins` in apps/tape. It reads public feeds and has no key of anybody.
# Any change of a list below, or of the commit, replaces the machine: a gap of a few minutes.
locals {
  region = "us-east-2"
  # The version of apps/tape that the machine builds. .github/checks/tape-coins-commit.sh tries it against coins.sh.tpl.
  commit = "e11545c6e4115848efed4e9fd4e3c6ba618796fa"
}

# Every price that is free: one connection and one stream for each pair, spelled as the exchange spells it.
# "The coins" in apps/tape/README.md. Kraken's socket says BTC and DOGE where its REST says XBT and XDG.
# The lists are variables only so that tests/market.tftest.hcl can name other ones: nothing else sets them,
# and the defaults are what runs.
variable "kraken_pairs" {
  description = "The pairs of Kraken that the recorder holds, one connection each. A change replaces the machine."
  type        = list(string)
  default = [
    # The nine coins that Kalshi has markets on.
    "BTC/USD", "ETH/USD", "SOL/USD", "XRP/USD", "DOGE/USD", "HYPE/USD", "BNB/USD", "ZEC/USD", "NEAR/USD",
    # Gold, as two tokens.
    "PAXG/USD", "XAUT/USD",
    # Every pair of two currencies that Kraken has.
    "EUR/USD", "GBP/USD", "AUD/USD", "USD/JPY", "USD/CHF", "USD/CAD",
    "EUR/GBP", "EUR/JPY", "EUR/CHF", "EUR/CAD", "EUR/AUD", "AUD/JPY",
  ]
}

variable "bitstamp_pairs" {
  description = "The pairs of Bitstamp that the recorder holds, one connection each. A change replaces the machine."
  type        = list(string)
  default = [
    "btcusd", "ethusd", "solusd", "xrpusd", "dogeusd", "hypeusd", "bnbusd", "zecusd", "nearusd",
    "paxgusd", "eurusd", "gbpusd",
  ]
}

# Connections that share every stock and fund that Kraken lists as a token, some hundred pairs with little
# trade. The recorder reads the list itself, so a new token needs no change here. Another number moves pairs
# between the streams `kraken-tokens-NN`. 0: no tokens.
variable "kraken_token_connections" {
  description = "How many connections share all of Kraken's tokens. A change replaces the machine."
  type        = number
  default     = 8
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
  ami = data.aws_ssm_parameter.linux.value
  # 4 GB. The recorder held 1.4 GB with these lists: each of its 44 streams compresses with a window of its
  # own (zstd in apps/tape/segment.go). coins.sh.tpl tells Go to stay under 3 GB.
  instance_type          = "t4g.medium"
  subnet_id              = data.aws_subnet.public.id
  vpc_security_group_ids = [data.aws_security_group.outbound_only.id]
  iam_instance_profile   = aws_iam_instance_profile.coins.name

  user_data_replace_on_change = true
  user_data = templatefile("${path.module}/coins.sh.tpl", {
    commit                   = local.commit
    bucket                   = aws_s3_bucket.market.id
    region                   = local.region
    kraken_pairs             = join(",", var.kraken_pairs)
    bitstamp_pairs           = join(",", var.bitstamp_pairs)
    kraken_token_connections = var.kraken_token_connections
    heartbeat                = file("${path.module}/../platform/tape-heartbeat.sh")
  })

  # A burst of trades must not slow it down. AWS bills the extra processor time, about $0.04 an hour of a core.
  credit_specification {
    cpu_credits = "unlimited"
  }
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  # Holds several days of files when the bucket does not answer.
  root_block_device {
    volume_type = "gp3"
    volume_size = 60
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
    # The recorder ends with code 78 on a pair that is misspelt or named twice and when it has nothing to
    # record, and the old machine is gone by then.
    precondition {
      condition = (
        alltrue([for pair in var.kraken_pairs : can(regex("^[A-Za-z0-9.]+/[A-Z0-9]+$", pair))]) &&
        alltrue([for pair in var.bitstamp_pairs : can(regex("^[a-z0-9]+$", pair))]) &&
        length(distinct(var.kraken_pairs)) == length(var.kraken_pairs) &&
        length(distinct(var.bitstamp_pairs)) == length(var.bitstamp_pairs)
      )
      error_message = "Spell a pair as its exchange does, once: BTC/USD for Kraken, btcusd for Bitstamp. readCoinSettings in apps/tape/coins.go has the rule."
    }
    precondition {
      condition = (
        var.kraken_token_connections >= 0 && var.kraken_token_connections <= 99 &&
        floor(var.kraken_token_connections) == var.kraken_token_connections &&
        length(var.kraken_pairs) + length(var.bitstamp_pairs) + var.kraken_token_connections > 0
      )
      error_message = "The recorder needs a pair or a connection for Kraken's tokens, and takes 0 to 99 of those connections. readCoinSettings in apps/tape/coins.go has the rule."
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

# The machine records, but not every pair. tape-heartbeat.sh sends `Incomplete` while /health/complete says so.
resource "aws_cloudwatch_metric_alarm" "coins_incomplete" {
  count               = var.alarm_topic == "" ? 0 : 1
  alarm_name          = "ktrader-coins-incomplete"
  alarm_description   = "The recorder of Kraken and Bitstamp does not record every pair: an exchange refuses one, a whole book does not come, or Kraken's list of tokens cannot be read. Its page /health/complete names it. The rest is recorded. See \"The coins\" in apps/tape/README.md."
  namespace           = "ktrader/tape"
  metric_name         = "Incomplete"
  dimensions          = { Node = "coins" }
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

output "machine" {
  value = aws_instance.coins.id
}
