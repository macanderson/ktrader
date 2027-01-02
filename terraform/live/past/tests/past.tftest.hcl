# The machine that walks through Kalshi's past, planned against a made-up AWS: `terraform test`. It needs no account.
mock_provider "aws" {
  # A made-up policy is no JSON, and the roles refuse that.
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
}

variables {
  commit = "0123456789abcdef0123456789abcdef01234567"
}

run "the_walks_leave_out_no_day_and_take_none_twice" {
  command = plan
  assert {
    # Each walk for trades begins on the day on which the one before ends.
    condition = (
      sort([for walk in values(var.walks) : walk.from if !walk.candles])[0] == "2021-06-01" &&
      setsubtract([for walk in values(var.walks) : walk.from if !walk.candles], [for walk in values(var.walks) : walk.to if !walk.candles]) == toset(["2021-06-01"]) &&
      setsubtract([for walk in values(var.walks) : walk.to if !walk.candles], [for walk in values(var.walks) : walk.from if !walk.candles]) == toset(["2026-12-06"]) &&
      length(distinct([for walk in values(var.walks) : walk.from if !walk.candles])) == length([for walk in values(var.walks) : walk if !walk.candles])
    )
    error_message = "The walks for trades have to cover every day from June 2021, Kalshi's first, to 5 December 2026, once each."
  }
  assert {
    # A day's candles are asked for the markets with a stored trade.
    condition = alltrue(flatten([
      for walk in values(var.walks) : [
        for name, trades in var.walks : contains(walk.after, name) if !trades.candles && tonumber(replace(trades.from, "-", "")) < tonumber(replace(walk.to, "-", "")) && tonumber(replace(trades.to, "-", "")) > tonumber(replace(walk.from, "-", ""))
      ] if walk.candles
    ]))
    error_message = "A walk for candles has to wait for every walk that stores trades of its days."
  }
}

run "the_units_are_given_the_walks" {
  command = plan
  assert {
    condition     = alltrue([for walk in values(var.walks) : contains(walk.leave_out, "KXMVE") if walk.candles])
    error_message = "A walk for candles leaves out the combos (KXMVE). With them one busy day takes days, and the year never ends."
  }
  assert {
    condition = alltrue(flatten([
      for name, walk in var.walks : [
        for line in ["PAST_NAME=${name}", "PAST_FROM=${walk.from}", "PAST_TO=${walk.to}", "PAST_TOKENS=${walk.tokens}", "PAST_CANDLE_LEAVE_OUT=${join(",", walk.leave_out)}\n", "PAST_AFTER=${join(",", walk.after)}"] :
        strcontains(split("\nX\n", split("/etc/ktrader-past/${name}.env <<'X'\n", aws_instance.past.user_data)[1])[0], line)
      ]
    ]))
    error_message = "A walk's file below /etc/ktrader-past has other settings than `walks`."
  }
  assert {
    condition = (
      length(regexall("PAST_CANDLE_DAYS=0\nPAST_ONLY_CANDLES=no\n", aws_instance.past.user_data)) == length([for walk in values(var.walks) : walk if !walk.candles]) &&
      length(regexall("PAST_CANDLE_DAYS=730\nPAST_ONLY_CANDLES=yes\n", aws_instance.past.user_data)) == length([for walk in values(var.walks) : walk if walk.candles])
    )
    error_message = "A walk fetches trades or candles. One that did both would keep its trades waiting for the candles."
  }
  assert {
    condition = (
      strcontains(aws_instance.past.user_data, "ktrader.git ${var.commit}\n") &&
      alltrue([for name in keys(var.walks) : strcontains(aws_instance.past.user_data, " ktrader-past@${name} ")]) &&
      strcontains(aws_instance.past.user_data, "systemctl enable --now --no-block ktrader-past@")
    )
    error_message = "The first boot has to build the commit and start every walk without waiting for one."
  }
}

run "the_machine_reads_and_writes_the_raw_rest_files_only" {
  command = plan
  assert {
    condition = toset(flatten([
      for s in data.aws_iam_policy_document.past.statement : [for a in s.actions : [for r in s.resources : "${a} ${r}"]] if s.effect != "Deny"
      ])) == toset([
      "s3:GetObject arn:aws:s3:::ktrader-market-123456789012/rest/v1/*",
      "s3:PutObject arn:aws:s3:::ktrader-market-123456789012/rest/v1/*",
      "s3:ListBucket arn:aws:s3:::ktrader-market-123456789012",
      "cloudwatch:PutMetricData *",
    ])
    error_message = "The role may hold these four rights only. Without ListBucket S3 says \"denied\" for a file that is not there, and no walk begins."
  }
  assert {
    condition = anytrue([
      for s in data.aws_iam_policy_document.past.statement :
      s.effect == "Deny" && contains(s.actions, "ssm:GetParameter") && contains(s.actions, "ssm:GetParameters") && contains(s.resources, "*")
    ])
    error_message = "AWS's policy for sessions allows every parameter, the bot's keys among them. It needs this refusal."
  }
  assert {
    condition = (
      one(aws_instance.past.metadata_options).http_tokens == "required" &&
      one(aws_instance.past.metadata_options).http_put_response_hop_limit == 1 &&
      one(aws_instance.past.root_block_device).encrypted &&
      data.aws_security_group.outbound_only.name == "ktrader-outbound-only"
    )
    error_message = "The role's keys are for the machine alone, and nothing outside reaches it."
  }
}

run "the_owner_hears_when_it_stands_still_and_when_it_has_ended" {
  command = plan
  variables {
    alarm_topic = "arn:aws:sns:us-east-2:123456789012:alarms"
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.silent[0].alarm_actions == toset([var.alarm_topic]) &&
      aws_cloudwatch_metric_alarm.silent[0].treat_missing_data == "breaching"
    )
    error_message = "Silence of the walks has to mail the owner."
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.finished[0].alarm_actions == toset([var.alarm_topic]) &&
      aws_cloudwatch_metric_alarm.finished[0].treat_missing_data == "notBreaching" &&
      aws_cloudwatch_metric_alarm.finished[0].metric_name == "Finished"
    )
    error_message = "The end has to mail the owner, and only the end."
  }
}

# Raw files have no seal, so a day that is kept shut must not be fetched at all.
run "a_day_that_is_kept_shut_stops_the_plan" {
  command = plan
  variables {
    walks = { "trades-2612" = { from = "2026-12-06", to = "2026-12-07", tokens = 10, candles = false, after = [] } }
  }
  expect_failures = [aws_instance.past]
}

run "more_tokens_than_kalshi_gives_stop_the_plan" {
  command = plan
  variables {
    walks = {
      "one" = { from = "2026-01-01", to = "2026-02-01", tokens = 100, candles = false, after = [] }
      "two" = { from = "2026-02-01", to = "2026-03-01", tokens = 100, candles = false, after = [] }
    }
  }
  expect_failures = [aws_instance.past]
}

run "walks_that_follow_each_other_may_each_take_all_tokens" {
  command = plan
  variables {
    walks = {
      "one" = { from = "2026-01-01", to = "2026-02-01", tokens = 180, candles = false, after = [] }
      "two" = { from = "2026-01-01", to = "2026-02-01", tokens = 180, candles = true, after = ["one"] }
    }
  }
  assert {
    condition     = strcontains(aws_instance.past.user_data, "PAST_TOKENS=180\n")
    error_message = "Two walks that never run together were counted together."
  }
}

run "a_walk_that_waits_for_nobody_stops_the_plan" {
  command = plan
  variables {
    walks = { "one" = { from = "2026-01-01", to = "2026-02-01", tokens = 10, candles = true, after = ["none"] } }
  }
  expect_failures = [aws_instance.past]
}
