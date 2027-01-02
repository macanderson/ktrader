#!/bin/bash
# First boot of the machine that walks through Kalshi's past. Log: journalctl -u cloud-final, then
# journalctl -u 'ktrader-past@*'.
set -euxo pipefail
dnf install -y git golang
useradd --system --user-group --home-dir /var/lib/ktrader-past --shell /sbin/nologin ktrader-past
install -d -o ktrader-past -g ktrader-past -m 0700 /var/lib/ktrader-past
# Go needs more memory to build than is free beside the system.
fallocate -l 2G /swap && chmod 600 /swap && mkswap /swap && swapon /swap

# As in ../platform/tape.sh.tpl: a public repository, and go.sum pins every library by its hash.
export HOME=/root GOTOOLCHAIN=auto CGO_ENABLED=0
export GOPROXY=https://proxy.golang.org,direct GOSUMDB=sum.golang.org
git init -q /opt/ktrader
cd /opt/ktrader
git fetch -q --depth 1 https://github.com/macanderson/ktrader.git ${commit}
git checkout -q FETCH_HEAD
cd apps/lake/past
go build -p 1 -trimpath -o /usr/local/bin/ktrader-past ./cmd/past

cat > /usr/local/bin/ktrader-past-wait <<'X'
${wait}
X
cat > /usr/local/bin/ktrader-past-heartbeat <<'X'
${heartbeat}
X
chmod 0755 /usr/local/bin/ktrader-past-wait /usr/local/bin/ktrader-past-heartbeat

# One file for each walk. wait.sh and heartbeat.sh read them one after another, so each names every setting.
install -d -m 0755 /etc/ktrader-past
%{ for name, walk in walks ~}
cat > /etc/ktrader-past/${name}.env <<'X'
PAST_BUCKET=${bucket}
AWS_REGION=${region}
PAST_DIR=/var/lib/ktrader-past/${name}
PAST_NAME=${name}
PAST_FROM=${walk.from}
PAST_TO=${walk.to}
PAST_TOKENS=${walk.tokens}
PAST_CANDLE_DAYS=${walk.candles ? 730 : 0}
PAST_ONLY_CANDLES=${walk.candles ? "yes" : "no"}
PAST_CANDLE_LEAVE_OUT=${join(",", walk.leave_out)}
PAST_AFTER=${join(",", walk.after)}
X
%{ endfor ~}

cat > /etc/systemd/system/ktrader-past@.service <<'X'
[Unit]
Description=Walks through Kalshi's past: %i
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0

[Service]
User=ktrader-past
EnvironmentFile=/etc/ktrader-past/%i.env
# Near this, Go frees memory more often. Five walks share 4 GB and the swap.
Environment=GOMEMLIMIT=700MiB
ExecStartPre=/usr/local/bin/ktrader-past-wait
ExecStart=/usr/local/bin/ktrader-past run
# A walk for candles waits for days.
TimeoutStartSec=infinity
# It ends by itself and well when its last day is done.
Restart=on-failure
RestartSec=60
RestartPreventExitStatus=78
TimeoutStopSec=90
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/ktrader-past

[Install]
WantedBy=multi-user.target
X

cat > /etc/systemd/system/ktrader-past-heartbeat.service <<'X'
[Unit]
Description=Tells AWS that the walks go on, or that all have ended

[Service]
Type=oneshot
User=ktrader-past
ExecStart=/usr/local/bin/ktrader-past-heartbeat
TimeoutStartSec=120
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/ktrader-past
X

cat > /etc/systemd/system/ktrader-past-heartbeat.timer <<'X'
[Unit]
Description=The sign of life of the walks, every five minutes

[Timer]
OnCalendar=*:0/5
AccuracySec=5s

[Install]
WantedBy=timers.target
X
systemctl daemon-reload
# A walk that waits counts as starting for as long as it does. This script must not wait with it.
systemctl enable --now ktrader-past-heartbeat.timer
systemctl enable --now --no-block %{ for name, walk in walks }ktrader-past@${name} %{ endfor }
