# The files, planned against a made-up AWS: `terraform test`. It needs no account.
mock_provider "aws" {
  # A made-up policy is no JSON, and the roles refuse that.
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_data "aws_vpc" {
    defaults = { cidr_block = "10.0.0.0/16" }
  }
  mock_data "aws_instance" {
    defaults = { vpc_security_group_ids = ["sg-0123456789abcdef0"] }
  }
}

run "the_owner_hears_when_the_database_is_unwell" {
  command = plan
  variables {
    alarm_topic = "arn:aws:sns:us-east-2:123456789012:alarms"
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.unwell[0].alarm_actions == toset([var.alarm_topic]) &&
      aws_cloudwatch_metric_alarm.unwell[0].treat_missing_data == "breaching"
    )
    error_message = "Silence of the database has to mail the owner."
  }
}

run "nobody_outside_reaches_the_database" {
  command = plan
  assert {
    condition = (
      aws_vpc_security_group_ingress_rule.postgres.cidr_ipv4 == null &&
      aws_vpc_security_group_ingress_rule.postgres.cidr_ipv6 == null &&
      aws_vpc_security_group_ingress_rule.postgres.from_port == 5432 &&
      aws_vpc_security_group_ingress_rule.postgres.to_port == 5432
    )
    error_message = "Only machines of the group ktrader-database-clients may reach Postgres."
  }
  assert {
    condition = (
      aws_vpc_security_group_ingress_rule.bot.cidr_ipv4 == null &&
      aws_vpc_security_group_ingress_rule.bot.referenced_security_group_id == "sg-0123456789abcdef0"
    )
    error_message = "From the default network only the bot's server may reach Postgres, not the whole network."
  }
}

run "the_database_asks_no_other_database" {
  command = plan
  assert {
    condition     = toset(keys(aws_vpc_security_group_egress_rule.out)) == toset(["80", "443"])
    error_message = "The database's server needs the web for updates and AWS, and nothing else."
  }
}

run "nothing_that_is_kept_can_be_lost_by_an_apply" {
  command = plan
  assert {
    condition = alltrue(concat(
      [for versions in aws_s3_bucket_versioning.this : versions.versioning_configuration[0].status == "Enabled"],
      [for block in aws_s3_bucket_public_access_block.this : block.restrict_public_buckets && block.block_public_policy],
      [aws_instance.database.disable_api_termination, aws_ebs_volume.database.encrypted],
    ))
    error_message = "Buckets keep old versions and are private, and the server cannot be ended by mistake."
  }
  assert {
    condition     = aws_s3_bucket_lifecycle_configuration.this["backups"].rule[0].filter[0].prefix == "postgres/"
    error_message = "The copies from before the move, neon/ and blob/, are never removed by a rule."
  }
}
