# syntax=docker/dockerfile:1

# ---------- 构建阶段 ----------
FROM node:22-bookworm AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json vite.config.client.ts ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

# ---------- 运行阶段 ----------
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
# better-sqlite3 优先使用预编译包；没有对应架构时用这些工具现场编译
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && npm ci --omit=dev \
 && npm cache clean --force \
 && apt-get purge -y --auto-remove python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node bin ./bin
COPY --chown=node:node SERVER-DEPLOY.md ./

USER node
EXPOSE 4839 5388

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4839/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# 站点目录通过 volume 挂到 /site；账号库通过 volume 挂到 /data
CMD ["node","bin/vp-studio.mjs","--cwd","/site","--server","--host","0.0.0.0","--preview-host","0.0.0.0","--data-dir","/data","--no-open"]
