resource "aws_vpc" "stella" {
  cidr_block           = "10.21.0.0/16"
  enable_dns_hostnames = true
  tags                 = { Name = "ktrader-stella" }
}

resource "aws_internet_gateway" "stella" {
  vpc_id = aws_vpc.stella.id
  tags   = { Name = "ktrader-stella" }
}

# With a public address for the way out: a NAT gateway would cost a third of the machine.
resource "aws_subnet" "public" {
  vpc_id                  = aws_vpc.stella.id
  availability_zone       = local.zone
  cidr_block              = cidrsubnet(aws_vpc.stella.cidr_block, 4, 0)
  map_public_ip_on_launch = true
  tags                    = { Name = "ktrader-stella-public" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.stella.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.stella.id
  }
  tags = { Name = "ktrader-stella-public" }
}

resource "aws_route_table_association" "public" {
  subnet_id      = aws_subnet.public.id
  route_table_id = aws_route_table.public.id
}

# Everything out: a session builds and tries software. In comes only what `door` adds below.
resource "aws_security_group" "stella" {
  name        = "ktrader-stella"
  description = "Everything out. In only from the CloudFront of this account. Sign in through Session Manager"
  vpc_id      = aws_vpc.stella.id
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.stella.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

# CloudFront makes this group with the first private origin of a network. The list of
# CloudFront's addresses would do too, but it lets in the CloudFront of every other account.
data "aws_security_group" "cloudfront" {
  vpc_id     = aws_vpc.stella.id
  name       = "CloudFront-VPCOrigins-Service-SG"
  depends_on = [aws_cloudfront_vpc_origin.stella]
}

resource "aws_vpc_security_group_ingress_rule" "door" {
  security_group_id            = aws_security_group.stella.id
  description                  = "The outer door of apps/stella, which asks for the token"
  referenced_security_group_id = data.aws_security_group.cloudfront.id
  ip_protocol                  = "tcp"
  from_port                    = 8090
  to_port                      = 8090
}
