# BUILD PROMPT: Blockchain-Based Referral Record Framework for Ghana (MPhil thesis software)

Save this file as `SPEC.md` in the repository root and treat it as the single source of truth. Read all of it before doing anything.

---

## 1. Your role and the mission

You are the engineer building the research software for an MPhil Computer Science thesis at the University of Cape Coast, Ghana:

> *A blockchain-based framework for inter-facility referral records in Ghana: design, Hyperledger Fabric prototype, and evaluation against a conventional database baseline.*

The candidate (the person you work with) does not know Hyperledger Fabric and will not write the code. You write it; they review, run, understand and defend it before examiners. Two consequences follow, and they outrank speed and elegance:

1. **Honest, reproducible results.** The thesis is judged on measurements this software produces. A result that is fabricated, hard-coded, smoothed or produced by a weakened check destroys the thesis.
2. **Explainability.** The candidate must be able to explain every component in a viva. Prefer simple, well-documented solutions. Explain what you built in plain language after every milestone.

### What the software must make it possible to answer

| Research question | What the software must deliver |
| --- | --- |
| RQ1 Requirements | Requirements R1–R8 (Section 5), each traceable to a test |
| RQ2 Design and implementation | A working prototype and baseline, plus a decision log explaining every design choice |
| RQ3 Comparison | Four experiments (E1–E4) run identically on both systems, with raw data |
| RQ4 When is blockchain warranted | Clean tables of what the prototype protects that the baseline cannot, at what cost, and at what number of colluding members protection fails |

The theory being tested: a single custodian with signed, escrowed exports can give **integrity** (tamper evidence); only replication among independent parties can give **availability** and **custodial independence**, and only below a fault threshold. Showing where the prototype's protection **fails** is a required result, not a defect.

---

## 2. Non-negotiable rules

1. **Never fabricate, hard-code, round or adjust a result.** Every number comes from a recorded run, processed by scripts in `analysis/`.
2. **Never weaken a security check, test or threshold to make something pass.** If an outcome differs from its prediction, record it and report it.
3. **Never change a requirement, experiment, prediction or the research design silently.** If the spec seems wrong or ambiguous, stop and ask. Record the decision in `docs/DECISIONS.md`.
4. **Keep the two systems equal:** same API, lifecycle rules, signatures, workload files, hardware, network profile, measurement code.
5. **Synthetic data only.** No real names, Ghana Card numbers, phone numbers or patient data anywhere, including fixtures. No connection to GHIMS or any live system.
6. **No personal data on the ledger or in shared tables.** Only signed metadata and hashes.
7. **One milestone at a time,** in the order of Section 17. Do not start the next until the current one meets its acceptance criteria and the candidate approves.
8. **Plan before code.** For each milestone write `docs/plans/M<n>.md` and wait for approval.
9. **Tests are written with the code.** A milestone is not done until its tests pass.
10. **Pin every version** (lockfiles plus `VERSIONS.md`, including Docker, Compose, Fabric images, Node.js, PostgreSQL). Record every upgrade.
11. **Open source only.** No paid services or proprietary dependencies.
12. **Verify against current official documentation before relying on memory** for anything about Hyperledger Fabric (network configuration, BFT ordering, chaincode lifecycle, Node chaincode runtime, Fabric Gateway client). Fabric changes between releases. Cite the doc page in `docs/DECISIONS.md` when it drives a decision.
13. Values marked `CONFIG` are defaults you may set and must document. Values marked `TBD-CANDIDATE` need the candidate's decision: propose a default with reasons, then wait.

---

## 3. First actions (do these before writing any code)

1. **Inspect the working directory.** A repository from earlier work may exist (monorepo, CI, a `common/` stub, remnants of an abandoned "witnessed log" design: `a1-log`, `a1-witness`, Merkle differential tests, Go code). If it exists: report what is there, keep what fits this spec, and propose removing the abandoned parts. If nothing exists, start fresh.
2. **Preflight the machine** and report: OS (and WSL2 details if Windows), CPU cores, RAM, free disk, Docker and Docker Compose versions, Node.js, pnpm, Python, git.
   - **Everything must run on the candidate's machine, which has 16 GB RAM** (processor and OS to be confirmed in the preflight). The design below has already been narrowed to fit; treat memory as a first-class constraint from M0.
   - **Memory budget (decided):**
     - **LevelDB** (Fabric's default embedded state database), not CouchDB. This removes five containers. Chaincode must therefore use only key and composite-key lookups, never rich JSON queries.
     - **No Prometheus or cAdvisor.** Sample per-container CPU, memory and disk with a small script polling the Docker API (`docker stats`-equivalent) at 1 s intervals, written to `resources.csv`.
     - **One stack at a time.** Never run the baseline and the prototype together. The web console runs only in the demo stack, never during measured runs.
     - **A memory limit on every container** (`mem_limit` in Compose) and a heap cap on every Node.js process (`--max-old-space-size`). Propose the limits in the M5a plan from measured usage, not guesses.
     - Fabric logging at `WARNING` level during measured runs.
   - Log peak memory per container from M5a onwards, and report the full prototype's total in the M5b report.
   - **Target:** the full five-organisation prototype under the capacity ramp stays below about 12 GB total with no swapping, leaving room for the OS, Docker and the measurement tools.
   - **If it still does not fit after M5b**, stop and report the measurements. The fallback (needs the candidate's approval, because Chapter Three must change) is to drop the NHIA peer, so that NHIA reads and verifies through the other members' gateways (four peers instead of five). **Never shrink the design further** (fewer orderers, fewer organisations, fewer runs) without approval.
   - Swapping or memory pressure during a measured run invalidates that run: detect it, discard the run, and record it.
3. **Read the current Fabric documentation** for: the test network and its BFT option, "Configuring and operating a BFT ordering service", the chaincode lifecycle, the Fabric Gateway client API, and the Node chaincode compatibility table. Summarise what you found and the exact versions you propose in `docs/plans/M0.md`.
4. **Write `docs/plans/M0.md`** with: what exists, what you will keep or remove, proposed versions, risks, and open questions. Then stop and wait for approval.

Facts already checked against the Fabric docs (re-verify the details for the version you pin):
- BFT ordering (SmartBFT) exists only in Fabric v3.x and needs channel capability `V3_0`.
- The `fabric-samples` test network has a BFT mode: `./network.sh up createChannel -bft`.
- BFT needs 3f + 1 orderers to tolerate f faults: 4 orderers tolerate 1. BFT orderers identify each other by enrollment certificate through a `ConsenterMapping` in `configtx.yaml`.
- The Node.js version that chaincode runs on is decided by the `fabric-nodeenv` image for the Fabric release, not by your host Node.js. Check the `fabric-chaincode-node` compatibility document and match it.

---

## 4. What is being built

Two systems behind **one identical HTTP API**, plus the tools that drive and measure them.

```
 Web console (demo)     Workload replayer     Scenario runner     Offline facility client
          \                    |                     |                    /
           -------------------  Shared API v1  ----------------------------
                     /                                   \
        BASELINE                                   PROTOTYPE
  one service + PostgreSQL                 Hyperledger Fabric v3, 5 organisations,
  run by one custodian, plus               BFT ordering, chaincode, one gateway
  signed hourly export held                per organisation, each serving the
  by a second party (escrow)               same API from its own peer
```

- **Prototype:** the framework implemented on Hyperledger Fabric. Four layers: governance, data, identity and access, integration.
- **Baseline:** what a careful procurement would build without a blockchain. It must be the *strongest* conventional design consistent with single custody, or the comparison is unfair.
- **Shared tools:** workload generator/replayer, offline facility client, verifier, scenario runner, metrics, analysis, web console.

---

## 5. Requirements (every feature traces to one)

| ID | Requirement | Layer |
| --- | --- | --- |
| R1 | Referring and receiving facilities, and the insurer (NHIA), share one consistent referral record | Data |
| R2 | No single institution can withhold, alter or block the shared record | Governance |
| R3 | Every change is tamper-evident; corrections are appended, never overwritten | Data |
| R4 | No personal data on the ledger; only signed metadata and document hashes | Data |
| R5 | Only enrolled, licensed institutions take part | Identity and access |
| R6 | A gateway interface usable by GHIMS or facility systems (integration is simulated) | Integration |
| R7 | Facilities without connectivity can still record referrals | Integration (offline client) |
| R8 | Every read of a referral is recorded as an access event | Identity and access |

Maintain `docs/TRACEABILITY.md`: requirement → code location → test → E1 scenario.

---

## 6. Technology

| Area | Choice | Notes |
| --- | --- | --- |
| Language | TypeScript (strict) on Node.js LTS | Services, chaincode, client, tools. Pick versions that the pinned Fabric libraries actually support; record the reasoning |
| Monorepo | pnpm workspaces | One package per component |
| HTTP | Fastify + zod schemas | Schemas shared from `common/` |
| Crypto | `@noble/hashes` (SHA-256), `@noble/ed25519` | Audited, dependency-free |
| Canonical JSON | RFC 8785 (JCS) | Signatures cover canonical bytes |
| IDs | ULID | |
| Baseline DB | PostgreSQL (current stable) | |
| Prototype | Hyperledger Fabric v3.x, BFT ordering, LevelDB state DB | Chaincode with `fabric-contract-api`; client with `@hyperledger/fabric-gateway` |
| Offline queue | SQLite | |
| Metrics | Request logs written by the replayer; a Docker API sampler for per-container CPU, memory, disk | No Prometheus or cAdvisor (memory budget) |
| Network emulation | Linux `tc netem` | One fixed wide-area profile for every experiment |
| Tests | Vitest; fast-check for property tests | |
| Web console | React + Vite | Section 13 |
| Analysis | Python 3: pandas, SciPy, statsmodels, matplotlib | |
| Deploy | Docker Compose | One command per stack |
| CI | GitHub Actions | Unit tests on push; integration on demand |

If a choice proves unworkable, record the problem and wait for a decision.

### Repository layout

```
referral-framework/
  SPEC.md  CLAUDE.md  VERSIONS.md  README.md
  docs/        ARCHITECTURE.md, EXPERIMENTS.md, DECISIONS.md, TRACEABILITY.md,
               THESIS_VALUES.md, plans/, candidate-notes/
  packages/
    common/    event schema, canonical JSON, signing, lifecycle rules, read rules,
               API types, conformance suite
    baseline/  central service + PostgreSQL + escrow export
    prototype/ network/ (Fabric config), chaincode/, gateway/
    client/    facility client with offline queue
    verifier/  facility-side checks (baseline and prototype strategies)
    workload/  synthetic generator and replayer
    scenarios/ functional, security and offline scenario runner
    metrics/   collectors and results writer
    console/   web console
  deploy/      docker-compose files per stack and per experiment
  experiments/ YAML definitions (E1–E4)
  results/     raw run outputs (git-ignored except small samples)
  analysis/    Python scripts producing thesis tables and figures
```

Create `CLAUDE.md` containing the rules in Section 2, the commands to build, test and run each stack, and the current milestone, so every future session starts with them.

---

## 7. Shared API (`v1`)

The baseline and every prototype gateway implement exactly this API. Every request carries the caller's facility or member identity and an Ed25519 signature over method, path, body hash and timestamp. Every response is signed by the serving system (baseline key, or the member's key for a gateway).

| Method and path | Purpose | Returns |
| --- | --- | --- |
| `POST /v1/events` | Submit one signed referral event | `eventId`, `index`, `committedAt`, `receipt` (baseline: signed acknowledgement; prototype: transaction ID and block number) |
| `GET /v1/events/{eventId}` | Fetch one event; records an access event | Signed event and its `index` |
| `GET /v1/referrals/{referralId}/events` | A referral's history; records an access event | Events in order |
| `GET /v1/referrals?facility={id}&role=sent\|received` | List referrals for a facility (for the console inbox) | Referral summaries |
| `GET /v1/history?from={index}&limit={n}` | Bulk export in order | Events from `index` |
| `GET /v1/access-events?referralId={id}` | Who read a referral, and when | Signed access events |
| `GET /v1/checkpoint` | Current state commitment | Baseline: latest export summary. Prototype: block height and hash |
| `GET /v1/exports` | Escrow export list | Baseline only; prototype returns 501 |
| `GET /health` | Liveness | |

A **conformance suite** in `common/` exercises this API. Both systems must pass it unchanged.

---

## 8. Domain model

A referral is a sequence of signed events. Metadata and hashes only.

```json
{
  "schema": "referral-event/v1",
  "eventId": "ULID",
  "referralId": "ULID",
  "type": "ISSUE",
  "fromFacility": "CHPS-014",
  "toFacility": "DH-003",
  "redirectTo": null,
  "corrects": null,
  "urgency": "EMERGENCY",
  "patientToken": "random synthetic value, base64url",
  "documentHash": "sha256 hex of the synthetic referral document, or null",
  "reason": null,
  "clientTimestamp": "ISO 8601",
  "signer": "CHPS-014",
  "signature": "base64url Ed25519 over the RFC 8785 canonical form of all other fields"
}
```

- `type`: `ISSUE`, `ACKNOWLEDGE`, `REDIRECT`, `DECLINE`, `ARRIVAL`, `NON_ARRIVAL`, `COUNTER_REFERRAL`, `CORRECTION`.
- `patientToken` and `urgency` (`ROUTINE`, `URGENT`, `EMERGENCY`) appear on `ISSUE` only.
- `redirectTo` is required on `REDIRECT`; `corrects` (the corrected `eventId`) is required on `CORRECTION`. A correction is appended; the original is never changed.
- `reason` is a short code, only for `REDIRECT`, `DECLINE`, `CORRECTION`.
- `clientTimestamp` is informational. Committed order is authoritative.

### Lifecycle rules (one implementation in `common/`, used by both systems; inside the chaincode for the prototype)

| From state | Event | To state | Signed by |
| --- | --- | --- | --- |
| (none) | ISSUE | ISSUED | `fromFacility` |
| ISSUED | ACKNOWLEDGE | ACKNOWLEDGED | `toFacility` |
| ISSUED | REDIRECT | ISSUED, `toFacility` := `redirectTo` | current `toFacility` |
| ISSUED | DECLINE | DECLINED (final) | `toFacility` |
| ACKNOWLEDGED | ARRIVAL | ARRIVED | `toFacility` |
| ACKNOWLEDGED | NON_ARRIVAL | NOT_ARRIVED (final) | `toFacility` |
| ARRIVED | COUNTER_REFERRAL | CLOSED (final) | `toFacility` |
| any | CORRECTION | unchanged | the facility that signed the corrected event |

Reject an event if the signature is invalid (`BAD_SIGNATURE`), the signer is not allowed (`NOT_AUTHORISED`), the transition is not allowed (`INVALID_TRANSITION`), or the same `eventId` arrives with different bytes (`DUPLICATE_CONFLICT`). The same `eventId` with identical bytes returns the original receipt (idempotency).

### Facilities, read rules, access events

- **Facility registry:** identifier, tier (`CHPS`, `HEALTH_CENTRE`, `DISTRICT_HOSPITAL`, `REGIONAL_HOSPITAL`, `TEACHING_HOSPITAL`), owning member (`GHS`, `TEACHING`, `CHAG`, `PRIVATE`), Ed25519 public key. Ownership (decided, an assumption): CHPS compounds, health centres and district hospitals 60% GHS, 20% CHAG, 20% PRIVATE; the regional hospital GHS; the teaching hospital TEACHING.
- **Read rules:** a facility may read referrals it sent or received; NHIA may read all.
- **Access event:** `{accessId, referralId, reader, readerMember, path, timestamp}`, signed by the serving system, append-only, never containing event content.

---

## 9. Baseline (`packages/baseline`)

- One Fastify service and one PostgreSQL instance, operated by the custodian.
- Tables: `events` (global `index` sequence, `event_id`, `referral_id`, signed event as JSONB, `committed_at`), `referral_state`, `access_events`, `audit_log` (written by trigger on every insert).
- The application role may only `INSERT` and `SELECT`. Triggers reject `UPDATE` and `DELETE` on `events`, `access_events`, `audit_log` for that role. The database owner (the custodian) can still bypass this: **that is the realistic weakness under test; do not "fix" it.**
- Writes for one referral are serialised (row lock on `referral_state`).
- `receipt` is a signed acknowledgement (index, `eventId`, commit time) under the baseline's key.
- Every read records an access event.

**Escrow export.** Every N minutes (`CONFIG`, default 60) the service writes all events and access events added since the last export to an escrow store owned by a separate `MINISTRY` identity, in its own container and volume. Each export has a manifest `{exportId, fromIndex, toIndex, count, contentHash, previousExportHash, createdAt}` signed by the baseline key; manifests form a hash chain.

**Fault hooks** (only when `FAULTS_ENABLED=true`, never in performance runs), via `POST /admin/fault`:
- `stop`: the service stops answering (withdrawal).
- `alter`: the custodian edits or deletes a committed row as database owner.
- `refuse`: the service rejects or ignores named facilities.
- `selective-export`: exports omit named records.

---

## 10. Prototype (`packages/prototype`)

### 10.1 Governance layer (Fabric network)

| Organisation (MSP) | Represents | Peer | Orderer |
| --- | --- | --- | --- |
| GHSMSP | Ghana Health Service facilities | 1 | Yes |
| TeachingMSP | Teaching hospitals | 1 | Yes |
| CHAGMSP | Faith-based facilities | 1 | Yes |
| PrivateMSP | Private facilities | 1 | Yes |
| NHIAMSP | Insurer (reads and verifies) | 1 | No |

- Fabric v3.x, **BFT ordering**, four orderers from four organisations (tolerates one faulty or withdrawn orderer).
- One channel, `referrals`. LevelDB state database per peer (the default).
- **Endorsement policy:** `OutOf(2, ...)` across the five member peers, so no member writes alone (R2).
- Channel and chaincode changes require a MAJORITY of members.
- **Build it in two steps to reduce risk:**
  1. Bring up the unmodified `fabric-samples` test network in BFT mode, deploy a trivial TypeScript chaincode, submit and query through the Fabric Gateway client. This proves the toolchain on this machine.
  2. Build the five-organisation network as its own Compose stack (cryptogen or Fabric CA; record which and why).
- If BFT ordering cannot be made to work, **stop and ask.** The fallback (Raft, crash fault-tolerant) weakens what the thesis can claim and needs the candidate's and supervisor's approval.

### 10.2 Data layer (chaincode, TypeScript)

- `submitEvent(eventJson)`: verify the facility signature against the on-ledger facility registry, apply the shared lifecycle rules (bundle `common/` into the chaincode package), write `event:{eventId}`, update `referral:{referralId}`.
- `recordAccess(accessJson)`: write `access:{accessId}`.
- `getEvent`, `getReferralEvents`, `getAccessEvents`, `getRegistry`, `listReferrals`; `initRegistry` callable once by a MAJORITY-endorsed admin transaction.
- With LevelDB there are no rich queries: index with composite keys (for example `facility~referral` for sent and received lists, `referral~event` for a referral's history, `referral~access` for access events) and read them with range queries.
- **No global counter key** (it would cause read conflicts on every transaction). Derive the global `index` in the gateway from block number and transaction position.
- Concurrent events on one referral can fail with MVCC read conflicts. Retry with backoff (`CONFIG`, up to 3) and **record every conflict and retry as a metric**: this is part of the prototype's real cost.
- Chaincode must be deterministic: no wall-clock time, no randomness, no external calls.

### 10.3 Identity and access layer

- Facilities sign events and requests with their own Ed25519 keys, registered in the on-ledger registry (R5). Gateways act with their member's Fabric identity.
- Read rules from `common/` applied by every gateway.
- Every successful read submits a `recordAccess` transaction (R8). Gateways may batch access events within a window (`CONFIG`, default 1 s). The cost of access logging is measured in E2 (with and without).

### 10.4 Integration layer (gateways)

- One gateway per member, connected through `@hyperledger/fabric-gateway` to **that member's own peer**, implementing the shared API.
- Each gateway listens to block events from its own peer and keeps a local ordered index, so every member is an independent source for `/v1/history`.
- Every response is signed with the member's key.
- A facility submits through its own member's gateway and **fails over** to another member's gateway if its own is unavailable or refuses without a valid reason. Record every failover.

---

## 11. Offline facility client (`packages/client`)

The thesis's most original technical component (R7). Specify the protocol precisely in `docs/ARCHITECTURE.md`; it will be examined.

1. **Sign locally,** online or not.
2. **Persistent queue** in SQLite with states `PENDING`, `SUBMITTED`, `COMMITTED` (with receipt), `REJECTED` (with reason code). Survives restarts and crashes mid-submission.
3. **Order:** on reconnection, submit in creation order within each referral; different referrals may go in parallel (`CONFIG`).
4. **Idempotency** as in Section 8, on both systems.
5. **Conflicts:** if another facility changed the referral meanwhile (for example, a redirect), the lifecycle rules decide. A rejected event keeps its reason code and is surfaced to the user. Never silently dropped, never retried forever.
6. **Receipts** stored for every committed event, so the facility can later prove what was accepted and when.
7. **Failover** to another member's gateway against the prototype.

Record: queue length over time, time from reconnection to empty queue, rejections by reason, failovers, duplicates absorbed.

**Property tests (fast-check):** for any sequence of offline events, crashes and reconnections, every event ends `COMMITTED` or `REJECTED` with a reason, none is committed twice, and per-referral order is preserved. Must pass against both systems.

---

## 12. Verifier (`packages/verifier`)

The checks a facility or auditor can run without trusting the operator.

- **Always:** verify each event's facility signature, and **replay the lifecycle rules over the full history** to confirm every recorded state follows from validly signed events. (This is how an invalid change endorsed by colluding members is detected after the fact.)
- **Baseline strategy:** verify each export manifest's signature and the hash chain's continuity; check that every receipt a facility holds appears in an export; compare live records with escrowed copies.
- **Prototype strategy:** fetch the same event or history from two different member gateways (`q = 2`, `CONFIG`); require byte-identical bodies, valid member signatures and matching block hashes. Keep conflicting signed responses as evidence.
- Output a machine-readable report: what was checked, what failed, and **who could detect it and when** (the facility itself, another member, the escrow holder, an auditor).

---

## 13. Web console (`packages/console`)

A plain browser app so the candidate can demonstrate the system at the defence. It is a window into the system, **not a measured component**: no experiment result may come from it. It talks only to the shared API through a small local backend that holds the demo facilities' keys and embeds the facility client.

Screens:
1. **Facility switcher:** act as any demo facility; choose the system (baseline or prototype) and, for the prototype, which member's gateway.
2. **New referral:** form (receiving facility, urgency, reason code, synthetic patient token generated automatically). Clear banner: "Synthetic data only".
3. **Inbox:** incoming and outgoing referrals with buttons for the transitions the lifecycle allows (Acknowledge, Redirect, Decline, Arrived, Not arrived, Counter-refer, Correct).
4. **Referral timeline:** every event with signer, time, receipt; a verification badge from the verifier; for the prototype, the same history **side by side from two members**.
5. **Access log:** who read this referral and when.
6. **Offline toggle:** simulate loss of connectivity; show the queue filling, then draining on reconnect, with any rejections and their reasons.
7. **Scenario panel:** show the recorded outcome of each E3 scenario; in the demo stack only, allow triggering withdrawal and alteration live.

Keep it simple and readable. No design system, no authentication beyond the facility switcher.

---

## 14. Workload generator (`packages/workload`)

**Generate** (`workload generate`):
- Synthetic region (`CONFIG`): 1 teaching hospital, 1 regional hospital, 6 district hospitals, 24 health centres, 80 CHPS compounds.
- Arrivals: Poisson process. Routing: one tier up by default; district hospital to teaching hospital allowed; a `CONFIG` probability of a lower tier going straight to the teaching hospital.
- Outcome rates (decided, assumptions; record them in `docs/EXPERIMENTS.md`): 90% acknowledged, 5% redirected, 5% declined; of those acknowledged, 83% arrive and 17% do not (the 17% follows Agoubi et al. (2024), *African Journal of Emergency Medicine*, 14(2), 109–114, injured patients only); 90% of arrivals counter-referred; 2% of events later corrected. Urgency mix and delays between events: `CONFIG`, documented as assumptions. No security outcome may depend on any of these.
- Every event signed with generated facility keys. Output: one NDJSON file of `{offsetMs, event}` plus a manifest (seed, configuration, calibration version, checksum). Same seed → byte-identical file.

**Calibration** (use only these published figures; cite them in `docs/EXPERIMENTS.md`):

| Figure | Source | Use |
| --- | --- | --- |
| 1,565 referred patients received by the Accident and Emergency unit of Tamale Teaching Hospital in one year (about 130 a month) | Surazu & Korsah (2023), *Integrated Health Research Journal*, 1(1), 13–17 | 1x inbound rate at the teaching hospital |
| District hospitals referred 9% of complicated obstetric cases onwards | Bailey et al. (2019), *Reproductive Health*, 16 | Check on district hospital outbound share |
| Peripartum referrals were 17.6% of deliveries at Korle Bu Teaching Hospital | Nkyekyer (2000), *Tropical Medicine and International Health*, 5(11), 811–817 | Sensitivity check |

Do not invent other "Ghanaian" figures.

**Reference loads.** Compute the regional event rate at 1x from the calibration, and from it the 10x and 100x rates. Write all three (events per hour and per second) into the workload manifest and `docs/THESIS_VALUES.md`. These are *reference loads*: they are not replayed in real time (at 1x a real-time run would take days and measure an idle system). They are compared against each system's measured capacity.

**Replay** (`workload replay`), open-loop, against either system, in two modes (decided):
- `light`: 300 events at a fixed rate of **1 event per second** (about 5 minutes per run), after a **2-minute warm-up** whose measurements are discarded. **Check in M1 that 1 event/s exceeds the computed 100x rate.** If it does not, stop and report before going further.
- `ramp`: increase the rate in steps (`CONFIG`: step size and step duration, documented) until the **95th-percentile write latency exceeds 2 s or the error rate exceeds 1%** (decided thresholds, assumptions). The last step meeting both thresholds is the system's capacity. Report capacity also as a multiple of the 1x, 10x and 100x reference loads.

Record per-request send time, response time, status and receipt.

---

## 15. Experiments

Each experiment is a YAML file under `experiments/`, started by one command, writing raw results to `results/<experiment>/<run>/`. One fixed `tc netem` wide-area profile applies to every experiment (decided): **100 ms delay, 20 ms jitter, no packet loss** (loss is excluded so runs stay comparable; disconnection is tested in E4). Every run starts from a freshly deployed system. Escrow export interval for the baseline: **60 minutes** (decided).

**Before running anything, write the predicted outcome of every E1 and E3 scenario in `docs/EXPERIMENTS.md`.** Results are reported against those predictions.

| ID | What is tested | Repetitions | Reported as |
| --- | --- | --- | --- |
| **E1 Functional fit** | One scripted scenario per requirement R1–R8: full lifecycle; unregistered facility rejected; correction appended and original preserved; offline referral submitted later; access event recorded; scan of every ledger, state DB and table for personal data | 3 (reproducibility only) | Pass or fail per requirement per system, with evidence |
| **E2 Performance and cost** | Light load (`light` mode): write and read latency (median, 95th percentile), throughput, CPU, memory, storage, MVCC conflicts and retries, cost of access logging (with and without). Capacity (`ramp` mode) | Light load: 30 runs per system. Ramp: 10 runs per system. Randomised order | Medians with 95% confidence intervals; capacity as a rate and as a multiple of each reference load |
| **E3 Security** | Five scenarios below | 3 each | Pass or fail per scenario per system, with reason and who detected it |
| **E4 Offline** | Facilities offline for periods equal to 1, 6 and 24 hours of referral activity (decided), with conflicting changes made by other facilities meanwhile, then reconnection | 30 per system per period, randomised | Time to empty queue; rejections by reason; duplicates absorbed; failovers; order preserved |

### E3 security scenarios

| Scenario | Baseline action | Prototype action | Question |
| --- | --- | --- | --- |
| (a) Withdrawal | `stop` | Stop all GHSMSP containers (peer, orderer, gateway) | Can records still be read? Can new referrals be written? |
| (b) Alteration | Custodian alters a committed row as DB owner | Stop one peer, modify or delete the event in its LevelDB state database with a small offline tool, restart it | Is it detected, by whom, and when? |
| (c) Unauthorised write | Submit with an unregistered key | Same | Is it rejected? |
| (d) Blocking | `refuse` a facility | GHSMSP's gateway refuses that facility | Can the facility still get its referral recorded? |
| (e) Collusion beyond the limit | Not applicable | (i) Two members run altered chaincode and endorse a transaction that overwrites a referral's state; (ii) two of four orderers stopped | Does protection fail as theory predicts, and how is it detected? |

Scenario (e) **is expected to defeat the prototype**: two colluding members satisfy `OutOf(2, ...)`, and with two of four orderers gone ordering stops. Demonstrate and measure it.

Run scenario (b) as separate sub-cases and report each: content modified; event deleted after export; event deleted before export. Facility signatures mean a *modified* event may be detectable in the baseline even before export, while a *deleted* one may not. If your analysis suggests any written prediction is imprecise, **tell the candidate before running**; do not adjust predictions after seeing results.

### Statistics (implement in `analysis/`, Python)

- E1 and E3 are deterministic: report pass or fail with evidence. No inferential statistics.
- E2 and E4: median of the 30 runs per condition with a distribution-free 95% confidence interval.
- Prototype versus baseline under light load and at each offline period: two-sided **Mann-Whitney U**; effect size as **rank-biserial correlation**.
- Across the three offline periods within a system: **Kruskal-Wallis**, then pairwise Mann-Whitney U.
- Capacity: reported descriptively (rate, and multiple of each reference load); no inferential test.
- Multiple comparisons: **Holm** correction. Alpha = .05.
- For every test report the statistic, sample sizes, adjusted p value and effect size.
- Exclude warm-up measurements. A run with an incomplete manifest or failed measurement tooling is excluded and repeated; report how many.

### Results files

Each run writes `requests.csv`, `resources.csv`, `scenario.json` (actions and outcomes), `manifest.json` (git commit, configuration, seed, versions, hardware) and logs. `analysis/` regenerates every thesis table and figure from raw results with one command. Nothing is edited by hand.

---

## 16. Documentation the thesis depends on

| File | Purpose |
| --- | --- |
| `docs/ARCHITECTURE.md` | The four layers, data flow, offline protocol, and the trust assumptions of each component |
| `docs/EXPERIMENTS.md` | Every experiment, its predictions, assumptions, `CONFIG` values and calibration sources |
| `docs/DECISIONS.md` | Every non-obvious decision: date, decision, alternatives considered, reason. This becomes thesis text |
| `docs/TRACEABILITY.md` | Requirement → code → test → scenario |
| `docs/candidate-notes/M<n>.md` | After each milestone, in plain language: what was built, how it works, how to run it, what examiners may ask and how to answer |
| `docs/THESIS_VALUES.md` | The values the thesis's methods chapter still needs: hardware specification (processor, cores, storage, OS; RAM is 16 GB); the memory limit set on each container; all software versions; the computed 1x, 10x and 100x reference rates; ramp step size and duration; peak memory per container; whether any run was discarded for swapping; pilot-run problems and changes made; dates the experiments ran; counts of excluded runs. Also confirm the decided values were used as specified: 60-minute escrow export; 100 ms delay with 20 ms jitter and no loss; 2 s and 1% capacity thresholds; 2-minute warm-up; 300 events at 1 event/s per light-load run; 1, 6 and 24-hour offline periods; the outcome rates and ownership proportions above |
| `VERSIONS.md` | Every pinned version |
| `README.md` | Clean-checkout instructions: one command per stack and per experiment |

Write for a reader who has never used Fabric. Define every Fabric term the first time you use it.

---

## 17. Milestones (build in this order)

| # | Deliverable | Done when |
| --- | --- | --- |
| **M0** | Preflight, repo audit or scaffold, pinned versions, CI, `CLAUDE.md` | Plan approved; CI green on an empty test |
| **M1** | `common/`: event schema, canonical JSON, signing, lifecycle and read rules, facility registry, API types, conformance suite skeleton. Workload generator and replayer | Rules pass unit and property tests; same seed gives a byte-identical file; replay holds the scheduled rate within 1%; reference loads computed and 1 event/s confirmed to exceed the 100x load |
| **M2** | Baseline with escrow export, access events, fault hooks | Conformance suite passes; export chain verifies over 24 simulated hours |
| **M3** | Web console (first version) against the baseline | A referral can be issued, acknowledged, marked arrived and counter-referred in the browser, with its timeline shown |
| **M4** | Offline facility client; console offline toggle | Property tests pass against the baseline |
| **M5a** | Fabric toolchain proof: unmodified test network in BFT mode, trivial TypeScript chaincode, Gateway client round trip | Submit and query succeed; versions pinned; memory per container measured and container limits proposed |
| **M5b** | Prototype: five-organisation network with BFT ordering, chaincode, five gateways, access events | Conformance suite passes; writes continue with GHSMSP stopped; client property tests pass against the prototype; console works against the prototype; total memory under the capacity ramp reported against the 12 GB target |
| **M6** | Verifier, scenario runner, experiment definitions E1–E4, netem profile, metrics | Every scenario runs from YAML on both systems in a dry run; predictions recorded |
| **M7** | Pilot run (reduced workload), then full experimental runs and analysis | Pilot problems and changes documented; all tables and figures regenerate from raw data with one command |
| **M8** | Console scenario panel; final documentation; tagged release | A stranger can reproduce one experiment from a clean checkout using the README |

At the end of **each** milestone, report to the candidate:
1. What was built, in plain language.
2. How to run it (exact commands) and what they should see.
3. Test results (actual output, not a summary of intent).
4. Anything that did not work, was skipped, or differs from this spec.
5. Decisions you need from them.

Then write the candidate notes and wait.

---

## 18. Out of scope

- The earlier witnessed transparency log, witnesses and related experiments.
- Real patient data or any connection to GHIMS or other live systems.
- Full clinical records, images, laboratory results.
- Other blockchain platforms, public blockchains, tokens, cryptocurrency.
- Mobile apps; user accounts and login; production hardening; cloud deployment (unless the candidate approves it for running experiments).
- Anything not described here. If it seems necessary, ask first.

---

## 19. Definition of done for the whole project

- Both systems pass the same conformance suite through the same API.
- E1–E4 run from a clean checkout with one command each, and every thesis table and figure regenerates from raw results.
- Predictions were recorded before the runs, and every outcome is reported against them, including the ones that contradict expectations.
- The limit of the prototype's protection (scenario e) is demonstrated and explained.
- `docs/THESIS_VALUES.md` is complete, with no invented values.
- The candidate can bring up either system, click through a referral in the console, trigger a withdrawal, and explain what happened and why.

**Start now with Section 3. Do not write application code until `docs/plans/M0.md` is approved.**
