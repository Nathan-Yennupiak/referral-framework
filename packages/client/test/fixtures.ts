// Test fixtures: the TEST workload region's registry and keys (seed 7), as in the baseline and console tests.

import { buildRegistry, deriveKey, publicKeyOf, SYSTEM_IDS, type Registry } from "@referral/common";
import { buildRegistryFile } from "@referral/workload/generate";
import { buildRegion } from "@referral/workload/region";
import { testConfig } from "@referral/workload/test-config";

export const TEST_SEED = 7;
export const registryFile = buildRegistryFile(buildRegion(testConfig()), TEST_SEED);
export const registry: Registry = buildRegistry(registryFile.entries);
export const keyOf = (id: string): Uint8Array => deriveKey(TEST_SEED, id);
export const baselineKey = deriveKey(TEST_SEED, SYSTEM_IDS.baseline);
export const baselinePublicKey = publicKeyOf(baselineKey);
