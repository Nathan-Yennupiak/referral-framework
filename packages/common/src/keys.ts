// Synthetic keys derived from the workload seed (DECISIONS D-013). Pure: no randomness, no I/O.
// Facility keys use the registry id; system keys use a role name ("BASELINE", "MINISTRY", or a member MSP).

import { utf8ToBytes } from "./bytes.ts";
import { sha256Bytes } from "./crypto.ts";

export function deriveKey(seed: number, id: string): Uint8Array {
  return sha256Bytes(utf8ToBytes(`referral-framework/workload-key/v1|seed=${seed}|id=${id}`));
}

/** Identity names of the system (non-facility) signers. */
export const SYSTEM_IDS = { baseline: "BASELINE", ministry: "MINISTRY" } as const;
