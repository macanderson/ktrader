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
