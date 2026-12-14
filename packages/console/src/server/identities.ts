// The demo identities (docs/plans/M3.md Section 6). The console backend holds every facility's key, derived from
// the workload seed exactly as the generator derives them (decision D-013). The browser never receives a key.
//
// Everything here is synthetic: registry ids such as CHPS-014, no names of facilities or people.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildRegistry,
  deriveKey,
  publicKeyOf,
  registryFileSchema,
  SYSTEM_IDS,
  type Registry,
  type RegistryEntry,
  type Tier,
} from "@referral/common";
import { parseConfig, type WorkloadConfig } from "@referral/workload/config";
import { buildRegion } from "@referral/workload/region";

/** What the browser may know about an identity (no key). */
export interface IdentityInfo {
  id: string;
  kind: "FACILITY" | "READER";
  tier: Tier | null;
  member: string;
}

export interface Demo {
  registry: Registry;
  entries: readonly RegistryEntry[];
  /** Private key of each registered identity. */
  keys: ReadonlyMap<string, Uint8Array>;
  /** Public key of the serving system (the baseline), to verify responses and receipts. */
  serverPublicKey: string;
  /** Suggested path for a demonstration: CHPS -> its health centre -> its district hospital -> teaching hospital. */
  demoPath: readonly string[];
  reasonCodes: ReasonCodes;
}

export interface ReasonCodes {
  REDIRECT: readonly string[];
  DECLINE: readonly string[];
  CORRECTION: readonly string[];
  /** Referral reasons for the new-referral form (D-020, C-Q1). Go into the synthetic document only. */
  REFERRAL: readonly string[];
}

/**
 * Referral reasons offered on the new-referral form (CONFIG). Short synthetic labels, never free text. They are
 * placed in the synthetic referral document, whose hash is all the ISSUE event carries (D-020).
 */
export const REFERRAL_REASONS = [
  "OBSTETRIC_COMPLICATION",
  "TRAUMA",
  "SEVERE_MALARIA",
  "RESPIRATORY_DISTRESS",
  "SURGICAL_ASSESSMENT",
  "SPECIALIST_REVIEW",
] as const;

/** Build the demo from a workload directory (registry.json and manifest.json) and its seed. */
export function loadDemo(workloadDir: string, seed: number): Demo {
  const registryFile = registryFileSchema.parse(JSON.parse(readFileSync(join(workloadDir, "registry.json"), "utf8")));
  const manifest = JSON.parse(readFileSync(join(workloadDir, "manifest.json"), "utf8")) as { config?: unknown };
  return buildDemo(registryFile.entries, parseConfig(manifest.config), seed);
}

export function buildDemo(entries: readonly RegistryEntry[], config: WorkloadConfig, seed: number): Demo {
  const registry = buildRegistry(entries);
  const keys = new Map<string, Uint8Array>();
  for (const e of entries) {
    const key = deriveKey(seed, e.id);
    if (publicKeyOf(key) !== e.publicKey) {
      throw new Error(`the key derived from seed ${seed} for ${e.id} does not match the registry: wrong WORKLOAD_SEED?`);
    }
    keys.set(e.id, key);
  }
  return {
    registry,
    entries,
    keys,
    serverPublicKey: publicKeyOf(deriveKey(seed, SYSTEM_IDS.baseline)),
    demoPath: suggestDemoPath(config, registry),
    reasonCodes: { ...config.reasonCodes, REFERRAL: REFERRAL_REASONS },
  };
}

/** The first CHPS compound (by id) and its chain of parents up to the teaching hospital. */
export function suggestDemoPath(config: WorkloadConfig, registry: Registry): string[] {
  const region = buildRegion(config);
  const byId = new Map(region.facilities.map((f) => [f.id, f]));
  const chps = region.facilities.filter((f) => f.tier === "CHPS").map((f) => f.id).sort()[0];
  const teaching = region.facilities.find((f) => f.tier === "TEACHING_HOSPITAL")?.id;
  const path: string[] = [];
  let at = chps === undefined ? undefined : byId.get(chps);
  while (at !== undefined && at.tier !== "REGIONAL_HOSPITAL" && at.tier !== "TEACHING_HOSPITAL") {
    path.push(at.id);
    at = at.parent === null ? undefined : byId.get(at.parent);
  }
  if (teaching !== undefined) path.push(teaching);
  return path.filter((id) => registry.has(id));
}

export function identityInfo(e: RegistryEntry): IdentityInfo {
  return { id: e.id, kind: e.kind, tier: e.kind === "FACILITY" ? e.tier : null, member: e.member };
}
