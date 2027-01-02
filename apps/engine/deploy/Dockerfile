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
# Only what the engine needs to run: itself and the packages it uses, without the
# tools for testing. The download cache is removed in the same step, so it does
# not stay in the image.
# Then pnpm and npm go too: nothing runs them any more, and each brings a hundred packages.
RUN pnpm install --frozen-lockfile --prod --filter "engine..." \
  && rm -rf "$(pnpm store path)" /root/.cache \
  && npm uninstall --global pnpm npm && rm -rf /root/.npm

ENV NODE_ENV=production

# Never as root. It writes nothing to the disk.
USER node
WORKDIR /app/apps/engine

STOPSIGNAL SIGTERM
CMD ["node", "--import", "tsx", "src/main.ts"]
