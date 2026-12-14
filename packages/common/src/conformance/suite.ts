// Conformance suite SKELETON (SPEC.md Section 7). Both systems must pass it unchanged.
// Every case is named now and marked todo; M2 implements them against the baseline, M5b runs them
// unchanged against every prototype gateway.

import { describe, it } from "vitest";

export interface ConformanceTarget {
  /** Human-readable name, e.g. "baseline" or "prototype/GHSMSP". */
  name: string;
  /** Base URL of the shared API v1. */
  baseUrl: string;
  /** Which receipt and checkpoint shapes to expect. */
  system: "baseline" | "prototype";
}

export const CONFORMANCE_CASES = [
  // Requests and responses
  "rejects a request with a missing or invalid request signature (UNAUTHENTICATED)",
  "rejects a request with a stale timestamp (UNAUTHENTICATED)",
  "signs every response with the serving system's key, bound to the request signature",
  "GET /health answers ok",
  // Submission (R1, R3, R5)
  "accepts a valid ISSUE and returns eventId, index, committedAt and a receipt",
  "rejects malformed events (INVALID_EVENT)",
  "rejects an event signed with an unregistered key (NOT_AUTHORISED)",
  "rejects an event whose signature does not verify (BAD_SIGNATURE)",
  "rejects a transition signed by the wrong facility (NOT_AUTHORISED)",
  "rejects a transition not allowed by the lifecycle (INVALID_TRANSITION)",
  "returns the original receipt for an identical resubmission (duplicate: true)",
  "rejects the same eventId with different bytes (DUPLICATE_CONFLICT)",
  "runs the full lifecycle ISSUE -> ACKNOWLEDGE -> ARRIVAL -> COUNTER_REFERRAL",
  "applies REDIRECT by changing the receiving facility",
  "appends a CORRECTION and preserves the corrected event unchanged",
  // Reads (R1, R8)
  "GET /v1/events/{id} returns the signed event and its index",
  "GET /v1/referrals/{id}/events returns the history in committed order",
  "GET /v1/referrals lists sent and received referrals for a facility",
  "GET /v1/history pages through all events in index order",
  "denies reads by a facility that is not party to the referral (FORBIDDEN)",
  "lets NHIA read every referral",
  "records an access event for every successful read, without event content",
  "GET /v1/access-events lists who read a referral and when",
  // Commitments
  "GET /v1/checkpoint returns the system's current commitment",
  "GET /v1/exports lists signed export manifests (baseline) or returns 501 (prototype)",
] as const;

export function defineConformanceSuite(target: ConformanceTarget): void {
  describe(`conformance: ${target.name} (${target.system})`, () => {
    for (const name of CONFORMANCE_CASES) it.todo(name);
  });
}
