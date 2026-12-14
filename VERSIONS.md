# Pinned versions

Every version the software depends on. JavaScript packages are pinned exactly in each `package.json` and in
`pnpm-lock.yaml`; this file records why, and when anything changed. **Record every upgrade in the change log at
the bottom**, with the date and reason (SPEC.md Section 2, rule 10).

Status column: **in use** = installed and exercised; **proposed** = chosen in the M0 plan, pinned when the
milestone that needs it starts (exact tag and image digest recorded then).

## Host machine and tools

| Component | Version | Status | Notes |
| --- | --- | --- | --- |
| Windows | 11 Pro 10.0.26200 | in use | |
| WSL | 2.7.13.0, kernel 6.18.33.2 | in use | Docker gets 7.6 GiB RAM + 2 GiB swap (WSL default; no `.wslconfig`) |
| Docker Desktop | 4.96.1 (244132) | in use | |
| Docker Engine | 29.9.2 | in use | cgroup v2, overlayfs |
| Docker Compose | v5.6.0 | in use | |
| Node.js (host, services, tools) | 24.22.1 | in use | `.node-version`; Node 24 LTS, security support to 30 April 2028 |
| pnpm | 12.29.0 | in use | via corepack; `packageManager` field in `package.json` |
| git | 2.56.1.windows.2 | in use | |
| Python (analysis) | 3.13.15 | proposed (M7) | project virtual environment `analysis/.venv` |

## JavaScript development tools (root `package.json`)

| Package | Version | Status |
| --- | --- | --- |
| typescript | 7.0.2 | in use |
| vitest | 5.1.2 | in use |
| @types/node | 24.19.5 | in use |
| fast-check | 4.11.0 | in use (M1, property tests) |
| @types/pg | 8.23.1 | in use (M2, baseline) |
| react, react-dom | 19.3.1 | in use (M3, console pages; bundled at build time) |
| @types/react, @types/react-dom | 19.3.3, 19.3.0 | in use (M3) |
| vite | 8.4.2 | in use (M3, builds the console pages). The plan named 8.4.3; pnpm's minimum-release-age policy refused it, and 8.4.2 is the version Vitest already used (DECISIONS D-021) |
| @vitejs/plugin-react | 6.3.1 | in use (M3) |
| playwright | 1.66.0 | in use (M3, the console's browser test only) |
| Chromium headless shell | 160.0.8195.19 (Playwright build 1259), installed by `playwright install --only-shell chromium` | in use (M3, browser test only; never in measured runs) |

## Runtime libraries

| Package | Version | Used in | Notes |
| --- | --- | --- | --- |
| zod | 4.6.7 | common, workload | Schemas |
| @noble/hashes | 2.5.0 | common | SHA-256, SHA-512 |
| @noble/ed25519 | 3.3.0 | common | Ed25519, strict RFC 8032 verification (DECISIONS D-011) |
| canonicalize | 5.1.0 | common | RFC 8785 JCS; requires Node ≥ 22 |
| ulid | 3.0.2 | workload, baseline, console | Seeded ULIDs in the workload; access-event and export ids in the baseline (never in common/, which the chaincode runs) |
| pure-rand | 8.4.2 | workload | Seeded xoroshiro128+ |
| undici | 8.14.1 | workload (replayer) | Requires Node ≥ 22.19; host only (DECISIONS D-016) |
| commander | 15.1.0 | workload (CLI) | |
| yaml | 2.9.1 | workload | Configuration files (not listed in the M1 plan; added for reading the generator's configuration) |
| fastify | 5.12.9 | baseline (service, escrow store), console (backend) | HTTP server (SPEC.md Section 6); later also the gateways |
| pg | 8.23.1 | baseline | node-postgres driver |
| @fastify/static | 11.0.0 | console | Serves the built console pages |

Later packages are pinned in the milestone that first uses them.

## Hyperledger Fabric

| Component | Version | Status | Source |
| --- | --- | --- | --- |
| fabric-peer, fabric-orderer, fabric-ccenv images | 3.1.5 | proposed (M5a) | https://github.com/hyperledger/fabric/releases |
| Fabric binaries (`peer`, `configtxgen`, `osnadmin`) | 3.1.5 | proposed (M5a) | `install-fabric.sh -f 3.1.5` (the script defaults to 2.5.16) |
| Fabric CA | 1.5.24 | proposed (M5b), only if Fabric CA is chosen over cryptogen | https://github.com/hyperledger/fabric-ca/releases |
| fabric-nodeenv (chaincode runtime) | 2.5.8 (Node 22.12.0, measured), digest sha256:17e2d447ca0de5b4e3f6950a1c9b24ecfdeecdd90e111e11d771970d35159bf1, 570 MB | pulled; used from M5a | https://github.com/hyperledger/fabric-chaincode-node/blob/main/COMPATIBILITY.md |
| fabric-contract-api, fabric-shim | 2.5.8 | proposed (M5a) | npm registry |
| @hyperledger/fabric-gateway | 1.13.0 (requires Node ≥ 22.12.0) | proposed (M5a) | https://github.com/hyperledger/fabric-gateway/releases |
| @grpc/grpc-js | 1.14.x, exact version from the lockfile | proposed (M5a) | |

## Databases

| Component | Version | Status |
| --- | --- | --- |
| PostgreSQL | 19.0, image `postgres:19.0-alpine` @ sha256:5ff02674c0b20dbb699e58729e56619dec69c9f3f691f303b629c0326f552c89 (server log at start-up: "starting PostgreSQL 19.0 on x86_64-pc-linux-musl") | in use (M2); B-Q1, DECISIONS D-018 |
| SQLite (offline queue) | 3.53.4, bundled in Node 24.22.1 and used through the built-in `node:sqlite` module ("Stability 1.2, Release candidate" since Node 24.15.0); measured with `select sqlite_version()` on the host and in the pinned node image. No npm dependency | in use (M4); O-Q1, DECISIONS D-022 |

## Container images (baseline M2, demo M3)

| Image | Tag and digest | Used for |
| --- | --- | --- |
| node | `24.22.1-alpine` @ sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 (Node v24.22.1, measured) | Base of `referral-baseline:m2` (service, init, escrow store); pnpm 12.29.0 installed in the image with npm |
| postgres | `19.0-alpine` @ sha256:5ff02674c0b20dbb699e58729e56619dec69c9f3f691f303b629c0326f552c89 | Baseline database |
| node (same digest as above) | `24.22.1-alpine` | Both stages of `referral-console:m3` (`deploy/demo/console.Dockerfile`): Vite build, then the backend with production dependencies only |

Both are pinned by digest in `deploy/baseline/Dockerfile` and `deploy/baseline/compose.yaml`.

## CI (GitHub Actions, `.github/workflows/ci.yml`)

| Component | Version |
| --- | --- |
| Runner image | ubuntu-24.04 |
| Node.js matrix | 24.22.1 (host) and 22.12.0 (exactly the Node inside fabric-nodeenv:2.5.8; see DECISIONS D-004) |
| actions/checkout | v7.0.1 @ 3d3c42e5aac5ba805825da76410c181273ba90b1 |
| actions/setup-node | v7.2.0 @ 8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce |
| pnpm/action-setup | v6.1.1 @ 73e46992e05b19abd31f2f3c20e0e7370d762115 |

## Change log

| Date | Change | Reason |
| --- | --- | --- |
| 2026-12-14 | Initial pins (M0) | Plan `docs/plans/M0.md` approved |
| 2026-12-14 | M1 libraries added (see the runtime library table) | Plan `docs/plans/M1.md` approved |
| 2026-12-14 | M2: fastify 5.12.9, pg 8.23.1, @types/pg 8.23.1; images node:24.22.1-alpine and postgres:19.0-alpine pinned by digest | Plan `docs/plans/M2.md` approved (B-Q1: PostgreSQL 19.0) |
| 2026-12-14 | M3: react 19.3.1, vite 8.4.2, @vitejs/plugin-react 6.3.1, @fastify/static 11.0.0, playwright 1.66.0 (Chromium headless shell 160.0.8195.19) | Plan `docs/plans/M3.md` approved (D-020); vite 8.4.2, not 8.4.3 (D-021) |
| 2026-12-14 | M4: no new dependency; SQLite 3.53.4 through Node's built-in `node:sqlite` | Plan `docs/plans/M4.md` approved (O-Q1, D-022) |
