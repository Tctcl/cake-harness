# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f apps/website/Dockerfile --build-arg SITE_POSTAL_ADDRESS="..." .

FROM node:24-slim AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.29.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/website/package.json ./apps/website/
RUN pnpm install --frozen-lockfile --filter @cake/website --ignore-scripts
COPY apps/website ./apps/website
# For the imprint. The build stops without it.
ARG SITE_POSTAL_ADDRESS
ENV NEXT_TELEMETRY_DISABLED=1
RUN SITE_POSTAL_ADDRESS="$SITE_POSTAL_ADDRESS" pnpm --filter @cake/website build && pnpm --filter @cake/website test

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY apps/website/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/website/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
