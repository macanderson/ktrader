#!/bin/bash
# First boot of the recorder of Kraken and Bitstamp. Log: journalctl -u cloud-final, then journalctl -u ktrader-coins.
set -euxo pipefail
dnf install -y git golang
useradd --system --user-group --home-dir /var/lib/ktrader-coins --shell /sbin/nologin ktrader-coins
install -d -o ktrader-coins -g ktrader-coins -m 0700 /var/lib/ktrader-coins /var/lib/ktrader-coins/files
# Go needs more memory to build than this machine has.
fallocate -l 2G /swap && chmod 600 /swap && mkswap /swap && swapon /swap

# As in ../platform/tape.sh.tpl: a public repository, and go.sum pins every library by its hash.
export HOME=/root GOTOOLCHAIN=auto CGO_ENABLED=0
export GOPROXY=https://proxy.golang.org,direct GOSUMDB=sum.golang.org
git init -q /opt/ktrader
cd /opt/ktrader
git fetch -q --depth 1 https://github.com/macanderson/ktrader.git ${commit}
git checkout -q FETCH_HEAD
cd apps/tape
go build -p 1 -trimpath -o /usr/local/bin/ktrader-tape .

cat > /etc/systemd/system/ktrader-coins.service <<'X'
[Unit]
Description=Records the order books and trades of Kraken and Bitstamp
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0

[Service]
User=ktrader-coins
Environment=TAPE_BUCKET=${bucket} AWS_REGION=${region}
Environment=TAPE_KRAKEN_PAIRS=${kraken_pairs}
Environment=TAPE_BITSTAMP_PAIRS=${bitstamp_pairs}
Environment=TAPE_KRAKEN_TOKEN_CONNECTIONS=${kraken_token_connections}
Environment=TAPE_DIR=/var/lib/ktrader-coins/files
# The machine has 4 GB. Near this, Go frees memory more often, before the system ends the process.
Environment=GOMEMLIMIT=3GiB
ExecStart=/usr/local/bin/ktrader-tape coins
Restart=always
RestartSec=5
RestartPreventExitStatus=78
TimeoutStopSec=90
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/ktrader-coins

[Install]
WantedBy=multi-user.target
X

cat > /usr/local/bin/ktrader-coins-heartbeat <<'X'
${heartbeat}
X
chmod 0755 /usr/local/bin/ktrader-coins-heartbeat

cat > /etc/systemd/system/ktrader-coins-heartbeat.service <<'X'
[Unit]
Description=Tells AWS that the recorder records
After=ktrader-coins.service

[Service]
Type=oneshot
User=ktrader-coins
Environment=TAPE_NODE=coins AWS_REGION=${region}
ExecStart=/usr/local/bin/ktrader-coins-heartbeat
TimeoutStartSec=50
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/ktrader-coins
X

cat > /etc/systemd/system/ktrader-coins-heartbeat.timer <<'X'
[Unit]
Description=The recorder's sign of life, every minute

[Timer]
OnCalendar=minutely
AccuracySec=5s

[Install]
WantedBy=timers.target
X
systemctl daemon-reload
systemctl enable --now ktrader-coins ktrader-coins-heartbeat.timer
