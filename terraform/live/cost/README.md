# The mail about the cost of storage

AWS mails the addresses of the alarms' topic when all storage of ktrader together has cost 70 dollars in a month, and
again at 100. It only tells: nothing is stopped or deleted. The budget itself costs nothing.

`terraform/run.sh cost plan`, then `terraform/run.sh cost apply`. `main.tf` has the amounts.

- **What counts.** Amazon S3 whole (bytes, requests, reading from Glacier, old versions) and "EC2 - Other": disks,
  snapshots and traffic. That line also has addresses and gateways, a few dollars that are no storage. Machines do not count.
- **When.** AWS counts a few times a day, so a mail can be a day late. It counts from the first of the month.
- **What costs what.** AWS does not let our key read the bill by day. Ask the buckets: bytes of each storage
  class times the prices of AWS's price list.
