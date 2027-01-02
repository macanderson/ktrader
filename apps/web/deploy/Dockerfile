# The web app as ktrader's backend on our own server: every /api route, the live stream,
# MCP and the scheduled jobs. docs/web-on-aws.md has the settings and the steps.
#
# Build it from the root of the repository, because the app uses the packages next to it:
#
#   docker build -f apps/web/deploy/Dockerfile -t ktrader-web \
#     --build-arg COMMIT="$(git rev-parse HEAD)" --build-arg BRANCH=main .
#
# Nothing secret goes into the image. Keys and settings come when the container starts.
#
# The base is pinned, so that one commit always starts from the same one. To renew it:
#   docker buildx imagetools inspect node:26-bookworm-slim
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS base

ENV CI=true NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
# pnpm in the version that package.json names. Node brings no Corepack any more.
COPY package.json ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager.split("+")[0]')" \
  && rm -rf /root/.npm
# What is left out of the build is listed in Dockerfile.dockerignore next to this file.
COPY . .

FROM base AS build
RUN pnpm install --frozen-lockfile --filter "web..."
RUN pnpm --filter web build && rm -rf apps/web/.next/cache

FROM base
# Only what the app and the deploy step for the database need to run, without the tools for
# building and testing. The download cache is removed in the same step, so it does not stay
# in the image.
# Then pnpm and npm go too: nothing runs them any more, and each brings a hundred packages.
RUN pnpm install --frozen-lockfile --prod --filter "web..." --filter "gap-scan..." \
  && rm -rf "$(pnpm store path)" /root/.cache \
  && npm uninstall --global pnpm npm && rm -rf /root/.npm
COPY --from=build /app/apps/web/.next apps/web/.next
# The gap scanner runs from this image too. `ktrader-web setup` starts it again when this changes.
RUN find apps/gap-scan/src packages/core/src/gap-scan packages/db/src/gap-scan.ts -type f \
  | sort | xargs cat | sha256sum | cut -c1-16 > apps/web/deploy/aws/gap-scan.version

# What Vercel says by itself. BRANCH is the word that lets this image change the tables:
# packages/db/scripts/migrate-live.ts. Only CI on main gives it "main".
ARG COMMIT=""
ARG BRANCH=""
LABEL commit=$COMMIT
ENV KTRADER_COMMIT=$COMMIT KTRADER_BRANCH=$BRANCH

ENV NODE_ENV=production PORT=3000
# No scheduled job runs until the server's own settings say "on": server/job-switch.ts.
ENV KTRADER_JOBS=off

# Never as root. It writes nothing to the disk but Next's cache, which may be lost.
USER node
WORKDIR /app/apps/web

# SIGTERM ends it cleanly: streams end, requests and the work after them are finished.
STOPSIGNAL SIGTERM
# Longer than the load balancer keeps a connection, 900 seconds (terraform/live/backend). When this
# side closes it first, a request can meet the closing and fail with 502.
CMD ["node", "node_modules/next/dist/bin/next", "start", "--keepAliveTimeout", "960000"]
