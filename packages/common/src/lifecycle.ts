// Referral lifecycle rules (SPEC.md Section 8). ONE implementation, used unchanged by the baseline,
// the chaincode and the verifier.
//
// Deterministic by construction: no clock, no randomness, no I/O. The caller fetches what is needed
// (the referral's current state, any stored event with the same eventId, the registry) and passes it in;
// this lets the chaincode, whose ledger reads are asynchronous, use the same pure function.
//
// Order of checks (decision C2), so both systems give the same error code for the same bad event:
//   1. schema                              -> INVALID_EVENT          (see parseEvent in event.ts)
//   2. same eventId already stored          -> identical bytes: DUPLICATE (original receipt returned)
//                                              different bytes: DUPLICATE_CONFLICT
//   3. signer not a registered facility     -> NOT_AUTHORISED
//   4. signature fails with registered key  -> BAD_SIGNATURE
//   5. signer not allowed for the transition-> NOT_AUTHORISED
//   6. transition or its fields not allowed -> INVALID_TRANSITION

import { bytesEqual } from "./bytes.ts";
import { eventCanonicalBytes, verifyEventSignature, type EventType, type SignedEvent } from "./event.ts";
import type { Registry } from "./registry.ts";

export const STATUSES = ["ISSUED", "ACKNOWLEDGED", "DECLINED", "ARRIVED", "NOT_ARRIVED", "CLOSED"] as const;
export type Status = (typeof STATUSES)[number];

/** Final states: only CORRECTION is accepted after these. */
export const FINAL_STATUSES: readonly Status[] = ["DECLINED", "NOT_ARRIVED", "CLOSED"];

export const REJECTION_CODES = [
  "INVALID_EVENT",
  "DUPLICATE_CONFLICT",
  "NOT_AUTHORISED",
  "BAD_SIGNATURE",
  "INVALID_TRANSITION",
] as const;
export type RejectionCode = (typeof REJECTION_CODES)[number];

export interface HistoryEntry {
  readonly eventId: string;
  readonly type: EventType;
  readonly signer: string;
}

/** The state of one referral, derived only from its accepted events. */
export interface ReferralState {
  readonly referralId: string;
  readonly status: Status;
  readonly fromFacility: string;
  readonly toFacility: string;
  /** Every facility that has been a receiver, in order (initial receiver, then each redirect target). */
  readonly receivers: readonly string[];
  /** Accepted events in committed order. */
  readonly history: readonly HistoryEntry[];
}

export type Decision =
  | { kind: "ACCEPTED"; state: ReferralState }
  | { kind: "DUPLICATE" }
  | { kind: "REJECTED"; code: RejectionCode; detail: string };

/** The transition table of SPEC.md Section 8 (all but ISSUE and CORRECTION, handled separately). */
const TRANSITIONS: Readonly<Partial<Record<EventType, { from: Status; to: Status }>>> = {
  ACKNOWLEDGE: { from: "ISSUED", to: "ACKNOWLEDGED" },
  REDIRECT: { from: "ISSUED", to: "ISSUED" },
  DECLINE: { from: "ISSUED", to: "DECLINED" },
  ARRIVAL: { from: "ACKNOWLEDGED", to: "ARRIVED" },
  NON_ARRIVAL: { from: "ACKNOWLEDGED", to: "NOT_ARRIVED" },
  COUNTER_REFERRAL: { from: "ARRIVED", to: "CLOSED" },
};

const reject = (code: RejectionCode, detail: string): Decision => ({ kind: "REJECTED", code, detail });

function isFacility(registry: Registry, id: string): boolean {
  return registry.get(id)?.kind === "FACILITY";
}

/**
 * Decide on a schema-valid event (checks 2 to 6).
 *
 * @param event      a schema-valid signed event (from parseEvent)
 * @param state      current state of event.referralId, or undefined if the referral does not exist
 * @param storedSameId canonical bytes of an already-stored event with the same eventId, if any
 * @param registry   the facility registry
 */
export function decide(
  event: SignedEvent,
  state: ReferralState | undefined,
  storedSameId: Uint8Array | undefined,
  registry: Registry,
): Decision {
  // 2. Idempotency.
  if (storedSameId !== undefined) {
    return bytesEqual(storedSameId, eventCanonicalBytes(event))
      ? { kind: "DUPLICATE" }
      : reject("DUPLICATE_CONFLICT", `eventId ${event.eventId} already stored with different content`);
  }

  // 3. The claimed signer must be a registered facility (readers such as NHIA never sign events).
  const signerEntry = registry.get(event.signer);
  if (signerEntry === undefined) return reject("NOT_AUTHORISED", `signer ${event.signer} is not registered`);
  if (signerEntry.kind !== "FACILITY") return reject("NOT_AUTHORISED", `${event.signer} may not sign events`);

  // 4. The signature must verify with the registered key.
  if (!verifyEventSignature(event, signerEntry.publicKey)) {
    return reject("BAD_SIGNATURE", `signature does not verify with ${event.signer}'s registered key`);
  }

  // 5 and 6.
  return event.type === "ISSUE" ? decideIssue(event, state, registry) : decideFollowUp(event, state, registry);
}

function decideIssue(event: SignedEvent, state: ReferralState | undefined, registry: Registry): Decision {
  // 5. ISSUE is signed by the referring facility.
  if (event.signer !== event.fromFacility) {
    return reject("NOT_AUTHORISED", "ISSUE must be signed by fromFacility");
  }
  // 6.
  if (state !== undefined) return reject("INVALID_TRANSITION", `referral ${event.referralId} already exists`);
  if (!isFacility(registry, event.toFacility)) {
    return reject("INVALID_TRANSITION", `toFacility ${event.toFacility} is not a registered facility`);
  }
  if (event.toFacility === event.fromFacility) {
    return reject("INVALID_TRANSITION", "a facility cannot refer to itself");
  }
  return {
    kind: "ACCEPTED",
    state: {
      referralId: event.referralId,
      status: "ISSUED",
      fromFacility: event.fromFacility,
      toFacility: event.toFacility,
      receivers: [event.toFacility],
      history: [{ eventId: event.eventId, type: "ISSUE", signer: event.signer }],
    },
  };
}

function decideFollowUp(event: SignedEvent, state: ReferralState | undefined, registry: Registry): Decision {
  if (state === undefined) {
    return reject("INVALID_TRANSITION", `referral ${event.referralId} does not exist`);
  }
  const entry: HistoryEntry = { eventId: event.eventId, type: event.type, signer: event.signer };

  if (event.type === "CORRECTION") {
    // C5: corrects an earlier, non-correction event of the same referral; any state; state unchanged.
    const target = state.history.find((h) => h.eventId === event.corrects);
    if (target === undefined) {
      return reject("INVALID_TRANSITION", `corrected event ${String(event.corrects)} is not in this referral`);
    }
    // 5. Signed by the facility that signed the corrected event.
    if (event.signer !== target.signer) {
      return reject("NOT_AUTHORISED", "CORRECTION must be signed by the signer of the corrected event");
    }
    // 6.
    if (target.type === "CORRECTION") return reject("INVALID_TRANSITION", "a correction cannot be corrected");
    if (event.fromFacility !== state.fromFacility || event.toFacility !== state.toFacility) {
      return reject("INVALID_TRANSITION", "fromFacility/toFacility do not match the referral's current state");
    }
    return { kind: "ACCEPTED", state: { ...state, history: [...state.history, entry] } };
  }

  // 5. Every other follow-up event is signed by the current receiving facility.
  if (event.signer !== state.toFacility) {
    return reject("NOT_AUTHORISED", `${event.type} must be signed by the current toFacility ${state.toFacility}`);
  }

  // 6. C1: the event must describe the referral as it currently is.
  if (event.fromFacility !== state.fromFacility || event.toFacility !== state.toFacility) {
    return reject("INVALID_TRANSITION", "fromFacility/toFacility do not match the referral's current state");
  }
  const t = TRANSITIONS[event.type];
  if (t === undefined || t.from !== state.status) {
    return reject("INVALID_TRANSITION", `${event.type} is not allowed in state ${state.status}`);
  }

  if (event.type === "REDIRECT") {
    // C4: a registered facility other than the current receiver and the referring facility.
    const target = event.redirectTo;
    if (target === null || !isFacility(registry, target)) {
      return reject("INVALID_TRANSITION", `redirectTo ${String(target)} is not a registered facility`);
    }
    if (target === state.toFacility || target === state.fromFacility) {
      return reject("INVALID_TRANSITION", "redirectTo must differ from the current toFacility and fromFacility");
    }
    return {
      kind: "ACCEPTED",
      state: {
        ...state,
        toFacility: target,
        receivers: [...state.receivers, target],
        history: [...state.history, entry],
      },
    };
  }

  return { kind: "ACCEPTED", state: { ...state, status: t.to, history: [...state.history, entry] } };
}

/**
 * Replay a referral's full committed history from scratch (used by the verifier, SPEC.md Section 12).
 * Returns the final state, or the index and reason of the first event that the rules reject.
 */
export function replayHistory(
  events: readonly SignedEvent[],
  registry: Registry,
): { ok: true; state: ReferralState | undefined } | { ok: false; index: number; code: RejectionCode; detail: string } {
  let state: ReferralState | undefined;
  const seen = new Map<string, Uint8Array>();
  for (const [index, event] of events.entries()) {
    if (event.referralId !== events[0]!.referralId) {
      return { ok: false, index, code: "INVALID_TRANSITION", detail: "event belongs to a different referral" };
    }
    const d = decide(event, state, seen.get(event.eventId), registry);
    if (d.kind === "REJECTED") return { ok: false, index, code: d.code, detail: d.detail };
    if (d.kind === "DUPLICATE") {
      return { ok: false, index, code: "DUPLICATE_CONFLICT", detail: "event appears twice in committed history" };
    }
    state = d.state;
    seen.set(event.eventId, eventCanonicalBytes(event));
  }
  return { ok: true, state };
}
