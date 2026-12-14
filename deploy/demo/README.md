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

### The offline toggle (M4)

Each facility acts through its own offline client. The header shows **Online / Offline**, a **Go offline / Go
online** button and how many of its events are waiting; **Queue** shows them all. A demonstration of a conflict:

1. As `CHPS-001`, issue a referral to `HC-001` (online). It opens with status ISSUED.
2. **Go offline.** On the same referral, **Correct…** (any reason): the event is queued, and the page now shows the facility's last copy. Issue a second referral: it is queued too. **Queue** shows 2 waiting.
3. Switch to `HC-001` (online), open the first referral (paste its id under Inbox → *Open referral by id*), and **Redirect…** it to `DH-001`.
4. Switch back to `CHPS-001`, open **Queue**, **Go online**. Within about 2 s the queue drains. The second referral is committed. The correction is **REJECTED (INVALID_TRANSITION)**: it describes the referral as it was before the redirect. The summary line shows how long the queue took to empty after reconnection.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `CONSOLE_PORT` | 8100 | Host port (bound to 127.0.0.1) |
| `WORKLOAD_DIR`, `WORKLOAD_SEED` | the thesis workload, 20261214 | As in the baseline stack; the console checks that the seed's keys match the registry |
| `BASELINE_PORT`, `ESCROW_PORT`, `PG_PORT` | 8080, 8090, 55432 | As in the baseline stack |

To develop the pages with live reload, run the backend on the host (`node packages/console/src/server/main.ts`, with
`BASELINE_URL` pointing at a running baseline), then `pnpm --filter @referral/console dev`.
