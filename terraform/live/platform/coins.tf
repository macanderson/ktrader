# What each recorder of tape.tf holds beside Kalshi: `tape coins` in apps/tape, started by coins.sh.tpl. Public feeds,
# without a key. It writes to the bucket of ../market below `live/v1/node=<a|b>/`.
# ../market/coins.tf is the one machine that did this before. Once these two have run for a week it goes: until then a
# pair that is added here is added there too, or not recorded twice.
locals {
  # Made in ../market, which has the lock on deleting it.
  market_bucket = "ktrader-market-${local.account}"
  market_arn    = "arn:aws:s3:::${local.market_bucket}"
}

# Every price that is free: one connection and one stream for each pair, spelled as the exchange spells it.
# "The coins" in apps/tape/README.md. Kraken's socket says BTC and DOGE where its REST says XBT and XDG.
# The lists are variables only so that tests/tape.tftest.hcl can name other ones: nothing else sets them,
# and the defaults are what runs.
variable "kraken_pairs" {
  description = "The pairs of Kraken that the recorder holds, one connection each. A change replaces the machines: up.mjs."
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
  description = "The pairs of Bitstamp that the recorder holds, one connection each. A change replaces the machines: up.mjs."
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
  description = "How many connections share all of Kraken's tokens. A change replaces the machines: up.mjs."
  type        = number
  default     = 8
}

# Coinbase: whole books, every change of them in batches of 50 ms, and every trade. Free to use: ADR 0013.
variable "coinbase_pairs" {
  description = "The pairs of Coinbase's spot exchange that the recorder holds, one connection each. A change replaces the machines: up.mjs."
  type        = list(string)
  default     = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD", "DOGE-USD", "HYPE-USD"]
}

# Bitcoin's US future that runs to 2030, where most of that trade is.
variable "coinbase_futures" {
  description = "The US futures of Coinbase that the recorder holds, one connection each. A change replaces the machines: up.mjs."
  type        = list(string)
  default     = ["BIP-20DEC30-CDE"]
}

# As `tape_silent` and `tape_incomplete` in tape.tf, for the second recorder of each machine.
resource "aws_cloudwatch_metric_alarm" "coins_silent" {
  for_each            = var.alarm_topic == "" ? {} : local.nodes
  alarm_name          = "ktrader-coins-${each.key}-silent"
  alarm_description   = "Recorder ${each.key} of Kraken, Bitstamp and Coinbase was not well for ten of the last fifteen minutes. The other one records. If both say so, data is being lost now. See \"When a recorder is silent\" in terraform/README.md."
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
      dimensions  = { Node = "coins-${each.key}" }
      period      = 60
      stat        = "Sum"
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "coins_incomplete" {
  for_each            = var.alarm_topic == "" ? {} : local.nodes
  alarm_name          = "ktrader-coins-${each.key}-incomplete"
  alarm_description   = "Recorder ${each.key} of Kraken, Bitstamp and Coinbase does not record every pair. Its page /health/complete on port 8789 names it. The rest is recorded. See \"The coins\" in apps/tape/README.md."
  namespace           = "ktrader/tape"
  metric_name         = "Incomplete"
  dimensions          = { Node = "coins-${each.key}" }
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
