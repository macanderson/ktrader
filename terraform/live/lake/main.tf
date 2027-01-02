# The lake: every recorded row as Parquet in a bucket, and the ClickHouse server that asks it in SQL.
# A root of its own, so that an apply here cannot touch a recorder, the bot or the database.
# README.md has the map of this folder.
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
    key          = "lake.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-2"
  default_tags {
    tags = { project = "ktrader", source = "terraform/live/lake" }
  }
}

data "aws_caller_identity" "this" {}

locals {
  account = data.aws_caller_identity.this.account_id
  region  = "us-east-2"
  # Made in ../platform and ../market, and only read here: the names are theirs.
  raw = {
    tape   = "ktrader-tape-${local.account}"
    market = "ktrader-market-${local.account}"
  }
  # Made in ../data. The machine reads only what the job `bot-records` writes there for it: the rest is the app's own.
  documents = "ktrader-documents-${local.account}"
}

variable "commit" {
  description = "The commit of main on GitHub whose apps/lake and terraform/live/lake/server the machine installs on its first boot. before.sh takes the checkout's own."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{40}$", var.commit))
    error_message = "commit must be the full id of a commit on GitHub."
  }
}

variable "hold_days" {
  description = "How many whole days the held tables stay shut for the login `author`: apps/lake/door/README.md. No default, so that nobody takes a number for decided that is not: hold.auto.tfvars has it and says whose it is."
  type        = number
  validation {
    condition     = var.hold_days >= 0 && var.hold_days <= 99999 && floor(var.hold_days) == var.hold_days
    error_message = "hold_days must be a whole number of days."
  }
}

variable "sealed" {
  description = "The path of the list of the series that are kept shut, a file of macanderson/ktrader-data. before.sh fetches it. No line of it may stand in this repository, a plan or a log."
  type        = string
  validation {
    condition     = fileexists(var.sealed)
    error_message = "There is no such file. Without the list nothing is loaded and nobody is answered: no list is never \"nothing is sealed\"."
  }
}

variable "alarm_topic" {
  description = "The topic that mails the owner when the lake is not well. run.sh looks it up. Empty: no alarm."
  type        = string
  default     = ""
}

# `v1/<table>/date=/hour=/` and `v1-sealed/`, as the spec of the lanes fixes them. S3 encrypts every file by itself.
resource "aws_s3_bucket" "lake" {
  bucket = "ktrader-lake-${local.account}"
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "lake" {
  bucket                  = aws_s3_bucket.lake.id
  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = true
  restrict_public_buckets = true
}

# An overwritten or deleted file can be brought back: the machine's role cannot remove a version.
resource "aws_s3_bucket_versioning" "lake" {
  bucket = aws_s3_bucket.lake.id
  versioning_configuration {
    status = "Enabled"
  }
}

data "aws_iam_policy_document" "https_only" {
  statement {
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.lake.arn, "${aws_s3_bucket.lake.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "https_only" {
  bucket     = aws_s3_bucket.lake.id
  policy     = data.aws_iam_policy_document.https_only.json
  depends_on = [aws_s3_bucket_public_access_block.lake]
}

resource "aws_s3_bucket_lifecycle_configuration" "lake" {
  bucket = aws_s3_bucket.lake.id
  # As in ../platform/tape.tf: $0.023 a GB and month at first, $0.004 after this, and reading costs $0.03 a GB
  # then. The newest months are asked from the machine's own disk, so only a question about older rows pays that.
  rule {
    id     = "cheaper-after-a-month"
    status = "Enabled"
    filter {
      prefix = ""
    }
    transition {
      days          = 30
      storage_class = "GLACIER_IR"
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 2
    }
  }
  # The loader writes a file again under its old name when it converts an hour anew. The copy from before
  # stays for 30 days, then it goes: Parquet can be made again from the raw files, which stay for good.
  rule {
    id     = "overwritten-copies-go-after-a-month"
    status = "Enabled"
    filter {
      prefix = ""
    }
    noncurrent_version_expiration {
      noncurrent_days = 30
    }
    expiration {
      expired_object_delete_marker = true
    }
  }
}

# The way of the list to the machine (server/seal.sh): through the lake's own private bucket, which the
# machine reads anyway, so its role goes on without a right to any parameter. By name and hash: the plan and
# the state hold no line of it. Nobody who may not read sealed rows can read this bucket either.
resource "aws_s3_object" "sealed" {
  bucket       = aws_s3_bucket.lake.id
  key          = "server/sealed.tsv"
  source       = var.sealed
  source_hash  = filemd5(var.sealed)
  content_type = "text/tab-separated-values"
  depends_on   = [aws_s3_bucket_public_access_block.lake, aws_s3_bucket_versioning.lake]
}

output "bucket" {
  value = aws_s3_bucket.lake.bucket
}
