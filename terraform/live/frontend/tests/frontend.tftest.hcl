# Planned against a made-up Vercel: `terraform test`. It needs no account.
mock_provider "vercel" {}

run "nothing_builds_or_blocks_by_itself" {
  command = plan
  assert {
    condition     = vercel_project.ktrader.git_repository == null
    error_message = "While apps/web/vercel.json migrates the database and starts the jobs, no push may build this project."
  }
  assert {
    condition     = vercel_project.ktrader.vercel_authentication.deployment_type == "none"
    error_message = "The app's own lock is the only one."
  }
}
