// Test fixtures: the TEST workload configuration's region, with keys from a test seed (as the baseline's tests).

import { buildRegistry, type Registry, type RegistryEntry } from "@referral/common";
import { buildRegistryFile } from "@referral/workload/generate";
import { buildRegion } from "@referral/workload/region";
import { testConfig } from "@referral/workload/test-config";
import { buildDemo, type Demo } from "../src/server/identities.ts";

export const TEST_SEED = 7;
export const config = testConfig();
export const registryFile = buildRegistryFile(buildRegion(config), TEST_SEED);
export const demo: Demo = buildDemo(registryFile.entries, config, TEST_SEED);

/** A small registry (seven facilities and NHIA) for tests that try every facility exhaustively. */
export const SMALL_IDS = ["TH-001", "RH-001", "DH-001", "DH-002", "HC-001", "CHPS-001", "CHPS-002", "NHIA-01"];
export const smallEntries: RegistryEntry[] = registryFile.entries.filter((e) => SMALL_IDS.includes(e.id));
export const smallRegistry: Registry = buildRegistry(smallEntries);

export const keyOf = (id: string): Uint8Array => {
  const k = demo.keys.get(id);
  if (k === undefined) throw new Error(`no key for ${id}`);
  return k;
};
