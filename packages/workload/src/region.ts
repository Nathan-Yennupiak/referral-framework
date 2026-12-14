// The synthetic region (SPEC.md Section 14): facilities, catchment tree and ownership.
// Fully deterministic from the configuration: the region does not depend on the seed.

import type { Member, Tier } from "@referral/common";
import type { WorkloadConfig } from "./config.ts";

export interface Facility {
  id: string;
  tier: Tier;
  member: Exclude<Member, "NHIA">;
  /** District number (0-based) for CHPS, health centres and district hospitals. */
  district: number | null;
  /** The facility one tier up (the default referral target); null for the teaching hospital. */
  parent: string | null;
}

export interface Region {
  facilities: readonly Facility[];
  byId: ReadonlyMap<string, Facility>;
  teachingHospital: string;
  regionalHospital: string;
}

const pad = (n: number) => String(n + 1).padStart(3, "0");

type OwnedMember = "GHS" | "CHAG" | "PRIVATE";
const OWNED_ORDER: readonly OwnedMember[] = ["GHS", "CHAG", "PRIVATE"];

/**
 * Whole-number counts per member for n facilities, by largest remainder (M1-Q1).
 * Ties in the remainder are broken in the order GHS, CHAG, PRIVATE.
 */
export function apportion(n: number, shares: Record<OwnedMember, number>): Record<OwnedMember, number> {
  const quotas = OWNED_ORDER.map((m) => ({ m, q: n * shares[m] }));
  const counts = Object.fromEntries(quotas.map(({ m, q }) => [m, Math.floor(q + 1e-9)])) as Record<OwnedMember, number>;
  let left = n - OWNED_ORDER.reduce((a, m) => a + counts[m], 0);
  const byRemainder = [...quotas].sort((a, b) => b.q - Math.floor(b.q + 1e-9) - (a.q - Math.floor(a.q + 1e-9)) || OWNED_ORDER.indexOf(a.m) - OWNED_ORDER.indexOf(b.m));
  for (const { m } of byRemainder) {
    if (left-- <= 0) break;
    counts[m]++;
  }
  return counts;
}

/**
 * Assign members to n facilities in index order, spreading each member evenly through the tier
 * (so ownership is mixed across districts), with exactly the apportioned counts.
 */
export function spreadMembers(n: number, counts: Record<OwnedMember, number>): OwnedMember[] {
  const given: Record<OwnedMember, number> = { GHS: 0, CHAG: 0, PRIVATE: 0 };
  const out: OwnedMember[] = [];
  for (let i = 0; i < n; i++) {
    // Give the next facility to the member furthest behind its proportional target.
    let best: OwnedMember | null = null;
    let bestDeficit = -Infinity;
    for (const m of OWNED_ORDER) {
      if (given[m] >= counts[m]) continue;
      const deficit = (counts[m] * (i + 1)) / n - given[m];
      if (deficit > bestDeficit + 1e-12) {
        best = m;
        bestDeficit = deficit;
      }
    }
    out.push(best!);
    given[best!]++;
  }
  return out;
}

export function buildRegion(c: WorkloadConfig): Region {
  const { districtHospitals: nDH, healthCentres: nHC, chpsCompounds: nCHPS } = c.region;
  const TH = "TH-001";
  const RH = "RH-001";
  const facilities: Facility[] = [
    { id: TH, tier: "TEACHING_HOSPITAL", member: "TEACHING", district: null, parent: null },
    { id: RH, tier: "REGIONAL_HOSPITAL", member: "GHS", district: null, parent: TH },
  ];
  const dhMembers = spreadMembers(nDH, apportion(nDH, c.ownership));
  for (let i = 0; i < nDH; i++) {
    facilities.push({ id: `DH-${pad(i)}`, tier: "DISTRICT_HOSPITAL", member: dhMembers[i]!, district: i, parent: RH });
  }
  const hcMembers = spreadMembers(nHC, apportion(nHC, c.ownership));
  for (let i = 0; i < nHC; i++) {
    const district = Math.floor((i * nDH) / nHC);
    facilities.push({ id: `HC-${pad(i)}`, tier: "HEALTH_CENTRE", member: hcMembers[i]!, district, parent: `DH-${pad(district)}` });
  }
  const chpsMembers = spreadMembers(nCHPS, apportion(nCHPS, c.ownership));
  for (let i = 0; i < nCHPS; i++) {
    const hc = Math.floor((i * nHC) / nCHPS);
    const district = Math.floor((hc * nDH) / nHC);
    facilities.push({ id: `CHPS-${pad(i)}`, tier: "CHPS", member: chpsMembers[i]!, district, parent: `HC-${pad(hc)}` });
  }
  return { facilities, byId: new Map(facilities.map((f) => [f.id, f])), teachingHospital: TH, regionalHospital: RH };
}

/** Initial referral targets for an origin facility, with probabilities (SPEC.md Section 14 routing). */
export function initialTargets(region: Region, c: WorkloadConfig, originId: string): [string, number][] {
  const o = region.byId.get(originId)!;
  const TH = region.teachingHospital;
  switch (o.tier) {
    case "TEACHING_HOSPITAL":
      return []; // never originates
    case "REGIONAL_HOSPITAL":
      return [[TH, 1]];
    case "DISTRICT_HOSPITAL":
      return [[TH, c.routing.districtToTeaching], [o.parent!, 1 - c.routing.districtToTeaching]].filter(([, p]) => (p as number) > 0) as [string, number][];
    default:
      return [[TH, c.routing.lowerTierToTeaching], [o.parent!, 1 - c.routing.lowerTierToTeaching]].filter(([, p]) => (p as number) > 0) as [string, number][];
  }
}

/**
 * Where a receiving facility may redirect a referral (decision C4 and docs/plans/M1.md Section 4.2):
 * another facility of the same tier in the same district, else the next tier up; never the current
 * receiver or the referring facility. The teaching hospital cannot redirect.
 */
export function redirectTargets(region: Region, receiverId: string, fromFacility: string): string[] {
  const r = region.byId.get(receiverId)!;
  let candidates: string[] = [];
  if (r.tier !== "TEACHING_HOSPITAL" && r.district !== null) {
    candidates = region.facilities.filter((f) => f.tier === r.tier && f.district === r.district && f.id !== r.id).map((f) => f.id);
  }
  if (candidates.length === 0 && r.parent !== null) candidates = [r.parent];
  return candidates.filter((id) => id !== fromFacility && id !== receiverId);
}

/** Origination weight of a facility (teaching hospital: 0). */
export function originWeight(c: WorkloadConfig, f: Facility): number {
  return f.tier === "TEACHING_HOSPITAL" ? 0 : c.origination[f.tier];
}
