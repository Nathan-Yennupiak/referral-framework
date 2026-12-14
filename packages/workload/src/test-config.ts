// A TEST configuration: a fixture for tests and the replay rate check. It is NOT the thesis workload
// (status TEST is refused nowhere, but every manifest it produces says TEST). Its routing values are
// arbitrary test values, deliberately different from anything proposed for the thesis.

import { DECIDED_OUTCOMES, DECIDED_OWNERSHIP, parseConfig, type WorkloadConfig } from "./config.ts";

export function testConfig(over: Partial<WorkloadConfig> = {}): WorkloadConfig {
  return parseConfig({
    schema: "workload-config/v1",
    status: "TEST",
    approvedBy: null,
    calibrationVersion: "test-fixture",
    region: { teachingHospitals: 1, regionalHospitals: 1, districtHospitals: 6, healthCentres: 24, chpsCompounds: 80 },
    ownership: { ...DECIDED_OWNERSHIP },
    anchor: { teachingHospitalInboundPerYear: 1565, definition: "NAMED", daysPerYear: 365 },
    origination: { CHPS: 1, HEALTH_CENTRE: 1, DISTRICT_HOSPITAL: 1, REGIONAL_HOSPITAL: 1 },
    routing: { districtToTeaching: 0.5, lowerTierToTeaching: 0.1 },
    outcomes: { ...DECIDED_OUTCOMES },
    maxRedirects: 3,
    urgencyMix: { ROUTINE: 0.4, URGENT: 0.4, EMERGENCY: 0.2 },
    delaysMinutes: { decision: 30, arrivalOutcome: 120, counterReferral: 600, correction: 60 },
    reasonCodes: {
      REDIRECT: ["NO_BED", "NO_SPECIALIST"],
      DECLINE: ["OUT_OF_SCOPE", "NO_CAPACITY"],
      CORRECTION: ["ENTERED_IN_ERROR", "WRONG_URGENCY"],
    },
    syntheticEpoch: "2026-01-01T00:00:00.000Z",
    durationDays: 2,
    ...over,
  });
}
