// Event building (docs/plans/M3.md Section 7): every event the console builds passes the shared schema, verifies
// with its signer's registered key, and carries only list choices and generated values (R4).

import { describe, expect, it } from "vitest";
import { decide, parseEvent, verifyEventSignature, type ReferralState, type SignedEvent } from "@referral/common";
import { buildFollowUp, buildIssue, documentHash, FOLLOW_UP_TYPES, newPatientToken, type SyntheticDocument } from "../src/server/events.ts";
import { REFERRAL_REASONS, suggestDemoPath } from "../src/server/identities.ts";
import { config, demo, keyOf } from "./fixtures.ts";

const pk = (id: string) => demo.registry.get(id)!.publicKey;

/** The only string values an event may hold: list choices, ids, hashes, tokens, timestamps and the signature. */
function assertNoFreeText(e: SignedEvent) {
  const allowedCodes = new Set<string>([
    ...REFERRAL_REASONS,
    ...demo.reasonCodes.REDIRECT,
    ...demo.reasonCodes.DECLINE,
    ...demo.reasonCodes.CORRECTION,
  ]);
  if (e.reason !== null) expect(allowedCodes.has(e.reason)).toBe(true);
  expect(Object.keys(e).sort()).toEqual(
    [
      "clientTimestamp",
      "corrects",
      "documentHash",
      "eventId",
      "fromFacility",
      "patientToken",
      "reason",
      "redirectTo",
      "referralId",
      "schema",
      "signature",
      "signer",
      "toFacility",
      "type",
      "urgency",
    ].sort(),
  );
  // No referral reason leaks into the event: it lives only in the synthetic document (D-020).
  for (const r of REFERRAL_REASONS) expect(JSON.stringify(e)).not.toContain(r);
}

describe("buildIssue", () => {
  it("builds a schema-valid, verifying ISSUE whose reason stays in the document", () => {
    const { event, document } = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "URGENT", referralReason: "TRAUMA" }, keyOf("CHPS-001"));
    expect(parseEvent(event).ok).toBe(true);
    expect(verifyEventSignature(event, pk("CHPS-001"))).toBe(true);
    expect(event.reason).toBeNull();
    expect(document?.referralReason).toBe("TRAUMA");
    expect(event.documentHash).toBe(documentHash(document!));
    expect(decide(event, undefined, undefined, demo.registry).kind).toBe("ACCEPTED");
    assertNoFreeText(event);
  });

  it("gives every referral a fresh patient token and fresh ids", () => {
    const a = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "ROUTINE", referralReason: "TRAUMA" }, keyOf("CHPS-001"));
    const b = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "ROUTINE", referralReason: "TRAUMA" }, keyOf("CHPS-001"));
    expect(a.event.patientToken).not.toBe(b.event.patientToken);
    expect(a.event.referralId).not.toBe(b.event.referralId);
    expect(a.event.documentHash).not.toBe(b.event.documentHash);
    expect(newPatientToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("synthetic document", () => {
  it("hashes deterministically: same document, same hash; any change, a different hash", () => {
    const doc: SyntheticDocument = {
      schema: "synthetic-referral-document/v1",
      kind: "REFERRAL",
      referralId: "01JF0000000000000000000000",
      fromFacility: "CHPS-001",
      toFacility: "HC-001",
      referralReason: "TRAUMA",
      urgency: "URGENT",
      nonce: "AAAAAAAAAAAAAAAAAAAAAA",
    };
    expect(documentHash(doc)).toBe(documentHash({ ...doc }));
    expect(documentHash(doc)).toMatch(/^[0-9a-f]{64}$/);
    expect(documentHash({ ...doc, referralReason: "SEVERE_MALARIA" })).not.toBe(documentHash(doc));
  });
});

describe("buildFollowUp", () => {
  const issue = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "EMERGENCY", referralReason: "TRAUMA" }, keyOf("CHPS-001")).event;
  const decided = decide(issue, undefined, undefined, demo.registry);
  if (decided.kind !== "ACCEPTED") throw new Error("fixture ISSUE rejected");
  const state: ReferralState = decided.state;

  it.each(FOLLOW_UP_TYPES)("%s passes the shared schema and verifies", (type) => {
    const { event, document } = buildFollowUp(
      state,
      {
        type,
        signer: "HC-001",
        redirectTo: type === "REDIRECT" ? "DH-001" : null,
        corrects: type === "CORRECTION" ? issue.eventId : null,
        reason: type === "REDIRECT" ? "NO_BED" : type === "DECLINE" ? "NO_CAPACITY" : type === "CORRECTION" ? "WRONG_URGENCY" : null,
      },
      keyOf("HC-001"),
    );
    expect(parseEvent(event).ok, JSON.stringify(parseEvent(event))).toBe(true);
    expect(verifyEventSignature(event, pk("HC-001"))).toBe(true);
    expect(event.fromFacility).toBe(state.fromFacility);
    expect(event.toFacility).toBe(state.toFacility);
    expect(document !== null).toBe(type === "COUNTER_REFERRAL");
    assertNoFreeText(event);
  });

  it("drops fields a type may not carry", () => {
    const { event } = buildFollowUp(state, { type: "ACKNOWLEDGE", signer: "HC-001", redirectTo: "DH-001", corrects: issue.eventId, reason: "NO_BED" }, keyOf("HC-001"));
    expect(event.redirectTo).toBeNull();
    expect(event.corrects).toBeNull();
    expect(event.reason).toBeNull();
  });
});

describe("demo path", () => {
  it("climbs from the first CHPS compound through its parents to the teaching hospital", () => {
    const path = suggestDemoPath(config, demo.registry);
    expect(path[0]).toBe("CHPS-001");
    expect(path.map((id) => demo.registry.get(id)).map((e) => (e?.kind === "FACILITY" ? e.tier : null))).toEqual([
      "CHPS",
      "HEALTH_CENTRE",
      "DISTRICT_HOSPITAL",
      "TEACHING_HOSPITAL",
    ]);
  });

  it("refuses a seed whose keys do not match the registry", async () => {
    const { buildDemo } = await import("../src/server/identities.ts");
    const { registryFile } = await import("./fixtures.ts");
    expect(() => buildDemo(registryFile.entries, config, 8)).toThrow(/wrong WORKLOAD_SEED/);
  });
});
