# ktrader's backend: the web app as a server of its own, on two machines behind a load balancer.
# A root of its own, so that an apply here cannot touch the database, a recorder or the bot.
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
    key          = "backend.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-2"
  default_tags {
    tags = { project = "ktrader", source = "terraform/live/backend" }
  }
}

# Only the DNS of the domain. It reads VERCEL_API_TOKEN: a token of the team below, and of no other.
provider "vercel" {
  team = local.vercel_team
}

data "aws_caller_identity" "this" {}

locals {
  account     = data.aws_caller_identity.this.account_id
  region      = "us-east-2"
  vercel_team = "ktrader"
  domain      = "ktrader.app"
  # `api` is for the frontend, `mcp` answers MCP and nothing else (KTRADER_MCP_HOST).
  hosts      = { api = "api.${local.domain}", mcp = "mcp.${local.domain}" }
  parameters = "/ktrader/web"
  port       = 3000
  # MCP and a backtest can be silent for as long as a job may take, 800 seconds. The app has to keep
  # a connection longer than the load balancer does, or a request can meet its closing (502):
  # --keepAliveTimeout in apps/web/deploy/aws/ktrader-web.service.
  silence = 900
  # Only this machine runs the scheduled jobs: two would write over each other. README.md says how they change over.
  jobs_on = "a"
  # Its private name, for the other machine.
  jobs_name = "jobs.ktrader.internal"
}

variable "commit" {
  description = "The commit of main that a new machine starts with. CI has to have made its image."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{40}$", var.commit))
    error_message = "The whole commit, 40 characters."
  }
}

variable "are_jobs_on" {
  description = "Whether a new machine `jobs_on` runs the scheduled jobs. Off until no other server runs them."
  type        = bool
  default     = false
}

variable "alarm_topic" {
  description = "The topic that mails the owner when the backend is not well. run.sh looks it up. Empty: no alarm."
  type        = string
  default     = ""
}
