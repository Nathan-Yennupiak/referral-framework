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
| Memory available to Docker | 7.6 GiB + 2 GiB swap (WSL2 default) at M0. Pending: final explicit `.wslconfig` value set in M5a |
| Power | Mains power; plan for measured runs pending (risk R4 in the M0 plan) |

## Software versions

See `VERSIONS.md`. The final versions used in the experiments are copied here in M7.

| Item | Value |
| --- | --- |
| Hyperledger Fabric | Pending (proposed 3.1.5) |
| PostgreSQL | Pending (M2) |
| Node.js | 24.22.1 (host); 22.12.0 (chaincode runtime, inside fabric-nodeenv:2.5.8) |
| Docker / Docker Compose | Docker Engine 29.9.2 (Docker Desktop 4.96.1) / Compose v5.6.0 |

## Pending values

| Value | Filled in by |
| --- | --- |
| Memory limit set on each container | M5a (proposed from measurements), M5b |
| Peak memory per container; total prototype memory under the capacity ramp | M5a, M5b |
| Computed 1x, 10x and 100x reference rates (events per hour and per second) | M1 |
| Confirmation that 1 event/s exceeds the 100x rate | M1 |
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
