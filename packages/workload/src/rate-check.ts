// M1 acceptance check: "replay holds the scheduled rate within 1%" (SPEC.md Section 17; docs/plans/M1.md
// Section 5). Replays against a stub HTTP server that only answers after a random 0-500 ms delay: it
// implements none of the API, so it cannot become a third system under test.

import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { canonicalJson } from "@referral/common";
import { deriveKey, generateWorkload } from "./generate.ts";
import { achievedRate, quantile, replay, writeRequestsCsv, type RequestRecord } from "./replay.ts";
import { buildSchedule } from "./schedule.ts";
import { testConfig } from "./test-config.ts";

/** Stub that answers 200 {} after a uniform random 0..maxDelayMs delay. Test fixture only. */
export async function startStub(maxDelayMs = 500): Promise<{ url: string; server: Server; received: () => number }> {
  let received = 0;
  const server = createServer((req, res) => {
    received++;
    req.resume();
    req.on("end", () => {
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      }, Math.random() * maxDelayMs);
    });
  });
  server.keepAliveTimeout = 65_000;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, server, received: () => received };
}

export interface RateResult {
  targetRate: number;
  events: number;
  achievedRate: number;
  relativeError: number;
  pass: boolean;
  sendLagMs: { median: number; p95: number; max: number };
  responses: Record<string, number>;
}

export function summarise(targetRate: number, records: readonly RequestRecord[], tolerance = 0.01): RateResult {
  const rate = achievedRate(records);
  const lag = records.map((r) => r.sentMs - r.scheduledMs);
  const responses: Record<string, number> = {};
  for (const r of records) responses[r.errorCode || String(r.status)] = (responses[r.errorCode || String(r.status)] ?? 0) + 1;
  const relativeError = Math.abs(rate - targetRate) / targetRate;
  return {
    targetRate,
    events: records.length,
    achievedRate: rate,
    relativeError,
    pass: relativeError <= tolerance,
    sendLagMs: { median: quantile(lag, 0.5), p95: quantile(lag, 0.95), max: Math.max(...lag) },
    responses,
  };
}

export async function rateCheck(opts: { rates: number[]; events: number; outDir: string | null; seed?: number }): Promise<RateResult[]> {
  const seed = opts.seed ?? 1;
  const workload = generateWorkload(testConfig({ durationDays: 30 }), seed);
  const events = workload.items.map((i) => i.event);
  const referralOf = events.map((e) => e.referralId);
  const stub = await startStub(500);
  const results: RateResult[] = [];
  try {
    for (const rate of opts.rates) {
      const schedule = buildSchedule(referralOf, [{ rate, count: opts.events, phase: "measure" }], 10_000);
      const records = await replay({ targetUrl: stub.url, events, schedule, keyOf: (id) => deriveKey(seed, id) });
      const summary = summarise(rate, records);
      results.push(summary);
      if (opts.outDir) {
        const dir = join(opts.outDir, `rate-${rate}`);
        mkdirSync(dir, { recursive: true });
        writeRequestsCsv(join(dir, "requests.csv"), records);
        writeFileSync(join(dir, "summary.json"), canonicalJson(summary) + "\n");
      }
    }
  } finally {
    stub.server.closeAllConnections();
    stub.server.close();
  }
  return results;
}
