# Demo stack

The baseline stack, unchanged, plus the web console (SPEC.md Section 13; `docs/plans/M3.md`). For demonstrations
only: **never run it during measured runs** (SPEC.md Section 3). The console is not a measured component.

| Container | What it is | Memory limit (provisional) |
| --- | --- | --- |
| `postgres`, `baseline-init`, `escrow`, `baseline` | The baseline stack, included from `deploy/baseline/compose.yaml` | See `deploy/baseline/README.md` |
| `console` | The console backend and the built web pages | 192 MiB (Node heap 128 MiB) |

## One command

```sh
pnpm stack:demo up -d --wait     # start (builds both images the first time)
# open http://127.0.0.1:8100
pnpm stack:demo down             # stop; add -v to delete the database, escrow and console volumes
```

Like the baseline stack, it uses the thesis workload's registry in `results/workloads/thesis-seed-20261214/`. The
console also reads that folder's `manifest.json`, for the region (the suggested demo path) and the reason codes.
Create the folder once with:

```sh
node packages/workload/src/cli.ts generate --config packages/workload/config/thesis.yaml --seed 20261214 --out results/workloads/thesis-seed-20261214
```

The database starts empty. A demonstration in the browser:

1. **Acting as** `CHPS-001` (top of the list, "Suggested demo path"). **New referral** → receiving facility, urgency and referral reason → **Issue referral**.
2. Switch **Acting as** to the receiving facility. The same referral reloads with the buttons the rules allow: **Acknowledge**, then **Arrived**, then **Counter-refer**.
3. Switch back to the referring facility to see the whole timeline, the receipts, the green "console checks" badge (click it for the details) and the access log.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `CONSOLE_PORT` | 8100 | Host port (bound to 127.0.0.1) |
| `WORKLOAD_DIR`, `WORKLOAD_SEED` | the thesis workload, 20261214 | As in the baseline stack; the console checks that the seed's keys match the registry |
| `BASELINE_PORT`, `ESCROW_PORT`, `PG_PORT` | 8080, 8090, 55432 | As in the baseline stack |

To develop the pages with live reload, run the backend on the host (`node packages/console/src/server/main.ts`, with
`BASELINE_URL` pointing at a running baseline), then `pnpm --filter @referral/console dev`.
