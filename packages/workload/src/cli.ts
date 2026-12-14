#!/usr/bin/env node
// Workload command line (SPEC.md Section 14). Runs as TypeScript directly on Node 24 (native type stripping).
//
//   workload generate   --config <yaml> --seed <n> --out <dir>
//   workload loads      --config <yaml>
//   workload replay     --workload <dir> --target <url> --mode light|ramp [--steps r:n,...] --out <dir>
//   workload rate-check [--rates 1,10,100] [--events 300] --out <dir>

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, signedEventSchema } from "@referral/common";
import { Command } from "commander";
import { loadConfig } from "./config.ts";
import { deriveKey, generateWorkload, writeWorkload } from "./generate.ts";
import { referenceLoads } from "./model.ts";
import { buildRegion } from "./region.ts";
import { buildSchedule, lightSteps, type ScheduleStep } from "./schedule.ts";

const program = new Command().name("workload").description("Synthetic referral workload generator and open-loop replayer");

const seedArg = (v: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error("seed must be an integer in [0, 2^32)");
  return n;
};

program
  .command("generate")
  .requiredOption("--config <yaml>", "workload configuration (must be APPROVED, or TEST)")
  .requiredOption("--seed <n>", "random seed", seedArg)
  .requiredOption("--out <dir>", "output directory")
  .action((o: { config: string; seed: number; out: string }) => {
    const c = loadConfig(o.config);
    const w = generateWorkload(c, o.seed);
    const { eventsSha256 } = writeWorkload(o.out, c, o.seed, w);
    console.log(`status ${c.status}; ${w.referrals} referrals, ${w.items.length} events; events.ndjson sha256 ${eventsSha256}`);
  });

program
  .command("loads")
  .requiredOption("--config <yaml>", "workload configuration (must be APPROVED, or TEST)")
  .action((o: { config: string }) => {
    const c = loadConfig(o.config);
    console.log(JSON.stringify({ status: c.status, ...referenceLoads(buildRegion(c), c) }, null, 2));
  });

program
  .command("replay")
  .requiredOption("--workload <dir>", "directory written by `workload generate`")
  .requiredOption("--target <url>", "base URL of the shared API")
  .requiredOption("--mode <mode>", "light or ramp")
  .option("--steps <list>", "ramp steps as rate:count,rate:count,...")
  .option("--min-gap-ms <ms>", "minimum gap between events of one referral (M1-Q5)", "10000")
  .requiredOption("--out <dir>", "output directory for requests.csv")
  .action(async (o: { workload: string; target: string; mode: string; steps?: string; minGapMs: string; out: string }) => {
    const manifest = JSON.parse(readFileSync(join(o.workload, "manifest.json"), "utf8")) as { seed: number; status: string };
    const events = readFileSync(join(o.workload, "events.ndjson"), "utf8")
      .split("\n")
      .filter((l) => l.length > 0)
      .map((l) => signedEventSchema.parse((JSON.parse(l) as { event: unknown }).event));
    let steps: ScheduleStep[];
    if (o.mode === "light") steps = lightSteps();
    else if (o.mode === "ramp" && o.steps) {
      steps = o.steps.split(",").map((s, i) => {
        const [rate, count] = s.split(":").map(Number);
        return { rate: rate!, count: count!, phase: `step-${i + 1}` };
      });
    } else throw new Error("--mode light, or --mode ramp with --steps");
    const schedule = buildSchedule(events.map((e) => e.referralId), steps, Number(o.minGapMs));
    // Loaded on demand: the HTTP client (undici 8) needs Node >= 22.19; generation must also run on Node 22.12.
    const { achievedRate, replay, writeRequestsCsv } = await import("./replay.ts");
    const records = await replay({ targetUrl: o.target, events, schedule, keyOf: (id) => deriveKey(manifest.seed, id) });
    mkdirSync(o.out, { recursive: true });
    writeRequestsCsv(join(o.out, "requests.csv"), records);
    console.log(`sent ${records.length} requests; achieved ${achievedRate(records).toFixed(4)} events/s; workload status ${manifest.status}`);
  });

program
  .command("rate-check")
  .option("--rates <list>", "target rates in events/s", "1,10,100")
  .option("--events <n>", "events per rate", "300")
  .requiredOption("--out <dir>", "output directory")
  .action(async (o: { rates: string; events: string; out: string }) => {
    const { rateCheck } = await import("./rate-check.ts");
    const results = await rateCheck({ rates: o.rates.split(",").map(Number), events: Number(o.events), outDir: o.out });
    mkdirSync(o.out, { recursive: true });
    writeFileSync(join(o.out, "summary.json"), canonicalJson({ results }) + "\n");
    for (const r of results) {
      console.log(
        `${r.targetRate} ev/s: achieved ${r.achievedRate.toFixed(4)} (error ${(100 * r.relativeError).toFixed(3)}%) ` +
          `${r.pass ? "PASS" : "FAIL"}; send lag median ${r.sendLagMs.median.toFixed(2)} ms, p95 ${r.sendLagMs.p95.toFixed(2)} ms, max ${r.sendLagMs.max.toFixed(2)} ms`,
      );
    }
    if (!results.every((r) => r.pass)) process.exitCode = 1;
  });

await program.parseAsync();
