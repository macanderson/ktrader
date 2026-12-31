# The network of terraform/live/platform. It is only read here.
data "aws_vpc" "main" {
  tags = { Name = "ktrader" }
}

data "aws_subnet" "a" {
  vpc_id = data.aws_vpc.main.id
  tags   = { Name = "ktrader-public-a" }
}

# A machine that may ask the database is put into this group.
resource "aws_security_group" "clients" {
  name        = "ktrader-database-clients"
  description = "May ask the database"
  vpc_id      = data.aws_vpc.main.id
}

resource "aws_security_group" "database" {
  name        = "ktrader-database"
  description = "Postgres, for its clients only. Sign in through Session Manager"
  vpc_id      = data.aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "postgres" {
  security_group_id            = aws_security_group.database.id
  description                  = "Postgres"
  referenced_security_group_id = aws_security_group.clients.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

# 80: Ubuntu's own packages, which are signed. 5432: the copy from Neon. Take that one away
# when the move is over.
resource "aws_vpc_security_group_egress_rule" "out" {
  for_each          = toset(["80", "443", "5432"])
  security_group_id = aws_security_group.database.id
  ip_protocol       = "tcp"
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = tonumber(each.key)
  to_port           = tonumber(each.key)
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

resource "aws_iam_role" "database" {
  name               = "ktrader-database"
  assume_role_policy = data.aws_iam_policy_document.ec2.json
}

resource "aws_iam_role_policy_attachment" "sessions" {
  role       = aws_iam_role.database.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "database" {
  statement {
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.this["backups"].arn]
  }
  # No right to delete a version: whoever takes the machine over cannot destroy the backups.
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this["backups"].arn}/postgres/*"]
  }
  statement {
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.this["backups"].arn}/neon/*"]
  }
  statement {
    actions   = ["ssm:GetParameter", "ssm:PutParameter"]
    resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter${local.parameters}/*"]
  }
  statement {
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = ["ktrader/database"]
    }
  }
  # AWS's own policy for sessions allows every parameter, the bot's keys among them.
  statement {
    effect        = "Deny"
    actions       = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"]
    not_resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter${local.parameters}/*"]
  }
}

resource "aws_iam_role_policy" "database" {
  name   = "database"
  role   = aws_iam_role.database.id
  policy = data.aws_iam_policy_document.database.json
}

resource "aws_iam_instance_profile" "database" {
  name = "ktrader-database"
  role = aws_iam_role.database.name
}

data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id"
}

# The database itself. It outlives the machine.
resource "aws_ebs_volume" "database" {
  availability_zone = data.aws_subnet.a.availability_zone
  type              = "gp3"
  size              = 100
  iops              = 6000
  throughput        = 250
  encrypted         = true
  tags              = { Name = "ktrader-database" }
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_instance" "database" {
  ami                     = data.aws_ssm_parameter.ubuntu.value
  instance_type           = "m8g.xlarge"
  subnet_id               = data.aws_subnet.a.id
  vpc_security_group_ids  = [aws_security_group.database.id]
  iam_instance_profile    = aws_iam_instance_profile.database.name
  ebs_optimized           = true
  disable_api_termination = true

  user_data = templatefile("${path.module}/boot.sh.tpl", {
    commit  = local.commit
    volume  = replace(aws_ebs_volume.database.id, "-", "")
    region  = local.region
    bucket  = aws_s3_bucket.this["backups"].id
    address = local.address
  })

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  # A fault of Amazon's hardware moves the machine to another one by itself.
  maintenance_options {
    auto_recovery = "default"
  }
  root_block_device {
    volume_type = "gp3"
    volume_size = 30
    encrypted   = true
  }
  tags = { Name = "ktrader-database" }

  lifecycle {
    # Both count for a new machine only.
    ignore_changes = [ami, user_data]
  }
  depends_on = [
    aws_iam_role_policy.database,
    aws_iam_role_policy_attachment.sessions,
    aws_vpc_security_group_egress_rule.out,
  ]
}

resource "aws_volume_attachment" "database" {
  device_name                    = "/dev/sdf"
  volume_id                      = aws_ebs_volume.database.id
  instance_id                    = aws_instance.database.id
  stop_instance_before_detaching = true
}

# One name for clients, so that a new machine changes nothing for them. The certificate has it too.
locals {
  address = "db.ktrader.internal"
}

resource "aws_route53_zone" "internal" {
  name = "ktrader.internal"
  vpc {
    vpc_id = data.aws_vpc.main.id
  }
  # The bot's network is added in bot.tf.
  lifecycle {
    ignore_changes = [vpc]
  }
}

resource "aws_route53_record" "database" {
  zone_id = aws_route53_zone.internal.id
  name    = local.address
  type    = "A"
  ttl     = 60
  records = [aws_instance.database.private_ip]
}

# Silence is the alarm, so it also goes off when the whole machine is gone.
resource "aws_cloudwatch_metric_alarm" "unwell" {
  count               = var.alarm_topic == "" ? 0 : 1
  alarm_name          = "ktrader-database-unwell"
  alarm_description   = "The database or its backups were not well for ten of the last fifteen minutes. See \"When it is unwell\" in terraform/live/data/README.md."
  evaluation_periods  = 15
  datapoints_to_alarm = 10
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [var.alarm_topic]
  ok_actions          = [var.alarm_topic]

  # A missing minute counts as 0, like in terraform/live/platform/tape.tf.
  metric_query {
    id          = "filled"
    expression  = "FILL(beats, 0)"
    label       = "Heartbeat"
    return_data = true
  }
  metric_query {
    id = "beats"
    metric {
      namespace   = "ktrader/database"
      metric_name = "Heartbeat"
      period      = 60
      stat        = "Sum"
    }
  }
}

output "machine" {
  value = aws_instance.database.id
}

output "backups" {
  value = aws_s3_bucket.this["backups"].id
}
