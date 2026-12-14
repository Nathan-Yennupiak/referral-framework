import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { fileURLToPath } from "node:url";
import { assertMayComputeLoads, loadConfig, parseConfig } from "../src/config.ts";
import { referenceLoads } from "../src/model.ts";
import { apportion, buildRegion, redirectTargets, spreadMembers } from "../src/region.ts";
import { testConfig } from "../src/test-config.ts";

describe("region (SPEC.md Section 14)", () => {
  const region = buildRegion(testConfig());
  const count = (pred: (f: (typeof region.facilities)[number]) => boolean) => region.facilities.filter(pred).length;

  it("has 1 teaching, 1 regional, 6 district hospitals, 24 health centres and 80 CHPS compounds", () => {
    expect(count((f) => f.tier === "TEACHING_HOSPITAL")).toBe(1);
    expect(count((f) => f.tier === "REGIONAL_HOSPITAL")).toBe(1);
    expect(count((f) => f.tier === "DISTRICT_HOSPITAL")).toBe(6);
    expect(count((f) => f.tier === "HEALTH_CENTRE")).toBe(24);
    expect(count((f) => f.tier === "CHPS")).toBe(80);
  });

  it("assigns ownership 48/16/16 (CHPS), 14/5/5 (HC), 4/1/1 (DH): exactly 60/20/20 overall (M1-Q1)", () => {
    const by = (tier: string, m: string) => count((f) => f.tier === tier && f.member === m);
    expect([by("CHPS", "GHS"), by("CHPS", "CHAG"), by("CHPS", "PRIVATE")]).toEqual([48, 16, 16]);
    expect([by("HEALTH_CENTRE", "GHS"), by("HEALTH_CENTRE", "CHAG"), by("HEALTH_CENTRE", "PRIVATE")]).toEqual([14, 5, 5]);
    expect([by("DISTRICT_HOSPITAL", "GHS"), by("DISTRICT_HOSPITAL", "CHAG"), by("DISTRICT_HOSPITAL", "PRIVATE")]).toEqual([4, 1, 1]);
    const lower = (m: string) => count((f) => ["CHPS", "HEALTH_CENTRE", "DISTRICT_HOSPITAL"].includes(f.tier) && f.member === m);
    expect([lower("GHS"), lower("CHAG"), lower("PRIVATE")]).toEqual([66, 22, 22]);
  });

  it("gives the regional hospital to GHS and the teaching hospital to TEACHING (decided)", () => {
    expect(region.byId.get("RH-001")!.member).toBe("GHS");
    expect(region.byId.get("TH-001")!.member).toBe("TEACHING");
  });

  it("builds the catchment tree: 4 health centres per district, 3 or 4 CHPS per health centre", () => {
    for (let d = 1; d <= 6; d++) expect(count((f) => f.parent === `DH-00${d}`)).toBe(4);
    for (const hc of region.facilities.filter((f) => f.tier === "HEALTH_CENTRE")) {
      expect([3, 4]).toContain(count((f) => f.parent === hc.id));
    }
  });

  it("redirects within the district first, then one tier up; never to the referrer; never from the teaching hospital (C4)", () => {
    expect(redirectTargets(region, "HC-001", "CHPS-001")).toEqual(["HC-002", "HC-003", "HC-004"]);
    expect(redirectTargets(region, "DH-001", "HC-001")).toEqual(["RH-001"]);
    expect(redirectTargets(region, "RH-001", "DH-001")).toEqual(["TH-001"]);
    expect(redirectTargets(region, "TH-001", "RH-001")).toEqual([]);
    expect(redirectTargets(region, "HC-001", "HC-002")).toEqual(["HC-003", "HC-004"]);
  });

  it("apportions any tier size to exact totals, spread through the tier (property)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 500 }), (n) => {
        const counts = apportion(n, { GHS: 0.6, CHAG: 0.2, PRIVATE: 0.2 });
        expect(counts.GHS + counts.CHAG + counts.PRIVATE).toBe(n);
        for (const [m, share] of [["GHS", 0.6], ["CHAG", 0.2], ["PRIVATE", 0.2]] as const) {
          expect(Math.abs(counts[m] - n * share)).toBeLessThan(1);
        }
        const members = spreadMembers(n, counts);
        expect(members.filter((m) => m === "GHS").length).toBe(counts.GHS);
      }),
    );
  });
});

describe("configuration guard (docs/plans/M1.md Section 4.3)", () => {
  it("refuses to compute reference loads from PROPOSED (unapproved) parameters", () => {
    const proposed = { ...testConfig(), status: "PROPOSED" as const, calibrationVersion: "x" };
    expect(() => assertMayComputeLoads(parseConfig(proposed))).toThrow(/PROPOSED/);
    expect(() => referenceLoads(buildRegion(proposed), parseConfig(proposed))).toThrow(/PROPOSED/);
  });
  it("refuses a non-TEST configuration whose decided outcome rates were changed (rule 3)", () => {
    const changed = { ...testConfig(), status: "PROPOSED", outcomes: { ...testConfig().outcomes, arrive: 0.9 } };
    expect(() => parseConfig(changed)).toThrow(/decided value/);
  });
  it("refuses APPROVED without a record of who approved it", () => {
    expect(() => parseConfig({ ...testConfig(), status: "APPROVED", approvedBy: null })).toThrow(/approvedBy/);
  });
  it("refuses unknown fields and shares that do not sum to 1", () => {
    expect(() => parseConfig({ ...testConfig(), extra: 1 })).toThrow();
    expect(() => parseConfig({ ...testConfig(), urgencyMix: { ROUTINE: 0.5, URGENT: 0.4, EMERGENCY: 0.2 } })).toThrow(/sum to 1/);
  });
  it("the thesis configuration file parses, keeps the decided values, and records its approval", () => {
    const c = loadConfig(fileURLToPath(new URL("../config/thesis.yaml", import.meta.url)));
    expect(c.status).toBe("APPROVED");
    expect(c.approvedBy).toMatch(/2026-12-14/);
    expect(c.anchor.definition).toBe("NAMED");
  });
});
