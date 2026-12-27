# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

# ---- build ----
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY packages/core ./packages/core
COPY packages/local-mcp ./packages/local-mcp
COPY packages/perks-ui ./packages/perks-ui
RUN npm ci && npm run build && npm prune --omit=dev

# ---- runtime ----
FROM node:22-slim
LABEL org.opencontainers.image.source="https://github.com/xeon22/perks-reminder" \
      org.opencontainers.image.description="Perks Reminder local web UI and JSON API" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production \
    HOME=/data
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/core/package.json ./packages/core/package.json
COPY --from=build /app/packages/core/dist ./packages/core/dist
COPY --from=build /app/packages/local-mcp/package.json ./packages/local-mcp/package.json
COPY --from=build /app/packages/local-mcp/dist ./packages/local-mcp/dist
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node
EXPOSE 8080
ENTRYPOINT ["node", "/app/packages/local-mcp/dist/cli.js"]
# Web UI + JSON API. The app has no login: run it behind an authenticating ingress and set
# PERKS_UI_ALLOWED_HOSTS to the public host name(s). Override CMD with ["mcp"] for the stdio MCP server.
CMD ["ui", "--host", "0.0.0.0", "--port", "8080", "--trust-proxy-auth", "--no-open", "--ledger", "/data/ledger.json"]
