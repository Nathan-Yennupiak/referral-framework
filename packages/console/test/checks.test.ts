// The "console checks" badge (D-020, C-Q2): it is green for an honest history and turns red for a forged signature,
// a history the rules do not allow, a broken receipt, an unsigned response or indexes out of order.

import { describe, expect, it } from "vitest";
import { decide, deriveKey, signBaselineReceipt, SYSTEM_IDS, type Receipt, type SignedEvent } from "@referral/common";
import { runChecks } from "../src/server/checks.ts";
import { buildFollowUp, buildIssue } from "../src/server/events.ts";
import { demo, keyOf, TEST_SEED } from "./fixtures.ts";

const baselineKey = deriveKey(TEST_SEED, SYSTEM_IDS.baseline);

function history(): { event: SignedEvent; index: number }[] {
  const issue = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "URGENT", referralReason: "TRAUMA" }, keyOf("CHPS-001")).event;
  const d = decide(issue, undefined, undefined, demo.registry);
  if (d.kind !== "ACCEPTED") throw new Error("fixture rejected");
  const ack = buildFollowUp(d.state, { type: "ACKNOWLEDGE", signer: "HC-001" }, keyOf("HC-001")).event;
  return [
    { event: issue, index: 4 },
    { event: ack, index: 9 },
  ];
}

const receiptFor = (e: { event: SignedEvent; index: number }): Receipt =>
  signBaselineReceipt({ kind: "BASELINE_ACK", eventId: e.event.eventId, index: e.index, committedAt: "2026-12-14T10:00:00.000Z" }, baselineKey);

const run = (events: { event: SignedEvent; index: number }[], over: Partial<Parameters<typeof runChecks>[0]> = {}) =>
  runChecks({
    events,
    responseSignatureValid: true,
    receipts: new Map(events.map((e) => [e.event.eventId, receiptFor(e)])),
    registry: demo.registry,
    serverPublicKey: demo.serverPublicKey,
    ...over,
  });

const failed = (r: ReturnType<typeof runChecks>) => r.items.filter((i) => !i.ok).map((i) => i.check);

describe("runChecks", () => {
  it("passes an honest history with valid receipts", () => {
    const r = run(history());
    expect(r.ok).toBe(true);
    expect(r.label).toBe("console checks");
  });

  it("fails a forged event signature", () => {
    const h = history();
    h[1] = { ...h[1]!, event: { ...h[1]!.event, signature: h[0]!.event.signature } };
    const r = run(h);
    expect(r.ok).toBe(false);
    expect(failed(r)).toContain("facility signatures");
  });

  it("fails a history the rules do not allow, even with valid signatures (an event removed)", () => {
    const h = history().slice(1);
    const r = run(h);
    expect(failed(r)).toEqual(["lifecycle replay"]);
  });

  it("fails a receipt that does not verify or does not match the history", () => {
    const h = history();
    const wrongIndex = signBaselineReceipt({ kind: "BASELINE_ACK", eventId: h[0]!.event.eventId, index: 5, committedAt: "2026-12-14T10:00:00.000Z" }, baselineKey);
    expect(failed(run(h, { receipts: new Map([[h[0]!.event.eventId, wrongIndex]]) }))).toEqual(["receipts held by this console"]);
    const forged = { ...receiptFor(h[0]!), committedAt: "2026-12-14T11:00:00.000Z" };
    expect(failed(run(h, { receipts: new Map([[h[0]!.event.eventId, forged]]) }))).toEqual(["receipts held by this console"]);
  });

  it("fails an unsigned or badly signed response, and indexes out of order", () => {
    expect(failed(run(history(), { responseSignatureValid: false }))).toEqual(["response signature"]);
    expect(failed(run(history(), { responseSignatureValid: null }))).toEqual(["response signature"]);
    const h = history();
    h[1] = { ...h[1]!, index: 2 };
    expect(failed(run(h, { receipts: new Map() }))).toEqual(["committed order"]);
  });

  it("passes when the console holds no receipts (events submitted elsewhere)", () => {
    expect(run(history(), { receipts: new Map() }).ok).toBe(true);
  });
});
