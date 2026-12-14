# Traceability: requirement → code → test → E1 scenario

Every feature traces to a requirement (SPEC.md Section 5). A row is complete when its code exists, its tests
pass, and its E1 scenario is defined. Rows are filled in as milestones are built.

| ID | Requirement | Layer | Code location | Tests | E1 scenario |
| --- | --- | --- | --- | --- | --- |
| R1 | Referring and receiving facilities, and the insurer (NHIA), share one consistent referral record | Data | `common/src/lifecycle.ts` (one set of rules for every party); `common/src/event.ts` (M1) | `common/test/lifecycle.test.ts` (transition table); `lifecycle.property.test.ts` (5) replay reproduces state | Pending |
| R2 | No single institution can withhold, alter or block the shared record | Governance | Pending | Pending | Pending |
| R3 | Every change is tamper-evident; corrections are appended, never overwritten | Data | `common/src/lifecycle.ts` (append-only; CORRECTION, C5); `common/src/event.ts` (signatures over RFC 8785 bytes) (M1) | `lifecycle.test.ts` CORRECTION rows; `lifecycle.property.test.ts` (3), (6); `primitives.test.ts` RFC 8785 and RFC 8032 vectors | Pending |
| R4 | No personal data on the ledger; only signed metadata and document hashes | Data | `common/src/event.ts` (strict schema: tokens and hashes only, no free text) (M1) | `lifecycle.test.ts` INVALID_EVENT; `workload/test/generate.test.ts` no-personal-data tests | Pending |
| R5 | Only enrolled, licensed institutions take part | Identity and access | `common/src/registry.ts`; `common/src/lifecycle.ts` checks 3 and 4 (M1) | `lifecycle.test.ts` NOT_AUTHORISED and BAD_SIGNATURE | Pending |
| R6 | A gateway interface usable by GHIMS or facility systems (integration is simulated) | Integration | `common/src/api.ts` (shared API v1 types and signing); `common/src/conformance/suite.ts` (skeleton) (M1) | `read-rules-api.test.ts` signing tests; conformance cases defined, implemented from M2 | Pending |
| R7 | Facilities without connectivity can still record referrals | Integration (offline client) | Pending | Pending | Pending |
| R8 | Every read of a referral is recorded as an access event | Identity and access | `common/src/read-rules.ts`; `common/src/api.ts` (access event schema) (M1) | `common/test/read-rules-api.test.ts` | Pending |
