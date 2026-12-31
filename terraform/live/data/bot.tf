# The way of the bot's server to the database. That server is in the account's default network and is
# made by CloudFormation (apps/recorder/deploy/aws). Here its role gets the documents, nothing else on it changes.
data "aws_vpc" "default" {
  default = true
}

data "aws_instance" "bot" {
  filter {
    name   = "tag:Name"
    values = ["ktrader-recorder"]
  }
  filter {
    name   = "instance-state-name"
    values = ["pending", "running", "stopping", "stopped"]
  }
}

data "aws_route_table" "main" {
  vpc_id = data.aws_vpc.main.id
  tags   = { Name = "ktrader-public" }
}

data "aws_route_table" "default" {
  vpc_id = data.aws_vpc.default.id
  filter {
    name   = "association.main"
    values = ["true"]
  }
}

resource "aws_vpc_peering_connection" "bot" {
  vpc_id      = data.aws_vpc.main.id
  peer_vpc_id = data.aws_vpc.default.id
  auto_accept = true
  tags        = { Name = "ktrader-bot-to-database" }
}

resource "aws_route" "to_the_bot" {
  route_table_id            = data.aws_route_table.main.id
  destination_cidr_block    = data.aws_vpc.default.cidr_block
  vpc_peering_connection_id = aws_vpc_peering_connection.bot.id
}

resource "aws_route" "to_the_database" {
  route_table_id            = data.aws_route_table.default.id
  destination_cidr_block    = data.aws_vpc.main.cidr_block
  vpc_peering_connection_id = aws_vpc_peering_connection.bot.id
}

# The one machine, by its group: the default network may hold others one day.
resource "aws_vpc_security_group_ingress_rule" "bot" {
  security_group_id            = aws_security_group.database.id
  description                  = "Postgres, from the server of the bot"
  referenced_security_group_id = one(data.aws_instance.bot.vpc_security_group_ids)
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  depends_on                   = [aws_vpc_peering_connection.bot]
}

# So that the bot's server finds db.ktrader.internal by its name. The certificate has that name.
resource "aws_route53_zone_association" "bot" {
  zone_id = aws_route53_zone.internal.id
  vpc_id  = data.aws_vpc.default.id
}

# The bot keeps its books among the documents once /ktrader/bot/DOCUMENTS_BUCKET names the bucket. Its
# container gets this role through one more hop, so the server's metadata hop limit has to be 2.
data "aws_iam_instance_profile" "bot" {
  name = data.aws_instance.bot.iam_instance_profile
}

# No way to destroy a version of a document: the bucket keeps what was overwritten.
data "aws_iam_policy_document" "bot" {
  statement {
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.this["documents"].arn]
  }
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.this["documents"].arn}/*"]
  }
}

resource "aws_iam_role_policy" "bot" {
  name   = "documents"
  role   = data.aws_iam_instance_profile.bot.role_name
  policy = data.aws_iam_policy_document.bot.json
}
