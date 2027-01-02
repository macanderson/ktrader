resource "aws_security_group" "backend" {
  name        = "ktrader-backend"
  description = "The backend: in only from its load balancer. Sign in through Session Manager"
  vpc_id      = data.aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "app" {
  security_group_id            = aws_security_group.backend.id
  referenced_security_group_id = aws_security_group.door.id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
}

# A job that somebody starts by hand runs on the one machine that does the jobs, whichever of the two
# the load balancer picked for the request.
resource "aws_vpc_security_group_ingress_rule" "each_other" {
  security_group_id            = aws_security_group.backend.id
  description                  = "The other machine of the backend, to start a job"
  referenced_security_group_id = aws_security_group.backend.id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
}

resource "aws_vpc_security_group_egress_rule" "each_other" {
  security_group_id            = aws_security_group.backend.id
  description                  = "The other machine of the backend, to start a job"
  referenced_security_group_id = aws_security_group.backend.id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
}

data "aws_route53_zone" "internal" {
  name   = "ktrader.internal"
  vpc_id = data.aws_vpc.main.id
}

resource "aws_route53_record" "jobs" {
  zone_id = data.aws_route53_zone.internal.zone_id
  name    = local.jobs_name
  type    = "A"
  ttl     = 60
  records = [aws_instance.backend[local.jobs_on].private_ip]
}

# 80: Ubuntu's own packages, which are signed. 443: Kalshi, the exchanges, the models, AWS.
resource "aws_vpc_security_group_egress_rule" "out" {
  for_each          = toset(["80", "443"])
  security_group_id = aws_security_group.backend.id
  ip_protocol       = "tcp"
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = tonumber(each.key)
  to_port           = tonumber(each.key)
}

# The group ktrader-database-clients only lets a machine in at the database. The way out is this rule:
# without it the app has no database.
data "aws_security_group" "database" {
  vpc_id = data.aws_vpc.main.id
  name   = "ktrader-database"
}

resource "aws_vpc_security_group_egress_rule" "database" {
  security_group_id            = aws_security_group.backend.id
  description                  = "Our own Postgres"
  referenced_security_group_id = data.aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

data "aws_security_group" "database_clients" {
  vpc_id = data.aws_vpc.main.id
  name   = "ktrader-database-clients"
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

resource "aws_iam_role" "backend" {
  name               = "ktrader-backend"
  assume_role_policy = data.aws_iam_policy_document.ec2.json
}

resource "aws_iam_role_policy_attachment" "sessions" {
  role       = aws_iam_role.backend.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

locals {
  documents = "arn:aws:s3:::ktrader-documents-${local.account}"
  readable = [
    "arn:aws:ssm:${local.region}:${local.account}:parameter${local.parameters}",
    "arn:aws:ssm:${local.region}:${local.account}:parameter${local.parameters}/*",
    "arn:aws:ssm:${local.region}:${local.account}:parameter/ktrader/database/CA",
  ]
}

data "aws_iam_policy_document" "backend" {
  statement {
    actions   = ["ssm:GetParameter", "ssm:GetParametersByPath"]
    resources = local.readable
  }
  # The documents, and no way to destroy a version of one: the bucket keeps what was overwritten.
  statement {
    actions   = ["s3:ListBucket"]
    resources = [local.documents]
  }
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${local.documents}/*"]
  }
  # AWS's own policy for sessions allows every parameter, the bot's keys among them.
  statement {
    effect        = "Deny"
    actions       = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"]
    not_resources = local.readable
  }
}

resource "aws_iam_role_policy" "backend" {
  name   = "backend"
  role   = aws_iam_role.backend.id
  policy = data.aws_iam_policy_document.backend.json
}

resource "aws_iam_instance_profile" "backend" {
  name = "ktrader-backend"
  role = aws_iam_role.backend.name
}

data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id"
}

# Nothing on them has to last: a machine can be made anew at any time.
resource "aws_instance" "backend" {
  for_each               = data.aws_subnet.public
  ami                    = data.aws_ssm_parameter.ubuntu.value
  instance_type          = "m8g.large"
  subnet_id              = each.value.id
  vpc_security_group_ids = [aws_security_group.backend.id, data.aws_security_group.database_clients.id]
  iam_instance_profile   = aws_iam_instance_profile.backend.name
  ebs_optimized          = true

  user_data = templatefile("${path.module}/boot.sh.tpl", {
    commit   = var.commit
    region   = local.region
    port     = local.port
    mcp_host = local.hosts.mcp
    jobs     = var.are_jobs_on && each.key == local.jobs_on ? "on" : "off"
    jobs_at  = each.key == local.jobs_on ? "" : "http://${local.jobs_name}:${local.port}"
  })

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  maintenance_options {
    auto_recovery = "default"
  }
  root_block_device {
    volume_type = "gp3"
    volume_size = 40
    encrypted   = true
  }
  tags = { Name = "ktrader-backend-${each.key}" }

  lifecycle {
    # These count for a new machine only. One that runs is updated in place: `ktrader-web update`.
    ignore_changes = [ami, user_data]
  }
  depends_on = [
    aws_iam_role_policy.backend,
    aws_iam_role_policy_attachment.sessions,
    aws_vpc_security_group_egress_rule.out,
  ]
}

resource "aws_cloudwatch_metric_alarm" "unwell" {
  for_each            = var.alarm_topic == "" ? toset([]) : toset(["one", "all"])
  alarm_name          = "ktrader-backend-${each.key == "all" ? "down" : "machine-unwell"}"
  alarm_description   = "${each.key == "all" ? "No machine" : "Only one machine"} of the backend answers. See \"When it is unwell\" in terraform/live/backend/README.md."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HealthyHostCount"
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = each.key == "all" ? 2 : 10
  threshold           = each.key == "all" ? 1 : 2
  comparison_operator = "LessThanThreshold"
  # The load balancer says nothing when it has no machine at all.
  treat_missing_data = "breaching"
  alarm_actions      = [var.alarm_topic]
  ok_actions         = [var.alarm_topic]
  dimensions = {
    LoadBalancer = aws_lb.backend.arn_suffix
    TargetGroup  = aws_lb_target_group.backend.arn_suffix
  }
}

output "machines" {
  value = { for key, machine in aws_instance.backend : key => machine.id }
}
