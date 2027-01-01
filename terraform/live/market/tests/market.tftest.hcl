# The files, planned against a made-up AWS: `terraform test`. It needs no account.
mock_provider "aws" {
  # A made-up policy is no JSON, and the bucket refuses that.
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  # The machine's first boot names the bucket. Known at the plan, so that the tests below can read what the
  # recorder's unit is given.
  mock_resource "aws_s3_bucket" {
    override_during = plan
    defaults        = { id = "ktrader-market-made-up" }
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
  assert {
    # Incomplete is sent only while something is missing. Were silence a breach, the alarm would ring for good.
    condition     = aws_cloudwatch_metric_alarm.coins_incomplete[0].treat_missing_data == "notBreaching"
    error_message = "No Incomplete means that every pair is recorded, so missing data must not ring coins_incomplete."
  }
  assert {
    # apps/tape/coins.go (`tokenList.wait`) counts on this: a list of tokens that fails for a minute mails nobody.
    condition = (
      aws_cloudwatch_metric_alarm.coins_incomplete[0].period == 60 &&
      aws_cloudwatch_metric_alarm.coins_incomplete[0].evaluation_periods == 10 &&
      aws_cloudwatch_metric_alarm.coins_incomplete[0].datapoints_to_alarm == 5
    )
    error_message = "coins_incomplete has to ring when a pair is missing for five of ten minutes, neither sooner nor later."
  }
}

# The spec of 31 December 2026: every price that is free, on both exchanges, and all of Kraken's tokens.
# Read from the unit that coins.sh.tpl writes for the machine, which is all that the recorder gets.
# The lists are compared whole, so a pair that is added to coins.tf has to be added here, and none can leave unseen.
run "the_recorder_is_given_every_pair" {
  command = plan
  assert {
    condition = toset(split(",", try(regex("\nEnvironment=TAPE_KRAKEN_PAIRS=([^\n]*)\n", aws_instance.coins.user_data)[0], ""))) == toset([
      "BTC/USD", "ETH/USD", "SOL/USD", "XRP/USD", "DOGE/USD", "HYPE/USD", "BNB/USD", "ZEC/USD", "NEAR/USD",
      "PAXG/USD", "XAUT/USD", "EUR/USD", "GBP/USD", "AUD/USD", "USD/JPY", "USD/CHF", "USD/CAD",
      "EUR/GBP", "EUR/JPY", "EUR/CHF", "EUR/CAD", "EUR/AUD", "AUD/JPY",
    ])
    error_message = "The recorder's unit has other pairs of Kraken than this test: the list in coins.tf, or TAPE_KRAKEN_PAIRS in coins.sh.tpl."
  }
  assert {
    condition = toset(split(",", try(regex("\nEnvironment=TAPE_BITSTAMP_PAIRS=([^\n]*)\n", aws_instance.coins.user_data)[0], ""))) == toset([
      "btcusd", "ethusd", "solusd", "xrpusd", "dogeusd", "hypeusd", "bnbusd", "zecusd", "nearusd", "paxgusd", "eurusd", "gbpusd",
    ])
    error_message = "The recorder's unit has other pairs of Bitstamp than this test: the list in coins.tf, or TAPE_BITSTAMP_PAIRS in coins.sh.tpl."
  }
  assert {
    # Kraken's socket refuses the names of its REST API for these two.
    condition     = !strcontains(aws_instance.coins.user_data, "XDG/USD") && !strcontains(aws_instance.coins.user_data, "XBT/USD")
    error_message = "Kraken's WebSocket v2 says DOGE/USD and BTC/USD."
  }
  assert {
    condition     = tonumber(try(regex("\nEnvironment=TAPE_KRAKEN_TOKEN_CONNECTIONS=([0-9]+)\n", aws_instance.coins.user_data)[0], "0")) > 0
    error_message = "Without a connection for them, no stock or fund of Kraken is recorded: TAPE_KRAKEN_TOKEN_CONNECTIONS in the recorder's unit."
  }
  assert {
    condition     = strcontains(aws_instance.coins.user_data, "\nExecStart=/usr/local/bin/ktrader-tape coins\n")
    error_message = "The unit has to start `tape coins`."
  }
}

# The unit follows the lists, whatever they are, and names nothing else.
run "the_unit_names_exactly_the_pairs_of_the_lists" {
  command = plan
  variables {
    kraken_pairs             = ["BTC/USD", "BRK.Bx/USD"]
    bitstamp_pairs           = []
    kraken_token_connections = 3
  }
  assert {
    condition = alltrue([
      for line in ["TAPE_KRAKEN_PAIRS=BTC/USD,BRK.Bx/USD", "TAPE_BITSTAMP_PAIRS=", "TAPE_KRAKEN_TOKEN_CONNECTIONS=3"] :
      strcontains(aws_instance.coins.user_data, "\nEnvironment=${line}\n")
    ])
    error_message = "The recorder's unit does not name the pairs of the lists as readCoinSettings in apps/tape/coins.go reads them."
  }
}

# The recorder ends with code 78 on each of these, after the old machine is gone. So the plan has to stop.
run "a_pair_that_kraken_spells_otherwise_stops_the_plan" {
  command = plan
  variables {
    kraken_pairs = ["BTC/USD", "ETHUSD"]
  }
  expect_failures = [aws_instance.coins]
}

run "a_pair_that_bitstamp_spells_otherwise_stops_the_plan" {
  command = plan
  variables {
    bitstamp_pairs = ["btcusd", "eth/usd"]
  }
  expect_failures = [aws_instance.coins]
}

run "a_pair_of_kraken_that_is_named_twice_stops_the_plan" {
  command = plan
  variables {
    kraken_pairs = ["BTC/USD", "ETH/USD", "BTC/USD"]
  }
  expect_failures = [aws_instance.coins]
}

run "a_pair_of_bitstamp_that_is_named_twice_stops_the_plan" {
  command = plan
  variables {
    bitstamp_pairs = ["btcusd", "btcusd"]
  }
  expect_failures = [aws_instance.coins]
}

run "a_recorder_with_nothing_to_record_stops_the_plan" {
  command = plan
  variables {
    kraken_pairs             = []
    bitstamp_pairs           = []
    kraken_token_connections = 0
  }
  expect_failures = [aws_instance.coins]
}

run "more_token_connections_than_the_recorder_takes_stop_the_plan" {
  command = plan
  variables {
    kraken_token_connections = 100
  }
  expect_failures = [aws_instance.coins]
}
