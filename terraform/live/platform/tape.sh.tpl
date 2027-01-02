#!/bin/bash
# First boot of a recorder. Log: journalctl -u cloud-final, then journalctl -u ktrader-tape.
set -euxo pipefail
dnf install -y git golang

# Not "tape": Amazon Linux has a group of that name for tape drives, and useradd then stops.
useradd --system --user-group --home-dir /var/lib/ktrader-tape --shell /sbin/nologin ktrader-tape
install -d -o ktrader-tape -g ktrader-tape -m 0700 /var/lib/ktrader-tape /var/lib/ktrader-tape/files

# The repository is public. go.sum pins every library by its hash.
# Amazon's build of Go fetches libraries and newer versions of Go straight from their
# sources unless it is told to use the proxy, and a newer Go cannot be had that way.
export HOME=/root GOTOOLCHAIN=auto CGO_ENABLED=0
export GOPROXY=https://proxy.golang.org,direct GOSUMDB=sum.golang.org
git init -q /opt/ktrader
cd /opt/ktrader
git fetch -q --depth 1 https://github.com/macanderson/ktrader.git ${commit}
git checkout -q FETCH_HEAD
cd apps/tape
go build -trimpath -o /usr/local/bin/ktrader-tape .

# Bursts of thousands of books wait here while the process is busy.
cat > /etc/sysctl.d/90-ktrader-tape.conf <<'X'
net.core.rmem_max = 67108864
net.ipv4.tcp_rmem = 4096 1048576 67108864
X
sysctl --system

# The keys live in the process only, never on the disk.
cat > /usr/local/bin/ktrader-tape-start <<'X'
#!/bin/bash
set -euo pipefail
key() { aws ssm get-parameter --region ${region} --with-decryption --name "/ktrader/recorder/$1" --query Parameter.Value --output text; }
KALSHI_API_KEY_ID=$(key KALSHI_API_KEY_ID)
KALSHI_PRIVATE_KEY=$(key KALSHI_PRIVATE_KEY)
export KALSHI_API_KEY_ID KALSHI_PRIVATE_KEY
exec /usr/local/bin/ktrader-tape
X
chmod 0755 /usr/local/bin/ktrader-tape-start

cat > /etc/systemd/system/ktrader-tape.service <<'X'
[Unit]
Description=Records every Kalshi market
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0

[Service]
User=ktrader-tape
Environment=TAPE_NODE=${node} TAPE_BUCKET=${bucket} AWS_REGION=${region}
Environment=TAPE_DIR=/var/lib/ktrader-tape/files
Environment=TAPE_INDEX_IDS=all
# Left out: Kalshi sells this feed for $1,000 a month after seven free days.
Environment=TAPE_PYTH=false
ExecStart=/usr/local/bin/ktrader-tape-start
Restart=always
RestartSec=5
RestartPreventExitStatus=78
TimeoutStopSec=90
LimitNOFILE=65536
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/ktrader-tape

[Install]
WantedBy=multi-user.target
X

cat > /usr/local/bin/ktrader-tape-heartbeat <<'X'
${heartbeat}
X
chmod 0755 /usr/local/bin/ktrader-tape-heartbeat

cat > /etc/systemd/system/ktrader-tape-heartbeat.service <<'X'
[Unit]
Description=Tells AWS that the recorder records
After=ktrader-tape.service

[Service]
Type=oneshot
User=ktrader-tape
Environment=TAPE_NODE=${node} AWS_REGION=${region}
ExecStart=/usr/local/bin/ktrader-tape-heartbeat
TimeoutStartSec=50
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/ktrader-tape
X

cat > /etc/systemd/system/ktrader-tape-heartbeat.timer <<'X'
[Unit]
Description=The recorder's sign of life, every minute

[Timer]
OnCalendar=minutely
AccuracySec=5s

[Install]
WantedBy=timers.target
X
systemctl daemon-reload
systemctl enable --now ktrader-tape ktrader-tape-heartbeat.timer

${coins}