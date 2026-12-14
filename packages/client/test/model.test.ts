// The client's property test against the in-memory server (many runs, simulated time). The acceptance run against
// the real baseline is test/integration/model.it.ts.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { commandArb, runModel, type RunReport } from "./model.ts";
import { MemoryServer } from "./memory-server.ts";
import { baselineKey, baselinePublicKey, keyOf, registry } from "./fixtures.ts";

describe("offline client properties (in-memory server)", () => {
  it("every event ends COMMITTED or REJECTED, none twice, per-referral order kept, lost answers absorbed", async () => {
    const totals: RunReport[] = [];
    await fc.assert(
      fc.asyncProperty(fc.array(commandArb(5_000), { minLength: 20, maxLength: 45, size: "max" }), async (commands) => {
        const server = new MemoryServer({ registry, key: baselineKey });
        let now = Date.UTC(2026, 11, 14);
        totals.push(
          await runModel(
            {
              server,
              targets: [{ name: "memory", baseUrl: "http://memory.invalid", serverPublicKey: baselinePublicKey }],
              registry,
              keyOf,
              clock: () => now,
              advance: async (ms) => {
                now += ms;
              },
              truth: async () => server.events.map((e) => ({ eventId: e.event.eventId, index: e.index, text: e.text })),
              exactDuplicates: true,
              maxDrainRounds: 200,
            },
            commands,
          ),
        );
      }),
      { numRuns: 100 },
    );
    // The runs must actually exercise what they claim to (not vacuous).
    const sum = (k: keyof RunReport) => totals.reduce((a, r) => a + (r[k] as number), 0);
    expect(sum("committed")).toBeGreaterThan(100);
    expect(sum("rejected")).toBeGreaterThan(20);
    expect(sum("crashes")).toBeGreaterThan(20);
    expect(sum("lostAnswers")).toBeGreaterThan(5);
    expect(sum("duplicatesAbsorbed")).toBeGreaterThan(5);
    const reasons = new Set(totals.flatMap((r) => Object.keys(r.rejectionsByReason)));
    expect(reasons.has("INVALID_TRANSITION")).toBe(true);
    expect(reasons.has("NOT_AUTHORISED")).toBe(true);
  }, 300_000);
});
