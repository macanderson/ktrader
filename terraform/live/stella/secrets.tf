# The password between the web app and this server. It is made here and written to Parameter
# Store only: neither the plan nor the state has it. apps/stella/README.md says how to
# read and renew it.
ephemeral "aws_secretsmanager_random_password" "token" {
  password_length     = 48
  exclude_punctuation = true
}

resource "aws_ssm_parameter" "token" {
  name             = "${local.parameters}/STELLA_TOKEN"
  description      = "STELLA_TOKEN of the web app"
  type             = "SecureString"
  value_wo         = ephemeral.aws_secretsmanager_random_password.token.random_password
  value_wo_version = 1
}

# The owner fills these in. "-" stands for a key that is not there yet, and Terraform never
# looks at the value again.
resource "aws_ssm_parameter" "key" {
  for_each = {
    ANTHROPIC_API_KEY = "The key of the model for coding sessions. Every session can read it: give it a limit of its own"
    GITHUB_APP_ID     = "The number of the GitHub App that Stella acts as"
    GITHUB_APP_KEY    = "The private key of that GitHub App: the whole .pem file"
  }
  name             = "${local.parameters}/${each.key}"
  description      = each.value
  type             = "SecureString"
  value_wo         = "-"
  value_wo_version = 1
}

resource "aws_ssm_parameter" "commit" {
  name        = "${local.parameters}/COMMIT"
  description = "The version of apps/stella that the machine has to run"
  type        = "String"
  value       = local.commit
  lifecycle {
    precondition {
      condition     = can(regex("^[0-9a-f]{40}$", local.commit))
      error_message = "commit must be the full id of a commit on GitHub."
    }
  }
}
