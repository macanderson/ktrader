# The way in from the internet. The app's own lock decides who gets an answer.
# A load balancer and not CloudFront: that gives up on an answer that is silent for minutes.
data "aws_vpc" "main" {
  tags = { Name = "ktrader" }
}

data "aws_subnet" "public" {
  for_each = toset(["a", "b"])
  vpc_id   = data.aws_vpc.main.id
  tags     = { Name = "ktrader-public-${each.key}" }
}

resource "aws_security_group" "door" {
  name        = "ktrader-backend-door"
  description = "HTTPS from everywhere, for the load balancer of the backend"
  vpc_id      = data.aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "https" {
  security_group_id = aws_security_group.door.id
  ip_protocol       = "tcp"
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_security_group_egress_rule" "to_the_app" {
  security_group_id            = aws_security_group.door.id
  referenced_security_group_id = aws_security_group.backend.id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
}

resource "aws_lb" "backend" {
  name                       = "ktrader-backend"
  load_balancer_type         = "application"
  security_groups            = [aws_security_group.door.id]
  subnets                    = [for subnet in data.aws_subnet.public : subnet.id]
  idle_timeout               = local.silence
  drop_invalid_header_fields = true
  enable_deletion_protection = true
}

resource "aws_lb_target_group" "backend" {
  name     = "ktrader-backend"
  vpc_id   = data.aws_vpc.main.id
  port     = local.port
  protocol = "HTTP"
  # A stream ends when its machine goes. The page connects again by itself.
  deregistration_delay = 60
  health_check {
    # Needs no session, no database and no store, so a fault there does not take both machines away.
    path                = "/sign-in"
    matcher             = "200"
    interval            = 10
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_target_group_attachment" "backend" {
  for_each         = aws_instance.backend
  target_group_arn = aws_lb_target_group.backend.arn
  target_id        = each.value.id
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.backend.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = aws_acm_certificate_validation.backend.certificate_arn
  # Whoever asks by another name, or by the address alone, gets nothing.
  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
    }
  }
}

resource "aws_lb_listener_rule" "hosts" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 10
  condition {
    host_header {
      values = values(local.hosts)
    }
  }
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.backend.arn
  }
}

# The domain names who may make certificates for it: Vercel's three. Amazon's would be refused.
resource "vercel_dns_record" "amazon_may" {
  domain = local.domain
  name   = ""
  type   = "CAA"
  value  = "0 issue \"amazon.com\""
  ttl    = 60
}

resource "aws_acm_certificate" "backend" {
  domain_name               = local.hosts.api
  subject_alternative_names = [local.hosts.mcp]
  validation_method         = "DNS"
  lifecycle {
    create_before_destroy = true
  }
  depends_on = [vercel_dns_record.amazon_may]
}

locals {
  # The names are known before the certificate is made, what AWS wants to see is not.
  proofs = {
    for key, host in local.hosts : key =>
    one([for option in aws_acm_certificate.backend.domain_validation_options : option if option.domain_name == host])
  }
}

# Vercel keeps the DNS of the domain. AWS asks for these records again at every renewal, so they stay.
resource "vercel_dns_record" "certificate" {
  for_each = local.hosts
  domain   = local.domain
  name     = trimsuffix(trimsuffix(local.proofs[each.key].resource_record_name, "."), ".${local.domain}")
  type     = local.proofs[each.key].resource_record_type
  value    = local.proofs[each.key].resource_record_value
  ttl      = 60
}

resource "aws_acm_certificate_validation" "backend" {
  certificate_arn = aws_acm_certificate.backend.arn
  depends_on      = [vercel_dns_record.certificate]
}

resource "vercel_dns_record" "hosts" {
  for_each = local.hosts
  domain   = local.domain
  name     = each.key
  type     = "CNAME"
  value    = "${aws_lb.backend.dns_name}."
  ttl      = 60
}

output "hosts" {
  value = local.hosts
}
