FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm test && npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
COPY --from=build /app/build/server.mjs ./build/server.mjs
RUN mkdir private && chown node:node private
USER node
EXPOSE 8787
CMD ["node", "build/server.mjs"]
