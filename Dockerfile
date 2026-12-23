FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-fund --no-audit
COPY build.mjs tsconfig.json ./
COPY Data/outcropmap ./Data/outcropmap
COPY src ./src
RUN mkdir tests && npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates fonts-dejavu-core fontconfig && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY Data/outcropmap/LICENSE Data/outcropmap/NOTICE.md ./outcrop-notices/
ENV XDG_CACHE_HOME=/tmp/.cache
USER node
ENTRYPOINT ["node","dist/main.cjs"]
CMD ["http"]
