FROM node:22-alpine
RUN corepack enable && apk add --no-cache postgresql17-client
WORKDIR /app
COPY . .
# pnpm 12 blocks dependency build scripts; allowBuilds in pnpm-workspace.yaml lists the few that are needed.
RUN pnpm install --frozen-lockfile --filter "@mmgc/worker..." --filter "@mmgc/db..."
ENV NODE_ENV=production
# PG_DUMP_BIN / PG_RESTORE_BIN may be set to override the postgresql17-client binaries on PATH.
RUN chown -R node:node /app
USER node
CMD ["pnpm", "--filter", "@mmgc/worker", "start"]
