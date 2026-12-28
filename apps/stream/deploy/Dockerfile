# The ktrader stream as a container.
#
# Build it from the root of the repository, because the stream uses the packages
# next to it:
#
#   docker build -f apps/stream/deploy/Dockerfile -t ktrader-stream .
#
# Nothing secret goes into the image. Every setting comes from the environment
# when the container starts: see apps/stream/README.md.
FROM node:22-bookworm-slim

ENV CI=true
RUN corepack enable

WORKDIR /app
# What is left out of the build is listed in Dockerfile.dockerignore next to this file.
COPY . .
# Only what the stream needs to run: itself and the packages it uses, without the
# tools for testing. The download cache is removed in the same step, so it does
# not stay in the image.
RUN pnpm install --frozen-lockfile --prod --filter "stream..." \
  && rm -rf "$(pnpm store path)" /root/.cache

ENV NODE_ENV=production

# Never as root. It writes nothing to the disk.
USER node
WORKDIR /app/apps/stream

STOPSIGNAL SIGTERM
CMD ["node", "--import", "tsx", "src/main.ts"]
