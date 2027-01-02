# The mail about the cost of storage, planned against a made-up AWS: `terraform test`. It needs no account.
mock_provider "aws" {}

variables {
  mails = ["made-up@example.com"]
}

run "it_mails_at_70_and_at_100_dollars_that_were_spent" {
  command = plan
  assert {
    condition     = toset([for n in aws_budgets_budget.storage.notification : n.threshold]) == toset([70, 100])
    error_message = "The mails are for 70 and 100 dollars a month."
  }
  assert {
    condition = alltrue([for n in aws_budgets_budget.storage.notification :
      n.threshold_type == "ABSOLUTE_VALUE" && n.notification_type == "ACTUAL" && n.subscriber_email_addresses == toset(var.mails)
    ])
    error_message = "A threshold in percent or a forecast mails at another amount."
  }
}

run "it_counts_storage_and_no_machine" {
  command = plan
  assert {
    condition = alltrue([for f in aws_budgets_budget.storage.cost_filter :
      f.name == "Service" && toset(f.values) == toset(["Amazon Simple Storage Service", "EC2 - Other"])
    ])
    error_message = "Without the filter the servers alone are over 100 dollars, and the mail says nothing."
  }
}

run "nobody_to_mail_is_a_mistake" {
  command = plan
  variables {
    mails = []
  }
  expect_failures = [var.mails]
}
