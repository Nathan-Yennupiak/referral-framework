// Acceptance criterion 2 (docs/plans/M2.md Section 3): the export chain verifies over 24 simulated hours.
//
// 1. Generate the thesis workload (thesis.yaml, seed 20261214, as in docs/THESIS_VALUES.md) and take its first day.
// 2. Replay it time-compressed: for each simulated hour, submit that hour's events (each referral's events in
//    order), let NHIA read every referral touched in the hour (access events), then trigger the export at the
//    simulated hour boundary (EXPORT_MODE=manual; the manifest's createdAt is the simulated time).
// 3. Run the chain check against the database's committed records and the escrow store's copies.
// The outcome and the measured peak memory per container are written to results/m2-export-chain-<UTC>/.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApiClient, deriveKey, HEADERS, verifyResponse, type SignedEvent } from "@referral/common";
import { loadConfig } from "@referral/workload/config";
import { generateWorkload } from "@referral/workload/generate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkExportChain, type SignedExportManifest } from "../../src/export-format.ts";
import { REPO, sampleMemory, startStack, type Stack } from "./stack.ts";

const SEED = 20261214;
const HOUR = 3_600_000;
const PROJECT = "rf-it-export24h";

let stack: Stack;
let workload: ReturnType<typeof generateWorkload>;
let epoch: number;
let memory: ReturnType<typeof sampleMemory>;

beforeAll(async () => {
  const config = loadConfig(join(REPO, "packages/workload/config/thesis.yaml"));
  workload = generateWorkload(config, SEED);
  epoch = Date.parse(config.syntheticEpoch);
  stack = await startStack({ project: PROJECT, registry: workload.registry, seed: SEED, exportMode: "manual" });
  memory = sampleMemory(PROJECT);
});
afterAll(() => stack?.down());

async function inParallel<T>(items: readonly T[], limit: number, fn: (t: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }),
  );
}

describe("24 simulated hours of exports (acceptance)", () => {
  it("produces 24 linked exports that cover every committed event and access event, with byte-identical escrow copies", { timeout: 1_200_000 }, async () => {
    const started = Date.now();
    const day = workload.items.filter((i) => i.offsetMs < 24 * HOUR);
    const client = new ApiClient({ baseUrl: stack.baseUrl, serverPublicKey: stack.baselinePublicKey });
    const as = (id: string) => client.as({ id, key: deriveKey(SEED, id) });
    const reader = as("NHIA-01");
    let submitted = 0;
    let reads = 0;

    for (let h = 1; h <= 24; h++) {
      const hourItems = day.filter((i) => i.offsetMs >= (h - 1) * HOUR && i.offsetMs < h * HOUR);
      const byReferral = new Map<string, SignedEvent[]>();
      for (const i of hourItems) byReferral.set(i.event.referralId, [...(byReferral.get(i.event.referralId) ?? []), i.event]);
      await inParallel([...byReferral.values()], 8, async (events) => {
        for (const e of events) {
          const r = await as(e.signer).submitEvent(e);
          expect(r.status, r.text).toBe(200);
          expect(r.signatureValid).toBe(true);
          submitted++;
        }
      });
      await inParallel([...byReferral.keys()], 8, async (referralId) => {
        expect((await reader.referralEvents(referralId)).status).toBe(200);
        reads++;
      });
      const at = new Date(epoch + h * HOUR).toISOString();
      const out = await stack.admin("/admin/export", { at });
      expect(out.status).toBe(200);
      expect(out.body.depositErrors).toEqual([]);
      expect(out.body.signedManifest.manifest.createdAt).toBe(at);
    }

    // Gather the chain from all three places: the API, the custodian's database, and the MINISTRY escrow store.
    const manifests = ((await reader.exports()).body as { exports: SignedExportManifest[] }).exports;
    const contentRows = (await stack.app.query("SELECT export_id, content_text FROM exports ORDER BY export_seq")).rows as { export_id: string; content_text: string }[];
    const committed = (await stack.app.query("SELECT idx::int AS idx, event_text FROM events ORDER BY idx")).rows as { idx: number; event_text: string }[];
    const accessIds = (await stack.app.query("SELECT access_id FROM access_events ORDER BY access_idx")).rows.map((r: { access_id: string }) => r.access_id);

    const escrowList = await fetch(new URL("/exports", stack.escrowUrl));
    const escrowBody = new Uint8Array(await escrowList.arrayBuffer());
    expect(
      verifyResponse(
        { status: escrowList.status, body: escrowBody, timestamp: escrowList.headers.get(HEADERS.timestamp)!, requestSignature: "" },
        escrowList.headers.get(HEADERS.signature)!,
        stack.ministryPublicKey,
      ),
    ).toBe(true);
    const escrowManifests = (JSON.parse(new TextDecoder().decode(escrowBody)) as { exports: SignedExportManifest[] }).exports;
    const escrowContents = new Map<string, string>();
    for (const m of escrowManifests) {
      const res = await fetch(new URL(`/exports/${m.manifest.exportId}/content`, stack.escrowUrl));
      escrowContents.set(m.manifest.exportId, await res.text());
    }

    const result = checkExportChain({
      manifests,
      contents: new Map(contentRows.map((r) => [r.export_id, r.content_text])),
      baselinePublicKey: stack.baselinePublicKey,
      committedEvents: new Map(committed.map((c) => [c.idx, c.event_text])),
      committedAccessIds: accessIds,
      escrow: { manifests: escrowManifests, contents: escrowContents },
    });
    const peakMemoryMiB = await memory.stop();

    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    const outDir = join(REPO, "results", `m2-export-chain-${stamp}`);
    mkdirSync(outDir, { recursive: true });
    const summary = {
      schema: "m2-export-chain/v1",
      workload: { config: "packages/workload/config/thesis.yaml", seed: SEED, simulatedHours: 24, eventsInFirstDay: day.length },
      submitted,
      nhiaReads: reads,
      committedEvents: committed.length,
      accessEvents: accessIds.length,
      exports: result.exports,
      eventsCovered: result.eventsCovered,
      accessCovered: result.accessCovered,
      ok: result.ok,
      problems: result.problems,
      escrowSignatureVerified: true,
      emptyExports: manifests.filter((m) => m.manifest.count === 0).length,
      peakMemoryMiB,
      memoryNote: "Peak of `docker stats --no-stream` samples (about one every 2 s) during this test; provisional limits: postgres 512m, baseline 384m, escrow 192m.",
      wallClockSeconds: (Date.now() - started) / 1000,
    };
    writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`export chain summary written to ${outDir}`);
    console.log(JSON.stringify(summary, null, 2));

    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(manifests).toHaveLength(24);
    expect(submitted).toBe(day.length);
    expect(committed).toHaveLength(day.length);
    expect(result.eventsCovered).toBe(day.length);
    expect(result.accessCovered).toBe(accessIds.length);
  });
});
