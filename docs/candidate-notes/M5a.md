# Candidate notes: M5a (the Fabric toolchain proof)

Status: **approved complete by the candidate on 14 December 2026**, with M5a-Q1 to M5a-Q3 as recommended (DECISIONS D-026). All three parts of the acceptance criterion are met:

- **Submit and query succeed.**
  - Fabric's own test network ran in BFT mode: 4 orderers and 2 peers.
  - Our TypeScript chaincode was deployed on it.
  - A Node program using the Fabric Gateway client:
    - asked each organisation's peer who it was (`Org1MSP`, `Org2MSP`);
    - wrote a value through Org1, committed in 198 ms;
    - read the value back from both organisations' peers;
    - was refused, correctly, when it read a key that was never written.
- **Versions pinned.**
  - Fabric 3.1.5 images by digest and binaries; the chaincode runtime `fabric-nodeenv` 2.5.8, pinned by image ID.
  - fabric-samples at a fixed commit; gateway client 1.13.0; Ubuntu 24.04.5 in WSL; Node 24.22.1 inside it.
  - All are listed in `VERSIONS.md`. The scripts refuse to run with anything else.
- **Memory per container measured and limits proposed.**
  - Every container was sampled about once a second through two full runs.
  - The proposed limits were then applied in a second run, which completed its whole workload with no container killed for lack of memory.

## What was built, in plain language

**M5a proves Fabric's tools work on this laptop, before anything of ours depends on them** (SPEC §10.1, step 1).
It uses Fabric's sample "test network" exactly as published, not our network. The Fabric words used here are defined
in `docs/ARCHITECTURE.md` Section 10.1. In short:
- a **peer** keeps the ledger and runs chaincode;
- an **orderer** puts transactions into blocks;
- **BFT ordering** keeps working with one of four orderers faulty or gone.

**One command does everything:** `pnpm toolchain:m5a`. It:
1. starts the network;
2. creates the channel;
3. deploys a tiny contract (`put`, `get`, `whoami`);
4. does the round trip above;
5. sends 1,800 writes over 3 minutes (10 per second, about 22 times the thesis's 100x reference rate);
6. stops one orderer, then two, then restarts them;
7. records every container's memory throughout;
8. shuts the network down.

Fabric's scripts are Linux scripts, so they run in Ubuntu inside WSL, which I installed (F-Q2). Our code stays on D:.

## How to run it

One-time setup. It is idempotent and safe to re-run; it installs Node, fabric-samples, Fabric's binaries and images,
all pinned:

```sh
pnpm fabric:setup
```

Then, with no other stack running:

```sh
pnpm toolchain:m5a                       # Run A: the unmodified network (about 9 minutes)
pnpm analysis:m5a results/m5a-toolchain-a-<time>          # peaks, proposed limits, M5b projection
pnpm toolchain:m5a --run B --limits results/m5a-toolchain-a-<time>/limits.json   # Run B: inside those limits
pnpm test:integration                    # now includes the M5a round trip (short phases, about 4 minutes)
```

You should see the phases go by, then `round trip: passed; OOM-killed containers: none`. The analysis prints a
table of peak memory per container and the proposed limits.

## Test results (actual output)

- `pnpm run ci`: **19 files, 163 tests passed**, 1 skipped (a Linux-only path test, skipped on Windows).
- `pnpm run test:analysis`: **10 tests passed**.
- `pnpm test:integration` (the whole suite, including the new M5a test): **8 files, 47 tests passed**.
  - A first run of the suite had one failure, which was not in our code. The console's Docker image had to be rebuilt, because M5a changed the lockfile. During that rebuild, DNS lookups inside Docker failed ("error resolving DNS: Try again", `ERR_PNPM_TARBALL_FETCH_TARBALL`), so pnpm could not download the packages.
  - The same build succeeded minutes later, and the whole suite then passed. Nothing was changed to make it pass.

**Run A** (`results/samples/m5a-toolchain-a-20261214T140508Z`, commit 724da7e, clean tree):

- **Round trip:** passed; the submit committed in 198 ms.
- **Load:** 1,800 submits, **1,800 committed**, 0 failed; at most 15 in flight at once.
- **Orderer check:**
  - one orderer stopped: the write committed;
  - two stopped: the write was refused;
  - both restarted: writes committed again.
- **No container OOM-killed.**

**Run B** (`results/samples/m5a-toolchain-b-20261214T141519Z`, commit 3ff187d, clean tree):

- **Limits:** peers 256 MiB, orderers 128 MiB, chaincode 160 MiB, all with swap off.
- **Logging:** set to `warn` on all six nodes.
- **Result:** the round trip passed (293 ms), all 1,800 submits committed, the orderer check behaved as in Run A, and no container was OOM-killed.

**Peak memory (MiB), from `peaks.csv`:**

| Container | Run A | Run B | Proposed limit |
| --- | --- | --- | --- |
| peer, org1 / org2 | 156.5 / 160.8 | 163.0 / 163.6 | 256 |
| orderer 1 / 2 / 3 / 4 | 44.73 / 45.18 / 42.98 / 43.55 | 45.2 / 44.44 / 45.14 / 43.75 | 128 |
| chaincode, org1 / org2 | 80.81 / 80.8 | 77.23 / 76.76 | 160 |
| chaincode build (deploy only) | 98.54 | 98.94 | cannot be set (see below) |

The rule for limits is the larger of 1.5 × peak and peak + 64 MiB, rounded up to 32 MiB. Turning logging down to
WARNING made no visible difference to memory.

**Projection to M5b** (5 peers, 4 orderers, 5 chaincode containers; computed by the script):
- **Peaks:** about 1,389 MiB.
- **Proposed limits:** 2,592 MiB.

**This is not a measurement of M5b**:
- **Gateways:** the five gateways are not included.
- **Chaincode:** our real chaincode bundles the rules and signature checks, so it will be larger than `hello`.
- **Load:** the capacity ramp loads the network far more than this run did.

On these numbers, the 12 GB target in SPEC §3 has a wide margin. M5b measures the real total.

## What differs from the plan, and what I found

1. **Paths follow SPEC.md, not the plan.** The plan said `prototype/` and `tools/`; SPEC's repository layout says `packages/prototype/` and `packages/metrics/`, so the code went there (D-025).
2. **The peers' chaincode build containers have no memory limit.**
   - When chaincode is deployed, each peer runs short-lived containers (random names, a few seconds each) to `npm install` it. They peaked at 98.5 MiB.
   - Fabric applies its memory setting only to the running chaincode container. I verified that: 2 GiB by default in the test network, and our 160 MiB in Run B. Fabric offers no setting for the build containers.
   - They run only while chaincode is installed, never during a measured run. Strictly, though, they break "a memory limit on every container" (SPEC §3). See decision M5a-Q2.
3. **A refused write can still be committed.**
   - With two of four orderers stopped, the gateway refused a write ("insufficient number of orderers ... to satisfy quorum").
   - Once they were restarted, that same write **was committed**: the two running orderers had kept it. This happened in every run that checked it: the shakedown, both Run As and Run B.
   - It is not a defect, but it matters: on Fabric an error means "outcome unknown". The M4 client already treats it that way: it resends the identical signed bytes, and the duplicate is absorbed.
   - I have written this into `docs/ARCHITECTURE.md` Section 10.4, because it is exactly the kind of question an examiner asks about E4.
4. **A first Run A was repeated.**
   - The first measured Run A missed the build containers' roles, because they had vanished before it looked, and it ran while I was editing files.
   - I fixed the sampler to identify each container the moment it first appears, committed, and ran Run A again from a clean tree.
   - The first run is kept on disk (git-ignored), not used. So is a first Run B, which my own check stopped after one minute: Fabric reports the log level back as `warn`, and the check expected `warning`. I fixed the check and ran Run B again.
5. **Two leftovers in fabric-samples' own behaviour:**
   - `network.sh down` leaves the build containers behind. The runner now removes only the ones its own run created.
   - `network.sh` starts a throwaway container to check the peer image's version. It shows up once in the samples, as a container with a random name.
6. **Setting up Docker inside Ubuntu needed two tries.** Docker Desktop's WSL integration failed the first time, because I restarted Ubuntu during its setup. It then switched the integration off by itself. The second attempt worked.
7. **The disk:** C: fell to 14 GB, and you freed space (31 GB free now). The runner refuses to start below 10 GiB free. Each run leaves free space 0.25 to 0.5 GB lower (Run A: 29.26 → 29.00 GiB; Run B: 29.00 → 28.75 GiB), because Docker's disk image grows and does not shrink by itself. Over M5b's many runs this adds up. Docker Desktop can compact the disk image, or move it to D: (risk R5 in the M0 plan); I will report free space at each milestone.

## What examiners may ask, and how to answer

- **"Why the test network, not your own network, for M5a?"** To separate "Fabric works on this machine" from "our design works". If our network failed in M5b, we would know it was our configuration, not the toolchain.
- **"How do you know the right versions ran?"** Every run records the image of every container it started; the peers and orderers are the 3.1.5 images by digest. The scripts refuse to run if fabric-samples is at another commit or has been edited.
- **"Did BFT actually tolerate a fault?"** Yes, measured. With one of four orderers stopped, writes committed. With two stopped they did not, as 3f + 1 = 4 predicts for f = 1. Ordering resumed when they returned.

## Decisions I need from you

| # | Question | My recommendation |
| --- | --- | --- |
| **M5a-Q1** | **`.wslconfig` for M5b (F-Q3).** Docker now gets 7.6 GiB plus 2 GiB swap. SPEC §3 says swapping invalidates a run, so swap should be off, and the cap must leave room for M5b under load | **`memory=10GB`, `swap=0`.** The projection is about 2.6 GB of limits for the Fabric nodes, plus gateways. 10 GB keeps us inside SPEC's 12 GB envelope with room for the capacity ramp, and leaves about 6 GB for Windows. Applying it runs `wsl --shutdown`, which restarts Docker Desktop and Ubuntu (this also activates the `appendWindowsPath=false` setting). I would apply it at the start of M5b |
| **M5a-Q2** | **The chaincode build containers' missing limit.** (a) Accept it as a documented exception: build containers run only at deployment, never during a measured run, and every *running* container has a limit. (b) Pre-build the chaincode image ourselves, with a limit. That is more machinery, and less "standard Fabric". (c) Chaincode-as-a-service | **(a) Accept and document it.** I will also check in M5b that no build container runs during any measured run (the sampler would show it) |
| **M5a-Q3** | **The limit rule** (max of 1.5 × peak and peak + 64 MiB, rounded up to 32 MiB). It is a `CONFIG` value, but it decides what a container may use, so I would like your agreement | **Keep it for M5b**, then re-measure under the capacity ramp and adjust with a recorded decision |

Then, with your approval, I will write the M5b plan: the five-organisation network.
