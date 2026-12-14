// Analytic reference loads (SPEC.md Section 14; docs/plans/M1.md Section 4.3).
//
//   regional referrals per year (1x) = anchor / P(a referral counts towards the anchor)
//   regional events per year (1x)    = referrals per year x E[events per referral]
//   10x, 100x                        = 10 and 100 times the 1x rate
//
// Both factors are computed EXACTLY by recursion over the referral process (no simulation); the generator
// simulates the same process independently, and a test checks that the two agree.

import { assertMayComputeLoads, type WorkloadConfig } from "./config.ts";
import { initialTargets, originWeight, redirectTargets, type Region } from "./region.ts";

/** Decision probabilities at a receiver: redirect is impossible at the cap or with no target. */
export function decisionProbabilities(c: WorkloadConfig, canRedirect: boolean): { a: number; r: number; d: number } {
  const { acknowledge: a, redirect: r, decline: d } = c.outcomes;
  return canRedirect ? { a, r, d } : { a: a / (a + d), r: 0, d: d / (a + d) };
}

interface Expectation {
  events: number; // expected events from this decision onwards (excluding ISSUE and corrections)
  named: number; // P(the teaching hospital is named as receiver from here on)
  arrivedAtTH: number; // P(the patient arrives at the teaching hospital from here on)
}

function expectationFrom(region: Region, c: WorkloadConfig, origin: string, receiver: string, stage: number, memo: Map<string, Expectation>): Expectation {
  const key = `${origin}|${receiver}|${stage}`;
  const hit = memo.get(key);
  if (hit) return hit;
  const isTH = receiver === region.teachingHospital;
  const targets = redirectTargets(region, receiver, origin);
  const canRedirect = stage < c.maxRedirects && targets.length > 0;
  const { a, r } = decisionProbabilities(c, canRedirect);
  const afterAck = 1 + c.outcomes.arrive * c.outcomes.counterReferral; // ARRIVAL/NON_ARRIVAL + counter-referral
  let events = 1 + a * afterAck;
  let named = isTH ? 1 : 0;
  let arrivedAtTH = isTH ? a * c.outcomes.arrive : 0;
  if (r > 0) {
    for (const t of targets) {
      const sub = expectationFrom(region, c, origin, t, stage + 1, memo);
      events += (r / targets.length) * sub.events;
      if (!isTH) named += (r / targets.length) * sub.named;
      arrivedAtTH += (r / targets.length) * sub.arrivedAtTH;
    }
  }
  const e = { events, named, arrivedAtTH };
  memo.set(key, e);
  return e;
}

export interface ReferenceLoads {
  definition: WorkloadConfig["anchor"]["definition"];
  anchorPerYear: number;
  /** P(a regional referral counts towards the anchor). */
  anchorProbability: number;
  /** E[events per referral], including corrections. */
  eventsPerReferral: number;
  referralsPerYear1x: number;
  eventsPerHour: { x1: number; x10: number; x100: number };
  eventsPerSecond: { x1: number; x10: number; x100: number };
  /** SPEC.md Section 14: the light-load rate (1 event/s) must exceed the 100x load. */
  lightRateEventsPerSecond: 1;
  lightRateExceeds100x: boolean;
}

/** Exact expectations of the model, for any configuration (used by tests and the cross-check). */
export function modelExpectations(region: Region, c: WorkloadConfig): { anchorProbability: number; eventsPerReferral: number } {
  const memo = new Map<string, Expectation>();
  const origins = region.facilities.map((f) => [f.id, originWeight(c, f)] as const).filter(([, w]) => w > 0);
  const totalWeight = origins.reduce((s, [, w]) => s + w, 0);
  let events = 0;
  let anchor = 0;
  for (const [origin, w] of origins) {
    for (const [target, p] of initialTargets(region, c, origin)) {
      const e = expectationFrom(region, c, origin, target, 0, memo);
      events += (w / totalWeight) * p * e.events;
      anchor += (w / totalWeight) * p * (c.anchor.definition === "NAMED" ? e.named : e.arrivedAtTH);
    }
  }
  const eventsPerReferral = (1 + events) * (1 + c.outcomes.correction); // + ISSUE; + corrections of each event
  return { anchorProbability: anchor, eventsPerReferral };
}

/** The 1x, 10x and 100x reference loads. Refuses unapproved (PROPOSED) parameters. */
export function referenceLoads(region: Region, c: WorkloadConfig): ReferenceLoads {
  assertMayComputeLoads(c);
  const { anchorProbability, eventsPerReferral } = modelExpectations(region, c);
  if (!(anchorProbability > 0)) throw new Error("no referral can reach the teaching hospital: anchor probability is 0");
  const referralsPerYear1x = c.anchor.teachingHospitalInboundPerYear / anchorProbability;
  const perHour1x = (referralsPerYear1x * eventsPerReferral) / (c.anchor.daysPerYear * 24);
  const perHour = { x1: perHour1x, x10: 10 * perHour1x, x100: 100 * perHour1x };
  const perSecond = { x1: perHour.x1 / 3600, x10: perHour.x10 / 3600, x100: perHour.x100 / 3600 };
  return {
    definition: c.anchor.definition,
    anchorPerYear: c.anchor.teachingHospitalInboundPerYear,
    anchorProbability,
    eventsPerReferral,
    referralsPerYear1x,
    eventsPerHour: perHour,
    eventsPerSecond: perSecond,
    lightRateEventsPerSecond: 1,
    lightRateExceeds100x: 1 > perSecond.x100,
  };
}
