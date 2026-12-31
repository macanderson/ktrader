# The database and what ktrader keeps

`terraform/run.sh data plan`, then `terraform/run.sh data apply`.

| File           | Holds                                                                                 |
| -------------- | ------------------------------------------------------------------------------------- |
| `buckets.tf`   | `ktrader-documents-…` for the app's documents, `ktrader-backups-…` for backups        |
| `database.tf`  | The machine, its disk, its rights, who may reach it, its name, the alarm              |
| `boot.sh.tpl`  | First boot: fetches `commit` of this repository and runs `server/install.sh`          |
| `server/`      | What runs on the machine. `install.sh` can run again at any time                      |

One Postgres 18, no standby (the owner's decision of 31 December 2026). What protects it: every
change is in S3 after a minute at the latest, a backup every day is kept for 35 days, and every Monday the
newest one is restored and read. The bot goes on without the database (`docs/operations.md`).

A client is a machine in the security group `ktrader-database-clients`. It connects to `db.ktrader.internal`
with `sslmode=verify-full` and the certificate in the parameter `/ktrader/database/CA`.

## Do something on the machine

```bash
aws ssm start-session --region us-east-2 --target "$(terraform/run.sh data output -raw machine)"
sudo -u postgres psql
sudo -u postgres pgbackrest info                # the backups
sudo systemctl start ktrader-backup             # one more now
sudo systemctl start ktrader-restore-test       # try the newest
```

**Change what runs there:** merge it, put the commit into `commit` in `main.tf`, and on the machine:

```bash
cd /opt/ktrader && sudo git fetch -q --depth 1 https://github.com/macanderson/ktrader.git <commit> &&
  sudo git checkout -q FETCH_HEAD && sudo bash terraform/live/data/server/install.sh
```

It never restarts Postgres and says when a setting needs that. A new `commit` alone changes no machine.

**A bigger machine:** `instance_type`, then apply. It stops and starts again, a few minutes. Then
`shared_buffers` in `server/postgresql.conf`.

## Go back in time, or recover from a lost disk

Practise with `ktrader-restore-test`. For real, on the machine, with a time from before the damage:

```bash
sudo systemctl stop postgresql@18-main
sudo mv /srv/postgres/main /srv/postgres/main-damaged && sudo install -d -o postgres -g postgres -m 0700 /srv/postgres/main
sudo -u postgres pgbackrest --stanza=main --type=time --target='2027-01-15 12:00:00+00' --target-action=promote restore
sudo systemctl start postgresql@18-main
```

Without `--type`, `--target` and `--target-action` it goes up to the last change that reached S3. Keep `main-damaged`
until somebody has looked at the result.

## When it is unwell

`journalctl -u ktrader-database-health -n 20` says what is wrong.

- **Postgres does not answer:** `systemctl status postgresql@18-main`, `ls /var/log/postgresql`.
- **Changes do not reach S3:** `sudo -u postgres pgbackrest --stanza=main check`. Until it is put right they
  wait on the disk, and nothing is lost.
- **The disk is full:** raise `size` in `database.tf`, apply, then `sudo resize2fs /dev/disk/by-label/ktrader-db`.
- **No new backup, or none restored:** `journalctl -u ktrader-backup -u ktrader-restore-test -n 100`.

## The copy from Neon

`sudo -u postgres ktrader-copy-neon` copies the whole database of the parameter `/ktrader/database/NEON_URL` to `neon/` in the
bucket of backups. It restores the copy and compares every table first. `blob/` there has the documents.

## What it costs

Prices of 29 December 2026 for us-east-2, a month: the machine, `m8g.xlarge`, about $131. Two disks, 130 GB with 3,000
more operations and 125 MB/s more, about $30. One IPv4 address, about $4. Backups: $0.023 a GB.
