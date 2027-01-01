# Who may ask the lake, and as which login. `lake ask` (apps/lake/ask) starts one of two documents of
# Session Manager. Each runs one fixed program as the user of one login, so the role decides the login:
# a role with the policy `ktrader-lake-ask-author` reads as `author`, one with `ktrader-lake-ask-judge`
# as `judge`. Nothing here gives a policy to anybody: README.md, "Who may ask".
locals {
  askers = toset(["author", "judge"])
}

resource "aws_ssm_document" "ask" {
  for_each        = local.askers
  name            = "ktrader-lake-ask-${each.key}"
  document_type   = "Session"
  document_format = "JSON"
  # One text for AWS and for the test that runs it without AWS: apps/lake/ask/ask.test.mjs.
  content = templatefile("${path.module}/../../../apps/lake/ask/session.json.tpl", { login = each.key })
}

data "aws_iam_policy_document" "ask" {
  for_each = local.askers
  # This machine with this document, and nothing else. A session without a document would be a shell of a
  # user who may become root, and root reads every password: the condition refuses a start that names none.
  statement {
    actions = ["ssm:StartSession"]
    resources = [
      aws_instance.lake.arn,
      "arn:aws:ssm:${local.region}:${local.account}:document/ktrader-lake-ask-${each.key}",
    ]
    condition {
      test     = "BoolIfExists"
      variable = "ssm:SessionDocumentAccessCheck"
      values   = ["true"]
    }
  }
  # The channel of the asker's own session, and its end.
  statement {
    actions   = ["ssmmessages:OpenDataChannel"]
    resources = ["arn:aws:ssm:*:*:session/*"]
    condition {
      test     = "StringEquals"
      variable = "ssm:resourceTag/aws:ssmmessages:session-id"
      values   = ["$${aws:userid}"]
    }
  }
  statement {
    actions   = ["ssm:TerminateSession", "ssm:ResumeSession"]
    resources = ["arn:aws:ssm:*:*:session/$${aws:userid}-*"]
  }
  # `lake ask` finds the machine by its name. AWS has no narrower form of this right.
  statement {
    actions   = ["ec2:DescribeInstances"]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "ask" {
  for_each    = local.askers
  name        = "ktrader-lake-ask-${each.key}"
  description = "Ask the lake's ClickHouse as its login ${each.key}, with lake ask of apps/lake/ask. No shell and no other machine."
  policy      = data.aws_iam_policy_document.ask[each.key].json
}

output "ask_policies" {
  description = "Attach one to a role: it then asks the lake as that login."
  value       = { for login, policy in aws_iam_policy.ask : login => policy.arn }
}
