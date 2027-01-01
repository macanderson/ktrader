# The ktrader engine as a container.
#
# Build it from the root of the repository, because the engine uses the packages
# next to it:
#
#   docker build -f apps/engine/deploy/Dockerfile -t ktrader-engine .
#
# Nothing secret goes into the image. Every setting comes from the environment
# when the container starts: see apps/engine/README.md.
#
# ktrader's own contract types are not in it either. The private repository adds
# their package on top of this image, at
# /app/node_modules/@macanderson/ktrader-contracts.
#
# The base is pinned, so that one commit always starts from the same one. To renew it:
#   docker buildx imagetools inspect node:22-bookworm-slim
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

ENV CI=true
RUN corepack enable

WORKDIR /app
# What is left out of the build is listed in Dockerfile.dockerignore next to this file.
COPY . .
# Only what the engine needs to run: itself and the packages it uses, without the
# tools for testing. The download cache is removed in the same step, so it does
# not stay in the image.
RUN pnpm install --frozen-lockfile --prod --filter "engine..." \
  && rm -rf "$(pnpm store path)" /root/.cache

ENV NODE_ENV=production

# Never as root. It writes nothing to the disk.
USER node
WORKDIR /app/apps/engine

STOPSIGNAL SIGTERM
CMD ["node", "--import", "tsx", "src/main.ts"]
