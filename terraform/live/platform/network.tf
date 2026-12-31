resource "aws_vpc" "main" {
  cidr_block           = "10.20.0.0/16"
  enable_dns_hostnames = true
  tags                 = { Name = "ktrader" }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "ktrader" }
}

# Public subnets with a public address for each machine: a NAT gateway would cost more than
# a recorder and add a hop. Security groups let nothing in.
resource "aws_subnet" "public" {
  for_each                = { a = 0, b = 1, c = 2 }
  vpc_id                  = aws_vpc.main.id
  availability_zone       = "${local.region}${each.key}"
  cidr_block              = cidrsubnet(aws_vpc.main.cidr_block, 4, each.value)
  map_public_ip_on_launch = true
  tags                    = { Name = "ktrader-public-${each.key}" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
  tags = { Name = "ktrader-public" }
  # terraform/live/data/bot.tf adds the way to the bot's network. Without this line an apply here would
  # take it away, and the bot would lose the database. A change of the route above needs it gone for once.
  lifecycle {
    ignore_changes = [route]
  }
}

resource "aws_route_table_association" "public" {
  for_each       = aws_subnet.public
  subnet_id      = each.value.id
  route_table_id = aws_route_table.public.id
}

# Free, and keeps the recordings off the internet.
resource "aws_vpc_endpoint" "s3" {
  vpc_id          = aws_vpc.main.id
  service_name    = "com.amazonaws.${local.region}.s3"
  route_table_ids = [aws_route_table.public.id]
  tags            = { Name = "ktrader-s3" }
}

resource "aws_security_group" "outbound_only" {
  name        = "ktrader-outbound-only"
  description = "HTTPS out, nothing in. Sign in through Session Manager"
  vpc_id      = aws_vpc.main.id
  egress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
}
