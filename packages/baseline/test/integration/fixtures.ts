// Synthetic registry for integration tests: the TEST workload configuration's region, keys from a test seed.

import { buildRegistryFile } from "@referral/workload/generate";
import { buildRegion } from "@referral/workload/region";
import { testConfig } from "@referral/workload/test-config";

export const TEST_SEED = 7;
export const testRegistry = () => buildRegistryFile(buildRegion(testConfig()), TEST_SEED);
