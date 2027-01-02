#!/usr/bin/env python3
"""Which backup and which timeline bring the database back as it was. `ktrader-restore` asks this, as postgres.

  ktrader-restore-from [<seconds since 1970>]   without a time: up to the last change in S3

Prints the size of the backup in bytes, then when the database was put back after that time (empty: never), then one
option for `pgbackrest restore` a line. Only "none" when there is no backup.

Postgres begins a new timeline each time that it was put back to a moment, and numbers them. Left to itself it follows
the newest one, which lacks what was written between that moment and the restore. So this names the timeline that
was the database at the time asked for: the last one that had begun by then. S3 has a file with the history of each, and
Postgres sends it as soon as the timeline begins, so the file's own time says when that was.
"""
import json
import subprocess
import sys
from datetime import datetime, timezone


def pgbackrest(*args):
    asked = ["pgbackrest", "--stanza=main", "--log-level-console=error", *args]
    return subprocess.run(asked, check=True, stdout=subprocess.PIPE, text=True).stdout


def position(lsn):
    high, low = lsn.split("/")
    return int(high, 16) << 32 | int(low, 16)


def utc(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%F %T UTC")


def main(at):
    [stanza] = json.loads(pgbackrest("--output=json", "info"))
    if stanza["status"]["code"] not in (0, 1, 2):
        sys.exit("The backups cannot be read: " + stanza["status"]["message"])
    database = stanza["db"][-1]["id"] if stanza["db"] else None
    backups = [b for b in stanza["backup"] if not b.get("error") and b["database"]["id"] == database]
    if not backups:
        print("none")
        return
    oldest = min(b["timestamp"]["stop"] for b in backups)
    if at is not None and at <= oldest:
        sys.exit(f"the oldest backup is of {utc(oldest)}. Nothing before it can come back.")

    [archive] = [a["id"] for a in stanza["archive"] if a["database"]["id"] == database]
    folder = f"archive/main/{archive}"
    files = json.loads(pgbackrest("--output=json", r"--filter=^[0-9A-F]{8}\.history$", "repo-ls", folder))
    began = {int(name[:8], 16): file["time"] for name, file in files.items() if name != "."}
    # The first timeline has no such file.
    for backup in backups:
        began.setdefault(int(backup["archive"]["stop"][:8], 16), 0)
    line = max((n for n in began if at is None or began[n] <= at), default=min(began))

    # How far each timeline before this one belongs to it: "<timeline> <position> <reason>" a row.
    until = {line: float("inf")}
    if f"{line:08X}.history" in files:
        for row in pgbackrest("repo-get", f"{folder}/{line:08X}.history").splitlines():
            if row.strip() and not row.startswith("#"):
                number, end = row.split()[:2]
                until[int(number)] = position(end)
    fitting = [
        b
        for b in backups
        if (at is None or b["timestamp"]["stop"] < at)
        and position(b["lsn"]["stop"]) <= until.get(int(b["archive"]["stop"][:8], 16), -1)
    ]
    if not fitting:
        sys.exit("no backup in S3 leads to that moment any more.")
    backup = max(fitting, key=lambda b: b["timestamp"]["stop"])
    after = [n for n in began if n > line]
    print(backup["info"]["size"])
    print(utc(began[min(after)]) if after else "")
    print(f"--set={backup['label']}")
    print(f"--target-timeline={line}")
    if at is not None:
        print("--type=time")
        print(f"--target={datetime.fromtimestamp(at, timezone.utc).strftime('%F %T+00')}")
        print("--target-action=promote")


main(int(sys.argv[1]) if len(sys.argv) > 1 else None)
