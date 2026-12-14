// Workload generator configuration (SPEC.md Section 14). Every value here is either DECIDED in SPEC.md
// or a CONFIG value documented in docs/EXPERIMENTS.md.
//
// Status gate (docs/plans/M1.md Section 4.3): the model's parameters must be approved by the candidate
// BEFORE the reference loads are computed, so the "1 event/s exceeds the 100x load" check cannot be
// passed by tuning. Configs with status PROPOSED are refused; TEST configs (fixtures) are allowed but
// every output they produce is labelled as test output.

import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

const probability = z.number().min(0).max(1);
const positive = z.number().positive();

export const configSchema = z
  .object({
    schema: z.literal("workload-config/v1"),
    status: z.enum(["PROPOSED", "APPROVED", "TEST"]),
    approvedBy: z.string().nullable(), // who approved, and when (free text); required for APPROVED
    calibrationVersion: z.string().min(1),
    region: z
      .object({
        teachingHospitals: z.literal(1),
        regionalHospitals: z.literal(1),
        districtHospitals: z.number().int().min(1).max(99),
        healthCentres: z.number().int().min(1).max(999),
        chpsCompounds: z.number().int().min(1).max(999),
      })
      .strict(),
    ownership: z.object({ GHS: probability, CHAG: probability, PRIVATE: probability }).strict(),
    anchor: z
      .object({
        teachingHospitalInboundPerYear: positive,
        /** NAMED: referrals whose ISSUE or REDIRECT names the teaching hospital (M1-Q2). ARRIVED: arrivals there. */
        definition: z.enum(["NAMED", "ARRIVED"]),
        daysPerYear: z.literal(365),
      })
      .strict(),
    /** Relative referral origination weight per facility, by tier (the teaching hospital never originates). */
    origination: z
      .object({ CHPS: z.number().min(0), HEALTH_CENTRE: z.number().min(0), DISTRICT_HOSPITAL: z.number().min(0), REGIONAL_HOSPITAL: z.number().min(0) })
      .strict(),
    routing: z
      .object({
        /** Probability that a district hospital refers straight to the teaching hospital. */
        districtToTeaching: probability,
        /** Probability that a CHPS compound or health centre refers straight to the teaching hospital. */
        lowerTierToTeaching: probability,
      })
      .strict(),
    outcomes: z
      .object({
        acknowledge: probability,
        redirect: probability,
        decline: probability,
        arrive: probability, // of acknowledged
        counterReferral: probability, // of arrived
        correction: probability, // of non-correction events
      })
      .strict(),
    maxRedirects: z.number().int().min(0).max(10),
    urgencyMix: z.object({ ROUTINE: probability, URGENT: probability, EMERGENCY: probability }).strict(),
    /** Mean delays (exponentially distributed), in minutes. */
    delaysMinutes: z
      .object({ decision: positive, arrivalOutcome: positive, counterReferral: positive, correction: positive })
      .strict(),
    reasonCodes: z
      .object({
        REDIRECT: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/)).min(1),
        DECLINE: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/)).min(1),
        CORRECTION: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/)).min(1),
      })
      .strict(),
    syntheticEpoch: z.iso.datetime({ offset: false }),
    durationDays: positive,
  })
  .strict()
  .superRefine((c, ctx) => {
    const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
    const near1 = (x: number) => Math.abs(x - 1) < 1e-9;
    if (!near1(sum(c.ownership))) ctx.addIssue({ code: "custom", message: "ownership must sum to 1" });
    if (!near1(sum(c.urgencyMix))) ctx.addIssue({ code: "custom", message: "urgencyMix must sum to 1" });
    if (!near1(c.outcomes.acknowledge + c.outcomes.redirect + c.outcomes.decline)) {
      ctx.addIssue({ code: "custom", message: "acknowledge + redirect + decline must sum to 1" });
    }
    if (c.status === "APPROVED" && !c.approvedBy) ctx.addIssue({ code: "custom", message: "APPROVED requires approvedBy" });
    if (c.status !== "TEST") {
      // SPEC.md Section 14 decided values may not change silently (SPEC.md Section 2, rule 3).
      for (const [k, v] of Object.entries(DECIDED_OUTCOMES)) {
        if (c.outcomes[k as keyof typeof DECIDED_OUTCOMES] !== v) {
          ctx.addIssue({ code: "custom", message: `outcomes.${k} must be the decided value ${v}` });
        }
      }
      for (const [k, v] of Object.entries(DECIDED_OWNERSHIP)) {
        if (c.ownership[k as keyof typeof DECIDED_OWNERSHIP] !== v) {
          ctx.addIssue({ code: "custom", message: `ownership.${k} must be the decided value ${v}` });
        }
      }
      const r = c.region;
      if (r.districtHospitals !== 6 || r.healthCentres !== 24 || r.chpsCompounds !== 80) {
        ctx.addIssue({ code: "custom", message: "region must be the SPEC.md Section 14 default (1/1/6/24/80)" });
      }
      if (c.anchor.teachingHospitalInboundPerYear !== 1565) {
        ctx.addIssue({ code: "custom", message: "anchor must be 1,565 per year (Surazu & Korsah, 2023)" });
      }
    }
  });

export type WorkloadConfig = z.infer<typeof configSchema>;

/** Decided in SPEC.md Section 14. */
export const DECIDED_OUTCOMES = { acknowledge: 0.9, redirect: 0.05, decline: 0.05, arrive: 0.83, counterReferral: 0.9, correction: 0.02 } as const;
export const DECIDED_OWNERSHIP = { GHS: 0.6, CHAG: 0.2, PRIVATE: 0.2 } as const;

export function parseConfig(input: unknown): WorkloadConfig {
  return configSchema.parse(input);
}

export function loadConfig(path: string): WorkloadConfig {
  return parseConfig(parseYaml(readFileSync(path, "utf8")));
}

/** Refuse to compute reference loads from parameters the candidate has not approved. */
export function assertMayComputeLoads(c: WorkloadConfig): void {
  if (c.status === "PROPOSED") {
    throw new Error(
      "Refusing to compute reference loads: this configuration is PROPOSED, not APPROVED. " +
        "The candidate approves the model parameters first (docs/plans/M1.md Section 4.3, question M1-Q6).",
    );
  }
}
