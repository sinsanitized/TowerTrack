FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS builder
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
# Next.js can retain its optional Playwright peer in both package trees.
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund \
    && rm -rf node_modules/@playwright node_modules/playwright node_modules/playwright-core \
              node_modules/.bin/playwright node_modules/.bin/playwright-core \
              .next/standalone/node_modules/@playwright \
              .next/standalone/node_modules/playwright \
              .next/standalone/node_modules/playwright-core

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN apk add --no-cache tini
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/lib ./lib
COPY --from=builder /app/tsconfig.json ./tsconfig.json
COPY --from=builder /app/package.json ./package.json
COPY docker-entrypoint.sh /usr/local/bin/towertrack-entrypoint
RUN chmod 755 /usr/local/bin/towertrack-entrypoint && mkdir -p /app/uploads /app/.next/cache \
    && chown node:node /app/uploads /app/.next/cache
USER node
EXPOSE 3000
ENTRYPOINT ["/sbin/tini","--","towertrack-entrypoint"]
