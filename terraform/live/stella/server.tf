data "aws_iam_policy_document" "ec2" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "stella" {
  name               = "ktrader-stella"
  assume_role_policy = data.aws_iam_policy_document.ec2.json
}

resource "aws_iam_role_policy_attachment" "sessions" {
  role       = aws_iam_role.stella.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "stella" {
  statement {
    actions   = ["ssm:GetParameter", "ssm:GetParametersByPath"]
    resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter${local.parameters}", "arn:aws:ssm:${local.region}:${local.account}:parameter${local.parameters}/*"]
  }
  statement {
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = ["ktrader/stella"]
    }
  }
  # AWS's own policy for sessions allows every parameter, the bot's keys among them.
  statement {
    effect        = "Deny"
    actions       = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"]
    not_resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter${local.parameters}", "arn:aws:ssm:${local.region}:${local.account}:parameter${local.parameters}/*"]
  }
}

resource "aws_iam_role_policy" "stella" {
  name   = "stella"
  role   = aws_iam_role.stella.id
  policy = data.aws_iam_policy_document.stella.json
}

resource "aws_iam_instance_profile" "stella" {
  name = "ktrader-stella"
  role = aws_iam_role.stella.name
}

# Ubuntu, because Stella's program needs a newer C library than Amazon Linux has.
data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id"
}

# What outlives the machine: the sessions, what Stella remembers of them, and the checkouts.
resource "aws_ebs_volume" "work" {
  availability_zone = local.zone
  type              = "gp3"
  size              = 100
  encrypted         = true
  tags              = { Name = "ktrader-stella-work" }
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_instance" "stella" {
  ami                    = data.aws_ssm_parameter.ubuntu.value
  instance_type          = "t4g.xlarge"
  subnet_id              = aws_subnet.public.id
  vpc_security_group_ids = [aws_security_group.stella.id]
  iam_instance_profile   = aws_iam_instance_profile.stella.name
  ebs_optimized          = true
  user_data = templatefile("${path.module}/boot.sh.tpl", {
    commit     = local.commit
    region     = local.region
    parameters = local.parameters
    volume     = replace(aws_ebs_volume.work.id, "-", "")
  })

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  root_block_device {
    volume_type = "gp3"
    volume_size = 40
    encrypted   = true
  }
  tags = { Name = "ktrader-stella" }

  lifecycle {
    # Both count for a new machine only. One that runs is updated in place: CloudFront takes
    # no other machine for a private origin that is in use.
    ignore_changes = [ami, user_data]
  }
  depends_on = [
    aws_iam_role_policy.stella,
    aws_iam_role_policy_attachment.sessions,
    aws_route_table_association.public,
    aws_vpc_security_group_egress_rule.all,
    aws_ssm_parameter.token,
    aws_ssm_parameter.key,
    aws_ssm_parameter.commit,
  ]
}

resource "aws_volume_attachment" "work" {
  device_name                    = "/dev/sdf"
  volume_id                      = aws_ebs_volume.work.id
  instance_id                    = aws_instance.stella.id
  stop_instance_before_detaching = true
}
