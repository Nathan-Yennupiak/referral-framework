// The timeline's "console checks" badge (D-020, C-Q2): the checks SPEC.md Section 12 calls "always", run with the
// shared code. The M6 verifier replaces this badge; the baseline-specific checks (export chain, receipts present in
// exports) are left to it.

import {
  replayHistory,
  verifyBaselineReceipt,
  verifyEventSignature,
  type Receipt,
  type Registry,
  type SignedEvent,
} from "@referral/common";

export interface CheckItem {
  check: string;
  ok: boolean;
  detail: string;
}

export interface CheckReport {
  ok: boolean;
  label: "console checks";
  items: CheckItem[];
}

export interface CheckInput {
  events: readonly { event: SignedEvent; index: number }[];
  /** Did the serving system's signature on the response verify? (null: not checked) */
  responseSignatureValid: boolean | null;
  /** Receipts the console holds, by eventId. */
  receipts: ReadonlyMap<string, Receipt>;
  registry: Registry;
  serverPublicKey: string;
}

export function runChecks(input: CheckInput): CheckReport {
  const items: CheckItem[] = [];

  items.push({
    check: "response signature",
    ok: input.responseSignatureValid === true,
    detail:
      input.responseSignatureValid === true
        ? "the serving system's signature on this history verifies"
        : "the serving system's signature on this history is missing or does not verify",
  });

  const badSignatures = input.events.filter(({ event }) => {
    const entry = input.registry.get(event.signer);
    return entry === undefined || !verifyEventSignature(event, entry.publicKey);
  });
  items.push({
    check: "facility signatures",
    ok: badSignatures.length === 0,
    detail:
      badSignatures.length === 0
        ? `all ${input.events.length} events verify with their signer's registered key`
        : `does not verify: ${badSignatures.map((e) => e.event.eventId).join(", ")}`,
  });

  const replay = replayHistory(
    input.events.map((e) => e.event),
    input.registry,
  );
  items.push({
    check: "lifecycle replay",
    ok: replay.ok,
    detail: replay.ok
      ? "every recorded step follows from validly signed events under the shared rules"
      : `event ${replay.index + 1} is not allowed: ${replay.code} (${replay.detail})`,
  });

  const ordered = input.events.every((e, i) => i === 0 || e.index > input.events[i - 1]!.index);
  items.push({
    check: "committed order",
    ok: ordered,
    detail: ordered ? "indexes increase along the history" : "indexes are not in increasing order",
  });

  let held = 0;
  const receiptProblems: string[] = [];
  for (const { event, index } of input.events) {
    const r = input.receipts.get(event.eventId);
    if (r === undefined) continue;
    held += 1;
    if (r.kind !== "BASELINE_ACK") {
      receiptProblems.push(`${event.eventId}: not a baseline receipt`);
    } else if (!verifyBaselineReceipt(r, input.serverPublicKey)) {
      receiptProblems.push(`${event.eventId}: receipt signature does not verify`);
    } else if (r.index !== index || r.eventId !== event.eventId) {
      receiptProblems.push(`${event.eventId}: receipt says index ${r.index}, history says ${index}`);
    }
  }
  items.push({
    check: "receipts held by this console",
    ok: receiptProblems.length === 0,
    detail: receiptProblems.length === 0 ? `${held} receipt(s) held; each verifies and matches the history` : receiptProblems.join("; "),
  });

  return { ok: items.every((i) => i.ok), label: "console checks", items };
}
