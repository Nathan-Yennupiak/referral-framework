// Acceptance criterion 1 (docs/plans/M2.md): the conformance suite passes against the baseline, deployed exactly
// as for performance runs (no fault hooks, interval exports, access logging on).

import { defineConformanceSuite } from "@referral/common/conformance";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_SEED, testRegistry } from "./fixtures.ts";
import { PORTS, startStack, type Stack } from "./stack.ts";
import { deriveKey, publicKeyOf, SYSTEM_IDS } from "@referral/common";

const registry = testRegistry();
let stack: Stack;
beforeAll(async () => {
  stack = await startStack({ project: "rf-it-conformance", registry, seed: TEST_SEED });
});
afterAll(() => stack?.down());

const baselineKey = publicKeyOf(deriveKey(TEST_SEED, SYSTEM_IDS.baseline));
defineConformanceSuite({
  name: "baseline",
  baseUrl: `http://127.0.0.1:${PORTS.baseline}`,
  system: "baseline",
  seed: TEST_SEED,
  registry: registry.entries,
  serverPublicKey: baselineKey,
  systemPublicKeys: { BASELINE: baselineKey },
});

describe("baseline without fault hooks", () => {
  it("has no admin routes when FAULTS_ENABLED is false and exports run on the interval", async () => {
    for (const path of ["/admin/fault", "/admin/export"]) {
      const res = await fetch(new URL(path, stack.baseUrl), { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
      expect(res.status).toBe(404);
    }
  });
});
