# syntax=docker/dockerfile:1.7

# --- Stage 1: Builder ---
FROM node:22-bookworm AS builder

ENV NODE_OPTIONS="--max-old-space-size=8192"
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
	python3 \
	make \
	g++ \
	pkg-config \
	git \
	libx11-dev \
	libxkbfile-dev \
	libsecret-1-dev \
	libkrb5-dev \
	&& rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json .npmrc ./
COPY build/package.json build/package-lock.json build/.npmrc ./build/
COPY extensions/package.json extensions/package-lock.json ./extensions/
COPY extensions/mysql/package.json extensions/mysql/package-lock.json ./extensions/mysql/
COPY extensions/duckdb/package.json extensions/duckdb/package-lock.json ./extensions/duckdb/
COPY extensions/sqlite/package.json extensions/sqlite/package-lock.json ./extensions/sqlite/

RUN npm install --legacy-peer-deps --ignore-scripts \
	&& npm --prefix build install --legacy-peer-deps --ignore-scripts \
	&& npm --prefix extensions install --legacy-peer-deps --ignore-scripts \
	&& npm --prefix extensions/mysql install --legacy-peer-deps \
	&& npm --prefix extensions/duckdb install --legacy-peer-deps \
	&& npm --prefix extensions/sqlite install --legacy-peer-deps

COPY . .

RUN npm --prefix build run compile \
	&& npm --prefix extensions/mysql run compile \
	&& npm --prefix extensions/duckdb run compile \
	&& npm --prefix extensions/sqlite run compile \
	&& npm --prefix extensions/ai-agents run compile \
	&& npm run download-builtin-extensions \
	&& npm run compile-build \
	&& npm run compile-extensions-build

# --- Stage 2: Runtime ---
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
	ADS_LISTEN_HOST=0.0.0.0 \
	ADS_LISTEN_PORT=8080

RUN apt-get update && apt-get install -y --no-install-recommends \
	libx11-6 \
	libxkbfile1 \
	libsecret-1-0 \
	libkrb5-3 \
	ca-certificates \
	curl \
	sqlite3 \
	postgresql-client \
	default-mysql-client \
	&& rm -rf /var/lib/apt/lists/*

RUN groupadd --gid 1000 adsuser \
	&& useradd --uid 1000 --gid adsuser --shell /bin/bash --create-home adsuser \
	&& mkdir -p /app /data /workspace \
	&& chown -R adsuser:adsuser /app /data /workspace

WORKDIR /app

COPY --from=builder --chown=adsuser:adsuser /app/package.json /app/product.json ./
COPY --from=builder --chown=adsuser:adsuser /app/node_modules ./node_modules
COPY --from=builder --chown=adsuser:adsuser /app/out ./out
COPY --from=builder --chown=adsuser:adsuser /app/extensions ./extensions
COPY --from=builder --chown=adsuser:adsuser /app/.build/builtInExtensions ./.build/builtInExtensions
COPY --chown=adsuser:adsuser docker ./docker

RUN chmod +x /app/docker/entrypoint.sh

USER adsuser

EXPOSE 8080
VOLUME ["/data", "/workspace"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
	CMD curl -fsS http://127.0.0.1:8080/healthz || exit 1

ENTRYPOINT ["/app/docker/entrypoint.sh"]
