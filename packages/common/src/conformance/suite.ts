// Conformance suite (SPEC.md Section 7). Both systems must pass it UNCHANGED: M2 runs it against the baseline,
// M5b against every prototype gateway. It talks to the target only through the shared API client, and checks
// every response body against the shared schemas and every response signature against the serving system's key.
//
// It does not assume an empty system: every case creates its own referrals with fresh identifiers, so the suite
// can run against a system that already holds data.

import { describe, expect, it } from "vitest";
import { utf8ToBytes } from "../bytes.ts";
import { sha256Hex } from "../crypto.ts";
import { signEvent, type EventType, type SignedEvent, type UnsignedEvent } from "../event.ts";
import { deriveKey } from "../keys.ts";
import type { RegistryEntry } from "../registry.ts";
import { verifyBaselineReceipt, verifyAccessEvent, verifyExportManifest } from "../attestations.ts";
import {
  accessEventsResponseSchema,
  checkpointResponseSchema,
  errorResponseSchema,
  exportsResponseSchema,
  HEADERS,
  healthResponseSchema,
  historyResponseSchema,
  indexedEventSchema,
  listReferralsResponseSchema,
  referralEventsResponseSchema,
  signRequest,
  submitEventResponseSchema,
  verifyResponse,
} from "../api.ts";
import { ApiClient, type ApiResponse, type ClientIdentity } from "../client.ts";

export interface ConformanceTarget {
  /** Human-readable name, e.g. "baseline" or "prototype/GHSMSP". */
  name: string;
  /** Base URL of the shared API v1. */
  baseUrl: string;
  /** Which receipt and checkpoint shapes to expect. */
  system: "baseline" | "prototype";
  /** Workload seed of the deployed registry: every identity's key is deriveKey(seed, id) (DECISIONS D-013). */
  seed: number;
  /** The facility registry the target was deployed with. Needs at least four facilities and one reader. */
  registry: readonly RegistryEntry[];
  /** Public key of the serving system (baseline key, or the gateway member's key). */
  serverPublicKey: string;
  /** Public keys of every system that may sign access events, by `servedBy`. */
  systemPublicKeys: Readonly<Record<string, string>>;
  /** Longest time an access event may take to become visible (gateways may batch; SPEC.md Section 10.3). */
  accessEventDelayMs?: number;
}

export const CONFORMANCE_CASES = [
  // Requests and responses
  "rejects a request with a missing or invalid request signature (UNAUTHENTICATED)",
  "rejects a request with a stale timestamp (UNAUTHENTICATED)",
  "signs every response with the serving system's key, bound to the request signature",
  "GET /health answers ok",
  // Submission (R1, R3, R5)
  "accepts a valid ISSUE and returns eventId, index, committedAt and a receipt",
  "rejects malformed events (INVALID_EVENT)",
  "rejects an event signed with an unregistered key (NOT_AUTHORISED)",
  "rejects an event whose signature does not verify (BAD_SIGNATURE)",
  "rejects a transition signed by the wrong facility (NOT_AUTHORISED)",
  "rejects a transition not allowed by the lifecycle (INVALID_TRANSITION)",
  "returns the original receipt for an identical resubmission (duplicate: true)",
  "rejects the same eventId with different bytes (DUPLICATE_CONFLICT)",
  "runs the full lifecycle ISSUE -> ACKNOWLEDGE -> ARRIVAL -> COUNTER_REFERRAL",
  "applies REDIRECT by changing the receiving facility",
  "appends a CORRECTION and preserves the corrected event unchanged",
  // Reads (R1, R8)
  "GET /v1/events/{id} returns the signed event and its index",
  "GET /v1/referrals/{id}/events returns the history in committed order",
  "GET /v1/referrals lists sent and received referrals for a facility",
  "GET /v1/history pages through all events in index order",
  "denies reads by a facility that is not party to the referral (FORBIDDEN)",
  "lets NHIA read every referral",
  "records an access event for every successful read, without event content",
  "GET /v1/access-events lists who read a referral and when",
  // Commitments
  "GET /v1/checkpoint returns the system's current commitment",
  "GET /v1/exports lists signed export manifests (baseline) or returns 501 (prototype)",
] as const;

export type ConformanceCase = (typeof CONFORMANCE_CASES)[number];

// ---------------------------------------------------------------------------------------------------------------
// Fixtures built from the target's registry

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A fresh ULID (time + randomness). The suite needs unique ids, not the ulid package's monotonicity. */
export function freshUlid(now = Date.now()): string {
  let t = "";
  let v = now;
  for (let i = 0; i < 10; i++) {
    t = CROCKFORD[v % 32]! + t;
    v = Math.floor(v / 32);
  }
  const rnd = crypto.getRandomValues(new Uint8Array(16));
  let r = "";
  for (let i = 0; i < 16; i++) r += CROCKFORD[rnd[i]! % 32];
  return t + r;
}

/** A synthetic patient token: random bytes, base64url (never derived from anything real). */
const syntheticToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

interface Fixture {
  client: ApiClient;
  as: (id: string) => ApiClient;
  /** Four distinct facilities: a refers to b; d is a redirect target; e is party to nothing. */
  a: string;
  b: string;
  d: string;
  e: string;
  reader: string;
  event: (type: EventType, over: Partial<UnsignedEvent> & { referralId: string }) => UnsignedEvent;
  sign: (e: UnsignedEvent, as?: string) => SignedEvent;
  /** Submit and require acceptance; returns the response body. */
  commit: (e: SignedEvent) => Promise<{ eventId: string; index: number; committedAt: string; duplicate: boolean; receipt: Record<string, unknown> }>;
  /** ISSUE a new referral a -> b and return it. */
  issue: () => Promise<{ referralId: string; issue: SignedEvent; index: number }>;
  expectOk: <T>(r: ApiResponse<unknown>, schema: { parse: (v: unknown) => T }) => T;
  expectError: (r: ApiResponse<unknown>, status: number, code: string) => void;
}

function fixture(t: ConformanceTarget): Fixture {
  const facilities = t.registry.filter((e) => e.kind === "FACILITY").map((e) => e.id).sort();
  const reader = t.registry.find((e) => e.kind === "READER")?.id;
  if (facilities.length < 4 || reader === undefined) throw new Error("conformance needs a registry with at least four facilities and one reader");
  const [a, b, d, e] = facilities as [string, string, string, string];
  const identity = (id: string): ClientIdentity => ({ id, key: deriveKey(t.seed, id) });
  const client = new ApiClient({ baseUrl: t.baseUrl, serverPublicKey: t.serverPublicKey });
  const as = (id: string) => client.as(identity(id));

  const event: Fixture["event"] = (type, over) => ({
    schema: "referral-event/v1",
    eventId: freshUlid(),
    type,
    fromFacility: a,
    toFacility: b,
    redirectTo: null,
    corrects: null,
    urgency: type === "ISSUE" ? "URGENT" : null,
    patientToken: type === "ISSUE" ? syntheticToken() : null,
    documentHash: type === "ISSUE" ? sha256Hex(crypto.getRandomValues(new Uint8Array(32))) : null,
    reason: null,
    clientTimestamp: new Date().toISOString(),
    signer: type === "ISSUE" ? a : b,
    ...over,
  });
  const sign = (ev: UnsignedEvent, signAs: string = ev.signer) => signEvent(ev, deriveKey(t.seed, signAs));

  const expectSigned = (r: ApiResponse<unknown>) => {
    expect(r.signatureValid, `response to be signed by the serving system (status ${r.status}: ${r.text.slice(0, 200)})`).toBe(true);
  };
  const expectOk: Fixture["expectOk"] = (r, schema) => {
    expectSigned(r);
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    return schema.parse(r.body);
  };
  const expectError: Fixture["expectError"] = (r, status, code) => {
    expectSigned(r);
    expect(r.status, r.text.slice(0, 300)).toBe(status);
    expect(errorResponseSchema.parse(r.body).error.code).toBe(code);
  };
  const commit: Fixture["commit"] = async (ev) => expectOk(await as(ev.signer).submitEvent(ev), submitEventResponseSchema);
  const issue = async () => {
    const referralId = freshUlid();
    const ev = sign(event("ISSUE", { referralId }));
    const r = await commit(ev);
    return { referralId, issue: ev, index: r.index };
  };
  return { client, as, a, b, d, e, reader, event, sign, commit, issue, expectOk, expectError };
}

/** Poll until `probe` passes, for at most `ms` (for access events a gateway may batch). */
async function eventually(ms: number, probe: () => Promise<void>): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      await probe();
      return;
    } catch (err) {
      if (Date.now() >= deadline) throw err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The cases

type CaseFn = (f: Fixture, t: ConformanceTarget) => Promise<void>;

const CASES: Record<ConformanceCase, CaseFn> = {
  "rejects a request with a missing or invalid request signature (UNAUTHENTICATED)": async (f, t) => {
    f.expectError(await f.client.checkpoint(), 401, "UNAUTHENTICATED"); // no identity at all
    const wrongKey = signRequest({ method: "GET", path: "/v1/checkpoint", body: new Uint8Array(), timestamp: new Date().toISOString() }, deriveKey(t.seed + 1, f.a));
    f.expectError(await f.as(f.a).request("GET", "/v1/checkpoint", undefined, { signature: wrongKey }), 401, "UNAUTHENTICATED");
    const unregistered = new ApiClient({ baseUrl: t.baseUrl, serverPublicKey: t.serverPublicKey, identity: { id: "ZZ-999", key: deriveKey(t.seed, "ZZ-999") } });
    f.expectError(await unregistered.checkpoint(), 401, "UNAUTHENTICATED");
  },

  "rejects a request with a stale timestamp (UNAUTHENTICATED)": async (f) => {
    const stale = new Date(Date.now() - 15 * 60_000).toISOString();
    f.expectError(await f.as(f.a).request("GET", "/v1/checkpoint", undefined, { timestamp: stale }), 401, "UNAUTHENTICATED");
  },

  "signs every response with the serving system's key, bound to the request signature": async (f, t) => {
    const timestamp = new Date().toISOString();
    const key = deriveKey(t.seed, f.a);
    const requestSignature = signRequest({ method: "GET", path: "/v1/checkpoint", body: new Uint8Array(), timestamp }, key);
    const res = await fetch(new URL("/v1/checkpoint", t.baseUrl), {
      headers: { [HEADERS.signer]: f.a, [HEADERS.timestamp]: timestamp, [HEADERS.signature]: requestSignature },
    });
    const body = new Uint8Array(await res.arrayBuffer());
    const sig = res.headers.get(HEADERS.signature);
    const ts = res.headers.get(HEADERS.timestamp);
    expect(res.headers.get(HEADERS.servedBy)).toBeTruthy();
    expect(sig).toBeTruthy();
    expect(ts).toBeTruthy();
    expect(verifyResponse({ status: res.status, body, timestamp: ts!, requestSignature }, sig!, t.serverPublicKey)).toBe(true);
    // Bound to this request: the same response does not verify against a different request signature.
    const other = signRequest({ method: "GET", path: "/v1/checkpoint", body: new Uint8Array(), timestamp: new Date(Date.now() + 1).toISOString() }, key);
    expect(verifyResponse({ status: res.status, body, timestamp: ts!, requestSignature: other }, sig!, t.serverPublicKey)).toBe(false);
    // Errors are signed too.
    expect((await f.client.checkpoint()).signatureValid).toBe(true);
  },

  "GET /health answers ok": async (f) => {
    f.expectOk(await f.client.health(), healthResponseSchema);
  },

  "accepts a valid ISSUE and returns eventId, index, committedAt and a receipt": async (f, t) => {
    const referralId = freshUlid();
    const ev = f.sign(f.event("ISSUE", { referralId }));
    const r = await f.commit(ev);
    expect(r.eventId).toBe(ev.eventId);
    expect(r.duplicate).toBe(false);
    expect(Number.isNaN(Date.parse(r.committedAt))).toBe(false);
    const receipt = submitEventResponseSchema.parse(r).receipt;
    if (t.system === "baseline") {
      expect(receipt.kind).toBe("BASELINE_ACK");
      if (receipt.kind === "BASELINE_ACK") {
        expect(receipt.index).toBe(r.index);
        expect(receipt.committedAt).toBe(r.committedAt);
        expect(verifyBaselineReceipt(receipt, t.serverPublicKey)).toBe(true);
      }
    } else {
      expect(receipt.kind).toBe("FABRIC_TX");
    }
  },

  "rejects malformed events (INVALID_EVENT)": async (f) => {
    const client = f.as(f.a);
    f.expectError(await client.request("POST", "/v1/events", {}), 400, "INVALID_EVENT");
    // Malformed after signing (signEvent refuses to sign a malformed event); the schema is checked first (C2).
    const missingUrgency = { ...f.sign(f.event("ISSUE", { referralId: freshUlid() })), urgency: null };
    f.expectError(await client.request("POST", "/v1/events", missingUrgency), 400, "INVALID_EVENT");
    const extraField = { ...f.sign(f.event("ISSUE", { referralId: freshUlid() })), note: "free text is not allowed" };
    f.expectError(await client.request("POST", "/v1/events", extraField), 400, "INVALID_EVENT");
  },

  "rejects an event signed with an unregistered key (NOT_AUTHORISED)": async (f, t) => {
    const ev = signEvent(f.event("ISSUE", { referralId: freshUlid(), fromFacility: "ZZ-999", signer: "ZZ-999" }), deriveKey(t.seed, "ZZ-999"));
    f.expectError(await f.as(f.a).submitEvent(ev), 403, "NOT_AUTHORISED");
  },

  "rejects an event whose signature does not verify (BAD_SIGNATURE)": async (f) => {
    const ev = f.sign(f.event("ISSUE", { referralId: freshUlid() }), f.e); // claims a, signed with e's key
    f.expectError(await f.as(f.a).submitEvent(ev), 403, "BAD_SIGNATURE");
  },

  "rejects a transition signed by the wrong facility (NOT_AUTHORISED)": async (f) => {
    const { referralId } = await f.issue();
    const ack = f.sign(f.event("ACKNOWLEDGE", { referralId, signer: f.a })); // only the receiver b may acknowledge
    f.expectError(await f.as(f.a).submitEvent(ack), 403, "NOT_AUTHORISED");
  },

  "rejects a transition not allowed by the lifecycle (INVALID_TRANSITION)": async (f) => {
    const { referralId } = await f.issue();
    const arrival = f.sign(f.event("ARRIVAL", { referralId })); // ISSUED -> ARRIVAL is not allowed
    f.expectError(await f.as(f.b).submitEvent(arrival), 409, "INVALID_TRANSITION");
    const orphan = f.sign(f.event("ACKNOWLEDGE", { referralId: freshUlid() })); // no such referral
    f.expectError(await f.as(f.b).submitEvent(orphan), 409, "INVALID_TRANSITION");
  },

  "returns the original receipt for an identical resubmission (duplicate: true)": async (f) => {
    const ev = f.sign(f.event("ISSUE", { referralId: freshUlid() }));
    const first = await f.commit(ev);
    const again = await f.commit(ev);
    expect(again.duplicate).toBe(true);
    expect(again.index).toBe(first.index);
    expect(again.committedAt).toBe(first.committedAt);
    expect(again.receipt).toEqual(first.receipt);
  },

  "rejects the same eventId with different bytes (DUPLICATE_CONFLICT)": async (f) => {
    const unsigned = f.event("ISSUE", { referralId: freshUlid() });
    await f.commit(f.sign(unsigned));
    const changed = f.sign({ ...unsigned, urgency: unsigned.urgency === "URGENT" ? "ROUTINE" : "URGENT" });
    f.expectError(await f.as(f.a).submitEvent(changed), 409, "DUPLICATE_CONFLICT");
  },

  "runs the full lifecycle ISSUE -> ACKNOWLEDGE -> ARRIVAL -> COUNTER_REFERRAL": async (f) => {
    const { referralId, issue } = await f.issue();
    const later = [
      f.sign(f.event("ACKNOWLEDGE", { referralId })),
      f.sign(f.event("ARRIVAL", { referralId })),
      f.sign(f.event("COUNTER_REFERRAL", { referralId, documentHash: sha256Hex(utf8ToBytes(freshUlid())) })),
    ];
    for (const ev of later) await f.commit(ev);
    const h = f.expectOk(await f.as(f.a).referralEvents(referralId), referralEventsResponseSchema);
    expect(h.events.map((x) => x.event.type)).toEqual(["ISSUE", "ACKNOWLEDGE", "ARRIVAL", "COUNTER_REFERRAL"]);
    expect(h.events.map((x) => x.event)).toEqual([issue, ...later]);
    const listed = f.expectOk(await f.as(f.a).listReferrals(f.a, "sent"), listReferralsResponseSchema);
    expect(listed.referrals.find((r) => r.referralId === referralId)?.status).toBe("CLOSED");
    // Nothing follows a closed referral.
    f.expectError(await f.as(f.b).submitEvent(f.sign(f.event("ARRIVAL", { referralId }))), 409, "INVALID_TRANSITION");
  },

  "applies REDIRECT by changing the receiving facility": async (f) => {
    const { referralId } = await f.issue();
    await f.commit(f.sign(f.event("REDIRECT", { referralId, redirectTo: f.d, reason: "NO_BED" })));
    // b is no longer the receiver; d is, and the next event must say so (decision C1).
    f.expectError(await f.as(f.b).submitEvent(f.sign(f.event("ACKNOWLEDGE", { referralId }))), 403, "NOT_AUTHORISED");
    await f.commit(f.sign(f.event("ACKNOWLEDGE", { referralId, toFacility: f.d, signer: f.d })));
    const d = f.expectOk(await f.as(f.d).listReferrals(f.d, "received"), listReferralsResponseSchema);
    const s = d.referrals.find((r) => r.referralId === referralId);
    expect(s?.toFacility).toBe(f.d);
    expect(s?.status).toBe("ACKNOWLEDGED");
    // A facility redirected away from a referral can still read it (decision C7).
    f.expectOk(await f.as(f.b).referralEvents(referralId), referralEventsResponseSchema);
  },

  "appends a CORRECTION and preserves the corrected event unchanged": async (f) => {
    const { referralId, issue } = await f.issue();
    const correction = f.sign(f.event("CORRECTION", { referralId, corrects: issue.eventId, reason: "WRONG_URGENCY", signer: f.a }));
    await f.commit(correction);
    const h = f.expectOk(await f.as(f.a).referralEvents(referralId), referralEventsResponseSchema);
    expect(h.events.map((x) => x.event)).toEqual([issue, correction]);
    const original = f.expectOk(await f.as(f.a).getEvent(issue.eventId), indexedEventSchema);
    expect(original.event).toEqual(issue);
  },

  "GET /v1/events/{id} returns the signed event and its index": async (f) => {
    const { issue, index } = await f.issue();
    const got = f.expectOk(await f.as(f.b).getEvent(issue.eventId), indexedEventSchema);
    expect(got.event).toEqual(issue);
    expect(got.index).toBe(index);
    f.expectError(await f.as(f.a).getEvent(freshUlid()), 404, "NOT_FOUND");
  },

  "GET /v1/referrals/{id}/events returns the history in committed order": async (f) => {
    const { referralId, issue, index } = await f.issue();
    const ack = f.sign(f.event("ACKNOWLEDGE", { referralId }));
    const ackIndex = (await f.commit(ack)).index;
    const h = f.expectOk(await f.as(f.b).referralEvents(referralId), referralEventsResponseSchema);
    expect(h.referralId).toBe(referralId);
    expect(h.events).toEqual([
      { event: issue, index },
      { event: ack, index: ackIndex },
    ]);
    expect(ackIndex).toBeGreaterThan(index);
    f.expectError(await f.as(f.a).referralEvents(freshUlid()), 404, "NOT_FOUND");
  },

  "GET /v1/referrals lists sent and received referrals for a facility": async (f) => {
    const { referralId } = await f.issue();
    const ids = async (who: string, role: "sent" | "received") =>
      f.expectOk(await f.as(who).listReferrals(who, role), listReferralsResponseSchema).referrals.map((r) => r.referralId);
    expect(await ids(f.a, "sent")).toContain(referralId);
    expect(await ids(f.b, "received")).toContain(referralId);
    expect(await ids(f.a, "received")).not.toContain(referralId);
    expect(await ids(f.e, "received")).not.toContain(referralId);
    const s = f.expectOk(await f.as(f.a).listReferrals(f.a, "sent"), listReferralsResponseSchema).referrals.find((r) => r.referralId === referralId);
    expect(s).toMatchObject({ status: "ISSUED", fromFacility: f.a, toFacility: f.b });
    // A facility may list only its own referrals; the reader may list anyone's.
    f.expectError(await f.as(f.e).listReferrals(f.a, "sent"), 403, "FORBIDDEN");
    expect(f.expectOk(await f.as(f.reader).listReferrals(f.a, "sent"), listReferralsResponseSchema).referrals.map((r) => r.referralId)).toContain(referralId);
  },

  "GET /v1/history pages through all events in index order": async (f) => {
    const mine = [await f.issue(), await f.issue(), await f.issue()];
    const reader = f.as(f.reader);
    const seen: { index: number; eventId: string }[] = [];
    let from: number | null = mine[0]!.index;
    while (from !== null && from <= mine[2]!.index) {
      const res: ApiResponse<unknown> = await reader.history(from, 2);
      const page = f.expectOk(res, historyResponseSchema);
      expect(page.events.length).toBeLessThanOrEqual(2);
      for (const e of page.events) seen.push({ index: e.index, eventId: e.event.eventId });
      from = page.next;
    }
    const idx = seen.map((s) => s.index);
    expect(idx).toEqual([...idx].sort((x, y) => x - y));
    expect(new Set(idx).size).toBe(idx.length);
    for (const m of mine) expect(seen).toContainEqual({ index: m.index, eventId: m.issue.eventId });
    // Readers only (B-Q4).
    f.expectError(await f.as(f.a).history(0, 1), 403, "FORBIDDEN");
  },

  "denies reads by a facility that is not party to the referral (FORBIDDEN)": async (f) => {
    const { referralId, issue } = await f.issue();
    const outsider = f.as(f.e);
    f.expectError(await outsider.getEvent(issue.eventId), 403, "FORBIDDEN");
    f.expectError(await outsider.referralEvents(referralId), 403, "FORBIDDEN");
    f.expectError(await outsider.accessEvents(referralId), 403, "FORBIDDEN");
  },

  "lets NHIA read every referral": async (f) => {
    const { referralId, issue } = await f.issue();
    const nhia = f.as(f.reader);
    expect(f.expectOk(await nhia.getEvent(issue.eventId), indexedEventSchema).event).toEqual(issue);
    expect(f.expectOk(await nhia.referralEvents(referralId), referralEventsResponseSchema).events).toHaveLength(1);
    f.expectOk(await nhia.accessEvents(referralId), accessEventsResponseSchema);
  },

  "records an access event for every successful read, without event content": async (f, t) => {
    const { referralId, issue } = await f.issue();
    f.expectOk(await f.as(f.b).getEvent(issue.eventId), indexedEventSchema);
    f.expectOk(await f.as(f.reader).referralEvents(referralId), referralEventsResponseSchema);
    f.expectError(await f.as(f.e).getEvent(issue.eventId), 403, "FORBIDDEN"); // a denied read records nothing
    await eventually(t.accessEventDelayMs ?? 0, async () => {
      const r = f.expectOk(await f.as(f.a).accessEvents(referralId), accessEventsResponseSchema);
      expect(r.accessEvents.map((x) => x.access.reader).sort()).toEqual([f.b, f.reader].sort());
      for (const x of r.accessEvents) {
        expect(Object.keys(x.access).sort()).toEqual(["accessId", "path", "reader", "readerMember", "referralId", "timestamp"]);
        expect(x.access.referralId).toBe(referralId);
        const text = JSON.stringify(x);
        expect(text).not.toContain(issue.patientToken!);
        expect(text).not.toContain(issue.documentHash!);
      }
    });
  },

  "GET /v1/access-events lists who read a referral and when": async (f, t) => {
    const { referralId, issue } = await f.issue();
    const before = Date.now();
    f.expectOk(await f.as(f.b).getEvent(issue.eventId), indexedEventSchema);
    await eventually(t.accessEventDelayMs ?? 0, async () => {
      const r = f.expectOk(await f.as(f.a).accessEvents(referralId), accessEventsResponseSchema);
      expect(r.accessEvents).toHaveLength(1);
      const x = r.accessEvents[0]!;
      expect(x.access.reader).toBe(f.b);
      expect(x.access.path).toBe(`/v1/events/${issue.eventId}`);
      expect(Date.parse(x.access.timestamp)).toBeGreaterThanOrEqual(before - 60_000);
      const key = t.systemPublicKeys[x.servedBy];
      expect(key, `a public key for servedBy ${x.servedBy}`).toBeDefined();
      expect(verifyAccessEvent(x, key!)).toBe(true);
    });
  },

  "GET /v1/checkpoint returns the system's current commitment": async (f, t) => {
    const { index } = await f.issue();
    const c = f.expectOk(await f.as(f.a).checkpoint(), checkpointResponseSchema);
    if (t.system === "baseline") {
      expect(c.kind).toBe("BASELINE_EXPORT");
      if (c.kind === "BASELINE_EXPORT") {
        expect(c.headIndex).not.toBeNull();
        expect(c.headIndex!).toBeGreaterThanOrEqual(index);
        if (c.latestExport !== null) expect(verifyExportManifest(c.latestExport, t.serverPublicKey)).toBe(true);
      }
    } else {
      expect(c.kind).toBe("FABRIC_BLOCK");
    }
  },

  "GET /v1/exports lists signed export manifests (baseline) or returns 501 (prototype)": async (f, t) => {
    const r = await f.as(f.a).exports();
    if (t.system === "prototype") {
      f.expectError(r, 501, "NOT_IMPLEMENTED");
      return;
    }
    const list = f.expectOk(r, exportsResponseSchema);
    for (const m of list.exports) expect(verifyExportManifest(m, t.serverPublicKey)).toBe(true);
  },
};

export function defineConformanceSuite(target: ConformanceTarget): void {
  describe(`conformance: ${target.name} (${target.system})`, () => {
    let f: Fixture | undefined;
    const get = () => (f ??= fixture(target));
    for (const name of CONFORMANCE_CASES) it(name, () => CASES[name](get(), target));
  });
}
