// Read rules (SPEC.md Section 8; decisions C7 and C8). Applied by the baseline and by every gateway.

import type { ReferralState } from "./lifecycle.ts";
import type { RegistryEntry } from "./registry.ts";

/** Every facility that has been party to a referral: the referring facility and every receiver. */
export function partiesOf(state: ReferralState): ReadonlySet<string> {
  return new Set([state.fromFacility, ...state.receivers]);
}

/**
 * May this registry entry read this referral?
 * - A READER (NHIA) may read every referral.
 * - A FACILITY may read referrals it sent or received, including one it was later redirected away from (C7).
 */
export function canRead(reader: RegistryEntry | undefined, state: ReferralState): boolean {
  if (reader === undefined) return false;
  if (reader.kind === "READER") return true;
  return partiesOf(state).has(reader.id);
}

export type ListRole = "sent" | "received";

/** Inbox listing (GET /v1/referrals?facility=&role=): sent = referring facility; received = any receiver. */
export function matchesListing(state: ReferralState, facilityId: string, role: ListRole): boolean {
  return role === "sent" ? state.fromFacility === facilityId : state.receivers.includes(facilityId);
}
