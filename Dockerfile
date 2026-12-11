# Callwell production image. Used by docker-compose.prod.yml (see docs/HOSTING.md).
FROM node:24-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM base AS run
ENV NODE_ENV=production
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/mcp ./mcp
COPY --from=build /app/docs ./docs
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/next.config.ts ./
EXPOSE 3000
# Apply the schema on boot, then serve
CMD ["sh", "-c", "node node_modules/prisma/build/index.js db push --skip-generate && node node_modules/next/dist/bin/next start -p 3000"]
