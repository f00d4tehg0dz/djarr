# Build from the repository root: docker build -f apps/controller/Dockerfile .
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /src
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/controller/package.json apps/controller/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @djarr/controller... --filter @djarr/web...
COPY apps/controller apps/controller
COPY apps/web apps/web
RUN pnpm --filter @djarr/web build \
 && pnpm --filter @djarr/controller build \
 && pnpm --filter @djarr/controller deploy --prod --legacy /out \
 && cp -r apps/web/dist /out/public

FROM node:22-bookworm-slim
ENV NODE_ENV=production DATA_DIR=/data MUSIC_DIR=/music CLIPS_DIR=/data/clips
WORKDIR /app
COPY --from=build /out ./
COPY apps/controller/docker-entrypoint.sh /usr/local/bin/docker-entrypoint
RUN mkdir -p /data/clips && chown -R node:node /data
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["docker-entrypoint"]
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
