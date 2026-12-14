// Referral event schema (SPEC.md Section 8). Metadata and hashes only: no personal data (R4).
//
// Every field is always present (null where it does not apply), so an event has exactly one
// canonical byte form. Unknown fields are rejected, so nothing can be smuggled onto the ledger.

import { z } from "zod";
import { canonicalBytes } from "./canonical.ts";
import { signMessage, verifyMessage } from "./crypto.ts";
import { registryIdSchema } from "./registry.ts";

export const EVENT_SCHEMA = "referral-event/v1" as const;

export const EVENT_TYPES = [
  "ISSUE",
  "ACKNOWLEDGE",
  "REDIRECT",
  "DECLINE",
  "ARRIVAL",
  "NON_ARRIVAL",
  "COUNTER_REFERRAL",
  "CORRECTION",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const URGENCIES = ["ROUTINE", "URGENT", "EMERGENCY"] as const;
export type Urgency = (typeof URGENCIES)[number];

/** Types that may carry a reason code (SPEC.md Section 8). */
export const REASON_TYPES: readonly EventType[] = ["REDIRECT", "DECLINE", "CORRECTION"];

/** Crockford base32 ULID; first character at most 7 (48-bit time). */
export const ulidSchema = z.string().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/, "invalid ULID");

/** 16–64 random bytes, base64url without padding. A token, never derived from a real identifier. */
export const patientTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{22,86}$/, "invalid patient token");

export const documentHashSchema = z.string().regex(/^[0-9a-f]{64}$/, "documentHash must be lowercase SHA-256 hex");

export const reasonCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/, "invalid reason code");

/** 64-byte Ed25519 signature, base64url without padding (86 characters). */
export const signatureSchema = z.string().regex(/^[A-Za-z0-9_-]{86}$/, "invalid signature encoding");

const eventFields = {
  schema: z.literal(EVENT_SCHEMA),
  eventId: ulidSchema,
  referralId: ulidSchema,
  type: z.enum(EVENT_TYPES),
  fromFacility: registryIdSchema,
  toFacility: registryIdSchema,
  redirectTo: registryIdSchema.nullable(),
  corrects: ulidSchema.nullable(),
  urgency: z.enum(URGENCIES).nullable(),
  patientToken: patientTokenSchema.nullable(),
  documentHash: documentHashSchema.nullable(),
  reason: reasonCodeSchema.nullable(),
  clientTimestamp: z.iso.datetime({ offset: false }),
  signer: registryIdSchema,
};

/** Type-specific field rules. Returns a list of problems (empty if the event is well-formed). */
function typeRuleProblems(e: {
  type: EventType;
  redirectTo: string | null;
  corrects: string | null;
  urgency: string | null;
  patientToken: string | null;
  reason: string | null;
}): string[] {
  const p: string[] = [];
  const isIssue = e.type === "ISSUE";
  if (isIssue && e.urgency === null) p.push("ISSUE requires urgency");
  if (isIssue && e.patientToken === null) p.push("ISSUE requires patientToken");
  if (!isIssue && e.urgency !== null) p.push("urgency is only allowed on ISSUE");
  if (!isIssue && e.patientToken !== null) p.push("patientToken is only allowed on ISSUE");
  if (e.type === "REDIRECT" && e.redirectTo === null) p.push("REDIRECT requires redirectTo");
  if (e.type !== "REDIRECT" && e.redirectTo !== null) p.push("redirectTo is only allowed on REDIRECT");
  if (e.type === "CORRECTION" && e.corrects === null) p.push("CORRECTION requires corrects");
  if (e.type !== "CORRECTION" && e.corrects !== null) p.push("corrects is only allowed on CORRECTION");
  if (!REASON_TYPES.includes(e.type) && e.reason !== null) p.push(`reason is not allowed on ${e.type}`);
  return p;
}

/** The event without its signature: exactly the fields the signature covers. */
export const unsignedEventSchema = z
  .object(eventFields)
  .strict()
  .superRefine((e, ctx) => {
    for (const message of typeRuleProblems(e)) ctx.addIssue({ code: "custom", message });
  });

export const signedEventSchema = z
  .object({ ...eventFields, signature: signatureSchema })
  .strict()
  .superRefine((e, ctx) => {
    for (const message of typeRuleProblems(e)) ctx.addIssue({ code: "custom", message });
  });

export type UnsignedEvent = z.infer<typeof unsignedEventSchema>;
export type SignedEvent = z.infer<typeof signedEventSchema>;

/** The bytes a facility signs: RFC 8785 canonical JSON of every field except `signature`. */
export function eventSigningBytes(event: UnsignedEvent | SignedEvent): Uint8Array {
  const { signature: _omit, ...unsigned } = event as SignedEvent;
  return canonicalBytes(unsigned);
}

/** Canonical bytes of the whole signed event: what is stored and compared for idempotency. */
export function eventCanonicalBytes(event: SignedEvent): Uint8Array {
  return canonicalBytes(event);
}

export function signEvent(event: UnsignedEvent, privateKey: Uint8Array): SignedEvent {
  const unsigned = unsignedEventSchema.parse(event);
  return { ...unsigned, signature: signMessage(privateKey, eventSigningBytes(unsigned)) };
}

export function verifyEventSignature(event: SignedEvent, publicKeyB64: string): boolean {
  return verifyMessage(publicKeyB64, eventSigningBytes(event), event.signature);
}

export type ParseResult =
  | { ok: true; event: SignedEvent }
  | { ok: false; code: "INVALID_EVENT"; detail: string };

/** Validate untrusted input as a signed event (check 1 of decision C2). */
export function parseEvent(input: unknown): ParseResult {
  const r = signedEventSchema.safeParse(input);
  if (r.success) return { ok: true, event: r.data };
  return {
    ok: false,
    code: "INVALID_EVENT",
    detail: r.error.issues.map((i) => `${i.path.join(".") || "(event)"}: ${i.message}`).join("; "),
  };
}
