# Referral record framework (Hyperledger Fabric prototype and PostgreSQL baseline)

Research software for an MPhil Computer Science thesis at the University of Cape Coast:
*A blockchain-based framework for inter-facility referral records in Ghana: design, Hyperledger Fabric
prototype, and evaluation against a conventional database baseline.*

> **Synthetic data only.** No real patient, facility-staff or identity data is used anywhere in this
> repository, and nothing here connects to GHIMS or any live health system.

The specification is [`SPEC.md`](SPEC.md). The current milestone and the rules for contributors are in
[`CLAUDE.md`](CLAUDE.md). Pinned versions are in [`VERSIONS.md`](VERSIONS.md).

## Status

Milestone **M2**: the PostgreSQL baseline (`packages/baseline`, `deploy/baseline`), built on the shared domain
model (`packages/common`) and tested with the synthetic workload (`packages/workload`). The prototype follows from M5.
M2 was approved complete on 14 December 2026. Next: the web console (M3, plan `docs/plans/M3.md`).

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
pnpm test:integration   # conformance suite, database, fault hooks, 24-hour export chain (starts its own stacks)
```

There is one command per stack (baseline, prototype, demo) and per experiment (E1–E4). They are added here as
each milestone delivers them.
