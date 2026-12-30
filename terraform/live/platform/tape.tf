locals {
  # Each node records everything, on 8 cores. Two zones, so that no single failure leaves
  # a gap. `commit` is the version of apps/tape that the machine builds.
  nodes = {
    a = { zone = "a", type = "c8g.2xlarge", commit = "65cc99f4fa9eeae39dffc66e2e435ce4f5118d7d" }
    b = { zone = "b", type = "c8g.2xlarge", commit = "65cc99f4fa9eeae39dffc66e2e435ce4f5118d7d" }
  }
}

resource "aws_s3_bucket" "tape" {
  bucket = "ktrader-tape-${local.account}"
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "tape" {
  bucket                  = aws_s3_bucket.tape.id
  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = true
  restrict_public_buckets = true
}

# An overwritten or deleted file can be brought back.
resource "aws_s3_bucket_versioning" "tape" {
  bucket = aws_s3_bucket.tape.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "tape" {
  bucket = aws_s3_bucket.tape.id
  rule {
    id     = "cheaper-after-a-month"
    status = "Enabled"
    filter {
      prefix = "tape/"
    }
    # Same speed to read, a sixth of the price to keep.
    transition {
      days          = 30
      storage_class = "GLACIER_IR"
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 2
    }
  }
}

data "aws_iam_policy_document" "ec2" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "tape" {
  for_each           = local.nodes
  name               = "ktrader-tape-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.ec2.json
}

resource "aws_iam_role_policy_attachment" "tape_sessions" {
  for_each   = local.nodes
  role       = aws_iam_role.tape[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "tape" {
  for_each = local.nodes
  statement {
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.tape.arn}/tape/v1/node=${each.key}/*"]
  }
  statement {
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter/ktrader/recorder/KALSHI_*"]
  }
  # CloudWatch has no narrower resource for this. The condition is what limits it.
  statement {
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = ["ktrader/tape"]
    }
  }
  # AWS's own policy for sessions allows every parameter, the bot's keys among them.
  statement {
    effect        = "Deny"
    actions       = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"]
    not_resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter/ktrader/recorder/KALSHI_*"]
  }
}

resource "aws_iam_role_policy" "tape" {
  for_each = local.nodes
  name     = "tape"
  role     = aws_iam_role.tape[each.key].id
  policy   = data.aws_iam_policy_document.tape[each.key].json
}

resource "aws_iam_instance_profile" "tape" {
  for_each = local.nodes
  name     = "ktrader-tape-${each.key}"
  role     = aws_iam_role.tape[each.key].name
}

data "aws_ssm_parameter" "linux" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

resource "aws_instance" "tape" {
  for_each               = local.nodes
  ami                    = data.aws_ssm_parameter.linux.value
  instance_type          = each.value.type
  subnet_id              = aws_subnet.public[each.value.zone].id
  vpc_security_group_ids = [aws_security_group.outbound_only.id]
  iam_instance_profile   = aws_iam_instance_profile.tape[each.key].name
  ebs_optimized          = true

  user_data_replace_on_change = true
  user_data = templatefile("${path.module}/tape.sh.tpl", {
    node   = each.key
    commit = each.value.commit
    bucket = aws_s3_bucket.tape.id
    region = local.region
  })

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  # Holds about a day of files when the bucket does not answer.
  root_block_device {
    volume_type = "gp3"
    volume_size = 100
    encrypted   = true
  }
  tags = { Name = "ktrader-tape-${each.key}" }

  lifecycle {
    # A new image of the system must not replace a machine that records.
    ignore_changes = [ami]
    precondition {
      condition     = can(regex("^[0-9a-f]{40}$", each.value.commit))
      error_message = "commit must be the full id of a commit on GitHub."
    }
  }
  depends_on = [
    aws_iam_role_policy.tape,
    aws_iam_role_policy_attachment.tape_sessions,
    aws_route_table_association.public,
  ]
}

output "tape_nodes" {
  value = { for name, node in aws_instance.tape : name => node.id }
}
