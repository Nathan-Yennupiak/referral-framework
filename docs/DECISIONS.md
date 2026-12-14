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
