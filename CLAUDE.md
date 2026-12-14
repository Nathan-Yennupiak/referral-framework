# CLAUDE.md

Research software for an MPhil Computer Science thesis (University of Cape Coast): a blockchain-based
framework for inter-facility referral records in Ghana, implemented on Hyperledger Fabric v3 and compared
with a conventional PostgreSQL baseline. **`SPEC.md` is the single source of truth. Read it before working.**
If `SPEC.md` and `docs/thesis/chapter-three-methods.md` disagree, stop and ask the candidate; do not resolve it.

## Current milestone

**M5b: the prototype** (five organisations, BFT ordering, chaincode, five gateways, access events). Plan
`docs/plans/M5b.md` written 14 December 2026; **awaiting the candidate's approval** (questions P-Q1 to P-Q6).
Write no M5b code until approved. First step once approved: `.wslconfig` `memory=10GB`, `swap=0` (D-026).
M1 to M5a were approved complete on 14 December 2026. **Never change
`packages/workload/config/thesis.yaml` without a new decision entry.**

**M0** is still open: the first push to GitHub must show CI green (DECISIONS D-009). Pushed to
https://github.com/Nathan-Yennupiak/referral-framework on 14 December 2026; the first run did not start because the
GitHub account is locked for a billing issue (only the candidate can clear it). Both unit jobs were re-run
locally on Linux (Docker) from a clean checkout of cc4d540 and pass; nothing in the code blocks CI.
Open questions: D1–D5 (spec vs Chapter Three) and Q3–Q5 in `docs/plans/M0.md`.

Update this section at the start and end of every milestone.

## Non-negotiable rules (SPEC.md Section 2)

1. **Never fabricate, hard-code, round or adjust a result.** Every number comes from a recorded run, processed by scripts in `analysis/`.
2. **Never weaken a security check, test or threshold to make something pass.** If an outcome differs from its prediction, record it and report it.
3. **Never change a requirement, experiment, prediction or the research design silently.** If the spec seems wrong or ambiguous, stop and ask. Record the decision in `docs/DECISIONS.md`.
4. **Keep the two systems equal:** same API, lifecycle rules, signatures, workload files, hardware, network profile, measurement code.
5. **Synthetic data only.** No real names, Ghana Card numbers, phone numbers or patient data anywhere, including fixtures. No connection to GHIMS or any live system.
6. **No personal data on the ledger or in shared tables.** Only signed metadata and hashes.
7. **One milestone at a time,** in the order of SPEC.md Section 17. Do not start the next until the current one meets its acceptance criteria and the candidate approves.
8. **Plan before code.** For each milestone write `docs/plans/M<n>.md` and wait for approval.
9. **Tests are written with the code.** A milestone is not done until its tests pass.
10. **Pin every version** (lockfiles plus `VERSIONS.md`, including Docker, Compose, Fabric images, Node.js, PostgreSQL). Record every upgrade.
11. **Open source only.** No paid services or proprietary dependencies.
12. **Verify against current official documentation before relying on memory** for anything about Hyperledger Fabric. Cite the doc page in `docs/DECISIONS.md` when it drives a decision.
13. `CONFIG` values are defaults you may set and must document. `TBD-CANDIDATE` values need the candidate's decision: propose a default with reasons, then wait.

Memory is a first-class constraint (16 GB machine; Docker currently gets 7.6 GiB). One stack at a time; a memory
limit on every container; Fabric logging at `WARNING` during measured runs. See SPEC.md Section 3.

## Commands

Prerequisites: Node.js 24.22.1 (see `.node-version`), pnpm 12.29.0 via corepack, Docker Desktop with WSL2.

```sh
pnpm install --frozen-lockfile   # install exactly what the lockfile pins
pnpm run typecheck               # tsc --noEmit in every package
pnpm test                        # Vitest, all packages
pnpm run ci                      # typecheck + test, as CI runs it
```

```sh
pnpm run test:chaincode-runtime  # the subset CI runs on Node 22.12.0 (chaincode runtime)
node packages/workload/src/cli.ts generate --config <yaml> --seed <n> --out <dir>
node packages/workload/src/cli.ts loads --config <yaml>        # refuses PROPOSED configs
node packages/workload/src/cli.ts replay --workload <dir> --target <url> --mode light --out <dir>
node packages/workload/src/cli.ts rate-check --out results/m1-rate-check/<UTC time>
```

```sh
pnpm stack:baseline up -d --wait  # baseline stack (deploy/baseline/README.md); `down` to stop
pnpm stack:baseline:faults up -d --wait   # with fault hooks (scenario runs only; needs ADMIN_TOKEN)
pnpm stack:demo up -d --wait      # demo stack: baseline + web console on http://127.0.0.1:8100 (never in measured runs)
pnpm test:integration            # Docker: conformance, database, faults, 24-hour export chain, console in Chromium,
                                 # offline client properties against the baseline, SIGKILL mid-delivery,
                                 # M5a round trip on Fabric's test network (needs `pnpm fabric:setup` once)
                                 # (once: pnpm --filter @referral/console exec playwright install --only-shell chromium)
```

```sh
pnpm fabric:setup                 # once: Fabric toolchain in WSL at the pinned versions (idempotent)
pnpm toolchain:m5a                # M5a Run A on the unmodified BFT test network; `--run B --limits <file>` for Run B
pnpm analysis:m5a <run dir>       # peaks, proposed limits, M5b projection (Python, standard library)
pnpm test:analysis                # unit tests of analysis/
```

Integration test files are named `*.it.ts`, so `pnpm test` never starts Docker. The prototype, demo and
experiments get one command each as they are built.

## Machine notes (Windows 11)

- pnpm shims live in `%APPDATA%\npm` (corepack could not write to `C:\Program Files\nodejs` without admin rights).
- Git for Windows sets `core.autocrlf=true` system-wide; `.gitattributes` forces LF in this repository. Clone
  `fabric-samples` with `git clone -c core.autocrlf=false`.
- Fabric's tools run in the WSL distribution `Ubuntu-24.04` (user `fabric`; `~/fabric` holds fabric-samples and the
  binaries; `~/.local/node` the pinned Node). Drive them through `packages/prototype/scripts/*.sh` via
  `wsl.exe -d Ubuntu-24.04 -- bash <script>`; inline `bash -c '...'` through wsl.exe mangles quoting, and Git Bash
  rewrites Linux paths unless `MSYS_NO_PATHCONV=1`. Do not restart Ubuntu while Docker Desktop sets up its integration.
- Docker Desktop's WSL integration list is `IntegratedWslDistros` in `%APPDATA%\Docker\settings-store.json`.

## Conventions

- TypeScript strict, ES modules, one pnpm package per component under `packages/`.
- Exact versions in `package.json` (`savePrefix: ""`); record every new or upgraded dependency in `VERSIONS.md`.
- Every non-obvious decision goes in `docs/DECISIONS.md` (date, decision, alternatives, reason, doc link).
- After each milestone: report to the candidate (SPEC.md Section 17) and write `docs/candidate-notes/M<n>.md`.
- Write documentation for a reader who has never used Fabric; define each Fabric term at first use.
