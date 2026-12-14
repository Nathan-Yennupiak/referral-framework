// Builds and signs referral events for a facility (used by the console and the facility client; moved from the
// console in M4, docs/plans/M4.md Section 7).
//
// Every field comes from a list choice or is generated here; nothing typed in the browser reaches an event (R4).
// Clinical content never goes into an event: the referral reason (D-020, C-Q1) and the counter-referral go into
// a synthetic document that stays in the console backend, and the event carries only its SHA-256.

import { randomBytes } from "node:crypto";
import {
  canonicalBytes,
  sha256Hex,
  signEvent,
  toBase64Url,
  EVENT_SCHEMA,
  type EventType,
  type ReferralState,
  type SignedEvent,
  type UnsignedEvent,
  type Urgency,
} from "@referral/common";
import { monotonicFactory } from "ulid";

const ulid = monotonicFactory();

/** A synthetic referral document. Never submitted: only its hash is. */
export interface SyntheticDocument {
  schema: "synthetic-referral-document/v1";
  kind: "REFERRAL" | "COUNTER_REFERRAL";
  referralId: string;
  fromFacility: string;
  toFacility: string;
  /** Referral reason code (REFERRAL only). */
  referralReason: string | null;
  urgency: Urgency | null;
  /** Random, so that two documents with the same choices still differ (as two real documents would). */
  nonce: string;
}

export function documentHash(doc: SyntheticDocument): string {
  return sha256Hex(canonicalBytes(doc));
}

/** A synthetic patient token: 32 random bytes, base64url, as the workload generator makes them. It means nothing. */
export function newPatientToken(): string {
  return toBase64Url(randomBytes(32));
}

export interface Built {
  event: SignedEvent;
  document: SyntheticDocument | null;
}

export interface IssueInput {
  from: string;
  to: string;
  urgency: Urgency;
  referralReason: string;
}

export function buildIssue(input: IssueInput, key: Uint8Array, now: Date = new Date()): Built {
  const referralId = ulid(now.getTime());
  const document: SyntheticDocument = {
    schema: "synthetic-referral-document/v1",
    kind: "REFERRAL",
    referralId,
    fromFacility: input.from,
    toFacility: input.to,
    referralReason: input.referralReason,
    urgency: input.urgency,
    nonce: toBase64Url(randomBytes(16)),
  };
  const event: UnsignedEvent = {
    schema: EVENT_SCHEMA,
    eventId: ulid(now.getTime()),
    referralId,
    type: "ISSUE",
    fromFacility: input.from,
    toFacility: input.to,
    redirectTo: null,
    corrects: null,
    urgency: input.urgency,
    patientToken: newPatientToken(),
    documentHash: documentHash(document),
    reason: null,
    clientTimestamp: now.toISOString(),
    signer: input.from,
  };
  return { event: signEvent(event, key), document };
}

/** The follow-up event types (everything except ISSUE). */
export const FOLLOW_UP_TYPES = [
  "ACKNOWLEDGE",
  "REDIRECT",
  "DECLINE",
  "ARRIVAL",
  "NON_ARRIVAL",
  "COUNTER_REFERRAL",
  "CORRECTION",
] as const satisfies readonly EventType[];
export type FollowUpType = (typeof FOLLOW_UP_TYPES)[number];

export interface FollowUpInput {
  type: FollowUpType;
  signer: string;
  redirectTo?: string | null;
  corrects?: string | null;
  reason?: string | null;
}

/**
 * Build a follow-up event for a referral in `state`. The facilities are taken from the current state (rule C1),
 * so the event describes the referral as it is. Whether it is allowed is for the rules to decide, not this function.
 */
export function buildFollowUp(state: ReferralState, input: FollowUpInput, key: Uint8Array, now: Date = new Date()): Built {
  let document: SyntheticDocument | null = null;
  if (input.type === "COUNTER_REFERRAL") {
    document = {
      schema: "synthetic-referral-document/v1",
      kind: "COUNTER_REFERRAL",
      referralId: state.referralId,
      fromFacility: state.toFacility,
      toFacility: state.fromFacility,
      referralReason: null,
      urgency: null,
      nonce: toBase64Url(randomBytes(16)),
    };
  }
  const event: UnsignedEvent = {
    schema: EVENT_SCHEMA,
    eventId: ulid(now.getTime()),
    referralId: state.referralId,
    type: input.type,
    fromFacility: state.fromFacility,
    toFacility: state.toFacility,
    redirectTo: input.type === "REDIRECT" ? (input.redirectTo ?? null) : null,
    corrects: input.type === "CORRECTION" ? (input.corrects ?? null) : null,
    urgency: null,
    patientToken: null,
    documentHash: document === null ? null : documentHash(document),
    reason: input.type === "REDIRECT" || input.type === "DECLINE" || input.type === "CORRECTION" ? (input.reason ?? null) : null,
    clientTimestamp: now.toISOString(),
    signer: input.signer,
  };
  return { event: signEvent(event, key), document };
}
