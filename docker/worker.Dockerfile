FROM node:22-alpine
# pnpm is only needed at build time; the runtime commands call node_modules/.bin/tsx directly, so nothing downloads at container start.
ENV COREPACK_HOME=/usr/local/share/corepack
RUN apk add --no-cache postgresql17-client \
 && corepack enable \
 && corepack prepare pnpm@12.23.0 --activate \
 && chmod -R a+rX /usr/local/share/corepack
WORKDIR /app
COPY . .
# pnpm 12 blocks dependency build scripts; allowBuilds in pnpm-workspace.yaml lists the few that are needed.
RUN pnpm install --frozen-lockfile --filter "@mmgc/worker..." --filter "@mmgc/db..."
ENV NODE_ENV=production COREPACK_ENABLE_NETWORK=0
# PG_DUMP_BIN / PG_RESTORE_BIN may be set to override the postgresql17-client binaries on PATH.
# /app stays root-owned and read-only for the node user; the worker writes only to os.tmpdir().
USER node
WORKDIR /app/apps/worker
CMD ["node_modules/.bin/tsx", "src/index.ts"]
