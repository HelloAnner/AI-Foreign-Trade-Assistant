# ==============================================================================
# TradePilot (AI Foreign Trade Assistant) — Production Multi-Stage Dockerfile
# Pure TypeScript + Next.js 15 Standalone + Pi Agent + Local File Workspace DB
# Zero Playwright / Zero Redis / Zero PostgreSQL — RSS Budget < 512 MB
# ==============================================================================

FROM node:22-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/s0-playbook/package.json packages/s0-playbook/package.json
COPY packages/contact-score/package.json packages/contact-score/package.json
COPY packages/hunter-engine/package.json packages/hunter-engine/package.json
COPY packages/expo-engine/package.json packages/expo-engine/package.json
COPY packages/csv-crm/package.json packages/csv-crm/package.json
COPY packages/radar-engine/package.json packages/radar-engine/package.json
COPY packages/outreach-engine/package.json packages/outreach-engine/package.json

RUN npm ci --no-audit --no-fund

FROM node:22-alpine AS builder
WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/web ./apps/web

RUN rm -rf packages/*/dist packages/*/*.tsbuildinfo && npm run build

FROM node:22-alpine AS runner
WORKDIR /app

RUN apk add --no-cache tini curl tzdata ca-certificates \
  && addgroup -g 1001 -S fta \
  && adduser -u 1001 -S fta -G fta \
  && mkdir -p /app/data \
  && chown -R fta:fta /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV TZ=Asia/Shanghai
ENV FTA_DATA_DIR=/app/data
ENV FTA_BACKEND_MOUNTED=true
ENV FTA_MEMORY_BUDGET_MB=512
ENV NODE_OPTIONS="--max-old-space-size=512"

# Copy minimal standalone server bundle and static assets
COPY --from=builder --chown=fta:fta /app/apps/web/.next/standalone ./
COPY --from=builder --chown=fta:fta /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=fta:fta /app/apps/web/public ./apps/web/public

USER fta

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health >/dev/null || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "apps/web/server.js"]
