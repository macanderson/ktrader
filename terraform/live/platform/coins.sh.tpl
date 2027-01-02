# The second recorder of the machine: Kraken, Bitstamp and Coinbase, by the same program as `tape coins`. A process
# and a user of its own, and less of everything when both want it, so that it can never hold up Kalshi's.
useradd --system --user-group --home-dir /var/lib/ktrader-coins --shell /sbin/nologin ktrader-coins
install -d -o ktrader-coins -g ktrader-coins -m 0700 /var/lib/ktrader-coins /var/lib/ktrader-coins/files

cat > /etc/systemd/system/ktrader-coins.service <<'X'
[Unit]
Description=Records the order books and trades of Kraken, Bitstamp and Coinbase
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0

[Service]
User=ktrader-coins
Environment=TAPE_NODE=${node} TAPE_BUCKET=${bucket} AWS_REGION=${region}
Environment=TAPE_HEALTH_PORT=8789
Environment=TAPE_KRAKEN_PAIRS=${kraken_pairs}
Environment=TAPE_BITSTAMP_PAIRS=${bitstamp_pairs}
Environment=TAPE_COINBASE_PAIRS=${coinbase_pairs}
Environment=TAPE_COINBASE_FUTURES=${coinbase_futures}
Environment=TAPE_KRAKEN_TOKEN_CONNECTIONS=${kraken_token_connections}
Environment=TAPE_DIR=/var/lib/ktrader-coins/files
Environment=GOMEMLIMIT=3GiB
ExecStart=/usr/local/bin/ktrader-tape coins
Restart=always
RestartSec=5
RestartPreventExitStatus=78
TimeoutStopSec=90
MemoryMax=4G
CPUWeight=20
IOWeight=20
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/ktrader-coins

[Install]
WantedBy=multi-user.target
X

cat > /etc/systemd/system/ktrader-coins-heartbeat.service <<'X'
[Unit]
Description=Tells AWS that the recorder of the exchanges records
After=ktrader-coins.service

[Service]
Type=oneshot
User=ktrader-coins
Environment=TAPE_NODE=coins-${node} TAPE_HEALTH_PORT=8789 AWS_REGION=${region}
ExecStart=/usr/local/bin/ktrader-tape-heartbeat
TimeoutStartSec=50
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/ktrader-coins
X

cat > /etc/systemd/system/ktrader-coins-heartbeat.timer <<'X'
[Unit]
Description=The sign of life of the recorder of the exchanges, every minute

[Timer]
OnCalendar=minutely
AccuracySec=5s

[Install]
WantedBy=timers.target
X
systemctl daemon-reload
systemctl enable --now ktrader-coins ktrader-coins-heartbeat.timer
