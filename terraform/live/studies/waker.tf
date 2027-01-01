# What the workflow Study of macanderson/ktrader-data may do here: wake this one machine. GitHub
# signs each run's claim to be one, so no key of AWS is saved there.
# An account has one door for GitHub's sign-in, and two roots use it. So neither holds it in its state:
# `live/lake/up.mjs` or the first step of README.md, "Apply", makes it.
locals {
  # With both ids, as in live/lake/ask.tf. Any branch, because a pull request rehearses the workflow.
  studies_of = "repo:macanderson@542881/ktrader-data@1514730454:*"
}

data "aws_iam_policy_document" "github" {
  statement {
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
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values   = [local.studies_of]
    }
  }
}

resource "aws_iam_role" "waker" {
  name                 = "${local.name}-waker"
  assume_role_policy   = data.aws_iam_policy_document.github.json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "waker" {
  statement {
    actions   = ["ec2:DescribeInstances"]
    resources = ["*"]
  }
  statement {
    actions   = ["ec2:StartInstances"]
    resources = [aws_instance.studies.arn]
  }
  # The tag `wanted` holds off the machine's own shutdown. No other tag may be set.
  statement {
    actions   = ["ec2:CreateTags"]
    resources = [aws_instance.studies.arn]
    condition {
      test     = "ForAllValues:StringEquals"
      variable = "aws:TagKeys"
      values   = ["wanted"]
    }
  }
}

resource "aws_iam_role_policy" "waker" {
  name   = "wake"
  role   = aws_iam_role.waker.id
  policy = data.aws_iam_policy_document.waker.json
}
