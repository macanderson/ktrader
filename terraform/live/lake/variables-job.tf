# The nightly job that keeps the tallies of the variables (packages/live/src/variables/nightly.ts): a workflow of
# ktrader-data on its branch main. It reads the lake as `judge`, because `author` gets no row of the last weeks, and
# saves sums of whole days where a bot can read them. The role of the judge itself stays without any bucket.
data "aws_iam_policy_document" "variables_trust" {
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
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = [local.runner]
    }
  }
}

data "aws_iam_policy_document" "variables" {
  statement {
    actions   = ["s3:GetObject"]
    resources = [for name in ["lake/health.json", "variables/*"] : "arn:aws:s3:::${local.documents}/${name}"]
  }
  # Not the settings: a person or an agent says what is kept.
  statement {
    actions   = ["s3:PutObject"]
    resources = [for name in ["variables/status.json", "variables/tallies/*"] : "arn:aws:s3:::${local.documents}/${name}"]
  }
  # Names only. Without it S3 answers "denied" and not "not there" for a tally that is still to be made.
  statement {
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::${local.documents}"]
  }
}

resource "aws_iam_role" "variables" {
  name               = "ktrader-lake-variables"
  description        = "Reads the lake as judge and keeps the tallies of the variables in the app's documents. For the workflow Variables of ktrader-data."
  assume_role_policy = data.aws_iam_policy_document.variables_trust.json
  # A first run over many days takes its time.
  max_session_duration = 21600
}

resource "aws_iam_role_policy_attachment" "variables_ask" {
  role       = aws_iam_role.variables.name
  policy_arn = aws_iam_policy.ask["judge"].arn
}

resource "aws_iam_role_policy" "variables" {
  name   = "documents"
  role   = aws_iam_role.variables.name
  policy = data.aws_iam_policy_document.variables.json
}

output "variables_role" {
  description = "VARIABLES_ROLE of the workflow Variables in ktrader-data."
  value       = aws_iam_role.variables.arn
}
