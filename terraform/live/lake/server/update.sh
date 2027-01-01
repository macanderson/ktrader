#!/bin/bash
# Brings this machine to the checkout that this file lies in, and starts what has to run. The one way to a new
# version, for a new machine and for one that runs: ../up.mjs sends it, and README.md has it for a person.
# Like `ktrader-web update` of the web servers it brings programs, scripts and units along. ClickHouse is
# restarted only when it has another version or other settings, and the loader takes up where it was.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
KTRADER_MAY_RESTART=yes bash "$here/install.sh"
# Only what runs. What does not is for start.sh.
systemctl try-restart ktrader-lake ktrader-lake-reference
/usr/local/bin/ktrader-lake-start
echo "$(git -C "$here" rev-parse HEAD) runs on the lake's server."
