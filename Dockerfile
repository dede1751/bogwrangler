FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm test && npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production BOGWRANGLER_BIND=0.0.0.0
COPY --from=build /app/dist ./dist
COPY --from=build /app/build/server.mjs ./build/server.mjs
# The server runs unprivileged; on Linux hosts the mounted private/ must be writable by uid 1000.
RUN mkdir private && chown node:node private
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "build/server.mjs"]
