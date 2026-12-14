# Referral record framework (Hyperledger Fabric prototype and PostgreSQL baseline)

Research software for an MPhil Computer Science thesis at the University of Cape Coast:
*A blockchain-based framework for inter-facility referral records in Ghana: design, Hyperledger Fabric
prototype, and evaluation against a conventional database baseline.*

> **Synthetic data only.** No real patient, facility-staff or identity data is used anywhere in this
> repository, and nothing here connects to GHIMS or any live health system.

The specification is [`SPEC.md`](SPEC.md). The current milestone and the rules for contributors are in
[`CLAUDE.md`](CLAUDE.md). Pinned versions are in [`VERSIONS.md`](VERSIONS.md).

## Status

Built so far: the Fabric toolchain proof (`packages/prototype`, M5a); the offline facility client (`packages/client`)
and the console's offline toggle (M4), on top of the
web console (`packages/console`, `deploy/demo`, M3) and the PostgreSQL baseline (`packages/baseline`, M2). All are
built on the shared domain model (`packages/common`) and tested with the synthetic workload (`packages/workload`).
M1 to M4 were approved complete on 14 December 2026. **M5a**, the Fabric toolchain proof (Fabric's test network in
BFT mode, a trivial TypeScript chaincode, a Gateway client round trip, memory per container), was approved complete on
14 December 2026. Next: M5b, the prototype (plan `docs/plans/M5b.md`, awaiting approval).

## Requirements

- Windows 11 with WSL2, or Linux
- Docker Desktop (Docker Engine 29.9.2, Compose v5.6.0 tested)
- Node.js 24.22.1 (see `.node-version`)
- pnpm 12.29.0, through corepack: `corepack enable pnpm`. On Windows without administrator rights, add `--install-directory "%APPDATA%\npm"`.

## From a clean checkout

```sh
pnpm install --frozen-lockfile
pnpm run ci          # typecheck and unit tests

# Workload (see docs/EXPERIMENTS.md); the thesis configuration must be APPROVED first
node packages/workload/src/cli.ts generate --config packages/workload/config/thesis.yaml --seed <n> --out <dir>
node packages/workload/src/cli.ts rate-check --out results/m1-rate-check/<UTC time>

# Baseline stack (Docker; see deploy/baseline/README.md)
pnpm stack:baseline up -d --wait
pnpm stack:baseline down

# Demo stack: the baseline plus the web console (see deploy/demo/README.md); never during measured runs
pnpm stack:demo up -d --wait      # then open http://127.0.0.1:8100
pnpm stack:demo down

# Integration tests (start their own stacks): conformance suite, database, fault hooks, 24-hour export chain,
# console in a browser, offline client properties against the baseline, a SIGKILL mid-delivery. The browser test needs headless Chromium once:
pnpm --filter @referral/console exec playwright install --only-shell chromium
pnpm test:integration

# Fabric toolchain proof (M5a). On Windows, Fabric's tools run in Ubuntu 24.04 under WSL with Docker Desktop's
# WSL integration switched on for it (see docs/ARCHITECTURE.md Section 10.3); on Linux, directly.
pnpm fabric:setup                         # once: fabric-samples, Fabric 3.1.5 binaries and images, all pinned
pnpm toolchain:m5a                        # test network in BFT mode, chaincode, Gateway round trip, memory (~9 min)
pnpm analysis:m5a results/m5a-toolchain-a-<time>   # peak memory per container, proposed limits
pnpm test:analysis
```

There is one command per stack (baseline, prototype, demo) and per experiment (E1–E4). They are added here as
each milestone delivers them.
