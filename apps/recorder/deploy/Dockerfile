# The ktrader recorder as a container.
#
# Build it from the root of the repository, because the recorder uses the
# packages next to it:
#
#   docker build -f apps/recorder/deploy/Dockerfile -t ktrader-recorder .
#
# Nothing secret goes into the image. The key and every setting come from the
# environment when the container starts: see apps/recorder/README.md.
#
# The base is pinned, so that one commit always starts from the same one. To renew it:
#   docker buildx imagetools inspect node:26-bookworm-slim
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214

ENV CI=true

WORKDIR /app
# pnpm in the version that package.json names. Node brings no Corepack any more.
COPY package.json ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager.split("+")[0]')" \
  && rm -rf /root/.npm
# What is left out of the build is listed in Dockerfile.dockerignore next to this file.
COPY . .
# Only what the recorder needs to run: itself and the packages it uses, without
# the tools for testing. The download cache is removed in the same step, so it
# does not stay in the image.
# Then pnpm and npm go too: nothing runs them any more, and each brings a hundred packages.
RUN pnpm install --frozen-lockfile --prod --filter "recorder..." \
  && rm -rf "$(pnpm store path)" /root/.cache \
  && npm uninstall --global pnpm npm && rm -rf /root/.npm

# The write-ahead files, finished hours that wait to be copied, the lock and the status files.
ENV RECORDER_DATA_DIR=/var/lib/ktrader-recorder
RUN mkdir -p /var/lib/ktrader-recorder /recordings \
  && chown node:node /var/lib/ktrader-recorder /recordings
VOLUME ["/var/lib/ktrader-recorder"]

# Never as root. It only reads from Kalshi and writes its own files.
USER node
WORKDIR /app/apps/recorder

# The health endpoint listens inside the container only.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.RECORDER_HEALTH_PORT || 8787) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# SIGTERM ends it cleanly: a last line in every file, everything on disk, the lock given back.
STOPSIGNAL SIGTERM
CMD ["node", "--import", "tsx", "src/main.ts"]
