# The files, planned against a made-up AWS and Vercel: `terraform test`. It needs no account.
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

variables {
  commit = "0123456789abcdef0123456789abcdef01234567"
}

run "the_app_is_reached_only_through_the_load_balancer_with_tls" {
  command = plan
  assert {
    condition = (
      aws_vpc_security_group_ingress_rule.app.cidr_ipv4 == null &&
      aws_vpc_security_group_ingress_rule.app.cidr_ipv6 == null &&
      aws_vpc_security_group_ingress_rule.https.from_port == 443 &&
      aws_vpc_security_group_ingress_rule.https.to_port == 443
    )
    error_message = "With KTRADER_BALANCER=on the app believes the caller's address that the load balancer adds, so nobody else may reach its port."
  }
  assert {
    condition     = one(aws_lb_listener.https.default_action).type == "fixed-response"
    error_message = "Only the hosts of ktrader are passed on to the app."
  }
}

run "the_app_reaches_our_own_database_and_no_other" {
  command = plan
  assert {
    condition = (
      toset(keys(aws_vpc_security_group_egress_rule.out)) == toset(["80", "443"]) &&
      aws_vpc_security_group_egress_rule.database.cidr_ipv4 == null &&
      aws_vpc_security_group_egress_rule.database.from_port == 5432 &&
      aws_vpc_security_group_egress_rule.database.to_port == 5432
    )
    error_message = "Without the rule to the group ktrader-database the app has no database, and an open 5432 lets it send data to any."
  }
}

run "the_jobs_run_nowhere_until_someone_says_so" {
  command = plan
  assert {
    condition     = alltrue([for machine in aws_instance.backend : strcontains(machine.user_data, "KTRADER_JOBS=off")])
    error_message = "While Vercel runs the jobs, a new machine must not."
  }
}

run "the_jobs_never_run_on_two_machines" {
  command = plan
  variables {
    are_jobs_on = true
  }
  assert {
    condition     = length([for machine in aws_instance.backend : machine if strcontains(machine.user_data, "KTRADER_JOBS=on")]) == 1
    error_message = "Two machines that do the same job write over each other."
  }
}

run "a_job_started_by_hand_reaches_the_machine_of_the_jobs" {
  command = plan
  assert {
    condition = (
      strcontains(aws_instance.backend["b"].user_data, "KTRADER_ADDRESS=http://jobs.ktrader.internal:3000\n") &&
      !strcontains(aws_instance.backend["a"].user_data, "KTRADER_ADDRESS") &&
      aws_vpc_security_group_ingress_rule.each_other.cidr_ipv4 == null
    )
    error_message = "The machine without jobs has to ask the one with them, and only the two may ask each other."
  }
}

run "a_machine_reads_no_key_but_its_own_and_destroys_no_document" {
  command = plan
  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.backend.statement :
      alltrue([for r in s.resources : can(regex("parameter/ktrader/(web(/\\*)?|database/CA)$", r))])
      if s.effect != "Deny" && anytrue([for a in s.actions : startswith(a, "ssm:")])
    ])
    error_message = "A machine may read only what is below /ktrader/web, and the certificate of the database."
  }
  assert {
    condition = anytrue([
      for s in data.aws_iam_policy_document.backend.statement :
      s.effect == "Deny" && contains(s.actions, "ssm:GetParameter") && contains(s.actions, "ssm:GetParameters")
    ])
    error_message = "AWS's policy for sessions allows every parameter, the bot's keys among them. It needs this refusal."
  }
  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.backend.statement :
      !contains(s.actions, "s3:DeleteObjectVersion") && !contains(s.actions, "s3:*")
    ])
    error_message = "Whoever takes a machine over must not be able to destroy the old versions of documents."
  }
}

run "the_owner_hears_when_it_is_down" {
  command = plan
  variables {
    alarm_topic = "arn:aws:sns:us-east-2:123456789012:alarms"
  }
  assert {
    condition = alltrue([
      for alarm in aws_cloudwatch_metric_alarm.unwell :
      alarm.treat_missing_data == "breaching" && alarm.alarm_actions == toset([var.alarm_topic])
    ]) && length(aws_cloudwatch_metric_alarm.unwell) == 2
    error_message = "A backend that is silent has to mail the owner."
  }
}

run "the_journal_may_fill_our_own_postgres" {
  command = plan
  assert {
    condition     = alltrue([for machine in aws_instance.backend : strcontains(machine.user_data, "\nJOURNAL_LIMIT_MB=50000\n")])
    error_message = "Without JOURNAL_LIMIT_MB the journal stops at 900 MB, the limit for Neon."
  }
}

run "a_machine_sends_mail_from_one_address_and_changes_nothing_of_it" {
  command = plan
  assert {
    condition = alltrue([
      for s in data.aws_iam_policy_document.mail.statement :
      toset(s.actions) == toset(["ses:SendEmail"]) &&
      anytrue([for c in s.condition : c.variable == "ses:FromAddress" && toset(c.values) == toset(["hello@ktrader.app"])])
    ])
    error_message = "Whoever takes a machine over must not be able to write as anybody else of the domain."
  }
}

run "other_mail_servers_can_tell_our_mails_from_forged_ones" {
  command = plan
  override_resource {
    target = aws_sesv2_email_identity.domain
    values = {
      dkim_signing_attributes = [{ tokens = ["one", "two", "three"] }]
    }
    override_during = plan
  }
  assert {
    condition = (
      [for r in vercel_dns_record.mail_signature : r.value] == [for t in ["one", "two", "three"] : "${t}.dkim.amazonses.com."] &&
      startswith(vercel_dns_record.mail_rule.value, "v=DMARC1;") &&
      vercel_dns_record.mail_senders.name == vercel_dns_record.mail_returns.name
    )
    error_message = "Without the signature and the rule the link to sign in ends up as junk mail."
  }
}
