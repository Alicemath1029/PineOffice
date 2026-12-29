# The build only accepts the files in Dockerfile.dockerignore.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS dependencies
WORKDIR /build
ENV CI=true PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
ARG NPM_CONFIG_REGISTRY=https://registry.npmjs.org
RUN npm install --global --ignore-scripts --no-audit --no-fund pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile

FROM dependencies AS build
COPY tsconfig.json tsconfig.server.json ./
COPY apps/server/ apps/server/
COPY apps/web/ apps/web/
COPY packages/shared/ packages/shared/
RUN pnpm run build:server && pnpm run build:web && find dist -name '*.map' -delete

FROM dependencies AS production
RUN pnpm install --prod --offline --ignore-scripts --frozen-lockfile

FROM caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS proxy
RUN setcap -r /usr/bin/caddy && chown -R 1001:1001 /data /config
COPY deploy/Caddyfile /etc/caddy/Caddyfile
USER 1001:1001

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS linux
RUN apt-get -o Acquire::Retries=3 update \
  && apt-get -o Acquire::Retries=3 install -y --no-install-recommends git ca-certificates fonts-wqy-zenhei fonts-liberation \
    libasound2 libatk-bridge2.0-0 libatk1.0-0 libcairo2 libcups2 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0 \
    libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
  && rm -rf /var/lib/apt/lists/*

FROM linux AS studio
WORKDIR /opt/pine
ENV NODE_ENV=production PINE_CONTAINER=1 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=production /build/node_modules/ node_modules/
RUN PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT=120000 node node_modules/playwright/cli.js install --only-shell chromium
COPY --from=build /build/package.json ./
COPY --from=build /build/dist/ dist/
COPY fixtures/storefront/ fixtures/storefront/
RUN git --version && node -e "require('node:sqlite');require('playwright')" \
  && install -d -o node -g node -m 0700 /var/lib/pine
USER node
# The portable offline demo has no host mount privileges. Explicit legacy backend.
ENV PINE_STORAGE=git
CMD ["node","dist/apps/server/main.js","--offline","--data","/var/lib/pine"]
