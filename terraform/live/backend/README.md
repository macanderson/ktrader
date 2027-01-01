# The backend

The web app as a server of its own: every `/api` route, the live stream, MCP and the scheduled jobs.
`docs/web-on-aws.md` says how the app runs there. This folder holds what is around it.

| File          | Holds                                                                                |
| ------------- | ------------------------------------------------------------------------------------ |
| `door.tf`     | The load balancer, its certificate, and the DNS records of both addresses, in Vercel |
| `servers.tf`  | Two machines in two zones, their rights, the alarms                                  |
| `boot.sh.tpl` | First boot: Docker, the settings, then `ktrader-web setup` and `ktrader-web update`  |

`api.ktrader.app` is for the frontend. `mcp.ktrader.app` answers MCP and nothing else.

## Apply

It needs the parameters below `/ktrader/web` first (`docs/web-on-aws.md`), and a token of the Vercel team
`ktrader` in `VERCEL_TOKEN`. `commit` is a commit of `main` whose image CI has made.

```bash
terraform/run.sh backend plan -var commit=<commit>
terraform/run.sh backend apply -var commit=<commit>
```

`commit` counts for a new machine only. One that runs is updated in place, one after the other, and the
other one answers meanwhile:

```bash
aws ssm start-session --region us-east-2 --target <id from: terraform/run.sh backend output machines>
sudo ktrader-web update <commit>
```

It has to end with `<commit> runs, with its script, unit and timers.` When it says only `<commit> runs.`,
the script on that machine is an older one: `docs/web-on-aws.md`, "Set it up", says when to replace it by hand.
New versions of `main` come by themselves: "New versions" there, also how to stay on one.

## The jobs run on one machine

Machine `a` has `KTRADER_JOBS=on` in `/etc/ktrader/web.env`, `b` has `off`. When `a` is gone for long: set `on` at `b`
and `sudo systemctl restart ktrader-web` there. First be sure that `a` cannot come back with `on`: stop it, or set it to `off`
and give it `KTRADER_ADDRESS=http://<private address of b>:3000`. `b` has such a line for `a`, which counts only while `b` has `off`.
A machine that Terraform makes anew has `off`, unless `-var are_jobs_on=true` is given and it is `a`.

## When it is unwell

- **One machine does not answer** (`ktrader-backend-machine-unwell`): `journalctl -u ktrader-web -n 100` and
  `systemctl status ktrader-web` there. On a machine that never started: `journalctl -u cloud-final`. Make it anew with
  `-replace='aws_instance.backend["b"]'`. Nothing on it has to last.
- **None answers** (`ktrader-backend-down`): the bot and the recorders go on without it. Take back the last update on both:
  `sudo systemctl disable --now ktrader-web-follow.timer`, or the newest version comes back by itself, then
  `sudo ktrader-web update <commit before>`.
