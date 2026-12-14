// The console's synthetic documents survive a restart (receipts are kept by the facility clients since M4).

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildIssue } from "../src/server/events.ts";
import { ConsoleStore } from "../src/server/documents.ts";
import { keyOf } from "./fixtures.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("ConsoleStore", () => {
  it("keeps synthetic documents across a restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "console-store-"));
    dirs.push(dir);
    const { event, document } = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "URGENT", referralReason: "TRAUMA" }, keyOf("CHPS-001"));
    new ConsoleStore(dir).addDocument(event.documentHash!, document!);
    expect(new ConsoleStore(dir).document(event.documentHash!)).toEqual(document);
  });
});
