# M5b plan: the prototype (five organisations, BFT ordering, chaincode, five gateways, access events)

Status: **awaiting the candidate's approval.** No M5b code will be written before approval.
Prepared: 14 December 2026. M1 to M5a were approved complete on 14 December 2026. M0 is still open until the first
push shows CI green (blocked by the GitHub account's billing lock).

**Acceptance criteria** (SPEC.md Section 17):
1. the conformance suite passes;
2. writes continue with GHSMSP stopped;
3. the client property tests pass against the prototype;
4. the console works against the prototype;
5. total memory under the capacity ramp is reported against the 12 GB target.

Fabric terms are defined in `docs/ARCHITECTURE.md` Section 10.1. Chapter Three §3.7.1 and SPEC.md Section 10 agree
on everything this plan builds; I found no difference to put to you.

---

## 1. What M5b builds

The Hyperledger Fabric version of the system: the same shared API v1, the same lifecycle and read rules, and the
same signatures as the baseline (rule 4). The difference is the record. It is no longer held by one custodian, but
replicated across five member organisations, and no single member can write it alone.

```
 facility client (M4) ──signed API v1──▶ gateway-GHS ──gRPC──▶ peer.ghs ┐
                     (fails over to      gateway-TEACHING ──▶ peer.teaching ├─ channel "referrals", chaincode "referral"
                      another member)    gateway-CHAG     ──▶ peer.chag     │  endorsement OutOf(2, any of the 5 peers)
                                         gateway-PRIVATE  ──▶ peer.private  │
 NHIA (reader) ────────────────────────▶ gateway-NHIA     ──▶ peer.nhia ────┘
                                         ordering: orderer.ghs, .teaching, .chag, .private (SmartBFT, f = 1)
```

## 2. The network (governance layer, SPEC.md Section 10.1)

| Organisation (MSP) | Represents | Peer | Orderer | Gateway |
| --- | --- | --- | --- | --- |
| GHSMSP | Ghana Health Service facilities | peer.ghs | orderer.ghs | gateway-ghs |
| TeachingMSP | Teaching hospitals | peer.teaching | orderer.teaching | gateway-teaching |
| CHAGMSP | Faith-based facilities | peer.chag | orderer.chag | gateway-chag |
| PrivateMSP | Private facilities | peer.private | orderer.private | gateway-private |
| NHIAMSP | Insurer (reads and verifies) | peer.nhia | none | gateway-nhia |

- **Fabric 3.1.5**, the images pinned in M5a. Its own Compose stack: `deploy/prototype/compose.yaml`, project `referral-prototype`, every host port bound to 127.0.0.1. It is never run together with the baseline (one stack at a time).
- **Ordering:**
  - BFT ordering with four orderers, one per provider organisation. The `ConsenterMapping` gives each its own MSP ID, which the BFT documentation shows.
  - Channel capability `V3_0`.
  - The SmartBFT and batch settings are the test network's values recorded in `docs/ARCHITECTURE.md` Section 10.2 (`CONFIG`), the same in every run.
- **Channel:**
  - One channel, `referrals`. LevelDB on every peer.
  - It is created the Fabric 3 way: `configtxgen -outputBlock`, then `osnadmin channel join` on each orderer, then `peer channel join` on each peer. There is no system channel.
- **Policies:**
  - `Admins`, `LifecycleEndorsement` and `Endorsement` are MAJORITY of members: channel and chaincode changes need a majority (Fabric's defaults; confirmed in the channel-policies documentation).
  - The chaincode's endorsement policy is the signature policy `OutOf(2, 'GHSMSP.peer', 'TeachingMSP.peer', 'CHAGMSP.peer', 'PrivateMSP.peer', 'NHIAMSP.peer')`, so no member writes alone (R2).
- **Identities:** generated once per deployment (P-Q1). They are never committed (`.gitignore` already covers them).
- **Admin steps:** these run Fabric's pinned 3.1.5 binaries:
  - generating identities and the channel block;
  - joining the channel;
  - the chaincode lifecycle.

  There is no `fabric-tools` image for Fabric 3.x on Docker Hub (only 2.5.x), so on Windows they run in the Ubuntu WSL set up in M5a, and on Linux directly, through bash scripts in `packages/prototype/scripts/`, as in M5a.
- **Memory:**
  - `.wslconfig` becomes `memory=10GB`, `swap=0` at the start of M5b (D-026, M5a-Q1).
  - Every container gets a limit by the M5a-Q3 rule: peer 256 MiB and orderer 128 MiB from M5a; chaincode and gateway limits from M5b's own first measurement.
  - The chaincode container's limit is set through the peer's `CORE_VM_DOCKER_HOSTCONFIG_MEMORY`, shown to work in M5a.
  - Node processes get `--max-old-space-size` at about 75% of their limit.
  - Fabric logging is `WARNING` in measured runs.

## 3. The chaincode (data layer, SPEC.md Section 10.2)

TypeScript, `fabric-contract-api` 2.5.8, run by the peers on `fabric-nodeenv` 2.5.8 (Node 22.12.0). It is
peer-launched, as decided in M5a (F-Q1). Functions:

| Function | What it does |
| --- | --- |
| `submitEvent(eventJson)` | Parses the event, verifies the facility's Ed25519 signature against the **on-ledger registry**, and applies **the shared lifecycle rules from `packages/common`** (the same `decide()` the baseline uses). Then it writes `event:{eventId}`, updates `referral:{referralId}`, and adds composite keys `referral~event`, `facility~referral` (sent and received). Idempotency: the same `eventId` with identical bytes returns the existing event (no write); different bytes is `DUPLICATE_CONFLICT`. Emits one chaincode event naming the eventId |
| `recordAccess(accessBatchJson)` | Writes one or more signed access events (`access:{accessId}`, `referral~access`). Never contains event content |
| `getEvent`, `getReferralEvents`, `getAccessEvents`, `getRegistry`, `listReferrals` | Reads: key and composite-key range lookups only. LevelDB has no rich queries |
| `initRegistry(registryJson)` | Writes the facility registry once. P-Q2 decides how this is held to a majority |

- **Rejections** carry the same codes as the baseline (`BAD_SIGNATURE`, `NOT_AUTHORISED`, `INVALID_TRANSITION`, `DUPLICATE_CONFLICT`, `INVALID_EVENT`). The gateway maps them to the same HTTP answers as the baseline.
- **Deterministic:** no clock, no randomness, no external calls. A unit test fails the build if the bundled chaincode contains `Date.now`, `new Date()` without an argument, or `Math.random`, and runs every function twice on the same input expecting identical writes.
- **No global counter key** (SPEC.md Section 10.2). The global `index` is derived by the gateways (Section 4).
- **Packaging:** `packages/common` is written as ES modules for Node 24, while the chaincode runs on Node 22 under CommonJS.
  - The chaincode is bundled into one CommonJS file with **esbuild 0.28.2** (new dev dependency, the current release; recorded in `VERSIONS.md`). The bundle includes `common`, zod and @noble.
  - The deployed package then holds only `dist/` plus `fabric-contract-api` and `fabric-shim`, with its npm lockfile (as in M5a).
  - CI already runs `common`'s tests on Node 22.12.0 (D-004, D-016).
- **Concurrency:** two events on one referral in the same block can conflict (an MVCC read conflict: the second transaction read a version that the first one changed). The gateway retries such a transaction up to 3 times with backoff (`CONFIG`, SPEC.md). **Every conflict and retry is recorded** as a metric, because it is part of the prototype's real cost (E2).

## 4. The gateways (integration and identity layers, SPEC.md Sections 10.3 and 10.4)

One Fastify service per member (`packages/prototype/src/gateway/`), connected with `@hyperledger/fabric-gateway`
1.13.0 to **its own member's peer**. It serves the shared API v1 exactly, and the conformance suite runs unchanged
against each gateway.

- **Requests:**
  - The facility's request signature is checked (the same `common` code as the baseline), against the registry read from the ledger.
  - Read rules come from `common`; NHIA reads everything.
- **Responses:**
  - Every response is signed with the **member's** Ed25519 key, derived from the workload seed like every other synthetic key (D-013), as `deriveKey(seed, "GHSMSP")` and so on.
  - Clients and the console know all five member keys.
- **The global `index`:** see P-Q4.
  - Each gateway listens to **full block events** from its own peer from block 0. It takes each transaction's position and validity flag from the block, and keeps a local ordered index in SQLite (`node:sqlite`, as in M4).
  - The index counts committed new events in (block number, transaction position) order. It is therefore identical at every gateway, and every member is an independent source for `/v1/history` (SPEC.md Section 10.4).
  - `POST /v1/events` answers once the gateway's own index has the event, so the `index` it returns is final.
- **Receipt:** `FABRIC_TX` (transaction ID, block number, transaction position), the type already in `common`.
- **`/v1/checkpoint`:** `FABRIC_BLOCK` with height and current block hash, taken from the peer's query system chaincode (`qscc GetChainInfo`) rather than computed by us. The documentation does not state the block-hash formula, so we don't reimplement it.
- **`/v1/exports`:** answers 501, as SPEC.md Section 7 says.
- **Access events (R8):** every successful read submits a `recordAccess` transaction. Reads within a window are batched into one transaction (`CONFIG`, default 1 s, SPEC.md). **When a read is answered** is P-Q3.
- **Who may submit through which gateway:** a facility submits through its own member's gateway and fails over to another member's if its own is unavailable (the M4 client; failovers recorded). P-Q5 asks whether NHIA's gateway accepts writes.

## 5. The facility client and the console against the prototype

- **The M4 client** gets the five gateways as targets: the facility's own member first, then the others in a fixed rotation. Nothing in the protocol changes; it was designed for this (D-023).
- **The console** (demo only, never measured):
  - The facility switcher chooses the system (baseline or prototype) and, for the prototype, which member's gateway (SPEC.md Section 13, screens 1 and 4).
  - The timeline shows the same history **side by side from two members**.
  - A second demo stack, `pnpm stack:demo:prototype`, runs the prototype plus the console.

## 6. Tests, and how each acceptance criterion is shown

| Criterion | Evidence |
| --- | --- |
| Conformance suite passes | The unchanged 25-case suite from `common`, run against **each of the five gateways** (`conformance.it.ts`) |
| Writes continue with GHSMSP stopped | `withdrawal.it.ts`: stop peer.ghs, orderer.ghs and gateway-ghs. GHS-owned facilities' clients fail over; every event commits. Reads work through the other gateways. Ordering continues with 3 of 4 orderers. Restart GHS; its peer catches up and its index matches the others |
| Client property tests pass against the prototype | The M4 acceptance test (`model.it.ts`) with a prototype "world": the same properties, the same non-vacuity bars (25 runs, 40 to 70 commands), failover now real |
| Console works against the prototype | The M3/M4 browser flow (issue, acknowledge, arrive, counter-refer; offline toggle) on the prototype demo stack, plus the two-member side-by-side view |
| Total memory under the capacity ramp | `pnpm prototype:memory`: the M5a sampler on the full stack while `workload replay --mode ramp` raises the rate in steps until the thresholds (P-Q6). It reports the peak total against 12 GB, peaks per container, and whether any container came near its limit or any swap occurred |

Also:
- **Unit tests:** the chaincode, against a fake stub (rules, idempotency, keys, determinism); index derivation from blocks; access batching; response signing.
- **Consistency:** a test that all five gateways return byte-identical `/v1/history` bodies, the property the M6 verifier relies on.
- **Regression:** the existing baseline tests stay as they are and must still pass.

## 7. Keeping the two systems equal (rule 4)

**The same:**
- API v1 and its schemas;
- lifecycle and read rules (one `common`);
- request and response signatures;
- workload files;
- client;
- measurement code (sampler, replayer);
- hardware.

**Different by design, and only where SPEC.md says so:**
- receipt kind (`BASELINE_ACK` against `FABRIC_TX`);
- checkpoint kind;
- `/v1/exports` (501 on the prototype);
- who signs responses (the custodian against each member).

## 8. Decisions needed from you

| # | Question | My recommendation |
| --- | --- | --- |
| **P-Q1** | **Identities: cryptogen or Fabric CA** (SPEC.md asks to record which and why). cryptogen writes all certificates and keys in one offline step. Fabric CA runs a certificate authority server per organisation (5 more containers) and enrols each identity | **cryptogen.** The thesis does not study enrolment, the identities are synthetic and fixed for a run, and it saves about 5 containers of memory. Limitation to record: no certificate revocation or renewal is exercised |
| **P-Q2** | **Holding the registry to a majority.** SPEC.md: `initRegistry` "callable once by a MAJORITY-endorsed admin transaction". But the chaincode's normal policy is any 2 of 5, and chaincode cannot see how many endorsed a transaction. Options: (a) the registry's SHA-256 is a constant inside the chaincode package. Every organisation's admin approves that package through the lifecycle, which needs a MAJORITY. `initRegistry` then accepts only a registry with exactly that hash, and only once. (b) A key-level (state-based) endorsement policy of 3 of 5 on the registry key; its first write is still governed by the 2-of-5 policy | **(a).** It meets "MAJORITY" through Fabric's own lifecycle approval, so changing the registry means a new chaincode definition approved by a majority. That is the same rule as for chaincode changes |
| **P-Q3** | **When is a read answered, relative to its access event?** (a) Only after the access event is **committed**: no read is ever answered unrecorded, the same guarantee as the baseline (same transaction, B-Q5). It costs read latency of up to the batch window (1 s) plus ordering. (b) Answered at once, recorded shortly after: faster, but a gateway crash can lose the record of a read | **(a)**, for the same guarantee on both systems. E2 already measures access logging's cost "with and without" (SPEC.md Section 15), so the price is reported, not hidden |
| **P-Q4** | **The global `index`.** SPEC.md: derive it "from block number and transaction position". My reading: a dense counter (0, 1, 2, …) over committed new events in (block, position) order, computed by each gateway from the blocks. It is identical everywhere, the API's integer `index` keeps its meaning, and `/v1/history?from=` works as on the baseline | **Yes, the dense counter.** The (block, position) pair is also kept in every receipt, so the raw ledger position is never lost |
| **P-Q5** | **May NHIA's gateway relay facility writes?** Chapter Three: the NHIA "read and verified the record but did not order transactions". Relaying is not ordering, but it would make NHIA a fifth write path | **No.** NHIA's gateway serves reads; for writes it answers 403. Facilities fail over among the four provider members |
| **P-Q6** | **The ramp used for M5b's memory report** (only for memory; capacity is measured in E2 in M7, with steps fixed in M6). Proposed: start at 1 event/s, double each step (1, 2, 4, 8, 16, 32, …), 60 s per step, using events from the thesis workload file, stopping when the 95th-percentile write latency exceeds 2 s or errors exceed 1% (SPEC.md's thresholds) | **Yes.** The steps are a `CONFIG` value recorded with the result. M6 may refine them for E2 |

## 9. Risks

| # | Risk | Mitigation |
| --- | --- | --- |
| R-a | Five organisations' BFT configuration (one orderer per organisation, mutual TLS for `osnadmin`) differs from the test network's single orderer organisation | Build it step by step, checking each orderer joins as a consenter. If BFT cannot be made to work, **stop and ask** (SPEC.md: Raft needs your and the supervisor's approval) |
| R-b | Memory: 5 peers, 4 orderers, 5 chaincode and 5 gateway containers | M5a projects about 1.4 GB of peaks without gateways. Every container gets a limit; it is measured, not assumed. If the 12 GB target fails, **stop and report**; the only fallback is SPEC.md's (drop the NHIA peer), with your approval |
| R-c | The chaincode bundle (rules plus Ed25519 plus zod) is heavier than M5a's `hello` | Measure it, then size its limit by the rule |
| R-d | MVCC conflicts under concurrent events on one referral | Expected and part of the cost: retried (up to 3) and counted, never hidden |
| R-e | Read latency under P-Q3 (a) | Reported in E2 "with and without" access logging |
| R-f | Disk: Docker's disk image grows about 0.25 to 0.5 GB per run and does not shrink | The runner refuses below 10 GiB free; free space is reported each milestone; compaction or a move to D: is offered if needed |
| R-g | Block event parsing (`@hyperledger/fabric-protos`, already a dependency of the gateway client) | Unit-tested on real blocks captured from the network |

## 10. Files

- **New:**
  - `packages/prototype/network/`: configtx and crypto configuration;
  - `packages/prototype/chaincode/`: the referral chaincode, its esbuild bundle step and its npm lockfile;
  - `packages/prototype/src/gateway/`;
  - `packages/prototype/scripts/`: network up and down, channel, deploy;
  - `deploy/prototype/compose.yaml` and its README;
  - `deploy/demo/compose.prototype.yaml`;
  - tests under `packages/prototype/test/`;
  - `analysis/` additions for the memory report.
- **Changed:**
  - the console: system and member switch, side-by-side timeline;
  - the client test world (a prototype world beside the baseline world);
  - `common` only if a test shows the API needs a change, which I would bring to you first.
- **Docs:**
  - `VERSIONS.md`, `DECISIONS.md` (P-Q1 to P-Q6 with doc links), `ARCHITECTURE.md` (the prototype), `TRACEABILITY.md`, `THESIS_VALUES.md` (limits, memory), `README.md`, `CLAUDE.md`;
  - `docs/candidate-notes/M5b.md`.
- `packages/workload/config/thesis.yaml`: unchanged.

## 11. Out of scope for M5b

- The verifier and the E3 fault tooling (altered chaincode, LevelDB edits, gateway refusal): M6.
- `tc netem`: M6.
- Measured experiment runs: M7.
