# The mails that sign somebody in and invite them: Amazon SES, from one address of ktrader's domain.
# A new account of SES is in its sandbox and sends only to addresses that were proven there. README.md, "Mail".
locals {
  # MAIL_FROM below /ktrader/web has to be this address, with or without a name in front.
  mail_from = "hello@${local.domain}"
  # Where mails that cannot be delivered go back to. A name of its own, so that the domain itself needs no mail server.
  mail_returns = "mail"
}

resource "aws_sesv2_email_identity" "domain" {
  email_identity = local.domain
  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

# Proves that the domain is ours, and signs every mail.
resource "vercel_dns_record" "mail_signature" {
  count  = 3
  domain = local.domain
  name   = "${aws_sesv2_email_identity.domain.dkim_signing_attributes[0].tokens[count.index]}._domainkey"
  type   = "CNAME"
  value  = "${aws_sesv2_email_identity.domain.dkim_signing_attributes[0].tokens[count.index]}.dkim.amazonses.com."
  ttl    = 60
}

resource "aws_sesv2_email_identity_mail_from_attributes" "domain" {
  email_identity         = aws_sesv2_email_identity.domain.email_identity
  mail_from_domain       = "${local.mail_returns}.${local.domain}"
  behavior_on_mx_failure = "USE_DEFAULT_VALUE"
  depends_on             = [vercel_dns_record.mail_returns, vercel_dns_record.mail_senders]
}

resource "vercel_dns_record" "mail_returns" {
  domain      = local.domain
  name        = local.mail_returns
  type        = "MX"
  value       = "feedback-smtp.${local.region}.amazonses.com."
  mx_priority = 10
  ttl         = 60
}

resource "vercel_dns_record" "mail_senders" {
  domain = local.domain
  name   = local.mail_returns
  type   = "TXT"
  value  = "v=spf1 include:amazonses.com ~all"
  ttl    = 60
}

# What another mail server does with a mail that only says that it is from us.
resource "vercel_dns_record" "mail_rule" {
  domain = local.domain
  name   = "_dmarc"
  type   = "TXT"
  value  = "v=DMARC1; p=quarantine;"
  ttl    = 60
}

data "aws_iam_policy_document" "mail" {
  statement {
    actions = ["ses:SendEmail"]
    # In the sandbox SES asks for the right on the address that gets the mail as well.
    resources = ["arn:aws:ses:${local.region}:${local.account}:identity/*"]
    condition {
      test     = "StringEquals"
      variable = "ses:FromAddress"
      values   = [local.mail_from]
    }
  }
}

resource "aws_iam_role_policy" "mail" {
  name   = "mail"
  role   = aws_iam_role.backend.id
  policy = data.aws_iam_policy_document.mail.json
}

output "mail_from" {
  value = local.mail_from
}
