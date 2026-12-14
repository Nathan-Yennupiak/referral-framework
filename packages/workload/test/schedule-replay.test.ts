import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { HEADERS, buildRegistry, verifyRequest } from "@referral/common";
import { deriveKey, generateWorkload } from "../src/generate.ts";
import { summarise, startStub } from "../src/rate-check.ts";
import { replay } from "../src/replay.ts";
import { buildSchedule, lightSteps } from "../src/schedule.ts";
import { testConfig } from "../src/test-config.ts";

describe("replay schedule (M1-Q5)", () => {
  const referrals = fc.array(fc.constantFrom("A", "B", "C", "D", "E", "F", "G", "H"), { minLength: 50, maxLength: 200 });

  it("keeps each referral's order and at least D between its events; sends exactly the planned count (property)", () => {
    fc.assert(
      fc.property(referrals, fc.integer({ min: 1, max: 20 }), (refs, gapSlots) => {
        const rate = 10;
        const gapMs = gapSlots * 100;
        let schedule;
        try {
          schedule = buildSchedule(refs, [{ rate, count: 30, phase: "measure" }], gapMs);
        } catch (e) {
          expect(String(e)).toMatch(/workload too small/); // allowed outcome: refuse, never send fewer
          return;
        }
        expect(schedule).toHaveLength(30);
        const last = new Map<string, { item: number; at: number }>();
        for (const s of schedule) {
          const ref = refs[s.item]!;
          const prev = last.get(ref);
          if (prev) {
            expect(s.item).toBeGreaterThan(prev.item);
            expect(s.sendAtMs - prev.at).toBeGreaterThanOrEqual(gapMs - 1e-9);
          }
          last.set(ref, { item: s.item, at: s.sendAtMs });
        }
        // Each referral's events form a prefix of its events in file order (none skipped).
        for (const [ref, { item }] of last) {
          const sentOfRef = schedule.filter((s) => refs[s.item] === ref).length;
          expect(refs.slice(0, item + 1).filter((r) => r === ref).length).toBe(sentOfRef);
        }
      }),
    );
  });

  it("schedules slots at exactly 1/rate apart", () => {
    const refs = Array.from({ length: 100 }, (_, i) => `R${i}`);
    const s = buildSchedule(refs, [{ rate: 4, count: 20, phase: "x" }], 10_000);
    s.forEach((x, i) => expect(x.sendAtMs).toBeCloseTo(i * 250, 9));
  });

  it("light mode = 120 warm-up + 300 measured events at 1 event/s (SPEC.md Section 14)", () => {
    expect(lightSteps()).toEqual([
      { rate: 1, count: 120, phase: "warmup" },
      { rate: 1, count: 300, phase: "measure" },
    ]);
  });
});

describe("replayer", () => {
  it("signs every request so that the facility's registered key verifies it (C9)", async () => {
    const seed = 5;
    const w = generateWorkload(testConfig({ durationDays: 5 }), seed);
    const registry = buildRegistry(w.registry.entries);
    const failures: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const signer = String(req.headers[HEADERS.signer]);
        const entry = registry.get(signer);
        const check = entry
          ? verifyRequest(
              { method: req.method!, path: req.url!, body: new Uint8Array(Buffer.concat(chunks)), timestamp: String(req.headers[HEADERS.timestamp]) },
              String(req.headers[HEADERS.signature]),
              entry.publicKey,
              Date.now(),
            )
          : { ok: false };
        if (!check.ok) failures.push(signer);
        res.writeHead(check.ok ? 200 : 401, { "content-type": "application/json" });
        res.end(check.ok ? JSON.stringify({ receipt: { kind: "TEST" } }) : JSON.stringify({ error: { code: "UNAUTHENTICATED" } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const events = w.items.map((i) => i.event);
    const schedule = buildSchedule(events.map((e) => e.referralId), [{ rate: 50, count: 40, phase: "measure" }], 10_000);
    const records = await replay({ targetUrl: url, events, schedule, keyOf: (id) => deriveKey(seed, id) });
    server.close();
    expect(failures).toEqual([]);
    expect(records.every((r) => r.status === 200 && r.receipt === '{"kind":"TEST"}')).toBe(true);
  }, 30_000);

  it("holds 20 events/s within 1% against a slow stub, without waiting for responses (open loop)", async () => {
    const seed = 2;
    const w = generateWorkload(testConfig({ durationDays: 10 }), seed);
    const events = w.items.map((i) => i.event);
    const stub = await startStub(500); // responses take up to 0.5 s, i.e. up to 10 send intervals
    const schedule = buildSchedule(events.map((e) => e.referralId), [{ rate: 20, count: 100, phase: "measure" }], 10_000);
    const records = await replay({ targetUrl: stub.url, events, schedule, keyOf: (id) => deriveKey(seed, id) });
    stub.server.closeAllConnections();
    stub.server.close();
    const s = summarise(20, records);
    expect(s.events).toBe(100);
    expect(s.relativeError, JSON.stringify(s)).toBeLessThanOrEqual(0.01);
    expect(stub.received()).toBe(100);
  }, 30_000);
});
