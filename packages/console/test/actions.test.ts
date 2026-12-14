// The buttons the console offers equal exactly what the shared rules accept (docs/plans/M3.md Sections 5 and 7).
//
// The property test builds random valid histories on a small registry, then compares allowedActions() with a brute
// force: every follow-up type, every possible redirect target and every possible corrected event, each signed and
// put to the shared decide().

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { decide, type ReferralState, type SignedEvent } from "@referral/common";
import { allowedActions } from "../src/server/actions.ts";
import { buildFollowUp, buildIssue, FOLLOW_UP_TYPES, type FollowUpType } from "../src/server/events.ts";
import { keyOf, SMALL_IDS, smallRegistry } from "./fixtures.ts";

const FACILITIES = SMALL_IDS.filter((id) => smallRegistry.get(id)?.kind === "FACILITY");

function accepted(state: ReferralState, type: FollowUpType, acting: string, extra: { redirectTo?: string; corrects?: string }): boolean {
  const e = buildFollowUp(
    state,
    { type, signer: acting, redirectTo: extra.redirectTo ?? null, corrects: extra.corrects ?? null, reason: null },
    keyOf(acting),
  ).event;
  return decide(e, state, undefined, smallRegistry).kind === "ACCEPTED";
}

/** Brute force: what the shared rules accept from `acting` in `state`. */
function bruteForce(state: ReferralState, acting: string) {
  const out: { type: FollowUpType; redirectTargets?: string[]; correctable?: string[] }[] = [];
  if (smallRegistry.get(acting)?.kind !== "FACILITY") return out;
  for (const type of FOLLOW_UP_TYPES) {
    if (type === "REDIRECT") {
      const targets = [...smallRegistry.keys()].filter((t) => accepted(state, type, acting, { redirectTo: t })).sort();
      if (targets.length > 0) out.push({ type, redirectTargets: targets });
    } else if (type === "CORRECTION") {
      const ids = state.history.map((h) => h.eventId).filter((id) => accepted(state, type, acting, { corrects: id }));
      if (ids.length > 0) out.push({ type, correctable: ids });
    } else if (accepted(state, type, acting, {})) {
      out.push({ type });
    }
  }
  return out;
}

const step = fc.record({
  actor: fc.constantFrom(...FACILITIES),
  type: fc.constantFrom(...FOLLOW_UP_TYPES),
  pick: fc.nat(),
});

const scenario = fc.record({
  from: fc.constantFrom(...FACILITIES),
  to: fc.constantFrom(...FACILITIES),
  steps: fc.array(step, { maxLength: 8 }),
  acting: fc.constantFrom(...SMALL_IDS),
});

/** Apply random steps, keeping only those the rules accept, so the history is always valid. */
function buildHistory(s: { from: string; to: string; steps: { actor: string; type: FollowUpType; pick: number }[] }) {
  const events: SignedEvent[] = [];
  const issue = buildIssue({ from: s.from, to: s.to, urgency: "URGENT", referralReason: "TRAUMA" }, keyOf(s.from)).event;
  const d0 = decide(issue, undefined, undefined, smallRegistry);
  if (d0.kind !== "ACCEPTED") return undefined;
  let state = d0.state;
  events.push(issue);
  for (const st of s.steps) {
    const others = [...smallRegistry.keys()];
    const e = buildFollowUp(
      state,
      {
        type: st.type,
        signer: st.actor,
        redirectTo: others[st.pick % others.length]!,
        corrects: state.history[st.pick % state.history.length]!.eventId,
        reason: null,
      },
      keyOf(st.actor),
    ).event;
    const d = decide(e, state, undefined, smallRegistry);
    if (d.kind === "ACCEPTED") {
      state = d.state;
      events.push(e);
    }
  }
  return { events, state };
}

describe("allowedActions", () => {
  it("offers exactly the actions the shared rules accept, for any valid history and any identity", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const h = buildHistory(s);
        fc.pre(h !== undefined);
        const got = allowedActions(h!.events, s.acting, smallRegistry, smallRegistry.get(s.acting)?.kind === "FACILITY" ? keyOf(s.acting) : undefined);
        expect(got).toEqual(bruteForce(h!.state, s.acting));
      }),
      { numRuns: 60 },
    );
  }, 120_000);

  it("offers NHIA nothing, even with a key", () => {
    const issue = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "URGENT", referralReason: "TRAUMA" }, keyOf("CHPS-001")).event;
    expect(allowedActions([issue], "NHIA-01", smallRegistry, keyOf("NHIA-01"))).toEqual([]);
  });

  it("offers the receiver Acknowledge, Redirect and Decline on a new referral, and the referrer only Correct", () => {
    const issue = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "URGENT", referralReason: "TRAUMA" }, keyOf("CHPS-001")).event;
    expect(allowedActions([issue], "HC-001", smallRegistry, keyOf("HC-001")).map((a) => a.type)).toEqual(["ACKNOWLEDGE", "REDIRECT", "DECLINE"]);
    expect(allowedActions([issue], "CHPS-001", smallRegistry, keyOf("CHPS-001"))).toEqual([{ type: "CORRECTION", correctable: [issue.eventId] }]);
  });

  it("offers nothing on a history the rules do not accept", () => {
    const issue = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "URGENT", referralReason: "TRAUMA" }, keyOf("CHPS-001")).event;
    const forged = { ...issue, signer: "HC-001" };
    expect(allowedActions([forged], "HC-001", smallRegistry, keyOf("HC-001"))).toEqual([]);
  });
});
