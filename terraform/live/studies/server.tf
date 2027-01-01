data "aws_iam_policy_document" "ec2" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "studies" {
  name               = local.name
  assume_role_policy = data.aws_iam_policy_document.ec2.json
}

resource "aws_iam_role_policy_attachment" "sessions" {
  role       = aws_iam_role.studies.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "studies" {
  statement {
    # register.sh writes.
    actions   = ["ssm:GetParameter", "ssm:PutParameter"]
    resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter${local.parameters}/*"]
  }
  statement {
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = [local.name]
    }
  }
  # AWS's own policy for sessions allows every parameter, the bot's keys among them.
  statement {
    effect        = "Deny"
    actions       = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"]
    not_resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter${local.parameters}/*"]
  }
}

resource "aws_iam_role_policy" "studies" {
  name   = "studies"
  role   = aws_iam_role.studies.id
  policy = data.aws_iam_policy_document.studies.json
}

resource "aws_iam_instance_profile" "studies" {
  name = local.name
  role = aws_iam_role.studies.name
}

data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id"
}

# Nothing on it has to last: a changed file makes the machine anew, and the runs of that moment fail.
resource "aws_instance" "studies" {
  ami                                  = data.aws_ssm_parameter.ubuntu.value
  instance_type                        = local.type
  subnet_id                            = aws_subnet.public.id
  vpc_security_group_ids               = [aws_security_group.studies.id]
  iam_instance_profile                 = aws_iam_instance_profile.studies.name
  ebs_optimized                        = true
  instance_initiated_shutdown_behavior = "stop"
  user_data_replace_on_change          = true
  user_data_base64 = base64gzip(templatefile("${path.module}/boot.sh.tpl", {
    files      = { for name in fileset("${path.module}/machine", "*") : name => filebase64("${path.module}/machine/${name}") }
    region     = local.region
    parameters = local.parameters
    metrics    = local.name
    slots      = local.slots
  }))

  # A study is in a container, one hop further than the machine: it gets no rights of the machine.
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
    instance_metadata_tags      = "enabled"
  }
  root_block_device {
    volume_type = "gp3"
    volume_size = 200
    throughput  = 250
    encrypted   = true
  }
  tags = { Name = local.name }

  lifecycle {
    # `wanted` is the time of the last call for a study (waker.tf).
    ignore_changes = [ami, tags["wanted"], tags_all["wanted"]]
  }
  depends_on = [
    aws_iam_role_policy.studies,
    aws_iam_role_policy_attachment.sessions,
    aws_route_table_association.public,
    aws_vpc_security_group_egress_rule.all,
  ]
}
