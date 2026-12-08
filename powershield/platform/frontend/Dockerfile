# PowerShield OT — security operations console (Zone F)
#
# Multi-stage: node builds, nginx serves. The runtime image carries no node, no
# npm and no source — only the compiled bundle and a config.

FROM node:22-alpine AS build
WORKDIR /build
# Copy manifests first so the dependency layer caches independently of source.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
# `npm run build` runs `tsc -b` first, so a type error fails the image build
# rather than shipping a broken console.
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine
# This image already runs as uid 101 and listens on 8080 — no root anywhere.
COPY --from=build /build/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 8080
HEALTHCHECK --interval=20s --timeout=4s --start-period=10s --retries=3 \
  CMD wget -q -O- http://127.0.0.1:8080/healthz >/dev/null || exit 1
