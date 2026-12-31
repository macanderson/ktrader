# The project at Vercel that shows the pages: no database, no store, no jobs and no key of the backend.
terraform {
  required_version = "~> 1.17"
  required_providers {
    vercel = {
      source  = "vercel/vercel"
      version = "~> 4.0"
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

# No repository is connected on purpose. The build in apps/web/vercel.json migrates the database and starts the
# jobs, and the old project does both until the switch. Connect it when that file is the one for pages only.
resource "vercel_project" "ktrader" {
  name           = "ktrader"
  framework      = "nextjs"
  root_directory = "apps/web"
  node_version   = "22.x"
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

output "project" {
  value = vercel_project.ktrader.id
}
