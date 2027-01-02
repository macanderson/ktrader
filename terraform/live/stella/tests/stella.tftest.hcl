# Stella's server, planned against a made-up AWS and Vercel: `terraform test`. It needs no account.
mock_provider "vercel" {}
mock_provider "aws" {
  # A made-up policy is no JSON, and the roles refuse that.
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
}

run "nothing_from_the_internet_reaches_the_machine" {
  command = plan
  assert {
    condition = (
      aws_vpc_security_group_ingress_rule.door.cidr_ipv4 == null &&
      aws_vpc_security_group_ingress_rule.door.cidr_ipv6 == null &&
      aws_vpc_security_group_ingress_rule.door.prefix_list_id == null
    )
    error_message = "Only this account's CloudFront may reach the machine."
  }
  assert {
    condition = alltrue([
      for port in [aws_vpc_security_group_ingress_rule.door.from_port, aws_vpc_security_group_ingress_rule.door.to_port, aws_cloudfront_vpc_origin.stella.vpc_origin_endpoint_config[0].http_port] :
      strcontains(file("${path.module}/../../../apps/stella/deploy/units/stella.service"), "CODING_PORT=${port} ")
    ])
    error_message = "The way in has to end at the outer door, CODING_PORT. The inner one asks for no token."
  }
  # AWS says so only when it makes them, halfway through an apply.
  assert {
    condition = alltrue([
      for text in [aws_security_group.stella.description, aws_vpc_security_group_ingress_rule.door.description] :
      can(regex("^[a-zA-Z0-9. _:/()#,@+=&;{}!$*\\[\\]-]{1,255}$", text))
    ])
    error_message = "AWS takes no other letters in what a security group says of itself, no apostrophe for example."
  }
  assert {
    condition     = one(aws_cloudfront_distribution.stella.default_cache_behavior).viewer_protocol_policy == "https-only"
    error_message = "The token must never travel without encryption."
  }
}

run "the_machine_reads_no_key_but_its_own" {
  command = plan
  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.stella.statement :
      alltrue([for r in s.resources : startswith(r, "arn:aws:ssm:us-east-2:123456789012:parameter/ktrader/stella")])
      if s.effect != "Deny" && anytrue([for a in s.actions : startswith(a, "ssm:")])
    ])
    error_message = "The machine may read only what is below /ktrader/stella."
  }
  assert {
    condition = anytrue([
      for s in data.aws_iam_policy_document.stella.statement :
      s.effect == "Deny" && contains(s.actions, "ssm:GetParameter") && contains(s.actions, "ssm:GetParameters") &&
      alltrue([for r in s.not_resources : startswith(r, "arn:aws:ssm:us-east-2:123456789012:parameter/ktrader/stella")])
    ])
    error_message = "AWS's policy for sessions allows every parameter, the bot's keys among them. It needs this refusal."
  }
  # A container or a session that got at the machine's own rights could read the keys.
  assert {
    condition = (
      one(aws_instance.stella.metadata_options).http_tokens == "required" &&
      one(aws_instance.stella.metadata_options).http_put_response_hop_limit == 1 &&
      strcontains(file("${path.module}/../../../apps/stella/deploy/units/stella.service"), "--uid-owner stella -j REJECT")
    )
    error_message = "The rights of the machine are for the server alone."
  }
}

run "the_first_boot_runs_the_set_up_of_the_named_version" {
  command = plan
  override_resource {
    target          = aws_ebs_volume.work
    override_during = plan
    values          = { id = "vol-0abc" }
  }
  assert {
    condition = (
      strcontains(aws_instance.stella.user_data, "ktrader.git ${local.commit}\n") &&
      strcontains(aws_instance.stella.user_data, "Elastic_Block_Store_vol0abc\n") &&
      strcontains(aws_instance.stella.user_data, "CODING_PARAMETERS=/ktrader/stella\n") &&
      endswith(aws_instance.stella.user_data, "\nexec apps/stella/deploy/install.sh\n")
    )
    error_message = "The first boot has to find its disk, its keys and its version."
  }
  assert {
    condition     = aws_ssm_parameter.commit.value == local.commit && aws_ssm_parameter.commit.name == "/ktrader/stella/COMMIT"
    error_message = "The machine looks here for a new version."
  }
}

run "a_silent_server_is_heard_of" {
  command = plan
  variables {
    alarm_topic = "arn:aws:sns:us-east-2:123456789012:alarms"
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.silent[0].alarm_actions == toset([var.alarm_topic]) && aws_cloudwatch_metric_alarm.silent[0].treat_missing_data == "breaching"
    error_message = "Silence has to ring."
  }
}

run "without_an_address_there_is_no_alarm" {
  command = plan
  assert {
    condition     = length(aws_cloudwatch_metric_alarm.silent) == 0
    error_message = "An alarm without an address mails nobody."
  }
}

run "the_server_has_its_name_in_the_domain" {
  command = plan
  assert {
    condition     = output.url == "https://stella.ktrader.app" && aws_cloudfront_distribution.stella.aliases == toset(["stella.ktrader.app"])
    error_message = "STELLA_URL of the web app is this name. CloudFront answers 403 to a name that is not among its aliases."
  }
  assert {
    condition     = aws_acm_certificate.stella.region == "us-east-1" && aws_acm_certificate.stella.domain_name == "stella.ktrader.app"
    error_message = "CloudFront takes only a certificate of us-east-1 that carries this very name."
  }
  assert {
    condition     = vercel_dns_record.host.domain == "ktrader.app" && vercel_dns_record.host.name == "stella" && vercel_dns_record.host.type == "CNAME"
    error_message = "Without this record the name leads to Vercel, which answers 404."
  }
}

# A name without an issued certificate is refused by CloudFront. A plan does not know either ARN yet, so this reads the file.
run "the_name_waits_for_its_certificate" {
  command = plan
  assert {
    condition     = can(regex("acm_certificate_arn += aws_acm_certificate_validation\\.stella\\.certificate_arn", file("${path.module}/door.tf")))
    error_message = "First the certificate, then the name: take the ARN from aws_acm_certificate_validation, which is there once AWS has issued it."
  }
}
