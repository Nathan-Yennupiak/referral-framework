# M5a plan: the Fabric toolchain proof

Status: **approved by the candidate on 14 December 2026**, with the recommendations on F-Q1 to F-Q3 (DECISIONS D-024).
Implementation details settled while building are in DECISIONS D-025. Outcome: `docs/candidate-notes/M5a.md`.
M5a was approved complete on 14 December 2026 (D-026).
Prepared: 14 December 2026. M1 to M4 were approved complete on 14 December 2026. M0 is still open until the first
push shows CI green (blocked by the GitHub account's billing lock; see Section 8).

**Acceptance criterion** (SPEC.md Section 17): *submit and query succeed; versions pinned; memory per container
measured and container limits proposed.*

---

## 1. What M5a is, and what it is not

M5a proves that Hyperledger Fabric's tools work on this machine before anything of ours is built on them
(SPEC.md Section 10.1, step 1). It uses Fabric's own **test network**, unmodified, rather than our network.

Fabric terms used in this plan:

- **Peer:** a Fabric node that keeps a copy of the ledger and runs chaincode. Each organisation runs its own peers.
- **Orderer:** a node that puts transactions in a single agreed order and cuts them into blocks. Several orderers together form the **ordering service**.
- **BFT ordering (SmartBFT):** an ordering service that keeps working correctly even if some orderers lie or misbehave, not just if they crash. With 4 orderers it tolerates 1 faulty orderer (3f + 1 = 4 for f = 1). It exists only in Fabric v3.x.
- **Channel:** a private ledger shared by a set of organisations. The test network makes one, called `mychannel`.
- **Chaincode:** Fabric's name for a smart contract, the program that reads and writes the ledger. Ours will be written in TypeScript.
- **Chaincode lifecycle:** the steps that put chaincode on a channel. It is packaged, installed on each peer, approved by each organisation, then committed to the channel. The test network's `deployCC` command does all four.
- **Fabric Gateway:** a service inside each peer that client programs connect to. The `@hyperledger/fabric-gateway` library is the client side.
- **Submit / evaluate:** *submit* sends a transaction that changes the ledger: it is endorsed by peers, ordered, and committed in a block. *Evaluate* is a read-only query answered by one peer.
- **MSP (membership service provider):** an organisation's identity setup, meaning its certificates and the rules for recognising its members.

What M5a does **not** do: our five-organisation network, our chaincode's rules, gateways that implement API v1, or
any measured experiment. Those are M5b and later.

## 2. What will be done, step by step

### 2.1 Linux environment (risk R2 in `docs/plans/M0.md`)

Fabric's scripts are bash scripts written for Linux. Git Bash is not supported.

- Install **Ubuntu 24.04** as a WSL distribution, with Docker Desktop's WSL integration turned on for it. It shares Docker's existing memory cap. Installing a distribution needs no administrator rights, because WSL itself is already installed.
- Record the distribution version, its kernel, and the integration setting in `VERSIONS.md`.
- See question F-Q2 for who does the install.

### 2.2 Pinned Fabric artefacts

I re-checked the versions against the official sources on 14 December 2026 (rule 12). Nothing has changed since M0:

| Item | Version | Checked at |
| --- | --- | --- |
| Fabric peer, orderer, tools images and binaries | **3.1.5** (18 June 2026), still the newest v3 release; no 3.2 exists | https://github.com/hyperledger/fabric/releases |
| fabric-nodeenv (chaincode runtime image) | **2.5.8** (Node 22). "Fabric v3 continues to use the v2.5 Node chaincode image." No release newer than 2.5.8 is published, although the compatibility table already lists a planned "v2.5.9+" row (Node 24) | https://github.com/hyperledger/fabric-chaincode-node/blob/main/COMPATIBILITY.md |
| fabric-contract-api, fabric-shim | **2.5.8** | https://github.com/hyperledger/fabric-chaincode-node/releases |
| @hyperledger/fabric-gateway | **1.13.0** (newest; adds Node 26 support) | https://github.com/hyperledger/fabric-gateway/releases |
| @grpc/grpc-js (the gateway client's network library) | exact version pinned at install, recorded in `VERSIONS.md` | npm registry |
| Fabric CA | 1.5.24 (10 December 2026). **Not used in M5a**: the test network's default is cryptogen (`CRYPTO="cryptogen"`), and the CA-or-cryptogen choice belongs to M5b | https://github.com/hyperledger/fabric-ca/releases |
| fabric-samples | the commit of `main` at the time of cloning, recorded by hash. It is cloned with `-c core.autocrlf=false` | https://github.com/hyperledger/fabric-samples |

- **The test network does not pin by itself.** `network.config` says `IMAGETAG="default"`, with the comment "default" will download the latest. `install-fabric.sh` defaults to 2.5.16.
- I will therefore install with `install-fabric.sh docker binary -f 3.1.5`.
- I will not trust the tag. The **image digest of every running container** will be read with `docker inspect` and recorded. This proves which images actually ran.
- If the test network starts anything other than 3.1.5, I will stop and report it.

### 2.3 The test network in BFT mode (unmodified)

From `fabric-samples/test-network`, as the official docs describe
(https://hyperledger-fabric.readthedocs.io/en/latest/test_network.html):

```sh
./network.sh down
./network.sh up createChannel -bft
```

This starts the following, all on LevelDB, the default state database:

- 4 orderers: `orderer.example.com` and `orderer2` to `orderer4` (ports 7050, 7052, 7056, 7058);
- 2 peers: `peer0.org1.example.com` and `peer0.org2.example.com`;
- the channel `mychannel`, with capability `V3_0` and consensus type BFT.

The BFT settings come from `test-network/bft-config/configtx.yaml`:

- `BatchTimeout: 2s`, `MaxMessageCount: 10`;
- SmartBFT `RequestBatchMaxCount: 100`, `RequestBatchMaxInterval: 50ms`, `LeaderHeartbeatTimeout: 1m0s`, and the rest as in the file;
- a `ConsenterMapping` naming each orderer by its enrollment certificate.

I will copy them into `docs/ARCHITECTURE.md` as the starting point for M5b's configuration (risk R8).

### 2.4 A trivial TypeScript chaincode

`prototype/chaincode-hello/` (our code, about 40 lines) has a contract with three functions:

- `put(key, value)`: writes a value under a key, after checking that both are short ASCII strings;
- `get(key)`: returns the value, or an error if there is none;
- `whoami()`: returns the caller's MSP ID. This proves identity reaches the chaincode.

It is deterministic (no clock, no randomness, no external calls), as SPEC.md Section 10.2 requires of all our chaincode.
It is deployed with the test network's own command:

```sh
./network.sh deployCC -ccn hello -ccp <repo>/prototype/chaincode-hello -ccl typescript
```

The peers build and start the chaincode container from `fabric-nodeenv:2.5.8`. See question F-Q1.

### 2.5 Gateway client round trip

`prototype/gateway-smoke/` is a Node 24 TypeScript program that uses `@hyperledger/fabric-gateway` 1.13.0. It connects
over TLS to `peer0.org1` at `localhost:7051`, as Org1's `User1` (certificates read from the test network's generated
`organizations/` folder, never copied into the repository). It then:

1. evaluates `whoami`, expecting `Org1MSP`;
2. submits `put("m5a-<UTC time>", <random value>)` and waits for the commit status;
3. evaluates `get` on **both** peers (Org1 and Org2), expecting the same value. This proves the write was ordered and reached the other organisation's ledger;
4. evaluates `get` on a key that was never written, expecting an error, not an empty success;
5. writes a JSON summary to `results/m5a-toolchain-<UTC time>/summary.json`. The summary holds each call's outcome and latency, the transaction ID, the block number, and the image digests.

This is the acceptance check: **submit and query succeed.**

A second, informative check (not part of the acceptance criterion) lowers the risk for M5b's "writes continue with
GHSMSP stopped":

- stop one of the four orderers (`docker stop orderer3.example.com`), then submit and query again;
- with f = 1, BFT should continue;
- then stop a second orderer, where it should not, and the submit should time out;
- the outcome is recorded whatever it is. It is not a thesis result.

### 2.6 Memory per container, and proposed limits

SPEC.md Section 3 asks for limits "from measured usage, not guesses", and for peak memory to be logged from M5a onwards.

- **Sampler:** a small Node script, `tools/resources/sample.ts`, polls `docker stats` about once a second. It writes every raw sample (UTC time, container, memory in MiB, CPU %) to `resources.csv`, not just the peak. Peaks are then computed from that file by `analysis/`, never typed in (rule 1). This is the first version of the sampler that M6 will reuse for every run. M2 to M4 had only an in-test peak counter.
- **Run A, unmodified network.** Phases:
  1. idle for 2 minutes after `up createChannel -bft`;
  2. during `deployCC`, where the chaincode build is the expected peak;
  3. under a steady load from the gateway client of 10 `put` submits per second for 3 minutes, which is well above the thesis's 100x reference rate;
  4. idle again.
- **Run B, with limits.** Run A is repeated with a Compose override file that adds the proposed `mem_limit` to every container, and the chaincode limit from F-Q1. It shows that the network runs inside the proposed limits without being killed (no `OOMKilled` in `docker inspect`). Run A stays the "unmodified" proof.
- **Proposed limit per container** (a `CONFIG` rule I will document): the larger of 1.5 × the peak in Run A, or the peak + 64 MiB, rounded up to a multiple of 32 MiB. Node processes also get `--max-old-space-size` at about 75% of their container's limit.
- **Projection for M5b:** the measured per-container peaks scaled to our design. That is 5 peers, 4 orderers, 5 chaincode containers and 5 gateways, plus CAs if chosen. It is compared with the 12 GB target. It is a projection and will be labelled as one; the real total is measured in M5b.
- **Logging level:** Run A uses the test network's default logging, because it is unmodified. Run B also sets `FABRIC_LOGGING_SPEC=WARNING`, the measured-run setting (SPEC.md Section 3), so the effect of the logging level on memory is visible.

### 2.7 One command, and a test

- `pnpm toolchain:m5a` runs Sections 2.3 to 2.6 from Windows through `wsl -d Ubuntu-24.04`, then shuts the network down.
- An integration test file `prototype/test/toolchain.it.ts` runs the round trip in step 2.5 against the network, so `pnpm test:integration` covers it. Unit tests cover the sampler's parsing and the limit rule.
- Only one stack runs at a time: the baseline and demo stacks are confirmed down before the test network starts.

## 3. Decisions needed from you

| # | Question | My recommendation |
| --- | --- | --- |
| **F-Q1** | **How chaincode runs (risks R6 and R7).** (a) **Peer-launched:** the peer starts the chaincode container itself from `fabric-nodeenv:2.5.8` (Node 22). This is the standard way, and what CI's Node 22 job was built for. The memory limit is set through the peer's `vm.docker.hostConfig.Memory` setting (`CORE_VM_DOCKER_HOSTCONFIG_MEMORY`). That setting exists in Fabric's `core.yaml`, whose default is 2 GiB. I will verify with `docker inspect` that it is applied. (b) **Chaincode-as-a-service:** the chaincode runs as an ordinary Compose service that we start ourselves, with a normal `mem_limit`. It could use a newer Node, but it changes how "chaincode on Fabric" is deployed, and the thesis text would have to say so | **(a) Peer-launched.** It is Fabric's default and keeps the chaincode on the Node version Fabric ships. If M5a shows the limit is not applied to peer-launched containers, I will stop and report, and then (b) is the fallback, with your approval |
| **F-Q2** | **Where Fabric's tools live (Q4).** Ubuntu 24.04 in WSL; `fabric-samples` and the Fabric binaries cloned inside the Ubuntu home folder (fast Linux file access); our repository stays on D:, and Fabric's scripts reach our chaincode through `/mnt/d/...`. I install Ubuntu without prompts (`wsl --install -d Ubuntu-24.04 --no-launch`, then a normal user account created from the command line), or you install it yourself and choose the user name | **Yes, and I do the install.** Nothing of ours moves. If `/mnt/d` access turns out too slow for M5b's builds, I will report it with timings before proposing to move anything |
| **F-Q3** | **`.wslconfig` (Q3).** WSL's memory cap applies to Docker as a whole. It is now the default of 7.6 GiB plus 2 GiB swap. The small test network should fit in it. M5b's target is about 12 GB, which needs a larger cap, and SPEC.md Section 3 says swapping invalidates a run | **Leave the defaults during M5a.** At the end of M5a, I will propose exact values from the measurements (expected: `memory` about 13 GB, `swap=0`). Applying them needs `wsl --shutdown`, which restarts Docker Desktop, so I will apply them only at the start of M5b with your approval |

## 4. Risks

| # | Risk | Mitigation |
| --- | --- | --- |
| R-a | The test network pulls `latest` rather than 3.1.5 somewhere (for example in the chaincode builder image) | Read digests from the running containers. Stop and report any mismatch |
| R-b | The TypeScript chaincode build inside the peer needs network access to npm, and `fabric-nodeenv` uses `npm install`, not our pnpm lockfile | The chaincode's `package.json` pins exact versions and ships an `npm` lockfile (`package-lock.json`) inside the package. I will record this second lockfile in `VERSIONS.md`. For M5b, I will consider pre-building to JavaScript so the build is reproducible offline |
| R-c | BFT on the test network fails on this machine (WSL networking, memory) | Stop and ask (SPEC.md Section 10.1: Raft fallback needs your and the supervisor's approval). Report the logs |
| R-d | Disk: C: has 27 GB free (it was 35 GB at M0); Fabric images plus Ubuntu need about 4 GB | Check free space before and after. If it drops below 15 GB, ask you about moving Docker's disk image to D: (risk R5) |
| R-e | `docker stats` sampling at 1 s costs CPU on a 4-core laptop | Its own CPU use is visible in the samples. M6 may switch to the Docker API directly if needed |

## 5. Files

- New:
  - `prototype/chaincode-hello/`;
  - `prototype/gateway-smoke/`;
  - `prototype/test/toolchain.it.ts`;
  - `tools/resources/` (sampler);
  - `analysis/m5a_memory.py`, which computes peaks and proposed limits from `resources.csv`;
  - the `toolchain:m5a` script.
- Updated:
  - `VERSIONS.md` (Ubuntu, fabric-samples commit, image digests, gateway and gRPC versions);
  - `docs/DECISIONS.md` (F-Q1 to F-Q3, with doc links);
  - `docs/ARCHITECTURE.md` (Fabric terms, BFT settings);
  - `docs/THESIS_VALUES.md` (measured peaks, proposed limits);
  - `README.md` and `CLAUDE.md`.
- `packages/workload/config/thesis.yaml`: unchanged.

## 6. What you will see

- `pnpm toolchain:m5a` prints each step and ends with the round-trip outcome, peak memory per container, and the proposed limits.
- `results/m5a-toolchain-<UTC time>/` holds `summary.json`, `resources.csv`, the image digests and the logs.

## 7. Out of scope for M5a

Our network and chaincode rules (M5b), Fabric CA, API v1 gateways, access events, and any measured experiment.

## 8. Still open from earlier milestones

- **M0 (CI green):** the code is not the problem. On 14 December 2026, I re-ran both CI unit jobs on Linux in Docker from a clean checkout of `cc4d540`:
  - Node 24.22.1: typecheck clean, 17 files, 150 tests passed;
  - Node 22.12.0: typecheck clean, 8 files, 87 tests passed.

  GitHub refuses to start the jobs: "The job was not started because your account is locked due to a billing issue." Only you can clear this, under GitHub → Settings → Billing and plans. After that, re-run the workflow, or I push again.
- D1–D5 (SPEC.md vs Chapter Three), M1-Q7 (anchor definition), and for M6 the E3(b)(iii) wording and the escrow coverage check.
