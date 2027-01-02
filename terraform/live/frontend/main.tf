# The project at Vercel that shows the pages: no database, no store, no jobs and no key of the backend.
terraform {
  required_version = "~> 1.17"
  required_providers {
    vercel = {
      source  = "vercel/vercel"
      version = "~> 5.34"
    }
  }
  # run.sh adds the bucket.
  backend "s3" {
    key          = "frontend.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

# It reads VERCEL_API_TOKEN: a token of this team, and of no other.
provider "vercel" {
  team = "ktrader"
}

# The version of Node is the one of apps/web/package.json, "engines", which Vercel takes over the
# project's own setting. A push to main builds the pages. apps/web/vercel.json starts no job and touches no database: the
# backend does both (terraform/live/backend), and BACKEND_URL names it.
resource "vercel_project" "ktrader" {
  name           = "ktrader"
  framework      = "nextjs"
  root_directory = "apps/web"
  git_repository = {
    type              = "github"
    repo              = "macanderson/ktrader"
    production_branch = "main"
  }
  # The same place as the backend, us-east-2.
  resource_config = {
    function_default_regions = ["cle1"]
  }
  # The app has a lock of its own (the owner's decision of 31 December 2026).
  vercel_authentication = {
    deployment_type = "none"
  }
  lifecycle {
    prevent_destroy = true
  }
}

resource "vercel_project_domain" "ktrader" {
  project_id = vercel_project.ktrader.id
  domain     = "ktrader.app"
}

resource "vercel_project_domain" "www" {
  project_id           = vercel_project.ktrader.id
  domain               = "www.ktrader.app"
  redirect             = vercel_project_domain.ktrader.domain
  redirect_status_code = 308
}

output "project" {
  value = vercel_project.ktrader.id
}
