# syntax=docker/dockerfile:1.7
FROM oven/bun:1.3.14-alpine AS base
WORKDIR /repo

FROM base AS deps
COPY package.json bun.lock* bunfig.toml ./
COPY turbo.json tsconfig.base.json ./
COPY packages/tsconfig/package.json ./packages/tsconfig/
COPY packages/validators/package.json ./packages/validators/
COPY packages/db/package.json ./packages/db/
COPY packages/auth/package.json ./packages/auth/
COPY packages/clickhouse/package.json ./packages/clickhouse/
COPY packages/diagnostics/package.json ./packages/diagnostics/
COPY apps/api/package.json ./apps/api/
# See web.Dockerfile for why the default isolated linker and no --frozen-lockfile.
# Only the manifests this service needs are copied, so the install stays small.
RUN bun install

FROM node:22.23.5-alpine AS runner
WORKDIR /repo
ENV NODE_ENV=production
# /repo from deps is just manifests + the per-workspace node_modules symlink
# farms; copying it whole keeps those relative links valid. Source is layered on
# top afterwards (.dockerignore keeps node_modules out of the build context).
COPY --from=deps /repo ./
# --chown so a restrictive file mode in the build context can't lock the runtime user out.
COPY --chown=node:node packages ./packages
COPY --chown=node:node apps/api ./apps/api
WORKDIR /repo/apps/api
USER node
EXPOSE 5002
CMD ["/repo/node_modules/.bin/tsx", "src/index.ts"]
