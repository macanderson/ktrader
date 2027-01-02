# HTTPS for the server without a port that is open to the internet: CloudFront reaches it
# inside the network. It passes everything on and keeps nothing.
resource "aws_cloudfront_vpc_origin" "stella" {
  vpc_origin_endpoint_config {
    # A name of its own for each machine: a new one is made before the old one goes.
    name                   = "ktrader-stella-${aws_instance.stella.id}"
    arn                    = aws_instance.stella.arn
    http_port              = 8090
    https_port             = 443
    origin_protocol_policy = "http-only"
    origin_ssl_protocols {
      items    = ["TLSv1.2"]
      quantity = 1
    }
  }
  lifecycle {
    create_before_destroy = true
    replace_triggered_by  = [aws_instance.stella.id]
  }
}

data "aws_cloudfront_cache_policy" "none" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "all" {
  name = "Managed-AllViewerExceptHostHeader"
}

resource "aws_cloudfront_distribution" "stella" {
  comment         = "Stella's server: terraform/live/stella"
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2and3"
  price_class     = "PriceClass_100"
  aliases         = [local.host]

  origin {
    origin_id   = "stella"
    domain_name = aws_instance.stella.private_dns
    vpc_origin_config {
      vpc_origin_id = aws_cloudfront_vpc_origin.stella.id
      # How long an answer may be silent. apps/stella/src/door.ts writes a line every 15 seconds.
      origin_read_timeout      = 60
      origin_keepalive_timeout = 30
    }
  }

  default_cache_behavior {
    target_origin_id         = "stella"
    viewer_protocol_policy   = "https-only"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = data.aws_cloudfront_cache_policy.none.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all.id
    # Events have to arrive one by one.
    compress = false
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.stella.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

# CloudFront reads certificates from this region only.
resource "aws_acm_certificate" "stella" {
  region            = "us-east-1"
  domain_name       = local.host
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

locals {
  proof = one(aws_acm_certificate.stella.domain_validation_options)
}

# AWS asks for this record again at every renewal, so it stays.
resource "vercel_dns_record" "certificate" {
  domain = local.domain
  name   = trimsuffix(trimsuffix(local.proof.resource_record_name, "."), ".${local.domain}")
  type   = local.proof.resource_record_type
  value  = local.proof.resource_record_value
  ttl    = 60
}

resource "aws_acm_certificate_validation" "stella" {
  region          = "us-east-1"
  certificate_arn = aws_acm_certificate.stella.arn
  depends_on      = [vercel_dns_record.certificate]
}

resource "vercel_dns_record" "host" {
  domain = local.domain
  name   = trimsuffix(local.host, ".${local.domain}")
  type   = "CNAME"
  value  = "${aws_cloudfront_distribution.stella.domain_name}."
  ttl    = 60
}
