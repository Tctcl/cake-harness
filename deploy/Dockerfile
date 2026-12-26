# syntax=docker/dockerfile:1

FROM node:24-slim AS base
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.29.0 --activate

FROM base AS builder
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/worker/package.json ./packages/worker/
COPY apps/hub/package.json ./apps/hub/
COPY apps/web/package.json ./apps/web/
COPY apps/desktop/package.json ./apps/desktop/
COPY apps/tui/package.json ./apps/tui/
COPY apps/website/package.json ./apps/website/
RUN pnpm install --frozen-lockfile --filter @cake/shared --filter @cake/worker --filter @cake/web --filter @cake/hub

COPY packages/shared ./packages/shared
COPY packages/worker ./packages/worker
COPY apps/web ./apps/web
COPY apps/hub ./apps/hub
RUN pnpm --filter @cake/shared build && pnpm --filter @cake/worker build && pnpm --filter @cake/worker run --if-present bundle && pnpm --filter @cake/web build && pnpm --filter @cake/hub build

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/worker/package.json ./packages/worker/
COPY apps/hub/package.json ./apps/hub/
COPY apps/web/package.json ./apps/web/
COPY apps/desktop/package.json ./apps/desktop/
COPY apps/tui/package.json ./apps/tui/
COPY apps/website/package.json ./apps/website/
RUN pnpm install --prod --frozen-lockfile --filter @cake/shared --filter @cake/hub

FROM node:24-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3100 \
    DATA_DIR=/data \
    WEB_DIST_DIR=/app/apps/web/dist

COPY --chown=node:node --from=prod-deps /app /app
COPY --chown=node:node --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --chown=node:node --from=builder /app/packages/worker/dist/cake-worker-bundle.mjs ./packages/worker/dist/cake-worker-bundle.mjs
COPY --chown=node:node --from=builder /app/apps/hub/dist ./apps/hub/dist
COPY --chown=node:node --from=builder /app/apps/web/dist ./apps/web/dist

RUN mkdir -p /data && chown node:node /data
USER node

EXPOSE 3100

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3100) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/hub/dist/index.js"]
