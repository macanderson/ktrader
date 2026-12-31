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
  aliases         = var.is_domain_ready ? [var.domain] : []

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
    cloudfront_default_certificate = !var.is_domain_ready
    acm_certificate_arn            = var.is_domain_ready ? aws_acm_certificate.stella[0].arn : null
    ssl_support_method             = var.is_domain_ready ? "sni-only" : null
    minimum_protocol_version       = var.is_domain_ready ? "TLSv1.2_2021" : null
  }
}

# CloudFront reads certificates from this region only.
resource "aws_acm_certificate" "stella" {
  count             = var.domain == "" ? 0 : 1
  region            = "us-east-1"
  domain_name       = var.domain
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}
