# The machine that runs the studies of macanderson/ktrader-data, in a root and a network of its
# own: an apply here cannot touch a recorder, the database or the bot. README.md has the rest.
terraform {
  required_version = "~> 1.17"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
  # run.sh adds the bucket.
  backend "s3" {
    key          = "studies.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-2"
  default_tags {
    tags = { project = "ktrader", source = "terraform/live/studies" }
  }
}

data "aws_caller_identity" "this" {}

locals {
  account    = data.aws_caller_identity.this.account_id
  region     = "us-east-2"
  parameters = "/ktrader/studies"
  name       = "ktrader-studies"
  # A study gets 2 cores and 8 GB, as on GitHub's machines: 16 cores and 64 GB for 8 of them.
  type  = "m7a.4xlarge"
  slots = 8
  zone  = "us-east-2a"
}

variable "alarm_topic" {
  description = "The topic that mails the owner when the machine runs and takes no study. run.sh looks it up. Empty: no alarm."
  type        = string
  default     = ""
}

# The machine rests most of the day, so silence is fine. It says itself when it is awake and broken.
resource "aws_cloudwatch_metric_alarm" "broken" {
  count               = var.alarm_topic == "" ? 0 : 1
  alarm_name          = "${local.name}-broken"
  alarm_description   = "The machine of the studies is awake but takes no study, so they wait. See \"When studies wait\" in terraform/live/studies/README.md."
  namespace           = local.name
  metric_name         = "Broken"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 10
  datapoints_to_alarm = 8
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarm_topic]
  ok_actions          = [var.alarm_topic]
}

output "machine" {
  value = aws_instance.studies.id
}

output "waker" {
  description = "The role that the workflow Study takes to wake the machine: ROLE in .github/checks/wake.sh of ktrader-data."
  value       = aws_iam_role.waker.arn
}
