// The console's small on-disk store survives a restart.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deriveKey, signBaselineReceipt, SYSTEM_IDS } from "@referral/common";
import { buildIssue } from "../src/server/events.ts";
import { ConsoleStore } from "../src/server/receipts.ts";
import { keyOf, TEST_SEED } from "./fixtures.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("ConsoleStore", () => {
  it("keeps receipts and documents across a restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "console-store-"));
    dirs.push(dir);
    const { event, document } = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "URGENT", referralReason: "TRAUMA" }, keyOf("CHPS-001"));
    const receipt = signBaselineReceipt(
      { kind: "BASELINE_ACK", eventId: event.eventId, index: 0, committedAt: "2026-12-14T10:00:00.000Z" },
      deriveKey(TEST_SEED, SYSTEM_IDS.baseline),
    );
    const a = new ConsoleStore(dir);
    a.addReceipt(receipt);
    a.addDocument(event.documentHash!, document!);
    const b = new ConsoleStore(dir);
    expect(b.receipt(event.eventId)).toEqual(receipt);
    expect(b.document(event.documentHash!)).toEqual(document);
  });
});
