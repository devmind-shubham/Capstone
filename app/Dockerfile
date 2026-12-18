# Build context is the app folder itself, so this can be built from any commit's
# exported files (see rollback-core/src/deploy/docker.ts).
FROM node:22-slim

# Prisma needs OpenSSL to detect its engine correctly.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /srv/app

# Dependency layer first so it is cached across versions with the same package.json.
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY . .
RUN npx prisma generate

ARG APP_VERSION=dev
ARG GIT_SHA=unknown
ENV APP_VERSION=${APP_VERSION} GIT_SHA=${GIT_SHA} NODE_ENV=production PORT=3000

USER node
EXPOSE 3000

# Migrations run on start so the schema matches the code that is starting.
CMD ["sh", "-c", "npx prisma migrate deploy && npx tsx src/server.ts"]
