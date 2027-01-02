# Stella's server (apps/stella), in a root and a network of its own: an apply here cannot
# touch a recorder or the bot.
terraform {
  required_version = "~> 1.17"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    vercel = {
      source  = "vercel/vercel"
      version = "~> 5.34"
    }
  }
  # run.sh adds the bucket.
  backend "s3" {
    key          = "stella.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-2"
  default_tags {
    tags = { project = "ktrader", source = "terraform/live/stella" }
  }
}

# Only the DNS of the domain. It reads VERCEL_API_TOKEN: a token of the team below, and of no other.
provider "vercel" {
  team = local.vercel_team
}

data "aws_caller_identity" "this" {}

locals {
  account    = data.aws_caller_identity.this.account_id
  region     = "us-east-2"
  parameters = "/ktrader/stella"
  # The version of apps/stella that runs: a commit on GitHub. The machine takes a new one by
  # itself within five minutes, and the sessions go on (apps/stella/deploy/update.sh).
  commit      = "c8b4a2832bce1255ec4fbfe93b597f73dc267e45"
  vercel_team = "ktrader"
  # Vercel keeps its DNS. That Amazon may make certificates for it is said in ../backend/door.tf.
  domain = "ktrader.app"
  host   = "stella.${local.domain}"
  # Two parts of the machine have to be in one zone: the disk cannot leave it.
  zone = "us-east-2a"
}

variable "alarm_topic" {
  description = "The topic that mails the owner when the server is silent. run.sh looks it up. Empty: no alarm."
  type        = string
  default     = ""
}

# Silence is the alarm, so it also goes off when the whole machine is gone.
resource "aws_cloudwatch_metric_alarm" "silent" {
  count               = var.alarm_topic == "" ? 0 : 1
  alarm_name          = "ktrader-stella-silent"
  alarm_description   = "Stella's server was not well for ten of the last fifteen minutes. The in-app agent and the coding sessions rest until it is back. See \"When it is silent\" in apps/stella/README.md."
  evaluation_periods  = 15
  datapoints_to_alarm = 10
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [var.alarm_topic]
  ok_actions          = [var.alarm_topic]

  # A missing minute counts as 0, like in terraform/live/platform/tape.tf.
  metric_query {
    id          = "filled"
    expression  = "FILL(beats, 0)"
    label       = "Heartbeat"
    return_data = true
  }
  metric_query {
    id = "beats"
    metric {
      namespace   = "ktrader/stella"
      metric_name = "Heartbeat"
      period      = 60
      stat        = "Sum"
    }
  }
  # Made before the machine it would mail the owner at once.
  depends_on = [aws_cloudfront_distribution.stella]
}

output "url" {
  description = "STELLA_URL of the web app."
  value       = "https://${local.host}"
}

output "machine" {
  value = aws_instance.stella.id
}

output "cloudfront" {
  description = "CloudFront's own name for the same door. It works too, also when the domain's DNS does not."
  value       = aws_cloudfront_distribution.stella.domain_name
}
