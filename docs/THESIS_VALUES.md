# Values for the thesis's methods chapter

Values Chapter Three still needs (SPEC.md Section 16). Every value here is **measured or recorded from a run**,
never estimated. "Pending" means not yet available; it is filled in by the milestone named.

## Hardware and platform (measured 13 December 2026, M0 preflight)

| Item | Value |
| --- | --- |
| Processor | Intel Core i7-1165G7 @ 2.80 GHz (11th generation, laptop), 4 cores, 8 threads |
| RAM | 16 GB installed (15.7 GiB usable) |
| Storage | Samsung MZALQ512HALU 512 GB NVMe SSD |
| Operating system | Windows 11 Pro 10.0.26200, with WSL 2.7.13.0 (kernel 6.18.33.2) |
| Memory available to Docker | 7.6 GiB + 2 GiB swap (WSL2 default) at M0 and throughout M5a. Proposed for M5b: `memory=10GB`, `swap=0` (M5a candidate notes; F-Q3), pending approval |
| Power | Mains power; plan for measured runs pending (risk R4 in the M0 plan) |

## Software versions

See `VERSIONS.md`. The final versions used in the experiments are copied here in M7.

| Item | Value |
| --- | --- |
| Hyperledger Fabric | 3.1.5 (peer and orderer images by digest in `VERSIONS.md`; first used in M5a) |
| PostgreSQL | Pending (M2) |
| Node.js | 24.22.1 (host); 22.12.0 (chaincode runtime, inside fabric-nodeenv:2.5.8) |
| Docker / Docker Compose | Docker Engine 29.9.2 (Docker Desktop 4.96.1) / Compose v5.6.0 |

## Reference loads (M1, computed 2026-12-14)

Source: `node packages/workload/src/cli.ts loads --config packages/workload/config/thesis.yaml`. The same values
are in the workload manifest (`results/samples/workload-thesis-seed-20261214/manifest.json`). The parameters were
approved before computation (DECISIONS D-017). Anchor definition: NAMED (referrals whose ISSUE or REDIRECT names
the teaching hospital).

| Value | Result |
| --- | --- |
| Anchor | 1,565 referrals per year at the teaching hospital (Surazu & Korsah, 2023) |
| P(a regional referral names the teaching hospital) | 0.041250 (exact) |
| Expected events per referral (including corrections) | 3.7796 (exact) |
| Regional referrals per year at 1x | 37,939 |
| 1x load | 16.369 events/hour = 0.004547 events/s |
| 10x load | 163.69 events/hour = 0.04547 events/s |
| 100x load | 1,636.9 events/hour = 0.4547 events/s |
| **1 event/s exceeds the 100x load** | **Yes** (1 / 0.4547 = 2.2 times) |
| Thesis workload | seed 20261214; 30 days; 3,132 referrals; 11,802 events; events.ndjson SHA-256 `10ef11ded21407ba4e1e0da8573e33631adb3216f8c784124f9c398eb1fb4d11` |
| Simulation cross-check (this file vs exact) | anchor fraction 0.0383 vs 0.0413; events per referral 3.768 vs 3.780 |
| Bailey et al. (2019) check (district onward share) | 0.228 in the model (157 originated / 689 received) vs 0.09 published; different denominators (M1-Q3) |

## Fabric toolchain memory (M5a, measured 14 December 2026)

These numbers are from **fabric-samples' test network**, not from our prototype. They size the containers for M5b
and are not a thesis result.

- **Setup:** 4 BFT orderers, 2 peers, LevelDB, and the trivial `hello` chaincode.
- **Phases:** 2 minutes idle; the chaincode deploy; 3 minutes of load at 10 submits/s (1,800 submits, all committed); 2 minutes idle; the orderer check.
- **Sampling:** `docker stats` about once a second.
- **Processing:** `python analysis/m5a_memory.py <run>`.
- **Raw data:** `results/samples/m5a-toolchain-a-20261214T140508Z` (Run A: unmodified, no limits, default logging) and `results/samples/m5a-toolchain-b-20261214T141519Z` (Run B: the proposed limits applied, logging at WARNING).

| Container (kind) | Peak, Run A (MiB) | Peak, Run B (MiB) | Proposed limit (MiB) |
| --- | --- | --- | --- |
| peer (peer0.org1 / peer0.org2) | 156.5 / 160.8 | 163.0 / 163.6 | 256 |
| orderer (1 / 2 / 3 / 4) | 44.73 / 45.18 / 42.98 / 43.55 | 45.2 / 44.44 / 45.14 / 43.75 | 128 |
| chaincode, run by each peer (org1 / org2) | 80.81 / 80.8 | 77.23 / 76.76 | 160 (the test network's own setting is 2048) |
| chaincode build containers (deploy only; Fabric gives no setting to limit them) | 98.54 | 98.94 | not settable (rule would give 192) |

- **Rule (`CONFIG`):** the larger of 1.5 × peak and peak + 64 MiB, rounded up to a multiple of 32 MiB, from Run A's peaks.
- **Run B result:** it ran inside these limits with no container OOM-killed.

**Projection to M5b's design** (`projection.json`, a projection, not a measurement): 5 peers, 4 orderers and 5 chaincode containers.

- **Peaks:** 1,388.8 MiB from Run A; 1,385.0 MiB from Run B.
- **Proposed limits:** 2,592 MiB.
- **Left out:** the five gateways, which M5a does not measure. M5b measures the real total under the capacity ramp.

## Pending values

| Value | Filled in by |
| --- | --- |
| Memory limit set on each container (final) | M5b (M5a's proposals are above) |
| Peak memory per container in the prototype; total prototype memory under the capacity ramp | M5b |
| Ramp step size and step duration | M6 |
| Whether any run was discarded for swapping | M7 |
| Pilot-run problems and changes made | M7 |
| Dates the experiments ran | M7 |
| Counts of excluded runs | M7 |

## Decided values: confirmation that each was used as specified

Each row is confirmed from the run manifests in M7.

| Decided value | Confirmed |
| --- | --- |
| 60-minute escrow export interval | Pending |
| 100 ms delay, 20 ms jitter, no packet loss | Pending |
| Capacity thresholds: 95th-percentile write latency 2 s; error rate 1% | Pending |
| 2-minute warm-up | Pending |
| 300 events at 1 event/s per light-load run | Pending |
| Offline periods of 1, 6 and 24 hours of referral activity | Pending |
| Outcome rates (90/5/5; 83/17; 90% counter-referred; 2% corrected) | Pending |
| Ownership proportions (60% GHS, 20% CHAG, 20% PRIVATE; regional to GHS; teaching to TEACHING) | Pending |
