# What ktrader keeps: the database server, and the buckets for documents and backups. A root
# of its own, so that an apply here cannot touch a recorder, the bot or Stella's server.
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
    key          = "data.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-2"
  default_tags {
    tags = { project = "ktrader", source = "terraform/live/data" }
  }
}

data "aws_caller_identity" "this" {}

locals {
  account    = data.aws_caller_identity.this.account_id
  region     = "us-east-2"
  parameters = "/ktrader/database"
  # The commit on GitHub whose server/ the machine installs on its first boot. It has to be the server/
  # beside this file: .github/checks/database-commit.sh. README.md says how a machine that runs gets a newer one.
  commit = "270b997068163a6bdcc17222bcb66fba46793309"
}

variable "alarm_topic" {
  description = "The topic that mails the owner when the server is not well. run.sh looks it up. Empty: no alarm."
  type        = string
  default     = ""
}
