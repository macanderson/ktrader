# The machine of the studies

Runs the job `study` of the workflow Study in the private `macanderson/ktrader-data`, eight at a time.

**The decision** (the owner, 1 January 2027): the studies leave GitHub's machines for one of our own. There
they stood in one queue with the checks of every pull request, and a merge waited for hours. Turned down: a
machine that is always on (up to 50% dearer), and spot machines, which AWS may take away in the middle of a study.

**How a study gets here.** The job `ledger` of the workflow still runs on GitHub. Its last step,
`.github/checks/wake.sh` there, takes the role `ktrader-studies-waker`, writes the time into the tag
`wanted` and starts the machine. When that fails, the study runs on
GitHub as before. A slot (`machine/slot.sh`) is a container that takes one job and ends. The next job gets
a new container. `machine/idle.sh` switches the machine off after 15 minutes without a study.

**What a study cannot reach.** The machine has a network of its own, and nothing comes in. A container gets
no rights of AWS and reaches neither the metadata service nor another container (`machine/wall.sh`). Inside,
the workflow runs the program as the user `study`, as on GitHub. Only the private repository may use these
runners: a pull request from a stranger on a public one would run here too.

**Apply.** Once for an account, unless `aws iam list-open-id-connect-providers` shows it:
`aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com`.
Then `terraform/run.sh studies plan`, and `apply`. A change under `machine/` makes the machine anew
and ends the studies of that moment, so look first:
`gh api 'repos/macanderson/ktrader-data/actions/runs?status=in_progress' -q .total_count`.

**The runners.** Each slot is a runner that GitHub knows by the name `studies-<slot>` and the label
`studies`. Its files are in Parameter Store as `/ktrader/studies/RUNNER_<slot>`, and a new machine takes them
from there. GitHub forgets a runner that was away for 14 days. Then make them again. Only an admin of the
repository gets GitHub's token, which is good for an hour:

```bash
gh api -X POST repos/macanderson/ktrader-data/actions/runners/registration-token -q .token | tr -d '\n' |
  xargs -I{} aws --region us-east-2 ssm put-parameter --name /ktrader/studies/REGISTRATION --type SecureString --overwrite --value {}
```

Then run `/opt/studies/register.sh` as root on the machine. A cloud session of Claude gets no such token.

## When studies wait

The alarm `ktrader-studies-broken` mails the owner when the machine is awake for ten minutes and no slot is up.

1. `aws --region us-east-2 ssm start-session --target <terraform output machine>`, then
   `journalctl -u 'studies-slot@*' -n 50`.
2. `Not configured` or `registration has been deleted`: GitHub forgot the runners, see above.
3. `aws ssm` is refused or a parameter is missing: `/opt/studies/register.sh` did not finish.
4. To send all studies back to GitHub's machines meanwhile, stop the machine and take the step `Wake the
   machine of the studies` out of the workflow.

**What it costs.** About $0.93 an hour while it is on, and $20 a month for its disk.
