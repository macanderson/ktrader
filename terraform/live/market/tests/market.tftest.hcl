# The files, planned against a made-up AWS: `terraform test`. It needs no account.
mock_provider "aws" {
  # A made-up policy is no JSON, and the bucket refuses that.
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
}

run "nobody_outside_reads_the_market_data" {
  command = plan
  assert {
    condition = (
      aws_s3_bucket_public_access_block.market.block_public_acls &&
      aws_s3_bucket_public_access_block.market.ignore_public_acls &&
      aws_s3_bucket_public_access_block.market.block_public_policy &&
      aws_s3_bucket_public_access_block.market.restrict_public_buckets
    )
    error_message = "The price sources allow ktrader's own use only. The bucket has to stay private."
  }
}

run "the_owner_hears_when_the_recorder_is_silent" {
  command = plan
  variables {
    alarm_topic = "arn:aws:sns:us-east-2:123456789012:alarms"
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.coins_silent[0].alarm_actions == toset([var.alarm_topic]) &&
      aws_cloudwatch_metric_alarm.coins_silent[0].treat_missing_data == "breaching"
    )
    error_message = "Silence of the recorder has to mail the owner."
  }
}
