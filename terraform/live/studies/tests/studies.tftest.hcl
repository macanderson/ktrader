# The machine of the studies, planned against a made-up AWS: `terraform test`. It needs no account.
mock_provider "aws" {
  # A made-up policy is no JSON, and the roles refuse that.
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
}

run "a_study_gets_none_of_our_rights" {
  command = plan
  assert {
    condition = (
      one(aws_instance.studies.metadata_options).http_tokens == "required" &&
      one(aws_instance.studies.metadata_options).http_put_response_hop_limit == 1 &&
      strcontains(file("${path.module}/machine/wall.sh"), "169.254.0.0/16") &&
      strcontains(file("${path.module}/machine/studies-slot@.service"), "Requires=studies-wall.service") &&
      !strcontains(file("${path.module}/machine/slot.sh"), "--privileged") &&
      !strcontains(file("${path.module}/machine/slot.sh"), "docker.sock")
    )
    error_message = "A container that reaches the machine's rights could read the keys of the runners."
  }
  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.studies.statement :
      alltrue([for r in s.resources : r == "arn:aws:ssm:us-east-2:123456789012:parameter/ktrader/studies/*"])
      if s.effect != "Deny" && anytrue([for a in s.actions : startswith(a, "ssm:")])
    ])
    error_message = "The machine may read only what is below /ktrader/studies."
  }
  assert {
    condition = anytrue([
      for s in data.aws_iam_policy_document.studies.statement :
      s.effect == "Deny" && contains(s.actions, "ssm:GetParameter") && contains(s.actions, "ssm:GetParameters") &&
      alltrue([for r in s.not_resources : r == "arn:aws:ssm:us-east-2:123456789012:parameter/ktrader/studies/*"])
    ])
    error_message = "AWS's policy for sessions allows every parameter, the bot's keys among them. It needs this refusal."
  }
}

run "github_may_only_wake_this_machine" {
  command = plan
  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.waker.statement :
      alltrue([for a in s.actions : contains(["ec2:DescribeInstances", "ec2:StartInstances", "ec2:CreateTags"], a)])
    ])
    error_message = "A run of the workflow wakes the machine and does nothing else in AWS."
  }
  assert {
    condition = anytrue([
      for c in one(data.aws_iam_policy_document.github.statement).condition :
      endswith(c.variable, ":sub") && alltrue([for v in c.values : startswith(v, "repo:macanderson@542881/ktrader-data@1514730454:")])
    ])
    error_message = "Without this condition any repository on GitHub could take the role."
  }
}

run "it_costs_nothing_while_it_rests" {
  command = plan
  assert {
    condition     = aws_instance.studies.instance_initiated_shutdown_behavior == "stop"
    error_message = "idle.sh switches the machine off from inside. Anything but stop would delete it."
  }
  assert {
    condition     = local.slots * 2 == tonumber(regex("^m7a\\.([0-9]+)xlarge$", local.type)[0]) * 4
    error_message = "slot.sh gives each slot two cores of its own."
  }
  # AWS takes 16 KB.
  assert {
    condition     = length(aws_instance.studies.user_data_base64) < 16384 * 4 / 3
    error_message = "The files under machine/ no longer fit into what AWS hands to a new machine."
  }
}
