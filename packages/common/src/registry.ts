// Facility registry types (SPEC.md Section 8, "Facilities").
// The registry content for a run is produced by the workload generator from its seed (synthetic keys);
// the baseline stores it in PostgreSQL and the prototype on the ledger.

import { z } from "zod";

export const TIERS = [
  "CHPS",
  "HEALTH_CENTRE",
  "DISTRICT_HOSPITAL",
  "REGIONAL_HOSPITAL",
  "TEACHING_HOSPITAL",
] as const;
export type Tier = (typeof TIERS)[number];

/** Owning member organisations. NHIA is a member that reads but never signs referral events. */
export const MEMBERS = ["GHS", "TEACHING", "CHAG", "PRIVATE", "NHIA"] as const;
export type Member = (typeof MEMBERS)[number];

/** Registry identifiers, e.g. "CHPS-014", "DH-003", "NHIA-01". */
export const registryIdSchema = z.string().regex(/^[A-Z]{2,6}-\d{2,3}$/, "invalid registry id");

/** Raw 32-byte Ed25519 public key, base64url without padding (43 characters). */
export const publicKeySchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "invalid Ed25519 public key");

export const facilityEntrySchema = z
  .object({
    id: registryIdSchema,
    kind: z.literal("FACILITY"),
    tier: z.enum(TIERS),
    member: z.enum(["GHS", "TEACHING", "CHAG", "PRIVATE"]),
    publicKey: publicKeySchema,
  })
  .strict();

/** A reader (decision C8): may read every referral, may never sign events. Used for NHIA. */
export const readerEntrySchema = z
  .object({
    id: registryIdSchema,
    kind: z.literal("READER"),
    member: z.literal("NHIA"),
    publicKey: publicKeySchema,
  })
  .strict();

export const registryEntrySchema = z.discriminatedUnion("kind", [facilityEntrySchema, readerEntrySchema]);

export type FacilityEntry = z.infer<typeof facilityEntrySchema>;
export type ReaderEntry = z.infer<typeof readerEntrySchema>;
export type RegistryEntry = z.infer<typeof registryEntrySchema>;

/** Read-only view of the registry, keyed by id. */
export type Registry = ReadonlyMap<string, RegistryEntry>;

export const registryFileSchema = z
  .object({
    schema: z.literal("facility-registry/v1"),
    entries: z.array(registryEntrySchema),
  })
  .strict();
export type RegistryFile = z.infer<typeof registryFileSchema>;

/** Build a registry map, rejecting duplicate ids. */
export function buildRegistry(entries: readonly RegistryEntry[]): Registry {
  const map = new Map<string, RegistryEntry>();
  for (const e of entries) {
    if (map.has(e.id)) throw new Error(`duplicate registry id ${e.id}`);
    map.set(e.id, e);
  }
  return map;
}
