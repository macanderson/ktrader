resource "aws_vpc" "studies" {
  cidr_block           = "10.26.0.0/16"
  enable_dns_hostnames = true
  tags                 = { Name = local.name }
}

resource "aws_internet_gateway" "studies" {
  vpc_id = aws_vpc.studies.id
  tags   = { Name = local.name }
}

# With a public address for the way out, like terraform/live/stella/network.tf.
resource "aws_subnet" "public" {
  vpc_id                  = aws_vpc.studies.id
  availability_zone       = local.zone
  cidr_block              = cidrsubnet(aws_vpc.studies.cidr_block, 4, 0)
  map_public_ip_on_launch = true
  tags                    = { Name = "${local.name}-public" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.studies.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.studies.id
  }
  tags = { Name = "${local.name}-public" }
}

resource "aws_route_table_association" "public" {
  subnet_id      = aws_subnet.public.id
  route_table_id = aws_route_table.public.id
}

# No rule lets anything in: the machine asks GitHub for work.
resource "aws_security_group" "studies" {
  name        = local.name
  description = "Everything out, nothing in. Sign in through Session Manager"
  vpc_id      = aws_vpc.studies.id
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.studies.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}
