#!/bin/bash
# Before ClickHouse, at every start of the machine (units/ktrader-lake-disk.service): mounts the fast disk
# at /var/lib/clickhouse. That disk comes with the machine: it keeps its files over a restart and is
# empty after a stop or on a new machine. An empty one gets a file system, and a note that the loader's
# unit reads, so that the loader does not start on a store without tables by itself.
set -euo pipefail
mount=/var/lib/clickhouse
# What says that this disk holds nothing yet. On the small disk, which a stop does not empty.
new=/var/lib/ktrader-lake-disk/new

if ! mountpoint -q "$mount"; then
  # DISK in the unit's environment names another disk. ../tests/boot.sh does that.
  disk=${DISK:-}
  if [[ -z $disk ]]; then
    mapfile -t disks < <(lsblk --nodeps --noheadings --paths --output NAME,MODEL |
      awk '/Amazon EC2 NVMe Instance Storage/ { print $1 }')
    ((${#disks[@]} == 1)) || {
      echo "Wanted one disk of the machine's own and found ${#disks[@]}: ${disks[*]}. A type with more than one needs them joined first: this file knows one." >&2
      exit 1
    }
    disk=${disks[0]}
  fi
  # 2 is blkid's word for "nothing on it". Anything else that is not 0 is no reason to wipe a disk.
  found=0
  blkid --probe "$disk" >/dev/null || found=$?
  case $found in
    0) ;;
    2)
      # Nothing kept back for root: only ClickHouse writes here. No discard: the disk comes empty.
      mkfs.ext4 -q -L ktrader-lake -m 0 -E nodiscard "$disk"
      install -d "$(dirname "$new")"
      date --utc +%FT%TZ >"$new"
      echo "The fast disk $disk was empty and has a new file system. The loader waits: README.md, \"Start the loader\"."
      ;;
    *)
      echo "Cannot tell what is on $disk (blkid ended with $found). Nothing was changed." >&2
      exit 1
      ;;
  esac
  mkdir -p "$mount"
  mount -o noatime "$disk" "$mount"
fi
chown clickhouse:clickhouse "$mount"
chmod 0700 "$mount"
