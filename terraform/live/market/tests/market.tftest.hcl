# The files, planned against a made-up AWS: `terraform test`. It needs no account.
mock_provider "aws" {
  # A made-up policy is no JSON, and the bucket refuses that.
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
}

run "nobody_outside_reads_the_market_data" {
  command = plan
  assert {
    condition = (
      aws_s3_bucket_public_access_block.market.block_public_acls &&
      aws_s3_bucket_public_access_block.market.ignore_public_acls &&
      aws_s3_bucket_public_access_block.market.block_public_policy &&
      aws_s3_bucket_public_access_block.market.restrict_public_buckets
    )
    error_message = "The price sources allow ktrader's own use only. The bucket has to stay private."
  }
}

run "the_owner_hears_when_the_recorder_is_silent" {
  command = plan
  variables {
    alarm_topic = "arn:aws:sns:us-east-2:123456789012:alarms"
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.coins_silent[0].alarm_actions == toset([var.alarm_topic]) &&
      aws_cloudwatch_metric_alarm.coins_silent[0].treat_missing_data == "breaching"
    )
    error_message = "Silence of the recorder has to mail the owner."
  }
}

run "the_owner_hears_when_a_pair_is_not_recorded" {
  command = plan
  variables {
    alarm_topic = "arn:aws:sns:us-east-2:123456789012:alarms"
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.coins_incomplete[0].alarm_actions == toset([var.alarm_topic]) &&
      aws_cloudwatch_metric_alarm.coins_incomplete[0].metric_name == "Incomplete" &&
      aws_cloudwatch_metric_alarm.coins_incomplete[0].dimensions == tomap({ Node = "coins" })
    )
    error_message = "A pair that an exchange refuses has to mail the owner: the machine sends Incomplete with Node=coins."
  }
}

# The spec of 31 December 2026: every price that is free, on both exchanges, and all of Kraken's tokens.
run "the_recorder_is_given_every_pair" {
  command = plan
  assert {
    condition = alltrue([
      for pair in ["BTC/USD", "ETH/USD", "SOL/USD", "XRP/USD", "DOGE/USD", "HYPE/USD", "BNB/USD", "ZEC/USD", "NEAR/USD",
      "PAXG/USD", "XAUT/USD", "EUR/USD", "GBP/USD", "AUD/USD", "USD/JPY", "USD/CHF", "USD/CAD", "EUR/GBP"] :
      contains(local.kraken_pairs, pair)
    ])
    error_message = "A pair of Kraken is gone from the list in coins.tf."
  }
  assert {
    condition = alltrue([
      for pair in ["btcusd", "ethusd", "solusd", "xrpusd", "dogeusd", "hypeusd", "bnbusd", "zecusd", "nearusd", "paxgusd", "eurusd", "gbpusd"] :
      contains(local.bitstamp_pairs, pair)
    ])
    error_message = "A pair of Bitstamp is gone from the list in coins.tf."
  }
  assert {
    # Kraken's socket refuses the names of its REST API for these two.
    condition     = !contains(local.kraken_pairs, "XDG/USD") && !contains(local.kraken_pairs, "XBT/USD")
    error_message = "Kraken's WebSocket v2 says DOGE/USD and BTC/USD."
  }
  assert {
    condition     = local.kraken_token_connections > 0
    error_message = "Without a connection for them, no stock or fund of Kraken is recorded."
  }
}
