#!/bin/bash
# Runs stella-serve, the engine of the in-app agent. It holds no key of a model provider or of
# Kalshi, runs no tool and stores nothing. `packages/agent/src/stella.ts` speaks to it, through
# `src/door.ts`, and `packages/agent/src/wire.ts` has to know what this version says.
set -euo pipefail
image=ghcr.io/macanderson/stella-serve:0.9.414@sha256:695ef81f6b77e0b77fcef2b51d3a270c4192e3c550ed97172f4d853d20d98efe
STELLA_SERVE_TOKEN=$(aws ssm get-parameter --with-decryption --name "$CODING_PARAMETERS/STELLA_TOKEN" \
  --query Parameter.Value --output text)
export STELLA_SERVE_TOKEN
docker rm --force stella-serve >/dev/null 2>&1 || true
# Every tool runs in the web app. This server must never run one itself.
exec docker run --rm --name stella-serve --publish 127.0.0.1:8080:8080 \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true --memory 512m \
  --env STELLA_SERVE_TOKEN --env STELLA_SERVE_TOOLS=remote \
  --env STELLA_SERVE_ALLOWED_HOSTS=127.0.0.1 "$image"
