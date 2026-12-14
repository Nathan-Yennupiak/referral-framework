# Image for the web console (demo stack only; never in measured runs). Build context: the repository root.
# Stage 1 builds the web pages with Vite (dev dependencies); stage 2 holds only the backend's production
# dependencies and the built pages. The backend embeds the offline facility client (M4), which uses Node's
# built-in SQLite (node:sqlite, DECISIONS D-022); each facility's queue file lives in the /data volume. Node 24 runs the TypeScript sources directly, as the baseline image does.
FROM node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS web
RUN npm install -g pnpm@12.29.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/common/package.json packages/common/
COPY packages/workload/package.json packages/workload/
COPY packages/client/package.json packages/client/
COPY packages/console/package.json packages/console/
RUN pnpm install --frozen-lockfile --filter "@referral/console..."
COPY packages/console/vite.config.ts packages/console/
COPY packages/console/src/web packages/console/src/web
RUN pnpm --filter @referral/console run build

FROM node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53
RUN npm install -g pnpm@12.29.0 && mkdir /data && chown node:node /data
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/common/package.json packages/common/
COPY packages/workload/package.json packages/workload/
COPY packages/client/package.json packages/client/
COPY packages/console/package.json packages/console/
RUN pnpm install --frozen-lockfile --prod --filter "@referral/console..."
COPY packages/common/src packages/common/src
COPY packages/workload/src packages/workload/src
COPY packages/client/src packages/client/src
COPY packages/console/src/server packages/console/src/server
COPY --from=web /app/packages/console/dist/web packages/console/dist/web
USER node
