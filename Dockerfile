# amd64 + arm64 use Node 24 LTS; linux/arm/v7 (TARGETARCH=arm) uses Node 22
# because node:24-bookworm-slim has no arm/v7 variant.
ARG TARGETARCH

FROM node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS node-amd64
FROM node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS node-arm64
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS node-arm

# The web bundle is plain static files, so it is built once on the runner's own architecture
# and copied into every image. Building it under QEMU for each ARM target was slow and could hang.
FROM --platform=$BUILDPLATFORM node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS deps
WORKDIR /app
COPY package*.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
COPY packaging/shims packaging/shims
RUN npm ci

FROM deps AS web-builder
WORKDIR /app
COPY apps/web apps/web
RUN npm run build -w @jellyglance/web

ARG TARGETARCH
FROM node-${TARGETARCH} AS runtime
LABEL org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production \
  CONFIG_DIR=/app/config \
  BACKUP_DIR=/app/backups
WORKDIR /app

# The data dirs belong to the image's "node" user (1000) so a fresh named volume also works with
# --user 1000:1000. Root, the default, can write them either way.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 wget fontconfig fonts-dejavu-core smbclient \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /app/config /app/backups \
  && chown 1000:1000 /app/config /app/backups

# pg_dump and pg_restore for Full (database) backups. They must be the same major version as the
# database or newer, so the client comes from the PostgreSQL apt repository (Debian's own is older
# than most servers in use). That repository has no armv7 builds; there Full backups report
# themselves as unavailable and the portable JSON backup keeps working.
ARG TARGETARCH
# pg_dump / pg_restore must be at least the server's major version and work with older servers,
# so the newest client covers installs on Postgres 18 and 19.
ARG PG_CLIENT_MAJOR=19
RUN if [ "$TARGETARCH" != "arm" ]; then \
    apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && wget -qO /usr/share/keyrings/postgresql.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && echo "deb [signed-by=/usr/share/keyrings/postgresql.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends "postgresql-client-${PG_CLIENT_MAJOR}" \
    && rm -rf /var/lib/apt/lists/*; \
  fi

COPY package*.json ./
COPY apps/api/package.json apps/api/package.json
COPY packaging/shims packaging/shims
RUN npm ci --omit=dev --workspace @jellyglance/api --include-workspace-root=false

COPY apps/api apps/api
COPY --from=web-builder /app/apps/web/dist apps/web/dist
COPY apps/web/src/whats-new.json apps/web/src/whats-new.json
COPY scripts/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/auth/isConfigured || exit 1

EXPOSE 3000
VOLUME ["/app/config", "/app/backups"]
CMD ["/entrypoint.sh"]
