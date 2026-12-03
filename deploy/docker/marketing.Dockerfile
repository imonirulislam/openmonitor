# syntax=docker/dockerfile:1.7
FROM oven/bun:1.3.14-alpine AS base
WORKDIR /repo

FROM base AS deps
COPY package.json bun.lock* bunfig.toml turbo.json tsconfig.base.json ./
# Only the workspaces marketing actually needs. bun errors if a workspace that
# *is* present has a workspace dependency that isn't, so this set has to be
# closed under dependencies — but nothing here depends on db or clickhouse,
# which is the point: the marketing site has no datastore.
COPY packages/tsconfig/package.json ./packages/tsconfig/
COPY packages/ui/package.json ./packages/ui/
COPY apps/marketing/package.json ./apps/marketing/
# See web.Dockerfile for why the default isolated linker and no --frozen-lockfile.
RUN bun install

FROM deps AS build
COPY packages/tsconfig ./packages/tsconfig
COPY packages/ui ./packages/ui
COPY apps/marketing ./apps/marketing
# next.config headers() and the prerendered pages are baked in at build time; a
# runtime value does nothing.
ARG HSTS_INCLUDE_SUBDOMAINS=""
ARG NEXT_PUBLIC_APP_URL=""
ARG NEXT_PUBLIC_STATUS_PAGE_URL=""
ARG NEXT_PUBLIC_REPO_URL=""
ARG NEXT_PUBLIC_SIGNUPS_ENABLED=""
ENV HSTS_INCLUDE_SUBDOMAINS=$HSTS_INCLUDE_SUBDOMAINS \
    NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_STATUS_PAGE_URL=$NEXT_PUBLIC_STATUS_PAGE_URL \
    NEXT_PUBLIC_REPO_URL=$NEXT_PUBLIC_REPO_URL \
    NEXT_PUBLIC_SIGNUPS_ENABLED=$NEXT_PUBLIC_SIGNUPS_ENABLED
RUN bun run --filter @openmonitor/marketing build

FROM node:22.23.5-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /repo/node_modules /app/node_modules
COPY --from=build --chown=node:node /repo/packages /app/packages
# next start writes .next/cache, so the app tree has to be writable by node.
COPY --from=build --chown=node:node /repo/apps/marketing /app/apps/marketing
WORKDIR /app/apps/marketing
USER node
EXPOSE 5005
CMD ["/app/node_modules/.bin/next", "start", "--port", "5005"]
