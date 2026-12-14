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
