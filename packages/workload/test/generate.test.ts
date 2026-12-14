import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildRegistry, parseEvent, replayHistory, sha256Hex, verifyEventSignature, type SignedEvent } from "@referral/common";
import { stringify as toYaml } from "yaml";
import { generateWorkload, writeWorkload } from "../src/generate.ts";
import { modelExpectations } from "../src/model.ts";
import { buildRegion } from "../src/region.ts";
import { testConfig } from "../src/test-config.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

/**
 * Regression pin: SHA-256 of events.ndjson for testConfig({durationDays: 2}) with seed 7. Checked in CI on
 * Node 22.12.0 (the chaincode runtime) and Node 24.22.1, so any platform-dependent difference in the
 * generator (floating point, library behaviour) fails the build. Update only for a deliberate change to the
 * generator, and record why in docs/DECISIONS.md.
 */
const GOLDEN_SHA256 = "784fed55817ab88e259373ede0b8c43c2ffe46cd00232628ae6e6992d17359e1";

describe("generator determinism (SPEC.md Section 14: same seed -> byte-identical file)", () => {
  it("writes byte-identical files from the same seed in two separate processes", () => {
    const dir = mkdtempSync(join(tmpdir(), "workload-"));
    const cfgPath = join(dir, "test.yaml");
    writeFileSync(cfgPath, toYaml(testConfig({ durationDays: 2 })));
    const run = (out: string) => {
      execFileSync(process.execPath, [...nodeTypeFlags(), CLI, "generate", "--config", cfgPath, "--seed", "7", "--out", join(dir, out)], { stdio: "pipe" });
      return ["events.ndjson", "registry.json", "manifest.json"].map((f) => readFileSync(join(dir, out, f)));
    };
    const a = run("a");
    const b = run("b");
    for (let i = 0; i < a.length; i++) expect(a[i]!.equals(b[i]!)).toBe(true);
    expect(sha256Hex(new Uint8Array(a[0]!))).toBe(GOLDEN_SHA256);
  }, 120_000);

  it("gives a different workload for a different seed", () => {
    const c = testConfig({ durationDays: 1 });
    const a = generateWorkload(c, 1, { sign: false }).items.map((i) => i.event.eventId);
    const b = generateWorkload(c, 2, { sign: false }).items.map((i) => i.event.eventId);
    expect(a).not.toEqual(b);
  });
});

/** Node 22 needs a flag to run .ts files; Node >= 23.6 strips types by default. */
function nodeTypeFlags(): string[] {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  return major < 23 || (major === 23 && minor < 6) ? ["--experimental-strip-types", "--no-warnings"] : [];
}

describe("generated events obey the shared rules", () => {
  const w = generateWorkload(testConfig({ durationDays: 3 }), 11);
  const registry = buildRegistry(w.registry.entries);
  const byReferral = new Map<string, SignedEvent[]>();
  for (const { event } of w.items) byReferral.set(event.referralId, [...(byReferral.get(event.referralId) ?? []), event]);

  it("every event is schema-valid and its signature verifies against the registry", () => {
    expect(w.items.length).toBeGreaterThan(100);
    for (const { event } of w.items) {
      const p = parseEvent(event);
      expect(p.ok, p.ok ? "" : p.detail).toBe(true);
      const entry = registry.get(event.signer);
      expect(entry && verifyEventSignature(event, entry.publicKey)).toBe(true);
    }
  });

  it("every referral's events, in file order, are accepted by the lifecycle rules", () => {
    for (const [id, events] of byReferral) {
      const r = replayHistory(events, registry);
      expect(r.ok, `${id}: ${r.ok ? "" : `${r.code} at ${r.index}: ${r.detail}`}`).toBe(true);
    }
  });

  it("file order is non-decreasing in offsetMs", () => {
    for (let i = 1; i < w.items.length; i++) expect(w.items[i]!.offsetMs).toBeGreaterThanOrEqual(w.items[i - 1]!.offsetMs);
  });
});

describe("no personal data in generated files (R4 groundwork)", () => {
  const dir = mkdtempSync(join(tmpdir(), "workload-pd-"));
  const w = generateWorkload(testConfig({ durationDays: 2 }), 3);
  writeWorkload(dir, testConfig({ durationDays: 2 }), 3, w);
  const text = readFileSync(join(dir, "events.ndjson"), "utf8") + readFileSync(join(dir, "registry.json"), "utf8");

  it("contains nothing shaped like a Ghana Card number or a Ghanaian phone number", () => {
    expect(text).not.toMatch(/GHA-?\d{9}-?\d/i);
    expect(text).not.toMatch(/(\+233|\b0)[235]\d{8}\b/);
  });

  it("has no free-text field: every string value matches a narrow schema pattern", () => {
    const allowed = [
      /^referral-event\/v1$/, // schema
      /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/, // ULID
      /^[A-Z]{2,6}-\d{2,3}$/, // registry id
      /^[A-Z][A-Z0-9_]{1,31}$/, // enums and reason codes
      /^[A-Za-z0-9_-]{43}$/, // random token (32 bytes) / public key
      /^[A-Za-z0-9_-]{86}$/, // signature
      /^[0-9a-f]{64}$/, // SHA-256 hex
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, // timestamp
    ];
    for (const { event } of w.items) {
      for (const v of Object.values(event)) {
        if (typeof v === "string") expect(allowed.some((re) => re.test(v)), v).toBe(true);
      }
    }
  });
});

describe("the generator agrees with the exact model (cross-check of docs/plans/M1.md Section 4.3)", () => {
  for (const definition of ["NAMED", "ARRIVED"] as const) {
    it(`events per referral and the anchor fraction (${definition}) match within 4 standard errors`, () => {
      const c = testConfig({ durationDays: 730, anchor: { teachingHospitalInboundPerYear: 1565, definition, daysPerYear: 365 } });
      const w = generateWorkload(c, 99, { sign: false });
      const model = modelExpectations(buildRegion(c), c);
      const perReferral = new Map<string, number>();
      for (const { event } of w.items) perReferral.set(event.referralId, (perReferral.get(event.referralId) ?? 0) + 1);
      const counts = [...perReferral.values()];
      const n = counts.length;
      const mean = counts.reduce((a, b) => a + b, 0) / n;
      const sd = Math.sqrt(counts.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
      expect(n).toBeGreaterThan(5000);
      expect(Math.abs(mean - model.eventsPerReferral)).toBeLessThan((4 * sd) / Math.sqrt(n));
      const p = model.anchorProbability;
      expect(Math.abs(w.anchorCount / n - p)).toBeLessThan(4 * Math.sqrt((p * (1 - p)) / n));
    }, 120_000);
  }
});

