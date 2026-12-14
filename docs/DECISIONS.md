# Decision log

Every non-obvious decision: date, decision, alternatives considered, reason, and the documentation that drove
it. This log is the source of the design rationale in Chapter Four. Entries are never edited after the fact;
a reversed decision gets a new entry that refers to the old one.

---

## D-001 Start from a fresh repository

- **Date:** 2026-12-14 (M0)
- **Decision:** Start from a fresh repository. Nothing is kept or removed from earlier work.
- **Context:** The working folder contained only `SPEC.md` and `docs/thesis/chapter-three-methods.md`. None of the abandoned "witnessed log" design was present (`a1-log`, `a1-witness`, Merkle tests, Go code).
- **Alternatives:** Not applicable.

## D-002 Hyperledger Fabric 3.1.5

- **Date:** 2026-12-14 (M0)
- **Decision:** Hyperledger Fabric 3.1.5, the latest v3 release (18 June 2026), for the peer, orderer and ccenv images and the binaries.
- **Alternatives:**
  - Fabric 2.5.x, the long-term-support line: it has no BFT ordering, so it was rejected.
  - Earlier 3.1.x releases: 3.1.5 includes SmartBFT fixes ("data race in bft deliverer", "implement Errored() on BFTChain"), so they were not chosen.
- **Reason:** BFT ordering is required (SPEC.md Section 10.1). It first appeared in v3.0 and needs channel capability `V3_0`.
- **Documentation:**
  - https://hyperledger-fabric.readthedocs.io/en/latest/whatsnew.html
  - https://github.com/hyperledger/fabric/releases
- **Note:** `install-fabric.sh` defaults to 2.5.16, and the test network uses the `latest` image tag. Both must be pinned to 3.1.5 explicitly.
  - https://hyperledger-fabric.readthedocs.io/en/latest/install.html
  - https://github.com/hyperledger/fabric-samples/blob/main/test-network/network.config

## D-003 Chaincode runtime fabric-nodeenv 2.5.8 (Node 22), fabric-contract-api 2.5.8

- **Date:** 2026-12-14 (M0)
- **Decision:** Node chaincode runs in `hyperledger/fabric-nodeenv:2.5.8` (Node 22), with `fabric-contract-api` and `fabric-shim` 2.5.8.
- **Reason:** Fabric decides the chaincode's Node version through this image, not the host's Node.js. The compatibility document says: "Fabric v3 continues to use the v2.5 Node chaincode image." 2.5.8 is the latest build on Docker Hub and GitHub's registry; no 2.5.9 or 3.x image exists.
- **Alternatives:** Chaincode-as-a-service with a newer Node. This is deferred to M5a (see risks R6 and R7 in `docs/plans/M0.md`); it needs the candidate's decision.
- **Documentation:**
  - https://github.com/hyperledger/fabric-chaincode-node/blob/main/COMPATIBILITY.md
  - https://github.com/hyperledger/fabric-chaincode-node/releases

## D-004 Node.js 24.22.1 on the host, with CI also testing on Node 22

- **Date:** 2026-12-14 (M0)
- **Decision:** Services, tools and the Gateway client run on Node.js 24.22.1 (already installed). CI runs the unit tests on both 24.22.1 and Node 22.
- **Reason:**
  - Node 24 is an LTS line with security support until 30 April 2028, beyond the expected thesis timeline.
  - It meets `@hyperledger/fabric-gateway` 1.13.0's requirement of Node ≥ 22.12.0.
  - It still ships corepack, used to pin pnpm.
  - `packages/common` is bundled into the chaincode, which runs on Node 22. CI therefore also tests it on Node 22.12.0, the exact version measured inside `fabric-nodeenv:2.5.8` with `docker run --entrypoint node hyperledger/fabric-nodeenv:2.5.8 --version` on 2026-12-14. Code that works only on Node 24 therefore cannot reach the chaincode unnoticed.
- **Alternatives:**
  - **Node 22 everywhere:** rejected, because its security support ends on 30 April 2027, possibly during the experiments.
  - **Node 26 everywhere:** rejected. The chaincode is held at Node 22 by Fabric regardless, so Node 26 would add a third version with no benefit, and it has no bundled corepack.
- **Documentation:**
  - https://endoflife.date/nodejs
  - https://github.com/hyperledger/fabric-gateway/releases
  - npm registry metadata for `@hyperledger/fabric-gateway` 1.13.0 (`engines.node`)

## D-005 pnpm 12.29.0 via corepack, with shims in the user's npm folder

- **Date:** 2026-12-14 (M0)
- **Decision:** pnpm 12.29.0 is pinned through `packageManager` in `package.json`. Corepack's shims are installed in `%APPDATA%\npm`.
- **Reason:** The spec requires pnpm workspaces. `corepack enable` failed with EPERM when writing to `C:\Program Files\nodejs`, which needs administrator rights. `%APPDATA%\npm` is already on the user's PATH and needs no elevation.
- **Alternatives:**
  - Run corepack as administrator: rejected, because it is unnecessary elevation.
  - `npm install -g pnpm`: rejected, because the version would not be tied to the repository.

## D-006 Exact version pins in package.json

- **Date:** 2026-12-14 (M0)
- **Decision:** `savePrefix: ""` in `pnpm-workspace.yaml`, so dependencies are saved without `^`. Each version is therefore pinned in `package.json` as well as in the lockfile.
- **Reason:** Rule 10 (pin every version). Exact versions make `VERSIONS.md` and `package.json` agree, and an upgrade becomes a visible, deliberate change.

## D-007 LF line endings enforced by `.gitattributes`

- **Date:** 2026-12-14 (M0)
- **Decision:** `* text=auto eol=lf` in `.gitattributes`.
- **Reason:** Git for Windows on this machine sets `core.autocrlf=true` system-wide. Fabric's bash scripts fail with CRLF line endings (`/bin/bash^M`). A repository-level setting fixes this without changing the candidate's global git configuration.
- **Documentation:** https://hyperledger-fabric.readthedocs.io/en/latest/prereqs.html (Windows section); the troubleshooting section of https://hyperledger-fabric.readthedocs.io/en/latest/test_network.html

## D-008 GitHub Actions pinned to commit SHAs

- **Date:** 2026-12-14 (M0)
- **Decision:** Each action is pinned to the commit of its current release:
  - checkout v7.0.1
  - setup-node v7.2.0
  - pnpm/action-setup v6.1.1
- **Reason:** A tag such as `v7` can be moved to different code later; a commit hash cannot. This applies rule 10 to CI as well.

## D-009 M1 started with M0's GitHub CI check still pending

- **Date:** 2026-12-14
- **Decision:** The candidate approved the M1 plan ("go ahead") before the GitHub repository existed. M1 work started; M0 stays open until the first push shows CI green.
- **Reason:** CI cannot run without a remote, and the equivalent checks pass locally: Node 24.22.1 on the host, and Node 22.12.0 inside `fabric-nodeenv:2.5.8`. This is a departure from SPEC.md rule 7 (finish one milestone before the next), made with the candidate's approval.

## D-010 Rules decisions C1–C9 and workload decisions M1-Q1 to M1-Q5 adopted as proposed

- **Date:** 2026-12-14
- **Decision:** Adopted as written in `docs/plans/M1.md` Sections 3 and 9, approved by the candidate. In summary:
  - **C1:** every event repeats the referral's current `fromFacility` and `toFacility`.
  - **C2:** the order of checks, with a fifth code `INVALID_EVENT` for malformed input.
  - **C3:** an unregistered signer gets `NOT_AUTHORISED`; a wrong key gets `BAD_SIGNATURE`.
  - **C4:** redirect targets.
  - **C5:** corrections.
  - **C6:** `documentHash`.
  - **C7:** readers.
  - **C8:** NHIA as a `READER` entry.
  - **C9:** request and response signing.
  - **M1-Q1:** largest-remainder ownership rounding.
  - **M1-Q2:** "inbound" = named in `ISSUE` or `REDIRECT` (but see M1-Q7 in `docs/EXPERIMENTS.md`).
  - **M1-Q3:** Bailey as a check only.
  - **M1-Q4:** Nkyekyer as a qualitative note.
  - **M1-Q5:** minimum gap D = 10 s.
- **Implementation:** `packages/common/src/lifecycle.ts` (C1–C5); `packages/common/src/event.ts` (C6); `packages/common/src/read-rules.ts` (C7, C8); `packages/common/src/api.ts` (C9); `packages/workload/src/region.ts` and `schedule.ts` (M1-Q1, M1-Q5).

## D-011 Strict Ed25519 verification (RFC 8032), not ZIP-215

- **Date:** 2026-12-14
- **Decision:** `verify(..., { zip215: false })`.
- **Reason:** `@noble/ed25519` v3 defaults to ZIP-215 rules, which accept some non-canonical encodings. Strict verification means one event has only one valid signature encoding. That keeps idempotency (identical bytes) and `DUPLICATE_CONFLICT` unambiguous.
- **Alternatives:** The ZIP-215 default, rejected for the reason above.

## D-012 The rules take pre-fetched state (no I/O inside the rules)

- **Date:** 2026-12-14
- **Decision:** `decide(event, state, storedSameId, registry)` is a pure function. The caller fetches the referral's state, any stored event with the same `eventId`, and the registry, then passes them in.
- **Reason:** One implementation must run unchanged in the baseline (PostgreSQL), in the chaincode (whose ledger reads are asynchronous) and in the verifier. A pure function also makes the rules deterministic, as chaincode endorsement requires. A test fails if the rule modules use a clock, randomness, timers, the process, the filesystem or the network.

## D-013 Synthetic keys derived from the workload seed

- **Date:** 2026-12-14
- **Decision:** Each facility's Ed25519 private key is SHA-256(`referral-framework/workload-key/v1|seed=<seed>|id=<id>`).
- **Reason:** Same seed → same keys → same signatures (Ed25519 is deterministic), which gives the byte-identical files SPEC.md Section 14 requires. No key files need storing. Keys are synthetic and only ever used on the laboratory network.

## D-014 Analytic reference loads, cross-checked by simulation; a guard against computing them unapproved

- **Date:** 2026-12-14
- **Decision:**
  - The 1x/10x/100x loads are computed exactly by recursion over the referral process (`packages/workload/src/model.ts`).
  - The generator simulates the same process independently, and a test requires agreement within 4 standard errors for both anchor definitions.
  - Every command that computes loads refuses a configuration whose status is `PROPOSED`.
- **Reason:** An exact value is reproducible and explainable in a viva. The simulation check guards against an error in either implementation. The guard makes sure the parameters are approved before anyone, including the AI agent, sees what load they imply, so the "1 event/s exceeds 100x" check cannot be passed by tuning (`docs/plans/M1.md` Section 4.3).

## D-015 The personal-data test checks for absence of free text, not names from a word list

- **Date:** 2026-12-14
- **Decision:** Instead of scanning generated files for personal names from a word list (as `docs/plans/M1.md` Section 5 proposed), the test proves that every string value in every generated event matches one of the schema's narrow patterns. Those are identifiers, codes, ULIDs, hex hashes, base64url tokens, signatures and timestamps, so no free-text field exists in which personal data could appear. It still scans for Ghana Card and Ghanaian phone-number patterns.
- **Reason:** A word list of real names in the test fixtures would itself break SPEC.md rule 5 ("no real names anywhere, including fixtures"). The replacement is also a stronger guarantee.

## D-016 The Node 22.12.0 CI job runs only what runs on Node 22

- **Date:** 2026-12-14
- **Decision:** CI on Node 22.12.0 runs `common/` and the generator tests (`pnpm run test:chaincode-runtime`). Node 24.22.1 runs everything. The command-line tool loads the replayer only when a replay command is used.
- **Reason:** The replayer's HTTP client, `undici` 8.14.1, requires Node ≥ 22.19 and only ever runs on the host's Node 24. Everything bundled into the chaincode (`common/`) is tested on the chaincode's own Node version. The generator's pinned checksum is checked on both, and was confirmed identical on 2026-12-14.

## D-017 Workload model parameters approved (M1-Q6); anchor stays NAMED (M1-Q7)

- **Date:** 2026-12-14
- **Decision:** The candidate approved the parameters in `packages/workload/config/thesis.yaml` as proposed:
  - equal origination weights;
  - `districtToTeaching` 0.2;
  - `lowerTierToTeaching` 0.02;
  - at most 3 redirects;
  - urgency mix 50/30/20;
  - delays as listed in `docs/EXPERIMENTS.md` Section 3.

  The status was set to `APPROVED` **before** any reference load was computed from them.
- **Anchor definition:** The candidate did not choose on M1-Q7, so the anchor stays `NAMED`, as approved under M1-Q2 (referrals whose `ISSUE` or `REDIRECT` names the teaching hospital). Loads were computed for `NAMED` only. Computing the `ARRIVED` alternative too, then choosing between them, would allow choosing by result.
- **Seed for the thesis workload:** 20261214, fixed before generation and never re-drawn.

## D-018 Baseline design decisions B-Q1 to B-Q8 (M2 plan approved)

- **Date:** 2026-12-14
- **Decision:** As recommended in `docs/plans/M2.md` Section 10:
  - **B-Q1:** PostgreSQL 19.0.
  - **B-Q2:** the application role gets UPDATE on `referral_state` only (a derived, recomputable cache). Events, access events, the audit log and exports stay insert-only.
  - **B-Q3:** a gapless global index.
  - **B-Q4:** `GET /v1/history` is for readers (NHIA) only, with one access event per referral returned.
  - **B-Q5:** baseline access events are written in the read's own transaction.
  - **B-Q6:** the escrow store checks each deposit's signature and chain link, without countersigning.
  - **B-Q7:** `refuse` can reject (`503 UNAVAILABLE`) or ignore.
  - **B-Q8:** empty exports are written as heartbeats.
- **Implementation note (B-Q3):** The gapless index is taken under a transaction-scoped advisory lock (`pg_advisory_xact_lock`) as `max(idx) + 1`, not from a one-row counter table. The effect is the same: indexes are contiguous and commit in index order, because the lock is held until commit. It needs no UPDATE privilege beyond B-Q2. The lock covers only the final insert, after signature checking, so that slow cryptography does not happen inside the global critical section. Access events use a second advisory lock in the same way.

## D-019 Baseline implementation details (M2)

- **Date:** 2026-12-14
- **Decision:** Details that the M2 plan left open, settled while building. None changes a requirement, an experiment or a prediction.
  - **Shared API addition: `INVALID_REQUEST` (400).** This is for a malformed path parameter, query string or admin body. The API had no code for these; reusing `INVALID_EVENT` would have mislabelled them. It is added to `common/src/api.ts`, so the gateways return the same code.
  - **Success status.** `POST /v1/events` answers 200 both for a new commit and for an identical resubmission, which is distinguished by `duplicate: true`. Both systems will use 200.
  - **Who may submit.** The request signer must be registered, but may differ from the event's signer: a relay, such as the offline client's sync (R7), may submit on a facility's behalf. The event's own signature decides authority (C2).
  - **Not found versus forbidden.** `GET /v1/events/{id}` answers 404 for an unknown event and 403 for an event the caller may not read. This reveals that an event id exists, but nothing about its content. The gateways must do the same, and the conformance suite checks it.
  - **Reads that record access events (R8)** are `GET /v1/events/{id}`, `GET /v1/referrals/{id}/events` and `GET /v1/history` (one per referral, B-Q4), as plan Section 4 lists. These reads do not record one: the inbox listing (`GET /v1/referrals?…`, which returns summaries without event content), the access log itself, the checkpoint and the export list.
  - **`GET /v1/history` page size:** default 100, maximum 1,000 (`CONFIG`). `next` is the index at which the next page starts, or `null`.
  - **Export content format.** NDJSON: a header line `{exportId, fromIndex, toIndex, fromAccessIndex, toAccessIndex}`, then the events, then the access events. Stored text is embedded byte for byte. `count` is the number of events. The access-event range is in the content header, which the manifest's `contentHash` covers. See `packages/baseline/src/export-format.ts`.
  - **Simulated time for the 24-hour test.** `EXPORT_MODE=manual` replaces the 60-minute timer with `POST /admin/export {at}`, which needs the admin token. The manifest's `createdAt` is then the simulated hour boundary. Performance runs use `EXPORT_MODE=interval`, which has no such route.
  - **Escrow checks (B-Q6) in full:**
    - the manifest schema and its baseline signature;
    - `previousExportHash` links to the last accepted manifest;
    - `fromIndex` continues the last `toIndex`;
    - the content's SHA-256 matches `contentHash`.

    The escrow store never overwrites an `exportId`, and accepts an identical re-deposit as a no-op. It does **not** check that an export's content covers its whole index range. That is the chain check's job, which belongs to the verifier and the scenario runner. A selective export therefore deposits successfully and is caught by the chain check (tested). Whether the escrow holder should also check coverage changes what E3(b) can detect, so it is raised for the M6 plan, not decided here.
  - **Fault hooks.**
    - `/admin/*` is exempt from `stop`, so a scenario can `clear` it.
    - `refuse` matches the request's `x-signer` header.
    - `alter modify` overwrites top-level fields of the stored event text, as the owner.
    - `alter delete` deletes the row, as the owner. Neither touches `referral_state`, `audit_log` or any other table: a custodian editing directly, nothing more.
    - The owner's credentials reach the service only through `deploy/baseline/compose.faults.yaml`.
  - **Registry loading.** A one-shot `baseline-init` container loads `registry.json` as the owner. The application role can only read the registry.
  - **Health check.** PostgreSQL's health check uses TCP (`pg_isready -h 127.0.0.1`). The image's temporary initialisation server listens only on the Unix socket, so a socket check reported "healthy" too early: the init container then connected during initialisation and failed (observed once in testing).
  - **Conformance target.** `ConformanceTarget` now also carries the deployed registry, its seed and the serving keys. The suite derives every identity's key from the seed (D-013) and needs no other setup.
- **Alternatives:** A generic `BAD_REQUEST` code (rejected: `INVALID_REQUEST` matches the existing naming). Recording access events for inbox listings (rejected: summaries carry no event content, and plan Section 4 lists the reads that are recorded).
- **Reason:** These keep the two systems' API identical and each check where it belongs. Each is visible to the candidate before E1–E3 are defined.

## D-020 Web console design decisions C-Q1 to C-Q4 (M3 plan approved)

- **Date:** 2026-12-14
- **Decision:** As recommended in `docs/plans/M3.md` Section 9:
  - **C-Q1:** The new-referral form's "reason code" (SPEC §13) is a **referral reason** chosen from a list (`CONFIG`). It goes into a synthetic referral document that stays in the console backend. The `ISSUE` event carries only that document's SHA-256 in `documentHash`, with `reason: null`, as SPEC §8 requires. This settles an inconsistency inside SPEC.md (§13 against §8) without changing the domain model, the rules or any experiment.
  - **C-Q2:** Until the M6 verifier exists, the timeline badge shows the "always" checks of SPEC §12, run by the console backend with the shared code: each event's facility signature, the serving system's signature on the response and on each held receipt, and a replay of the lifecycle rules over the history. It is labelled "console checks". The M6 verifier replaces it.
  - **C-Q3:** The acceptance criterion is shown by an automated Playwright test in headless Chromium, run in `pnpm test:integration` against the demo stack. It saves screenshots to `results/`.
  - **C-Q4:** The switcher offers every registered facility and NHIA, grouped by tier, with a suggested demo path (CHPS compound → its health centre → its district hospital → the teaching hospital) taken from the workload's region.
- **Alternatives:** For C-Q1: drop the reason from the form; or allow `reason` on `ISSUE` (rejected: it changes the approved domain model in both systems). For C-Q2: no badge until M6. For C-Q3: a manual checklist. For C-Q4: a fixed handful of facilities.
- **Reason:** These keep the console a window onto the shared API and rules, adding no rules of its own.

## D-021 Web console implementation details (M3)

- **Date:** 2026-12-14
- **Decision:** Details that the M3 plan left open, settled while building. None changes a requirement, an experiment or a prediction.
  - **vite 8.4.2, not 8.4.3.** pnpm's minimum-release-age supply-chain policy refused 8.4.3 as too new. pnpm then wrote an exception for it into `pnpm-workspace.yaml` by itself. I removed that exception rather than bypass the policy, and pinned 8.4.2, which Vitest already used. Vite only builds the pages; nothing measured depends on it.
  - **Preparing an action reads the history.** Before building a follow-up event, the backend fetches the referral's history through the shared API, so it builds on the serving system's state and not on what the browser shows. That read records an access event (R8), like any other read.
  - **Refusing to build on a bad history.** If the fetched history fails the shared rules on replay, the backend refuses to sign anything on top of it (`UNVERIFIED_HISTORY`, 409, a console-only code).
  - **Redirect targets and correctable events** are listed by direct filters (C4, C5) rather than by signing one candidate per facility on every page view. A property test checks, for random valid histories, that the lists equal exactly what `decide()` accepts. A deliberate mutation of the redirect filter made that test fail.
  - **NHIA in the inbox.** The shared listing takes a facility, so NHIA (a reader) chooses which facility's referrals to list. Listing records no access event (D-019); opening a referral does.
  - **Receipts and synthetic documents** are kept as two JSON files in the console's volume, each rewritten atomically. The offline client's SQLite store (M4) takes receipts over.
  - **Demo stack.** `deploy/demo/compose.yaml` includes `deploy/baseline/compose.yaml` unchanged (Compose `include`), and adds the console on 127.0.0.1:8100 (`CONFIG`), with a 192 MiB limit and a 128 MiB heap (provisional, like every limit before M5a). The console image is built in two stages, so React and Vite are not in the running image.
  - **The browser test** uses Playwright as a library inside the Vitest integration run, so there is one test runner. It waits for visible results, not fixed delays, and it does not retry.
- **Reason:** These keep the console a thin, honest window onto the shared API, and keep the supply-chain check intact.

## D-022 Offline client decisions O-Q1 to O-Q4 (M4 plan approved)

- **Date:** 2026-12-14
- **Decision:** As recommended in `docs/plans/M4.md` Section 10:
  - **O-Q1:** Node's built-in `node:sqlite` (Node 24.22.1; "Stability 1.2, Release candidate" since Node 24.15.0; bundles SQLite 3.53.4). No new dependency, no native build. Source: Node.js v24 documentation, https://nodejs.org/docs/latest-v24.x/api/sqlite.html.
  - **O-Q2:** After an earlier event of a referral is rejected, the later events are still sent, and the shared rules decide each one. The client adds no rule of its own.
  - **O-Q3:** Transient failures are retried without a time limit, with capped backoff, and every failure is counted. Rejections under the shared rules are final and never retried (SPEC §11.5).
  - **O-Q4:** Backoff 200 ms initial, doubling, capped at 2 s, ±20% jitter; failover after 2 consecutive transient failures; 4 referrals in parallel; request timeout 10 s. These values shape E4's time-to-empty-queue equally on both systems, and are frozen with the other E4 settings before the predictions are written (M6).
- **Alternatives:** `better-sqlite3` 13.2.0; client-side `PREDECESSOR_REJECTED`, or pausing a referral's queue; giving up after N attempts with an `EXPIRED` state.
- **Reason:** One source of truth for every decision (the shared rules), no extra final states beyond SPEC §11, and no new native dependency.

## D-023 Offline client implementation details (M4)

- **Date:** 2026-12-14
- **Decision:** Details that the M4 plan left open, or stated imprecisely, settled while building. None changes a requirement, an experiment or a prediction.
  - **A correction to the plan's wording (Section 2.1).** The plan said marking `SUBMITTED` before sending "is the rule that makes crashes safe". A deliberate mutation showed this was imprecise: with `SUBMITTED` marked only after the answer, the properties still held. Crash safety comes from three things:
    1. the exact bytes are stored before anything is sent;
    2. only a definite, signed answer makes an event final;
    3. every resend is byte-identical, so the serving system's idempotency rule absorbs a repeat.

    Marking `SUBMITTED` first makes the queue **honest**: an event whose answer was lost in a crash reads "outcome unknown", not "never sent". A unit test now checks exactly that. `docs/ARCHITECTURE.md` Section 9.4 states it correctly.
  - **Unsigned answers settle nothing.** An answer that does not verify with the serving system's key is treated as transient and journaled as an anomaly, whether it says "accepted" or "rejected". Otherwise a forged rejection could make a facility give an event up.
  - **Fabric receipts** carry no signature of their own (a transaction id and block position). The client accepts one when the gateway's signed answer names the right event. The M6 verifier checks them against the ledger.
  - **No reconnection shortcut.** The client is not told when connectivity returns. It notices at its next attempt, at most about 2 s later (the backoff cap). That delay is part of E4's time-to-empty-queue, identically on both systems.
  - **The property tests run at two scales.**
    - In memory: 100 runs of 20 to 45 commands, with simulated time.
    - Against the baseline (the acceptance run): 25 runs of 40 to 70 commands (`CONFIG`), with the approved retry settings and real time.

    Each run checks against what the serving system holds. The suite also fails if the runs did not exercise enough (commits, rejections, crashes, lost answers, offline periods), so it cannot pass vacuously. A first acceptance run met the properties with only 29 events in total. I judged that too thin, and lengthened the runs; I did not lower any bar.
  - **Lost answers over HTTP.** In memory, the duplicates absorbed must equal the answers the test lost, exactly. Over HTTP, other requests of the same pass may still be in flight at a simulated crash, and they are absorbed as duplicates too. So the real-baseline run checks that every lost answer was absorbed, and leaves out the reverse.
  - **Mutation checks.** Each of these deliberate breakages is caught by the tests:
    - no head-of-line ordering (by a unit test; random runs rarely produce two events of one referral that are valid in either order);
    - a duplicate answer treated as a rejection;
    - a resend re-signed with a fresh timestamp.
  - **The console embeds the clients.** One per facility, each with its own queue file in the console's volume and its own switch. Facility reads go through that switch too, so an offline facility can neither send nor read. Offline, the timeline shows the facility's last copy plus its queued events, labelled as such, and the console checks are not run on it.
  - **A console bug fixed.** After a successful Redirect, the console page went blank: the reloaded actions no longer included Redirect while its form was still open. It had been present since M3. The new browser test found it, and the form is now shown only for an allowed action.
  - **The baseline's test harness is exported** (`@referral/baseline/testing/stack`), so the client's integration tests start the same baseline stack the baseline's own tests do.
- **Reason:** These keep the protocol's guarantees exact, and its evidence honest, before E4 is defined.

## D-024 Fabric toolchain decisions F-Q1 to F-Q3 (M5a plan approved)

- **Date:** 2026-12-14
- **Decision:** As recommended in `docs/plans/M5a.md` Section 3:
  - **F-Q1:** Chaincode is **peer-launched**. The peer builds and starts the chaincode container from `fabric-nodeenv:2.5.8` (Node 22), and limits its memory through `vm.docker.hostConfig.Memory` in the peer's `core.yaml`. The setting exists in Fabric 3.1.5's sample configuration, with `Memory: 2147483648` (2 GiB). Chaincode-as-a-service is the fallback if the limit turns out not to apply; that needs the candidate's approval.
  - **F-Q2:** Fabric's tools live in **Ubuntu 24.04 under WSL**: `fabric-samples`, the binaries and the pinned Node.js sit in the Linux home folder (`~/fabric`, `~/.local/node`). The repository stays on D:. The install was done without prompts (`wsl --install -d Ubuntu-24.04 --no-launch`, with user `fabric` created from the command line), and Docker Desktop's WSL integration was switched on for this distribution.
  - **F-Q3:** `.wslconfig` keeps its defaults (7.6 GiB, 2 GiB swap) during M5a. Values measured in M5a are proposed at its end and applied at the start of M5b, with approval.
- **Also decided on 14 December 2026, while building:**
  - Free space on C: fell to 14 GB, below the plan's 15 GB line. Most of the drop was Docker Desktop's own update downloads and older temporary files. **The candidate freed space** (31 GB free afterwards); the runner refuses to start below 10 GiB free.
  - **Docker Desktop's automatic updates are left on**, at the candidate's choice. Any version change will be recorded in `VERSIONS.md` when it happens.
- **Documentation:**
  - https://github.com/hyperledger/fabric/blob/main/sampleconfig/core.yaml (`vm.docker.hostConfig`, `chaincode.node.runtime`)
  - https://hyperledger-fabric.readthedocs.io/en/latest/cc_service.html
  - https://hyperledger-fabric.readthedocs.io/en/latest/test_network.html

## D-025 Fabric toolchain implementation details (M5a)

- **Date:** 2026-12-14
- **Decision:** Details the M5a plan left open, settled while building. None changes a requirement, an experiment or a prediction.
  - **Paths follow SPEC.md's layout, not the plan's.**
    - The plan said `prototype/...` and `tools/resources/`. SPEC.md Section 6 puts Fabric code in `packages/prototype/` and collectors in `packages/metrics/`, so the code went there:
      - `packages/prototype/toolchain/chaincode-hello`;
      - `packages/prototype/src/m5a`;
      - `packages/prototype/scripts`;
      - `packages/metrics/src/resources.ts`.
    - The analysis is in `analysis/m5a_memory.py`.
  - **The test network stays unmodified; Run B changes running containers instead.**
    - Run B's memory limits are applied with `docker update --memory <m> --memory-swap <m>` (no swap) to the running containers.
    - Its log level is set to WARNING through each node's operations endpoint (`PUT /logspec`; Fabric reports it back as `warn`).
    - Nothing in `fabric-samples` is edited. `test-network.sh` refuses to run if `fabric-samples` is not at the pinned commit or has local changes.
  - **The chaincode runtime is pinned by tag.** The peer's `core.yaml` names `fabric-nodeenv:2.5`, a floating tag. `setup-wsl.sh` checks the ID of our 2.5.8 image, then tags it `2.5`, so the peer never pulls another image. The same applies to `:latest` for the peer and orderer images, which `install-fabric.sh` points at 3.1.5 and `setup-wsl.sh` checks.
  - **The chaincode is built with npm.** The test network's TypeScript deploy runs `npm install && npm run build` on the host side, and the peer's builder runs npm again. The chaincode therefore has its own `package-lock.json` and is not a pnpm workspace package. It is copied to the Linux home folder before building (`stage-chaincode.sh`), so the build never writes into the repository.
  - **Containers are classified when first sampled.**
    - The peers' chaincode build containers live only seconds and get random names.
    - The sampler therefore reports each new container name at its first sample, and the runner inspects it then, recording its role in `roles.json`.
    - A first measured Run A (`m5a-toolchain-a-20261214T135537Z`) classified them only at the end of the run, missed them, and also ran while files were being edited (`gitDirty: true`). It is kept locally (git-ignored) but not used. Run A was repeated from a clean commit (`m5a-toolchain-a-20261214T140508Z`, commit 724da7e).
  - **Two build-script dependencies are denied.** pnpm 12 refuses unapproved build scripts. `pkcs11js` (an optional native module for hardware security modules, used by `@hyperledger/fabric-gateway` only with an HSM) and `protobufjs`'s postinstall version check are denied (`allowBuilds: false`). Neither is needed.
  - **Scripts run on Linux too.** The runner calls the same bash scripts through `wsl.exe` on Windows, or directly on Linux. CI's on-demand integration job therefore runs `setup-wsl.sh` and the M5a test. This is unverified until GitHub Actions runs (M0).
  - **The limit rule (`CONFIG`):** the larger of 1.5 × peak and peak + 64 MiB, rounded up to a multiple of 32 MiB, applied to Run A's peaks.
- **Findings recorded for the candidate** (details in `docs/candidate-notes/M5a.md`):
  - The peers' chaincode **build** containers get no memory limit. Fabric's `vm.docker.hostConfig` applies only to the running chaincode container. They exist only while chaincode is deployed (peak 98.5 to 98.9 MiB), never during a measured run.
  - A submit that the gateway refused, with two of four orderers stopped, **was committed** after the orderers came back. A Fabric error is "outcome unknown", not "not recorded" (ARCHITECTURE Section 10.4).
- **Documentation:**
  - https://hyperledger-fabric.readthedocs.io/en/latest/operations_service.html (`/logspec`)
  - https://docs.docker.com/reference/cli/docker/container/update/

## D-026 M5a approved; decisions M5a-Q1 to M5a-Q3

- **Date:** 2026-12-14
- **Decision:** M5a approved complete by the candidate, with the recommendations in `docs/candidate-notes/M5a.md`:
  - **M5a-Q1:** `.wslconfig` gets `memory=10GB` and `swap=0`, applied at the start of M5b. Applying it runs `wsl --shutdown`, which restarts Docker Desktop and Ubuntu.
  - **M5a-Q2:** The peers' chaincode **build** containers, which Fabric gives no memory limit, are accepted as a documented exception to "a memory limit on every container" (SPEC.md Section 3). They run only while chaincode is deployed. From M5b on, the sampler checks that none runs during a measured run.
  - **M5a-Q3:** Container limit rule for M5b: the larger of 1.5 × measured peak and peak + 64 MiB, rounded up to a multiple of 32 MiB. It is re-measured under the capacity ramp and adjusted only with a recorded decision.
- **Reason:** The measurements in `results/samples/m5a-toolchain-*` (THESIS_VALUES.md, "Fabric toolchain memory").
