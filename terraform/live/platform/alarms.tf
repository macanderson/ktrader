# A message when a recorder stops recording, and another when it is back. The addresses
# are in Parameter Store and never in this repository. Each gets a link from AWS first,
# and nothing arrives there until somebody has opened it.
data "aws_ssm_parameter" "alarm_emails" {
  name = "/ktrader/alarm/emails"
}

locals {
  alarm_emails = toset(compact([for a in split(",", nonsensitive(data.aws_ssm_parameter.alarm_emails.value)) : trimspace(a)]))
}

resource "aws_sns_topic" "alarms" {
  name         = "ktrader-alarms"
  display_name = "ktrader alarm"
  lifecycle {
    precondition {
      condition     = length(local.alarm_emails) > 0
      error_message = "Put at least one address in the parameter /ktrader/alarm/emails."
    }
  }
}

resource "aws_sns_topic_subscription" "alarm" {
  for_each  = local.alarm_emails
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = each.key
}

# apps/tape/watch.go sends 1 each minute that a node records, and 0 when it does not. A
# minute without either counts as 0, so a machine that is gone rings too.
resource "aws_cloudwatch_metric_alarm" "tape" {
  for_each          = local.nodes
  alarm_name        = "ktrader-tape-${each.key}"
  alarm_description = "Recorder ${each.key} has not been recording for 5 of the last 10 minutes. If both recorders say so, data is being lost now. Look: aws ssm start-session --target ${aws_instance.tape[each.key].id}, then curl -s 127.0.0.1:8788/health"

  comparison_operator = "LessThanThreshold"
  threshold           = 1
  evaluation_periods  = 10
  datapoints_to_alarm = 5
  treat_missing_data  = "breaching"

  # Without FILL, CloudWatch looks further back for a minute with a value, and an old sign
  # of life keeps the alarm calm.
  metric_query {
    id          = "filled"
    expression  = "FILL(recording, 0)"
    label       = "Recording"
    return_data = true
  }
  metric_query {
    id = "recording"
    metric {
      namespace   = "ktrader/tape"
      metric_name = "Recording"
      dimensions  = { Node = each.key }
      period      = 60
      stat        = "Maximum"
    }
  }

  alarm_actions = [aws_sns_topic.alarms.arn]
  ok_actions    = [aws_sns_topic.alarms.arn]
}
