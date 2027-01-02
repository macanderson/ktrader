# A mail when all storage of ktrader costs more than it may. It tells and stops nothing: no action of AWS
# hangs on it, so recording goes on. README.md says what counts as storage.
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
    key          = "cost.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-2"
  default_tags {
    tags = { project = "ktrader", source = "terraform/live/cost" }
  }
}

variable "mails" {
  description = "Who gets the mail. before.sh takes the addresses of the alarms' topic, because this repository is public."
  type        = list(string)
  validation {
    condition     = length(var.mails) > 0 && length(var.mails) <= 10
    error_message = "AWS sends a budget's mail to one to ten addresses. The alarms' topic has to have one that is confirmed: \"The alarm\" in docs/bot-on-aws.md."
  }
}

locals {
  # Dollars a month for all storage together: the owner's task of 2 January 2027.
  ceiling = 100
  warn_at = [70, 100]
}

resource "aws_budgets_budget" "storage" {
  name         = "ktrader-storage"
  budget_type  = "COST"
  time_unit    = "MONTHLY"
  limit_amount = tostring(local.ceiling)
  limit_unit   = "USD"

  # The names of Cost Explorer. "EC2 - Other" is every disk, snapshot and byte of traffic, and no machine.
  cost_filter {
    name   = "Service"
    values = ["Amazon Simple Storage Service", "EC2 - Other"]
  }

  # Spent already, not forecast: a forecast needs five weeks of history and would mail on a guess.
  dynamic "notification" {
    for_each = toset([for dollars in local.warn_at : tostring(dollars)])
    content {
      comparison_operator        = "GREATER_THAN"
      notification_type          = "ACTUAL"
      threshold                  = tonumber(notification.value)
      threshold_type             = "ABSOLUTE_VALUE"
      subscriber_email_addresses = var.mails
    }
  }
}
