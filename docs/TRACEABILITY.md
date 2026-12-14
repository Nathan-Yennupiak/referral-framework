# Traceability: requirement → code → test → E1 scenario

Every feature traces to a requirement (SPEC.md Section 5). A row is complete when its code exists, its tests
pass, and its E1 scenario is defined. Rows are filled in as milestones are built.

| ID | Requirement | Layer | Code location | Tests | E1 scenario |
| --- | --- | --- | --- | --- | --- |
| R1 | Referring and receiving facilities, and the insurer (NHIA), share one consistent referral record | Data | Pending | Pending | Pending |
| R2 | No single institution can withhold, alter or block the shared record | Governance | Pending | Pending | Pending |
| R3 | Every change is tamper-evident; corrections are appended, never overwritten | Data | Pending | Pending | Pending |
| R4 | No personal data on the ledger; only signed metadata and document hashes | Data | Pending | Pending | Pending |
| R5 | Only enrolled, licensed institutions take part | Identity and access | Pending | Pending | Pending |
| R6 | A gateway interface usable by GHIMS or facility systems (integration is simulated) | Integration | Pending | Pending | Pending |
| R7 | Facilities without connectivity can still record referrals | Integration (offline client) | Pending | Pending | Pending |
| R8 | Every read of a referral is recorded as an access event | Identity and access | Pending | Pending | Pending |
