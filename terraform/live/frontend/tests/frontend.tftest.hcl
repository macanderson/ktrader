# Planned against a made-up Vercel: `terraform test`. It needs no account.
mock_provider "vercel" {}

run "only_main_goes_live_and_only_the_app_locks" {
  command = plan
  assert {
    condition     = vercel_project.ktrader.git_repository.production_branch == "main"
    error_message = "Production has to be built from main."
  }
  assert {
    condition     = vercel_project.ktrader.vercel_authentication.deployment_type == "none"
    error_message = "The app's own lock is the only one."
  }
}
