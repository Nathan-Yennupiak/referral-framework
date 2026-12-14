// Shared API v1 (SPEC.md Section 7): routes, body schemas, and the request/response signing format
// (decision C9). The baseline and every prototype gateway implement exactly this.
//
// Request signing:  headers x-signer, x-timestamp, x-signature. The signature covers the RFC 8785
//   canonical JSON of {method, path (including query string), bodySha256, timestamp}.
// Response signing: headers x-served-by, x-timestamp, x-signature. The signature covers
//   {status, bodySha256, timestamp, requestSignature}, tying each response to the request it answers.

import { z } from "zod";
import { canonicalBytes } from "./canonical.ts";
import { sha256Hex, signMessage, verifyMessage } from "./crypto.ts";
import { signatureSchema, signedEventSchema, ulidSchema } from "./event.ts";
import { REJECTION_CODES, STATUSES } from "./lifecycle.ts";
import { registryIdSchema } from "./registry.ts";

export const API_VERSION = "v1" as const;

export const ROUTES = {
  submitEvent: { method: "POST", path: "/v1/events" },
  getEvent: { method: "GET", path: "/v1/events/:eventId" },
  referralEvents: { method: "GET", path: "/v1/referrals/:referralId/events" },
  listReferrals: { method: "GET", path: "/v1/referrals" },
  history: { method: "GET", path: "/v1/history" },
  accessEvents: { method: "GET", path: "/v1/access-events" },
  checkpoint: { method: "GET", path: "/v1/checkpoint" },
  exports: { method: "GET", path: "/v1/exports" },
  health: { method: "GET", path: "/health" },
} as const;

export const HEADERS = {
  signer: "x-signer",
  timestamp: "x-timestamp",
  signature: "x-signature",
  servedBy: "x-served-by",
} as const;

/** Requests whose timestamp is further than this from the server's clock are rejected (CONFIG). */
export const DEFAULT_REQUEST_TOLERANCE_MS = 300_000;

// ---------------------------------------------------------------------------------------------
// Signing

export interface RequestToSign {
  method: string;
  path: string; // including the query string, exactly as sent
  body: Uint8Array; // raw body bytes; empty for GET
  timestamp: string; // ISO 8601
}

export function requestSigningBytes(r: RequestToSign): Uint8Array {
  return canonicalBytes({
    method: r.method.toUpperCase(),
    path: r.path,
    bodySha256: sha256Hex(r.body),
    timestamp: r.timestamp,
  });
}

export function signRequest(r: RequestToSign, privateKey: Uint8Array): string {
  return signMessage(privateKey, requestSigningBytes(r));
}

export type RequestCheck = { ok: true } | { ok: false; reason: "BAD_TIMESTAMP" | "STALE" | "BAD_SIGNATURE" };

/** Verify a signed request. `nowMs` is passed in so the check is testable and has no hidden clock. */
export function verifyRequest(
  r: RequestToSign,
  signature: string,
  publicKey: string,
  nowMs: number,
  toleranceMs: number = DEFAULT_REQUEST_TOLERANCE_MS,
): RequestCheck {
  const t = Date.parse(r.timestamp);
  if (!Number.isFinite(t)) return { ok: false, reason: "BAD_TIMESTAMP" };
  if (Math.abs(nowMs - t) > toleranceMs) return { ok: false, reason: "STALE" };
  return verifyMessage(publicKey, requestSigningBytes(r), signature) ? { ok: true } : { ok: false, reason: "BAD_SIGNATURE" };
}

export interface ResponseToSign {
  status: number;
  body: Uint8Array;
  timestamp: string;
  requestSignature: string; // empty string when the request was unsigned (e.g. /health)
}

export function responseSigningBytes(r: ResponseToSign): Uint8Array {
  return canonicalBytes({
    status: r.status,
    bodySha256: sha256Hex(r.body),
    timestamp: r.timestamp,
    requestSignature: r.requestSignature,
  });
}

export function signResponse(r: ResponseToSign, privateKey: Uint8Array): string {
  return signMessage(privateKey, responseSigningBytes(r));
}

export function verifyResponse(r: ResponseToSign, signature: string, publicKey: string): boolean {
  return verifyMessage(publicKey, responseSigningBytes(r), signature);
}

// ---------------------------------------------------------------------------------------------
// Bodies

export const indexSchema = z.number().int().nonnegative();
const isoTimestamp = z.iso.datetime({ offset: false });

/** Baseline receipt: an acknowledgement signed with the baseline's key. */
export const baselineReceiptSchema = z
  .object({
    kind: z.literal("BASELINE_ACK"),
    eventId: ulidSchema,
    index: indexSchema,
    committedAt: isoTimestamp,
    signature: signatureSchema, // over canonical {kind, eventId, index, committedAt}
  })
  .strict();

/** Prototype receipt: where the event was committed on the ledger. */
export const fabricReceiptSchema = z
  .object({
    kind: z.literal("FABRIC_TX"),
    eventId: ulidSchema,
    txId: z.string().regex(/^[0-9a-f]{64}$/),
    blockNumber: indexSchema,
    txIndex: indexSchema,
  })
  .strict();

export const receiptSchema = z.discriminatedUnion("kind", [baselineReceiptSchema, fabricReceiptSchema]);
export type Receipt = z.infer<typeof receiptSchema>;

export const submitEventResponseSchema = z
  .object({
    eventId: ulidSchema,
    index: indexSchema,
    committedAt: isoTimestamp,
    receipt: receiptSchema,
    /** True when this eventId was already committed with identical bytes (idempotent resubmission). */
    duplicate: z.boolean(),
  })
  .strict();

export const indexedEventSchema = z.object({ event: signedEventSchema, index: indexSchema }).strict();

export const referralEventsResponseSchema = z
  .object({ referralId: ulidSchema, events: z.array(indexedEventSchema) })
  .strict();

export const referralSummarySchema = z
  .object({
    referralId: ulidSchema,
    status: z.enum(STATUSES),
    fromFacility: registryIdSchema,
    toFacility: registryIdSchema,
    lastIndex: indexSchema,
  })
  .strict();

export const listReferralsResponseSchema = z.object({ referrals: z.array(referralSummarySchema) }).strict();

export const historyResponseSchema = z
  .object({ events: z.array(indexedEventSchema), next: indexSchema.nullable() })
  .strict();

/** Access event (R8): who read which referral, when. Never contains event content. */
export const accessEventSchema = z
  .object({
    accessId: ulidSchema,
    referralId: ulidSchema,
    reader: registryIdSchema,
    readerMember: z.enum(["GHS", "TEACHING", "CHAG", "PRIVATE", "NHIA"]),
    path: z.string().max(256),
    timestamp: isoTimestamp,
  })
  .strict();

/** An access event signed by the serving system (baseline key, or the gateway member's key). */
export const signedAccessEventSchema = z
  .object({ access: accessEventSchema, servedBy: z.string().min(1).max(32), signature: signatureSchema })
  .strict();

export const accessEventsResponseSchema = z.object({ accessEvents: z.array(signedAccessEventSchema) }).strict();

export const exportManifestSchema = z
  .object({
    exportId: ulidSchema,
    fromIndex: indexSchema,
    /** fromIndex - 1 when the export is empty (a heartbeat, B-Q8); -1 for an empty first export. */
    toIndex: z.number().int().min(-1),
    count: indexSchema,
    contentHash: z.string().regex(/^[0-9a-f]{64}$/),
    previousExportHash: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
    createdAt: isoTimestamp,
  })
  .strict();

export const signedExportManifestSchema = z
  .object({ manifest: exportManifestSchema, signature: signatureSchema })
  .strict();

export const checkpointResponseSchema = z.discriminatedUnion("kind", [
  z
    .object({ kind: z.literal("BASELINE_EXPORT"), headIndex: indexSchema.nullable(), latestExport: signedExportManifestSchema.nullable() })
    .strict(),
  z
    .object({ kind: z.literal("FABRIC_BLOCK"), height: indexSchema, blockHash: z.string().regex(/^[0-9a-f]{64}$/) })
    .strict(),
]);

export const exportsResponseSchema = z.object({ exports: z.array(signedExportManifestSchema) }).strict();

export const healthResponseSchema = z.object({ status: z.literal("ok") }).strict();

/** Errors other than lifecycle rejections. */
export const API_ERROR_CODES = [
  ...REJECTION_CODES,
  "INVALID_REQUEST", // malformed path parameter, query string or body (other than a submitted event)
  "UNAUTHENTICATED", // missing or invalid request signature, or stale timestamp
  "FORBIDDEN", // read rules deny access
  "NOT_FOUND",
  "NOT_IMPLEMENTED", // e.g. GET /v1/exports on the prototype
  "UNAVAILABLE",
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const errorResponseSchema = z
  .object({ error: z.object({ code: z.enum(API_ERROR_CODES), detail: z.string() }).strict() })
  .strict();

/** HTTP status for each error code (identical on both systems). */
export const HTTP_STATUS: Readonly<Record<ApiErrorCode, number>> = {
  INVALID_EVENT: 400,
  DUPLICATE_CONFLICT: 409,
  NOT_AUTHORISED: 403,
  BAD_SIGNATURE: 403,
  INVALID_TRANSITION: 409,
  INVALID_REQUEST: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  NOT_IMPLEMENTED: 501,
  UNAVAILABLE: 503,
};
