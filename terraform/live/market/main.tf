# Market data of the price sources: `trades/`, past trades as Parquet that a study reads straight from S3, and
# `live/`, what the recorder in coins.tf writes.
# A root of its own, so that an apply here cannot touch a recorder, the bot or the database.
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
    key          = "market.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-2"
  default_tags {
    tags = { project = "ktrader", source = "terraform/live/market" }
  }
}

data "aws_caller_identity" "this" {}

variable "alarm_topic" {
  description = "The topic that mails the owner when the recorder is silent. run.sh looks it up. Empty: no alarm."
  type        = string
  default     = ""
}

# S3 encrypts every file by itself. No versions: past trades can be made again from their source, and
# the recorder never writes a name twice and may not delete.
resource "aws_s3_bucket" "market" {
  bucket = "ktrader-market-${data.aws_caller_identity.this.account_id}"
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "market" {
  bucket                  = aws_s3_bucket.market.id
  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = true
  restrict_public_buckets = true
}

data "aws_iam_policy_document" "https_only" {
  statement {
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.market.arn, "${aws_s3_bucket.market.arn}/*"]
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
  bucket     = aws_s3_bucket.market.id
  policy     = data.aws_iam_policy_document.https_only.json
  depends_on = [aws_s3_bucket_public_access_block.market]
}

# Past trades stay in the standard class: a study reads them often, and the colder classes charge for reading.
resource "aws_s3_bucket_lifecycle_configuration" "market" {
  bucket = aws_s3_bucket.market.id
  rule {
    id     = "broken-uploads"
    status = "Enabled"
    filter {
      prefix = ""
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 2
    }
  }
  # As in ../platform/tape.tf: $0.023 a GB and month at first, $0.004 after this.
  rule {
    id     = "live-cheaper-after-a-month"
    status = "Enabled"
    filter {
      prefix = "live/"
    }
    transition {
      days          = 30
      storage_class = "GLACIER_IR"
    }
  }
}

output "bucket" {
  value = aws_s3_bucket.market.bucket
}
