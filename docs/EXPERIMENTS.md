# Experiments: workload, assumptions, calibration and predictions

This document records every experimental assumption, `CONFIG` value and calibration source (SPEC.md
Sections 14–16). Predictions for every E1 and E3 scenario are added in M6, **before** any experiment runs.

Status at 14 December 2026: the workload parameters in Section 3 were **APPROVED** by the candidate before any
reference load was computed (DECISIONS D-017). The computed loads are in `docs/THESIS_VALUES.md`.

---

## 1. Calibration sources (SPEC.md Section 14)

Only these published figures are used. No other "Ghanaian" figure is invented.

| Figure | Source | Use in the model |
| --- | --- | --- |
| 1,565 referred patients received by the Accident and Emergency unit of Tamale Teaching Hospital in one year (about 130 a month) | Surazu & Korsah (2023), *Integrated Health Research Journal*, 1(1), 13–17 | **Anchor** for the 1x load at the teaching hospital |
| District hospitals referred 9% of complicated obstetric cases onwards | Bailey et al. (2019), *Reproductive Health*, 16 | **Check only** (M1-Q3, option A). The generator reports the model's "district hospital referrals originated ÷ received". Differences from 9% are reported with the caveat that the denominators differ: all referrals here, complicated obstetric cases there |
| Peripartum referrals were 17.6% of deliveries at Korle Bu Teaching Hospital | Nkyekyer (2000), *Tropical Medicine and International Health*, 5(11), 811–817 | **Qualitative note only** (M1-Q4). The model has no deliveries, and turning 17.6% into a rate would need a delivery count that is not among the permitted figures. It supports the statement that teaching hospitals receive a substantial share of their caseload by referral |
| 17% of referred injured patients did not arrive | Agoubi et al. (2024), *African Journal of Emergency Medicine*, 14(2), 109–114 | The decided non-arrival rate (83% arrive) |

## 2. Decided values (SPEC.md; the configuration guard enforces them)

The configuration guard rejects any thesis configuration that changes these.

| Value | Setting |
| --- | --- |
| Region | 1 teaching hospital, 1 regional hospital, 6 district hospitals, 24 health centres, 80 CHPS compounds |
| Ownership | CHPS, health centres and district hospitals 60% GHS, 20% CHAG, 20% PRIVATE; regional hospital GHS; teaching hospital TEACHING |
| Ownership rounding (M1-Q1, approved 2026-12-14) | Largest remainder per tier: CHPS 48/16/16, health centres 14/5/5, district hospitals 4/1/1 (exactly 66/22/22). Members are spread evenly through each tier |
| Outcomes | 90% acknowledged, 5% redirected, 5% declined (at each receiving facility); 83% of acknowledged arrive, 17% do not; 90% of arrivals counter-referred; 2% of events later corrected |
| Anchor | 1,565 per year at the teaching hospital |

## 3. Model parameters (`CONFIG`; approved 2026-12-14, M1-Q6)

These are in [`packages/workload/config/thesis.yaml`](../packages/workload/config/thesis.yaml) with `status: APPROVED`.

| Parameter | Proposed value | Reason | Affects the reference loads? |
| --- | --- | --- | --- |
| Origination weight per facility, by tier | Equal (1 for every facility except the teaching hospital) | Simplest assumption; no source gives per-tier origination rates | **Yes** |
| `districtToTeaching`: district hospital → teaching hospital directly | 0.2 | SPEC.md allows it explicitly (specialist care the regional hospital lacks). An assumption | **Yes** |
| `lowerTierToTeaching`: CHPS compound or health centre → teaching hospital directly | 0.02 | SPEC.md makes routing "one tier up by default", so skipping should be rare. An assumption | **Yes** |
| Maximum redirects per referral | 3; at the cap, the redirect share is redistributed to acknowledge and decline in proportion | Prevents unbounded chains; with 5% per stage, a fourth redirect would be rare (about 1 referral in 160,000) | Slightly (expected events per referral) |
| Redirect target | Another facility of the same tier in the same district, else the next tier up. Never the referrer. The teaching hospital cannot redirect | Decision C4 plus the catchment structure | Yes (which referrals reach the teaching hospital) |
| Urgency mix | ROUTINE 50%, URGENT 30%, EMERGENCY 20% | An assumption. No security or performance outcome depends on it | No |
| Mean delays (exponential) | Decision 60 min; arrival outcome 240 min; counter-referral 3 days; correction 120 min | Assumptions. They affect the timing of events in the file, not their number. The replay schedule sets send times anyway | No |
| Reason codes | REDIRECT: NO_BED, NO_SPECIALIST, EQUIPMENT_UNAVAILABLE. DECLINE: OUT_OF_SCOPE, INCOMPLETE_INFORMATION, NO_CAPACITY. CORRECTION: ENTERED_IN_ERROR, WRONG_URGENCY, WRONG_DOCUMENT | Illustrative codes, chosen uniformly | No |
| Synthetic epoch | 2026-01-01T00:00:00Z | Timestamps are synthetic; committed order is authoritative | No |
| Generated period | 30 days | Enough for light-load runs (420 events) and E4 windows. M6 may lengthen it for the capacity ramp | No |

**Question M1-Q7 (new, raised before any computation).** M1-Q2 was approved with "inbound" meaning referrals
whose `ISSUE` or `REDIRECT` names the teaching hospital. Surazu & Korsah (2023), however, count referred
patients *received*: patients who physically arrived at the A&E unit. That reading corresponds to the
model's `ARRIVED` definition (patients arriving at the teaching hospital). The two give different 1x loads,
because about 75% of named referrals end in arrival (90% acknowledged × 83% arrive). I raise this now
because I did not point it out when M1-Q2 was decided. The generator supports both; the candidate chooses.
The current approved setting stays `NAMED` unless changed. The loads were computed for `NAMED` only (D-017).

## 4. How the reference loads are computed (SPEC.md Section 14)

```
P(anchor)                = probability that a regional referral counts towards the anchor
E[events per referral]   = expected events per referral, including corrections
referrals per year (1x)  = 1,565 / P(anchor)
events per hour (1x)     = referrals per year x E[events per referral] / (365 x 24)
10x, 100x                = 10 and 100 times the 1x rate
check                    = 1 event/s > the 100x rate (SPEC.md Section 14); if not, stop and report
```

- Both factors are computed **exactly** from the parameters by `packages/workload/src/model.ts`, which recurses over the referral process.
- The generator simulates the same process independently, event by event. A test checks that the simulated averages agree with the exact values within 4 standard errors, for both anchor definitions.
- Each workload manifest reports both the exact and the simulated values.
- The results go into the workload manifest and `docs/THESIS_VALUES.md` once the parameters are approved.

## 5. Replay

| Item | Value | Status |
| --- | --- | --- |
| Light mode | 120 warm-up events, then 300 measured events, at 1 event/s, taken in order from the same workload file | Decided (SPEC.md) |
| Minimum gap between events of one referral (D) | 10 s | M1-Q5, approved 2026-12-14 |
| Rejections of dependent events | Recorded and counted as errors, never hidden | M1-Q5 |
| HTTP connection pool | 512 connections | `CONFIG`, so sending is never pool-limited |
| Request timeout | 30 s | `CONFIG` |
| Ramp steps (rate, duration) | To be set in M6 | `CONFIG` |
