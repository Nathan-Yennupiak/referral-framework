# Image for the baseline service, its init step and the escrow store. Build context: the repository root.
# Node 24 runs the TypeScript sources directly (type stripping), as the workload tools do on the host.
FROM node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53
RUN npm install -g pnpm@12.29.0 && mkdir /data && chown node:node /data
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/common/package.json packages/common/
COPY packages/workload/package.json packages/workload/
COPY packages/baseline/package.json packages/baseline/
RUN pnpm install --frozen-lockfile --prod --filter "@referral/baseline..."
COPY packages/common/src packages/common/src
COPY packages/baseline/src packages/baseline/src
USER node
