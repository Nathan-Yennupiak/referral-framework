# Architecture

This document grows milestone by milestone. It currently covers the **shared domain model** (M1): what a
referral record is, the rules that govern it, and how every piece of it is signed. The four layers of the
framework (governance, data, identity and access, integration), the offline protocol and the trust
assumptions of each component are added as they are built (M2–M6).

Fabric terms are defined where they first appear, from M5 onwards.

---

## 1. One shared model, two systems

The baseline and the prototype must differ only in how the shared record is stored, ordered and replicated
(SPEC.md Section 2, rule 4; Chapter Three §3.5). Everything else lives in one package, `packages/common`,
and both systems use it unchanged:

| Module | What it defines |
| --- | --- |
| `event.ts` | The referral event: its fields, which fields each type may carry, and how it is signed |
| `lifecycle.ts` | The rules: which events are accepted in which state, signed by whom, and the error code for each rejection |
| `registry.ts` | The facility registry: who may take part, with which public key |
| `read-rules.ts` | Who may read which referral |
| `api.ts` | The HTTP API both systems serve, and how requests and responses are signed |
| `canonical.ts`, `crypto.ts`, `bytes.ts` | Canonical JSON (RFC 8785), SHA-256, Ed25519 (RFC 8032), base64url |

The prototype's chaincode will run the same `lifecycle.ts`; the verifier uses it to replay histories.

## 2. A referral is a sequence of signed events

A referral is never a row that gets updated. It is a list of **events**, each signed by the facility that
produced it:

```
ISSUE  ->  ACKNOWLEDGE  ->  ARRIVAL  ->  COUNTER_REFERRAL
  \-> REDIRECT (to another facility; may repeat)
  \-> DECLINE                \-> NON_ARRIVAL
CORRECTION may be appended at any point
```

The current **state** of a referral is computed by applying its events in committed order. Nothing is
overwritten. A correction is a new event that points at the event it corrects (R3).

An event carries metadata and hashes only (R4):
- identifiers: ULIDs for the event and the referral, plus facility identifiers;
- the event type;
- an urgency and a random patient **token**, on `ISSUE` only;
- an optional SHA-256 hash of a referral document, never the document itself;
- a short reason code;
- a timestamp;
- the signer, and the signature.

Every field is always present (`null` where it does not apply), and unknown fields are rejected. An event
therefore has exactly one canonical form, and nothing extra can be smuggled into the record.

## 3. The rules (SPEC.md Section 8)

| From state | Event | To state | Must be signed by |
| --- | --- | --- | --- |
| (none) | ISSUE | ISSUED | the referring facility (`fromFacility`) |
| ISSUED | ACKNOWLEDGE | ACKNOWLEDGED | the current receiving facility (`toFacility`) |
| ISSUED | REDIRECT | ISSUED, with a new receiving facility | the current receiving facility |
| ISSUED | DECLINE | DECLINED (final) | the current receiving facility |
| ACKNOWLEDGED | ARRIVAL | ARRIVED | the current receiving facility |
| ACKNOWLEDGED | NON_ARRIVAL | NOT_ARRIVED (final) | the current receiving facility |
| ARRIVED | COUNTER_REFERRAL | CLOSED (final) | the current receiving facility |
| any | CORRECTION | unchanged | the facility that signed the corrected event |

**Order of checks.** Both systems must give the same answer for the same bad event, so the checks always run
in this order (decision C2):

1. **Malformed input** → `INVALID_EVENT`.
2. **Same `eventId` already stored**: identical bytes → accepted as a duplicate, and the original receipt is returned (so a retry is safe); different bytes → `DUPLICATE_CONFLICT`.
3. **Signer not a registered facility** → `NOT_AUTHORISED`.
4. **Signature does not verify with the signer's registered key** → `BAD_SIGNATURE`.
5. **Signer not the one the table requires** → `NOT_AUTHORISED`.
6. **Transition not allowed** → `INVALID_TRANSITION`. This also covers the event's parties not matching the referral's current state, or an invalid redirect or correction target.

**No input/output inside the rules.** `decide(event, state, storedSameId, registry)` is a pure function. The
caller fetches what it needs and passes it in. This is what allows the same code to run in a PostgreSQL
service, in Fabric chaincode (where every endorsing peer must compute the same result) and in the verifier.
A test fails the build if a rule module touches a clock, randomness, timers, the process, files or the
network.

**Replaying a history.** `replayHistory(events, registry)` re-applies a referral's whole history from
scratch. It reports the first event that the rules would have rejected. This is how the verifier will
detect, after the fact, an invalid change that colluding members managed to commit (SPEC.md Section 12;
scenario E3(e)).

## 4. Signatures

Everything that matters is signed with **Ed25519** (RFC 8032), always over **canonical JSON** (RFC 8785).
Canonical JSON sorts keys and fixes number and string formatting, so a given value always has exactly the
same bytes, and the signature therefore depends on content, not formatting.

| What | Signed by | Covers |
| --- | --- | --- |
| An event | The facility in `signer` | Every field of the event except `signature` |
| An API request | The calling facility (or NHIA) | `{method, path, bodySha256, timestamp}`; requests more than 5 minutes from the server's clock are rejected |
| An API response | The serving system (the baseline's key, or the member's key for a gateway) | `{status, bodySha256, timestamp, requestSignature}`, which binds each response to the request it answers |
| An access event | The serving system | The access record (who read which referral, when) |

Verification is strict (RFC 8032, not the more permissive ZIP-215 rules), so one event cannot have two
different valid signatures (DECISIONS D-011).

## 5. Who may read what (decisions C7 and C8)

- A facility may read a referral it sent or received. That includes one it received and later redirected elsewhere, because it held the referral.
- NHIA, registered as a `READER`, may read every referral but can never sign an event.
- Every successful read is recorded as an access event (R8), from M2 onwards.

## 6. The synthetic workload

`packages/workload` generates the referral traffic of a stylised region. The parameters are in
`docs/EXPERIMENTS.md`. The generator is fully determined by its seed:
- random choices come from a seeded `xoroshiro128+` generator;
- facility keys are derived from the seed;
- ULIDs use the synthetic clock;
- Ed25519 signatures are deterministic.

The same seed therefore gives byte-identical files on any machine. CI checks this on both Node versions
against a pinned checksum.

Replay is **open-loop**: each event is sent at its scheduled time whether or not earlier requests have
answered, so a slow system cannot reduce its own load. Events of one referral are kept at least 10 seconds
apart in the schedule (M1-Q5), and never reordered.

## 7. The baseline (M2)

The baseline is what a careful procurement would build without a blockchain (SPEC.md Section 9). It is built to be as strong as one custodian allows, so that the comparison is fair. Deployment and settings: `deploy/baseline/README.md`.

```
 facilities / replayer / NHIA                       MINISTRY (second party)
        | shared API v1, signed requests                  ^
        v                                                 | signed export every 60 min (checked on deposit)
 +------------------+     +---------------------+   +-----+----------------+
 | baseline service | --> | PostgreSQL 19.0     |   | escrow store          |
 | (Fastify)        |     | owner = custodian   |   | own container, volume |
 +------------------+     +---------------------+   +-----------------------+
```

- **One set of rules.** The service calls `decide(...)` from `common/` inside one database transaction per event:
  1. lock the referral's row;
  2. look for the same `eventId` (idempotency);
  3. decide;
  4. take the next **gapless** index under a lock held until commit;
  5. store the event **as the exact canonical text that was signed**;
  6. update the referral's state;
  7. sign a receipt.

  Fifty competing submissions to one referral give exactly one accepted transition (tested).
- **Insert-only for the application.** The service connects as `referral_app`, which may only insert and read. The one exception is the derived state table (B-Q2). Triggers reject its updates and deletions.
- **The owner can still change anything.** The custodian owns the database. Its direct edits pass the triggers and do not appear in the audit log. This is the weakness E3 measures (tested in `database.it.ts`).
- **Every read is recorded (R8).** A read of a referral writes a signed access event in the same transaction. The access event never contains event content.
- **Escrow exports.** Every hour the service writes everything new since the last export into a content file, then signs a manifest of that file. Each manifest carries the hash of the previous one, forming a **hash chain**, and is deposited with the MINISTRY escrow store. The escrow store refuses a deposit with a bad signature, a broken chain link or a wrong content hash.
- **The chain check.** `packages/baseline/src/export-format.ts` checks:
  - every signature and every link;
  - contiguous index ranges;
  - every committed event and access event in exactly one export, unchanged;
  - byte-identical escrow copies.

  It is the first half of the verifier (SPEC.md Section 12).
- **Fault hooks** (stop, alter, refuse, selective export) exist only in scenario runs (`compose.faults.yaml`).

The **conformance suite** (`common/src/conformance/suite.ts`) exercises the shared API with 25 cases, using
only the shared client and schemas. The baseline passes it. Each prototype gateway must pass the same suite,
unchanged.

## 8. The web console (M3)

The console is a plain browser app for demonstrations (SPEC.md Section 13; `docs/plans/M3.md`). It is **not a
measured component**: no experiment result comes from it, and it runs only in the demo stack (`deploy/demo`), never
during measured runs.

```
 browser (React)  --plain JSON-->  console backend (Fastify)  --signed shared API v1-->  baseline (or, from M5b,
                                   holds the demo keys                                     a member's gateway)
                                   builds and signs events
                                   verifies responses and receipts
```

- **The browser holds no key.** It names the acting facility; the backend signs the event and the API request as that facility, with the key derived from the workload seed (D-013). There are no user accounts, as SPEC.md Section 13 says, and the backend is published only on 127.0.0.1.
- **It adds no rules.** The buttons shown are exactly the event types the shared `decide()` would accept from the acting facility now. A property test compares them with a brute force over every type, redirect target and correctable event. The serving system still checks every event, and its rejections are shown with their shared error codes.
- **Nothing typed reaches an event (R4).** Facilities, urgency and reason codes are chosen from lists. The patient token is random. The referral reason goes into a **synthetic referral document** that stays in the console; the `ISSUE` carries only that document's SHA-256 (D-020, C-Q1).
- **Reads are recorded (R8).** Opening a timeline, and preparing an action, read the referral's history through the shared API, so the serving system records an access event each time. The access-log screen shows these too.
- **The badge** ("console checks", D-020 C-Q2) is computed by the backend with the shared code: the serving system's signature on the response; each event's facility signature; a replay of the lifecycle rules over the history; increasing indexes; and each receipt the console holds. The M6 verifier replaces it.
- **Since M4, every facility acts through its own offline client** (Section 9), embedded in the backend, each with its own queue file and network switch. Receipts are kept by those clients; only the synthetic documents remain in the console's own store. An **Online / Offline** switch and a **queue panel** show the protocol at work: offline, a facility's events queue and its reads fail; on reconnection the queue drains, and any event that no longer fits the referral is rejected with its reason. When a facility is offline the timeline shows its last copy plus its queued events, clearly labelled, and the console checks are not run on it.

## 9. The offline facility client (M4)

The offline client (`packages/client`) lets a facility record referral events whether or not it can reach the
shared record, and delivers them when it can (R7; SPEC.md Section 11; plan `docs/plans/M4.md`; decisions D-022 and
D-023). It is one per facility, holding the facility's key and a SQLite file. It is the same code against the
baseline and against the prototype, and it talks only through the shared API.

### 9.1 What it stores

| Table | Contents |
| --- | --- |
| `queue` | One row per recorded event: creation sequence number, the signed event's **exact canonical bytes**, its state, and, once final, its verified receipt or its reason code. Also counters (attempts, failures), the current target and the time of the next attempt |
| `referrals` | The last history this facility read for each referral it knows |
| `journal` | Every recording, send, answer, retry, failover and connectivity change, with time and queue length |

SQLite runs in WAL mode with `synchronous=FULL`. Every change below is one transaction, written **before** the
client acts on it.

### 9.2 The states of a queued event

```
 record()          send begins           receipt verified
 ───────> PENDING ───────────> SUBMITTED ─────────────────> COMMITTED   (final; receipt kept)
                                   │  ▲
              no answer, 503,      │  │ retry (same bytes) after backoff;
              unverified answer    └──┘ failover after 2 failures in a row
                                   │
                                   └──────────────────────> REJECTED    (final; reason code kept; never retried)
                                     a shared-rules rejection, signed by the serving system
```

- **PENDING:** signed and stored; never sent.
- **SUBMITTED:** sent at least once; the outcome is **unknown** (the request may or may not have arrived).
- **COMMITTED:** the serving system accepted it. The receipt verifies with the serving system's key and names this event, and the answer is signed.
- **REJECTED:** the serving system refused it under the shared rules, with one of the shared codes, in a signed answer.

### 9.3 The protocol, step by step

1. **Sign locally.** `record(event)` checks the shared schema, that the facility signed it, and that the signature verifies. It then stores the canonical bytes as PENDING. No network is needed; recording never waits for one.
2. **Order.** Of each referral's events, only the oldest one that is not final (the *head of the line*) may be sent. Different referrals go in parallel, up to 4 at once.
3. **Send.** Mark SUBMITTED, then `POST /v1/events` with exactly the stored bytes, signed as a request by the facility.
4. **Classify the answer:**

   | Answer | Result |
   | --- | --- |
   | 200, signed, receipt verifies and matches | COMMITTED (if `duplicate: true`, also journal *a duplicate absorbed*) |
   | A shared-rules rejection (`INVALID_EVENT`, `DUPLICATE_CONFLICT`, `NOT_AUTHORISED`, `BAD_SIGNATURE`, `INVALID_TRANSITION`), signed | REJECTED |
   | No answer, timeout, network failure, `UNAVAILABLE` | transient |
   | An answer not signed by the serving system, a receipt that does not verify, anything else | transient, journaled as an **anomaly** |

5. **Retry transient failures** after 200 ms, 400, 800 and 1,600 ms, then every 2 s (±20% jitter), **without a time limit**. The facility is offline, not wrong. The client is never told that the network has come back: it notices at its next attempt, within about 2 s.
6. **Fail over** after 2 transient failures in a row on one target, to the next target in the list (its own member's gateway first), at once. This is journaled.
7. **Later events after a rejection** are still sent; the shared rules decide each one (O-Q2). The client has no rules of its own.

### 9.4 Why nothing is lost or committed twice

- **Nothing is lost.** An event is on disk before `record()` returns, and only a definite, signed answer makes it final. A crash at any point leaves it PENDING or SUBMITTED, and it is sent again.
- **Nothing is committed twice.** Every send carries the *same bytes* under the same `eventId`. The serving system's idempotency rule (SPEC §8) answers a repeat with the original receipt (`duplicate: true`), instead of committing it again.
- **Order is kept.** A referral's next event is not sent until the previous one is final, and the serving system commits in the order it receives.
- **What SUBMITTED adds.** It makes the queue *honest* about uncertainty: after a crash, an event whose answer never came reads SUBMITTED, "may have arrived", not PENDING. Correctness does not depend on it; the three points above do (D-023).
- **No forged outcome.** An unsigned answer cannot make the client give an event up (a forged rejection) or settle it (a forged acceptance).

### 9.5 Working offline

The client keeps the last history it read for each referral. `project(referralId)` replays that history, plus the
facility's committed events not yet in it, plus its unfinished events, through the shared rules. That is the
referral as this facility believes it is, and new events are built on it (rule C1).

If another facility changed the referral meanwhile, the belief is out of date. The serving system's rules then
reject the event, and the rejection is shown with its reason. This is the conflict E4 measures.

### 9.6 What it records (for E4)

From the journal and the queue:
- queue length over time;
- for each reconnection, the time until the queue was empty;
- rejections by reason;
- failovers;
- duplicates absorbed;
- transient failures;
- anomalies.

See `packages/client/src/journal.ts`.

### 9.7 How it is tested

- **The property test:** `packages/client/test/model.ts`, run against the in-memory server and against the real baseline. Four facilities make random sequences of offline periods, conflicting changes, simulated crashes before and after delivery, dropped requests and lost answers. Then all must drain. The test checks against **the serving system's record** that:
  - every event ends COMMITTED or REJECTED with a shared code;
  - every COMMITTED event is in the record exactly once, byte-identical, at its receipt's index;
  - per-referral order is kept;
  - every lost answer was absorbed as a duplicate.
- **A real crash:** a child process is killed with `SIGKILL` mid-delivery and restarted on the same file (`kill.it.ts`).
- **One rule at a time:** unit tests in `client.test.ts`.
- **Mutation checks:** three deliberate breakages (no head-of-line ordering, a duplicate treated as a rejection, a re-signed resend) are each caught (D-023).

## 10. Hyperledger Fabric: the toolchain proof (M5a)

M5a runs nothing of ours on Fabric except a trivial chaincode. It proves that Fabric's tools work on this machine and
measures how much memory each kind of Fabric container uses, before the five-organisation prototype is built (M5b).

### 10.1 Fabric terms used from here on

- **Organisation and MSP.** Each member of the network is an organisation. Its *membership service provider* (MSP) is its identity setup: a certificate authority's certificates, and the rules that say who counts as a member. The MSP ID (for example `Org1MSP`) names the organisation in every signature.
- **Peer.** A node that keeps a copy of the ledger and runs chaincode. Each organisation runs its own peers. Since Fabric v2.4, each peer also hosts the **Fabric Gateway** service that client programs connect to.
- **Orderer, and the ordering service.** Orderers put transactions in a single agreed order and cut them into blocks. Together they form the ordering service.
- **BFT (SmartBFT) ordering.** BFT means *Byzantine fault tolerant*: ordering stays correct even if some orderers lie or misbehave, not just if they crash. With *n* = 3*f* + 1 orderers it tolerates *f* faulty ones, so 4 orderers tolerate 1. It exists only in Fabric v3.x and needs the channel capability `V3_0`.
- **Consenter mapping.** The channel configuration lists every BFT orderer by an ID, its address, its MSP and its enrollment certificate. That is how BFT orderers recognise each other.
- **Channel.** A ledger shared by a set of organisations, with its own configuration (members, policies, ordering settings).
- **Chaincode.** Fabric's name for a smart contract: the program that reads and writes the ledger's *world state* (a key-value store; LevelDB here) and is run by the peers.
- **Chaincode lifecycle.** Package → install on each peer → each organisation *approves* the definition → *commit* the definition to the channel. The test network's `deployCC` does all four.
- **Endorsement.** A peer runs the chaincode on a proposed transaction and signs the result. The *endorsement policy* says whose signatures a transaction needs.
- **Submit and evaluate.** *Submit*: endorse, order, commit in a block, then the gateway reports the commit status. *Evaluate*: a read-only call answered by one peer, never ordered or committed.
- **Operations endpoint.** Each peer and orderer serves a small HTTP interface for health checks, metrics and changing the log level at run time (`/logspec`).

### 10.2 The test network as run in M5a

`fabric-samples/test-network`, unmodified, at the commit pinned in `packages/prototype/scripts/fabric.env`:

```
./network.sh up -bft                     4 orderers (orderer, orderer2..4.example.com; one MSP, OrdererMSP),
                                         2 peers (peer0.org1, peer0.org2), LevelDB, cryptogen identities
./network.sh createChannel -bft          channel "mychannel": consensus type BFT, capability V3_0
./network.sh deployCC -ccn hello -ccl typescript -ccp <staged copy of packages/prototype/toolchain/chaincode-hello>
```

The BFT settings it uses (`test-network/bft-config/configtx.yaml`) are the starting point for M5b's configuration
(risk R8 in the M0 plan):

| Setting | Value | Meaning |
| --- | --- | --- |
| `BatchTimeout` | 2s | Longest wait before a block is cut |
| `MaxMessageCount` | 10 | Transactions per block at most |
| `RequestBatchMaxCount` | 100 | SmartBFT: requests per batch at most |
| `RequestBatchMaxInterval` | 50ms | SmartBFT: longest wait before the leader proposes a batch |
| `RequestForwardTimeout` | 2s | A follower forwards a request to the leader after this |
| `RequestComplainTimeout` | 20s | Followers complain about the leader after this (start of a leader change) |
| `RequestAutoRemoveTimeout` | 3m0s | A request not ordered by then is dropped from the pool |
| `ViewChangeTimeout` | 20s | Longest a leader change may take |
| `ViewChangeResendInterval` | 5s | |
| `LeaderHeartbeatTimeout` | 1m0s | A follower suspects the leader after this much silence |
| `LeaderHeartbeatCount` | 10 | Heartbeats per timeout |
| `CollectTimeout` | 1s | |
| `RequestPoolSize` | 100000 | Requests held waiting to be ordered |
| `RequestBatchMaxBytes` | 10485760 | |
| `IncomingMessageBufferSize` | 200 | |

Source: https://github.com/hyperledger/fabric-samples/blob/main/test-network/bft-config/configtx.yaml and
https://hyperledger-fabric.readthedocs.io/en/latest/bft_configuration.html.

### 10.3 How it runs on this machine

- Fabric's scripts are bash scripts for Linux. They run in **Ubuntu 24.04 under WSL**, where `fabric-samples`, Fabric's binaries and a pinned Node.js live (`~/fabric`). They use Docker Desktop's engine through its WSL integration (D-024).
- The Windows side drives everything: `packages/prototype/src/m5a/run.ts` calls our small bash scripts in `packages/prototype/scripts/` through `wsl.exe`. On Linux, the same scripts run directly.
  - `setup-wsl.sh`: one-time, idempotent setup at the pinned versions.
  - `test-network.sh`: runs `network.sh`, and first refuses if `fabric-samples` is not at the pinned commit or has local changes.
  - `stage-chaincode.sh`: copies our chaincode into the Linux home folder, so the build never writes into the repository.
- The Gateway client (`gateway.ts`) runs on Windows with Node 24. It reaches each peer through its port published on `localhost`, with TLS and the peer's host name as the expected certificate name. It reads the test network's generated identities in place, through `\\wsl.localhost\Ubuntu-24.04\...`, and never copies them into the repository.
- **Chaincode containers are started by the peers** (F-Q1). The peer builds the chaincode in a container from `fabric-nodeenv` (running `npm install`), then starts it as `dev-peer0.<org>-hello_1.0-<hash>`. The peer applies its `vm.docker.hostConfig.Memory` setting (2 GiB in the test network) to the running chaincode container. It does not apply it to the build container: see the M5a candidate notes.

### 10.4 What a failed submit means on Fabric

A submit that reports an error has not necessarily failed. In the shakedown run the gateway refused a transaction
while two of the four orderers were stopped: "insufficient number of orderers could successfully process transaction
to satisfy quorum requirement". Yet the transaction **was committed** once the two came back, because the two running
orderers had kept it in their request pool. A client must therefore treat such an error as *outcome unknown*, not
as *not recorded*. The M4 client already does: it resends the identical signed bytes, and the duplicate is absorbed
(Section 9.4). M5b's gateways must answer a resent event the same way.
