// An in-memory serving system for fast property tests (docs/plans/M4.md Section 5): the shared rules (decide),
// the shared read rules and baseline-style signed receipts, behind the client's Transport interface. It is not
// the baseline; the acceptance run is against the real baseline (test/integration).

import {
  canRead,
  decide,
  eventCanonicalBytes,
  HTTP_STATUS,
  parseEvent,
  signBaselineReceipt,
  type ClientIdentity,
  type Receipt,
  type ReferralState,
  type Registry,
  type SignedEvent,
} from "@referral/common";
type BaselineReceipt = Extract<Receipt, { kind: "BASELINE_ACK" }>;
import type { Target, Transport, TransportAnswer } from "../src/transport.ts";

export interface MemoryServerOptions {
  registry: Registry;
  key: Uint8Array;
  /** Answer without a valid signature (to test that the client does not trust such answers). */
  unsigned?: boolean;
  /** Return receipts whose signature does not verify. */
  badReceipts?: boolean;
  /** Answer 503 to every request (a withdrawn or refusing server). */
  unavailable?: boolean;
}

export class MemoryServer implements Transport {
  readonly o: MemoryServerOptions;
  readonly events: { event: SignedEvent; index: number; text: string }[] = [];
  private readonly byId = new Map<string, { bytes: Uint8Array; receipt: BaselineReceipt; index: number }>();
  private readonly states = new Map<string, ReferralState>();
  private readonly byReferral = new Map<string, { event: SignedEvent; index: number }[]>();
  requests = 0;

  constructor(o: MemoryServerOptions) {
    this.o = o;
  }

  async request(_t: Target, identity: ClientIdentity, method: "GET" | "POST", path: string, body?: unknown): Promise<TransportAnswer> {
    this.requests += 1;
    const answer = (status: number, b: unknown): TransportAnswer => ({ status, body: b, signatureValid: !this.o.unsigned });
    const error = (code: keyof typeof HTTP_STATUS, detail: string) => answer(HTTP_STATUS[code], { error: { code, detail } });
    if (this.o.unavailable) return error("UNAVAILABLE", "refusing");
    if (!this.o.registry.has(identity.id)) return error("UNAUTHENTICATED", "unknown signer");

    if (method === "POST" && path === "/v1/events") {
      const p = parseEvent(body);
      if (!p.ok) return error("INVALID_EVENT", p.detail);
      const e = p.event;
      const stored = this.byId.get(e.eventId);
      const d = decide(e, this.states.get(e.referralId), stored?.bytes, this.o.registry);
      if (d.kind === "REJECTED") return error(d.code, d.detail);
      if (d.kind === "DUPLICATE") {
        return answer(200, { eventId: e.eventId, index: stored!.index, committedAt: stored!.receipt.committedAt, receipt: stored!.receipt, duplicate: true });
      }
      const index = this.events.length;
      const committedAt = new Date(Date.UTC(2026, 11, 14, 0, 0, 0, index)).toISOString();
      const receipt = signBaselineReceipt({ kind: "BASELINE_ACK", eventId: e.eventId, index, committedAt }, this.o.key);
      const sent = this.o.badReceipts ? { ...receipt, committedAt: "2000-01-01T00:00:00.000Z" } : receipt;
      const bytes = eventCanonicalBytes(e);
      this.events.push({ event: e, index, text: new TextDecoder().decode(bytes) });
      this.byId.set(e.eventId, { bytes, receipt, index });
      this.states.set(e.referralId, d.state);
      this.byReferral.set(e.referralId, [...(this.byReferral.get(e.referralId) ?? []), { event: e, index }]);
      return answer(200, { eventId: e.eventId, index, committedAt, receipt: sent, duplicate: false });
    }

    const m = /^\/v1\/referrals\/([0-9A-Z]{26})\/events$/.exec(path);
    if (method === "GET" && m) {
      const state = this.states.get(m[1]!);
      if (state === undefined) return error("NOT_FOUND", "no such referral");
      if (!canRead(this.o.registry.get(identity.id), state)) return error("FORBIDDEN", "not a party");
      return answer(200, { referralId: m[1], events: this.byReferral.get(m[1]!) ?? [] });
    }
    return error("NOT_FOUND", "no such route");
  }
}
