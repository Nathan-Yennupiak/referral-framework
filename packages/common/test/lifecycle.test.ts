// Unit tests: one per row of the SPEC.md Section 8 transition table, one per rejection code,
// and one per rules decision C1-C8 (docs/plans/M1.md Section 3).

import { describe, expect, it } from "vitest";
import {
  decide,
  eventCanonicalBytes,
  parseEvent,
  replayHistory,
  type Decision,
  type ReferralState,
  type SignedEvent,
} from "../src/index.ts";
import { base, REGISTRY, signed, testUlid } from "./helpers.ts";

let nextId = 1;
const id = (): string => testUlid(nextId++);

/** Apply a sequence of signed events, failing the test on the first rejection. */
function run(events: SignedEvent[]): ReferralState {
  let state: ReferralState | undefined;
  for (const e of events) {
    const d = decide(e, state, undefined, REGISTRY);
    if (d.kind !== "ACCEPTED") throw new Error(`unexpected ${JSON.stringify(d)}`);
    state = d.state;
  }
  return state!;
}

const issue = (over = {}) => signed(base("ISSUE", { eventId: id(), ...over }));
const follow = (type: Parameters<typeof base>[0], over = {}) => signed(base(type, { eventId: id(), ...over }));

function expectRejected(d: Decision, code: string): void {
  expect(d.kind).toBe("REJECTED");
  if (d.kind === "REJECTED") expect(d.code).toBe(code);
}

describe("transition table (SPEC.md Section 8), one test per row", () => {
  it("(none) --ISSUE--> ISSUED, signed by fromFacility", () => {
    const s = run([issue()]);
    expect(s.status).toBe("ISSUED");
    expect(s.receivers).toEqual(["HC-001"]);
  });
  it("ISSUED --ACKNOWLEDGE--> ACKNOWLEDGED, signed by toFacility", () => {
    expect(run([issue(), follow("ACKNOWLEDGE")]).status).toBe("ACKNOWLEDGED");
  });
  it("ISSUED --REDIRECT--> ISSUED with toFacility := redirectTo, signed by current toFacility", () => {
    const s = run([issue(), follow("REDIRECT", { redirectTo: "DH-001", reason: "NO_BED" })]);
    expect(s.status).toBe("ISSUED");
    expect(s.toFacility).toBe("DH-001");
    expect(s.receivers).toEqual(["HC-001", "DH-001"]);
  });
  it("ISSUED --DECLINE--> DECLINED (final), signed by toFacility", () => {
    expect(run([issue(), follow("DECLINE", { reason: "OUT_OF_SCOPE" })]).status).toBe("DECLINED");
  });
  it("ACKNOWLEDGED --ARRIVAL--> ARRIVED, signed by toFacility", () => {
    expect(run([issue(), follow("ACKNOWLEDGE"), follow("ARRIVAL")]).status).toBe("ARRIVED");
  });
  it("ACKNOWLEDGED --NON_ARRIVAL--> NOT_ARRIVED (final), signed by toFacility", () => {
    expect(run([issue(), follow("ACKNOWLEDGE"), follow("NON_ARRIVAL")]).status).toBe("NOT_ARRIVED");
  });
  it("ARRIVED --COUNTER_REFERRAL--> CLOSED (final), signed by toFacility", () => {
    expect(run([issue(), follow("ACKNOWLEDGE"), follow("ARRIVAL"), follow("COUNTER_REFERRAL")]).status).toBe("CLOSED");
  });
  it("any --CORRECTION--> unchanged, signed by the signer of the corrected event", () => {
    const i = issue();
    const before = run([i, follow("ACKNOWLEDGE")]);
    const after = run([i, follow("ACKNOWLEDGE"), follow("CORRECTION", { corrects: i.eventId, signer: "CHPS-001", reason: "WRONG_URGENCY" })]);
    expect(after.status).toBe(before.status);
    expect(after.toFacility).toBe(before.toFacility);
    expect(after.history).toHaveLength(3);
    expect(after.history[0]!.eventId).toBe(i.eventId); // the original is still there, unchanged
  });
  it("CORRECTION is accepted in a final state (C5)", () => {
    const d = follow("DECLINE", { reason: "OUT_OF_SCOPE" });
    const s = run([issue(), d, follow("CORRECTION", { corrects: d.eventId, reason: "ENTERED_IN_ERROR" })]);
    expect(s.status).toBe("DECLINED");
  });
});

describe("rejections", () => {
  it("INVALID_EVENT: malformed input fails the schema (C2 check 1)", () => {
    const r = parseEvent({ ...issue(), extraField: "smuggled" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("INVALID_EVENT");
  });
  it("INVALID_EVENT: type-specific field rules (urgency/patientToken only on ISSUE, etc.)", () => {
    expect(parseEvent({ ...follow("ACKNOWLEDGE"), urgency: "URGENT" }).ok).toBe(false);
    expect(parseEvent({ ...follow("REDIRECT", { redirectTo: "DH-001" }), redirectTo: null }).ok).toBe(false);
    expect(parseEvent({ ...follow("ACKNOWLEDGE"), reason: "NO_BED" }).ok).toBe(false);
    expect(parseEvent({ ...issue(), patientToken: null }).ok).toBe(false);
    expect(parseEvent(issue()).ok).toBe(true);
  });
  it("DUPLICATE: the same eventId with identical bytes is absorbed (idempotency)", () => {
    const i = issue();
    const s = run([i]);
    expect(decide(i, s, eventCanonicalBytes(i), REGISTRY)).toEqual({ kind: "DUPLICATE" });
  });
  it("DUPLICATE_CONFLICT: the same eventId with different bytes", () => {
    const i = issue();
    const s = run([i]);
    const changed = signed(base("ISSUE", { eventId: i.eventId, urgency: "EMERGENCY" }));
    expectRejected(decide(changed, s, eventCanonicalBytes(i), REGISTRY), "DUPLICATE_CONFLICT");
  });
  it("NOT_AUTHORISED: signer not registered (C3, scenario E3(c))", () => {
    const e = signed(base("ISSUE", { eventId: id(), fromFacility: "CHPS-999", signer: "CHPS-999" }));
    expectRejected(decide(e, undefined, undefined, REGISTRY), "NOT_AUTHORISED");
  });
  it("NOT_AUTHORISED: a READER (NHIA) cannot sign events (C8)", () => {
    const e = signed(base("ISSUE", { eventId: id(), fromFacility: "NHIA-01", signer: "NHIA-01" }));
    expectRejected(decide(e, undefined, undefined, REGISTRY), "NOT_AUTHORISED");
  });
  it("BAD_SIGNATURE: registered signer, signature made with another key (C3)", () => {
    const e = signed(base("ISSUE", { eventId: id() }), "DH-002");
    expectRejected(decide(e, undefined, undefined, REGISTRY), "BAD_SIGNATURE");
  });
  it("BAD_SIGNATURE: content changed after signing", () => {
    const e = { ...issue(), urgency: "EMERGENCY" as const };
    expectRejected(decide(e, undefined, undefined, REGISTRY), "BAD_SIGNATURE");
  });
  it("NOT_AUTHORISED: ISSUE signed by a facility other than fromFacility", () => {
    const e = signed(base("ISSUE", { eventId: id(), signer: "DH-001" }));
    expectRejected(decide(e, undefined, undefined, REGISTRY), "NOT_AUTHORISED");
  });
  it("NOT_AUTHORISED: ACKNOWLEDGE signed by a facility that is not the current receiver", () => {
    const s = run([issue()]);
    expectRejected(decide(follow("ACKNOWLEDGE", { signer: "DH-001" }), s, undefined, REGISTRY), "NOT_AUTHORISED");
  });
  it("NOT_AUTHORISED: the previous receiver acts after a redirect (the E4 offline-conflict case)", () => {
    const s = run([issue(), follow("REDIRECT", { redirectTo: "DH-001", reason: "NO_BED" })]);
    expectRejected(decide(follow("ACKNOWLEDGE", { signer: "HC-001" }), s, undefined, REGISTRY), "NOT_AUTHORISED");
  });
  it("NOT_AUTHORISED: CORRECTION signed by someone other than the corrected event's signer", () => {
    const i = issue();
    const s = run([i]);
    const c = follow("CORRECTION", { corrects: i.eventId, signer: "HC-001", reason: "WRONG_URGENCY" });
    expectRejected(decide(c, s, undefined, REGISTRY), "NOT_AUTHORISED");
  });
  it("INVALID_TRANSITION: follow-up event for a referral that does not exist", () => {
    expectRejected(decide(follow("ACKNOWLEDGE"), undefined, undefined, REGISTRY), "INVALID_TRANSITION");
  });
  it("INVALID_TRANSITION: a second ISSUE for an existing referral", () => {
    const s = run([issue()]);
    expectRejected(decide(issue(), s, undefined, REGISTRY), "INVALID_TRANSITION");
  });
  it("INVALID_TRANSITION: ISSUE to an unregistered facility, or to itself", () => {
    expectRejected(decide(issue({ toFacility: "HC-999" }), undefined, undefined, REGISTRY), "INVALID_TRANSITION");
    expectRejected(decide(issue({ toFacility: "CHPS-001" }), undefined, undefined, REGISTRY), "INVALID_TRANSITION");
  });
  it("INVALID_TRANSITION: ARRIVAL before ACKNOWLEDGE", () => {
    const s = run([issue()]);
    expectRejected(decide(follow("ARRIVAL"), s, undefined, REGISTRY), "INVALID_TRANSITION");
  });
  it("INVALID_TRANSITION: nothing but CORRECTION after a final state", () => {
    const s = run([issue(), follow("DECLINE", { reason: "NO_CAPACITY" })]);
    expectRejected(decide(follow("ACKNOWLEDGE"), s, undefined, REGISTRY), "INVALID_TRANSITION");
  });
  it("INVALID_TRANSITION: event fields do not match the referral's current state (C1)", () => {
    const s = run([issue()]);
    expectRejected(decide(follow("ACKNOWLEDGE", { fromFacility: "DH-002" }), s, undefined, REGISTRY), "INVALID_TRANSITION");
  });
  it("INVALID_TRANSITION: redirect to the current receiver, the referrer, or an unregistered facility (C4)", () => {
    const s = run([issue()]);
    for (const target of ["HC-001", "CHPS-001", "DH-999"]) {
      const r = follow("REDIRECT", { redirectTo: target, reason: "NO_BED" });
      expectRejected(decide(r, s, undefined, REGISTRY), "INVALID_TRANSITION");
    }
  });
  it("INVALID_TRANSITION: a correction of a correction, or of an event in another referral (C5)", () => {
    const i = issue();
    const c = follow("CORRECTION", { corrects: i.eventId, signer: "CHPS-001", reason: "WRONG_URGENCY" });
    const s = run([i, c]);
    const cc = follow("CORRECTION", { corrects: c.eventId, signer: "CHPS-001", reason: "ENTERED_IN_ERROR" });
    expectRejected(decide(cc, s, undefined, REGISTRY), "INVALID_TRANSITION");
    const elsewhere = follow("CORRECTION", { corrects: testUlid(999_999), signer: "CHPS-001", reason: "ENTERED_IN_ERROR" });
    expectRejected(decide(elsewhere, s, undefined, REGISTRY), "INVALID_TRANSITION");
  });
});

describe("replayHistory (what the verifier relies on)", () => {
  it("reproduces the state of a valid history", () => {
    const events = [issue(), follow("ACKNOWLEDGE"), follow("ARRIVAL"), follow("COUNTER_REFERRAL")];
    const r = replayHistory(events, REGISTRY);
    expect(r.ok && r.state?.status).toBe("CLOSED");
  });
  it("pinpoints an invalid event inserted into a history (e.g. by colluding endorsers)", () => {
    const forged = { ...follow("ARRIVAL"), signer: "HC-001" } as SignedEvent; // never acknowledged
    const r = replayHistory([issue(), forged], REGISTRY);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.index).toBe(1);
      expect(r.code).toBe("INVALID_TRANSITION");
    }
  });
});
