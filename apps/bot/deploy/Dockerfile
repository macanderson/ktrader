# The ktrader bot as a container.
#
# Build it from the root of the repository, because the bot uses the packages
# next to it:
#
#   docker build -f apps/bot/deploy/Dockerfile -t ktrader-bot .
#
# Nothing secret goes into the image. The keys and every setting come from the
# environment when the container starts: see docs/bot.md.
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
# Only what the bot needs to run: itself and the packages it uses, without the
# tools for testing. The download cache is removed in the same step, so it does
# not stay in the image.
# Then pnpm and npm go too: nothing runs them any more, and each brings a hundred packages.
RUN pnpm install --frozen-lockfile --prod --filter "bot..." \
  && rm -rf "$(pnpm store path)" /root/.cache \
  && npm uninstall --global pnpm npm && rm -rf /root/.npm
# The program as one file, so that each of its threads needs a third of the memory: src/main.ts.
RUN node apps/bot/deploy/bundle.mjs

# In production the bot refuses to start without the Blob store and a Kalshi key.
ENV NODE_ENV=production

# Never as root. It writes to one folder at most: the one that BOT_JOURNAL_DIR names.
USER node
WORKDIR /app/apps/bot

# SIGTERM ends it cleanly: no new order, what waits is canceled, the books are saved, the lease given back.
STOPSIGNAL SIGTERM
CMD ["node", "--import", "tsx", "src/main.ts"]
