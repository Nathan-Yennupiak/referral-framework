# Baseline stack

The conventional comparison system (SPEC.md Section 9; `docs/plans/M2.md`). It has one custodian's service and a
PostgreSQL database, plus an escrow store held by a second party (`MINISTRY`).

| Container | What it is | Memory limit (provisional) |
| --- | --- | --- |
| `postgres` | PostgreSQL 19.0. The **owner** role `custodian` is the custodian; the service connects as `referral_app` | 512 MiB |
| `baseline-init` | One-shot. Loads `registry.json` into the database as the owner, then exits | 256 MiB |
| `escrow` | MINISTRY's escrow store: append-only deposits on its own volume, each one checked | 192 MiB (Node heap 128 MiB) |
| `baseline` | The service: shared API v1, signed responses and receipts, access events, hourly exports | 384 MiB (Node heap 256 MiB) |

The memory limits are provisional. SPEC.md Section 3 has the final limits proposed in M5a, from measurements.
The peaks measured in M2 are in `docs/candidate-notes/M2.md`.

## One command

```sh
pnpm stack:baseline up -d --wait     # start (builds the image the first time)
pnpm stack:baseline down             # stop; add -v to delete the database and escrow volumes
pnpm stack:baseline:faults up -d --wait   # scenario runs only: fault hooks on (needs ADMIN_TOKEN)
```

By default it serves the thesis workload's registry from `results/workloads/thesis-seed-20261214/`, which you
create with:

```sh
node packages/workload/src/cli.ts generate --config packages/workload/config/thesis.yaml --seed 20261214 --out results/workloads/thesis-seed-20261214
```

## Settings (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `WORKLOAD_DIR` | `../../results/workloads/thesis-seed-20261214` | Folder holding `registry.json` |
| `WORKLOAD_SEED` | `20261214` | Seed of that workload. The baseline's key is `deriveKey(seed, "BASELINE")` and the escrow store's is `deriveKey(seed, "MINISTRY")` (DECISIONS D-013). **Must match `WORKLOAD_DIR`** |
| `EXPORT_MODE` | `interval` | `interval`: export every `EXPORT_INTERVAL_MINUTES`. `manual`: tests only; adds `POST /admin/export {at}` (needs `ADMIN_TOKEN`) to export at a simulated time |
| `EXPORT_INTERVAL_MINUTES` | `60` | Export interval (`CONFIG`, decided default) |
| `ACCESS_LOGGING` | `on` | `off` exists only for E2's with/without comparison (SPEC.md Section 15) |
| `ADMIN_TOKEN` | (none) | Required with the fault hooks or manual exports; sent as the `x-admin-token` header |
| `BASELINE_PORT`, `ESCROW_PORT`, `PG_PORT` | `8080`, `8090`, `55432` | Host ports, all bound to `127.0.0.1` |
| `OWNER_DB_PASSWORD`, `APP_DB_PASSWORD` | lab defaults | Synthetic passwords for the laboratory network only |

## Fault hooks (scenario runs only)

`POST /admin/fault` with header `x-admin-token`. The route exists only with `compose.faults.yaml`. That override
file is also the only place the service receives the owner's credentials.

```json
{"hook": "stop"}
{"hook": "refuse", "facilities": ["CHPS-014"], "mode": "reject"}      // or "ignore"
{"hook": "alter", "action": "modify", "eventId": "...", "set": {"urgency": "ROUTINE"}}
{"hook": "alter", "action": "delete", "eventId": "..."}
{"hook": "selective-export", "eventIds": ["..."]}
{"hook": "clear"}
```

## What is deliberately weak

The application role cannot update or delete events, access events, the audit log or exports: triggers and
privileges reject it. The **owner** (`custodian`) can still change anything, and its changes do not appear in
`audit_log`. That is the realistic weakness of a single custodian, and E3 measures it. It is not a bug to fix.
