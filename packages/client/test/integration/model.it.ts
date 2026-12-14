// M4 ACCEPTANCE (SPEC.md Section 17): the client's property tests pass against the baseline.
// The same model as the unit test (test/model.ts), run against the real baseline stack over HTTP, with the approved
// retry settings (O-Q4) and real time. Writes results/m4-client-properties-<UTC>/summary.json.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPO, type Stack } from "@referral/baseline/testing/stack";
import { DEFAULT_CLIENT_CONFIG } from "../../src/client.ts";
import { commandArb, runModel, type RunReport } from "../model.ts";
import { keyOf, registry } from "../fixtures.ts";
import { httpTransport, nextIndex, recordFrom, startBaseline, targetsFor } from "./baseline-world.ts";

const RUNS = Number(process.env["CLIENT_MODEL_RUNS"] ?? "25"); // CONFIG (docs/plans/M4.md Section 5)
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
let stack: Stack;

beforeAll(async () => {
  stack = await startBaseline("referral-it-client");
}, 600_000);
afterAll(() => stack?.down());

describe("offline client properties against the baseline (acceptance)", () => {
  it(`hold for ${RUNS} random runs of offline periods, crashes, lost answers and conflicts`, async () => {
    const transport = httpTransport();
    const reports: RunReport[] = [];
    const started = new Date().toISOString();
    await fc.assert(
      fc.asyncProperty(fc.array(commandArb(400), { minLength: 40, maxLength: 70, size: "max" }), async (commands) => {
        const from = await nextIndex(stack);
        reports.push(
          await runModel(
            {
              server: transport,
              targets: targetsFor(stack),
              registry,
              keyOf,
              clock: Date.now,
              advance: (ms) => new Promise((r) => setTimeout(r, ms)),
              truth: () => recordFrom(stack, from),
              config: DEFAULT_CLIENT_CONFIG,
              // Over HTTP, other answers of a pass may still be in flight at a simulated crash; they are
              // absorbed as duplicates too. Every lost answer must still be absorbed (checked both ways in memory).
              exactDuplicates: false,
              maxDrainRounds: 60,
            },
            commands,
          ),
        );
      }),
      { numRuns: RUNS },
    );
    const sum = (k: keyof RunReport) => reports.reduce((a, r) => a + (r[k] as number), 0);
    const reasons: Record<string, number> = {};
    for (const r of reports) for (const [k, v] of Object.entries(r.rejectionsByReason)) reasons[k] = (reasons[k] ?? 0) + v;
    const summary = {
      test: "M4 acceptance: offline client property tests against the baseline",
      startedAt: started,
      finishedAt: new Date().toISOString(),
      runs: reports.length,
      clientConfig: DEFAULT_CLIENT_CONFIG,
      totals: {
        recorded: sum("recorded"),
        committed: sum("committed"),
        rejected: sum("rejected"),
        crashes: sum("crashes"),
        lostAnswers: sum("lostAnswers"),
        duplicatesAbsorbed: sum("duplicatesAbsorbed"),
        offlineToggles: sum("offlineToggles"),
        rejectionsByReason: reasons,
      },
      result: "all properties held",
    };
    const out = join(REPO, "results", `m4-client-properties-${stamp}`);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
    // The runs must exercise what they claim to (not pass vacuously).
    expect(sum("committed")).toBeGreaterThanOrEqual(5 * RUNS);
    expect(sum("rejected")).toBeGreaterThanOrEqual(RUNS);
    expect(sum("crashes")).toBeGreaterThanOrEqual(RUNS);
    expect(sum("lostAnswers")).toBeGreaterThan(0);
    expect(sum("offlineToggles")).toBeGreaterThanOrEqual(RUNS);
  }, 3_600_000);
});
