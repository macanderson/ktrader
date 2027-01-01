# Who may ask the lake, and as which login. `lake ask` (apps/lake/ask) starts one of two documents of
# Session Manager. Each runs one fixed program as the user of one login, so the role decides the login:
# a role with the policy `ktrader-lake-ask-author` reads as `author`, one with `ktrader-lake-ask-judge`
# as `judge`. Below are the two roles that have them: README.md, "Who may ask".
locals {
  askers = toset(["author", "judge"])
  # What GitHub says of a workflow's run on ktrader-data's main. With both ids, as GitHub writes it for every
  # repository made after 15 July 2026: another repository that one day has the same name does not pass.
  runner = "repo:macanderson@542881/ktrader-data@1514730454:ref:refs/heads/main"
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
  # The channel of the asker's own session, and its end. By the tag that AWS gives each session, because the id of
  # a role's session begins with the name that the caller chose and not with `aws:userid`.
  statement {
    actions   = ["ssmmessages:OpenDataChannel", "ssm:TerminateSession", "ssm:ResumeSession"]
    resources = ["arn:aws:ssm:*:*:session/*"]
    condition {
      test     = "StringEquals"
      variable = "ssm:resourceTag/aws:ssmmessages:session-id"
      values   = ["$${aws:userid}"]
    }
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

# Who may take each role. `author`: whoever has a right to take roles in this account, which no machine of
# ktrader has. `judge`: the runner of first readings, a workflow of ktrader-data from its branch main and from
# nowhere else, and the check of up.mjs under its own name. Whoever can take a role by that name runs this
# root and is root on the machine, so the name opens nothing new and only says in AWS's log what it was for.
data "aws_iam_policy_document" "ask_trust" {
  for_each = local.askers
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${local.account}:root"]
    }
    dynamic "condition" {
      for_each = each.key == "judge" ? ["ktrader-lake-check"] : []
      content {
        test     = "StringEquals"
        variable = "sts:RoleSessionName"
        values   = [condition.value]
      }
    }
  }
  dynamic "statement" {
    for_each = each.key == "judge" ? [local.runner] : []
    content {
      actions = ["sts:AssumeRoleWithWebIdentity"]
      principals {
        type        = "Federated"
        identifiers = ["arn:aws:iam::${local.account}:oidc-provider/token.actions.githubusercontent.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "token.actions.githubusercontent.com:aud"
        values   = ["sts.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "token.actions.githubusercontent.com:sub"
        values   = [statement.value]
      }
    }
  }
}

resource "aws_iam_role" "ask" {
  for_each             = local.askers
  name                 = "ktrader-lake-${each.key}"
  description          = "Asks the lake as its login ${each.key}, with lake ask of apps/lake/ask, and can do nothing else."
  assume_role_policy   = data.aws_iam_policy_document.ask_trust[each.key].json
  max_session_duration = 43200
}

resource "aws_iam_role_policy_attachment" "ask" {
  for_each   = local.askers
  role       = aws_iam_role.ask[each.key].name
  policy_arn = aws_iam_policy.ask[each.key].arn
}

output "ask_roles" {
  description = "Take one with `aws sts assume-role`, or in a workflow of ktrader-data on main: it then asks the lake as that login."
  value       = { for login, role in aws_iam_role.ask : login => role.arn }
}
