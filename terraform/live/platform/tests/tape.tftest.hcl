# The recorders' files, planned against a made-up AWS: `terraform test`. It needs no account.
mock_provider "aws" {
  # A made-up policy is no JSON, and the roles refuse that.
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
}

run "a_silent_recorder_is_heard_of" {
  command = plan
  variables {
    alarm_topic = "arn:aws:sns:us-east-2:123456789012:alarms"
  }
  assert {
    condition = alltrue([
      for node in keys(local.nodes) : (
        aws_cloudwatch_metric_alarm.tape_silent[node].alarm_actions == toset([var.alarm_topic]) &&
        aws_cloudwatch_metric_alarm.tape_silent[node].ok_actions == toset([var.alarm_topic]) &&
        one(flatten([for q in aws_cloudwatch_metric_alarm.tape_silent[node].metric_query : [for m in q.metric : m.dimensions.Node]])) == node
      )
    ])
    error_message = "Each recorder needs an alarm on its own sign of life, sent to the owner."
  }
  assert {
    condition = alltrue([
      for node in keys(local.nodes) : (
        aws_cloudwatch_metric_alarm.tape_incomplete[node].alarm_actions == toset([var.alarm_topic]) &&
        aws_cloudwatch_metric_alarm.tape_incomplete[node].dimensions.Node == node
      )
    ])
    error_message = "A refusal by Kalshi needs an alarm of its own for each recorder."
  }
}

run "without_an_address_there_is_no_alarm" {
  command = plan
  assert {
    condition     = length(aws_cloudwatch_metric_alarm.tape_silent) + length(aws_cloudwatch_metric_alarm.tape_incomplete) == 0
    error_message = "An alarm that nobody gets only costs money."
  }
}

run "a_machine_sends_its_sign_of_life_and_buys_nothing" {
  command = plan
  override_resource {
    target          = aws_s3_bucket.tape
    override_during = plan
    values          = { id = "a-bucket" }
  }
  assert {
    condition = alltrue([
      for node, machine in aws_instance.tape : (
        strcontains(machine.user_data, file("${path.module}/tape-heartbeat.sh")) &&
        strcontains(machine.user_data, "\nEnvironment=TAPE_NODE=${node} AWS_REGION=us-east-2\nExecStart=/usr/local/bin/ktrader-tape-heartbeat\n") &&
        strcontains(machine.user_data, "systemctl enable --now ktrader-tape ktrader-tape-heartbeat.timer\n")
      )
    ])
    error_message = "The first boot has to install tape-heartbeat.sh with the machine's own name, and start its timer."
  }
  assert {
    condition = alltrue([
      for policy in data.aws_iam_policy_document.tape : anytrue([
        for s in policy.statement : contains(s.actions, "cloudwatch:PutMetricData") && one(s.condition).values == tolist(["ktrader/tape"])
      ])
    ])
    error_message = "Without this right no sign of life arrives."
  }
  # Amazon Linux has a group called "tape" already, and the first boot stopped at it.
  assert {
    condition = alltrue([
      for machine in aws_instance.tape :
      strcontains(machine.user_data, "nologin ktrader-tape\n") && !strcontains(machine.user_data, "\nUser=tape\n")
    ])
    error_message = "The recorder needs a user of its own whose name Amazon Linux does not have."
  }
  assert {
    condition     = alltrue([for machine in aws_instance.tape : strcontains(machine.user_data, "\nEnvironment=TAPE_PYTH=false\n")])
    error_message = "The Pyth feed costs $1,000 a month. Only the owner switches it on."
  }
}

# One service on two machines: both are given the same, and each writes below its own name.
run "both_machines_record_the_same" {
  command = plan
  override_resource {
    target          = aws_s3_bucket.tape
    override_during = plan
    values          = { id = "a-bucket" }
  }
  assert {
    condition = (
      length(aws_instance.tape) == 2 &&
      replace(replace(aws_instance.tape["a"].user_data, "TAPE_NODE=a ", ""), "TAPE_NODE=coins-a ", "") ==
      replace(replace(aws_instance.tape["b"].user_data, "TAPE_NODE=b ", ""), "TAPE_NODE=coins-b ", "")
    )
    error_message = "The machines may differ in their name alone, or one of them has what the other cannot fill."
  }
  assert {
    condition = alltrue([
      for node, machine in aws_instance.tape : alltrue([
        for line in [
          "TAPE_NODE=${node} TAPE_BUCKET=${local.market_bucket} AWS_REGION=us-east-2", "TAPE_HEALTH_PORT=8789",
          "TAPE_COINBASE_PAIRS=BTC-USD,ETH-USD,SOL-USD,XRP-USD,DOGE-USD,HYPE-USD", "TAPE_COINBASE_FUTURES=BIP-20DEC30-CDE",
          "TAPE_KRAKEN_PAIRS=${join(",", var.kraken_pairs)}", "TAPE_BITSTAMP_PAIRS=${join(",", var.bitstamp_pairs)}",
        ] : strcontains(machine.user_data, "\nEnvironment=${line}\n")
      ]) && strcontains(machine.user_data, "\nExecStart=/usr/local/bin/ktrader-tape coins\n")
    ])
    error_message = "Each machine needs the second recorder with every pair of coins.tf."
  }
  assert {
    # AWS takes 16 KB before it is packed.
    condition     = alltrue([for machine in aws_instance.tape : length(machine.user_data) < 16000])
    error_message = "The first boot is longer than AWS takes."
  }
  assert {
    condition = alltrue([
      for node, policy in data.aws_iam_policy_document.tape : anytrue([
        for s in policy.statement : toset(s.actions) == toset(["s3:PutObject"]) &&
        alltrue([for r in s.resources : strcontains(r, "/v1/node=${node}/*")]) && length(s.resources) == 2
      ])
    ])
    error_message = "A recorder writes below its own name in both buckets, and never into the files of the other."
  }
}

# Cheap storage by itself, and nothing is ever deleted.
run "old_files_get_cheap_and_stay" {
  command = plan
  assert {
    condition = alltrue([
      for rule in aws_s3_bucket_lifecycle_configuration.tape.rule :
      one(rule.transition).days == 3 && one(rule.transition).storage_class == "GLACIER_IR" && length(rule.expiration) == 0
    ])
    error_message = "Files of the tape move to the cheap class after three days, stay readable at once, and no rule deletes one."
  }
}

run "a_pair_that_coinbase_spells_otherwise_stops_the_plan" {
  command = plan
  variables {
    coinbase_pairs = ["BTC/USD"]
  }
  expect_failures = [aws_instance.tape]
}
