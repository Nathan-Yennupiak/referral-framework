# Referral record framework (Hyperledger Fabric prototype and PostgreSQL baseline)

Research software for an MPhil Computer Science thesis at the University of Cape Coast:
*A blockchain-based framework for inter-facility referral records in Ghana: design, Hyperledger Fabric
prototype, and evaluation against a conventional database baseline.*

> **Synthetic data only.** No real patient, facility-staff or identity data is used anywhere in this
> repository, and nothing here connects to GHIMS or any live health system.

The specification is [`SPEC.md`](SPEC.md). The current milestone and the rules for contributors are in
[`CLAUDE.md`](CLAUDE.md). Pinned versions are in [`VERSIONS.md`](VERSIONS.md).

## Status

Milestone **M1**: the shared domain model (`packages/common`) and the synthetic workload generator and replayer
(`packages/workload`). Neither system under test exists yet (baseline from M2, prototype from M5).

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
```

There is one command per stack (baseline, prototype, demo) and per experiment (E1–E4). They are added here as
each milestone delivers them.
