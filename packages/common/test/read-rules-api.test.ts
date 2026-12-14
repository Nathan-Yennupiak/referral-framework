import { describe, expect, it } from "vitest";
import {
  canRead,
  decide,
  matchesListing,
  publicKeyOf,
  signRequest,
  signResponse,
  utf8ToBytes,
  verifyRequest,
  verifyResponse,
  type ReferralState,
} from "../src/index.ts";
import { base, keyOf, REGISTRY, signed, testUlid } from "./helpers.ts";

function redirectedReferral(): ReferralState {
  let s: ReferralState | undefined;
  for (const e of [
    signed(base("ISSUE", { eventId: testUlid(1) })),
    signed(base("REDIRECT", { eventId: testUlid(2), redirectTo: "DH-001", reason: "NO_BED" })),
  ]) {
    const d = decide(e, s, undefined, REGISTRY);
    if (d.kind !== "ACCEPTED") throw new Error(JSON.stringify(d));
    s = d.state;
  }
  return s!;
}

describe("read rules (C7, C8)", () => {
  const s = redirectedReferral(); // CHPS-001 -> HC-001, redirected to DH-001
  it("lets the referring facility and every receiver read, including one redirected away from", () => {
    for (const id of ["CHPS-001", "HC-001", "DH-001"]) expect(canRead(REGISTRY.get(id), s), id).toBe(true);
  });
  it("denies a facility that was never party to the referral", () => {
    expect(canRead(REGISTRY.get("TH-001"), s)).toBe(false);
  });
  it("lets NHIA read every referral", () => {
    expect(canRead(REGISTRY.get("NHIA-01"), s)).toBe(true);
  });
  it("denies an unknown reader", () => {
    expect(canRead(undefined, s)).toBe(false);
  });
  it("lists sent and received referrals for the inbox", () => {
    expect(matchesListing(s, "CHPS-001", "sent")).toBe(true);
    expect(matchesListing(s, "DH-001", "received")).toBe(true);
    expect(matchesListing(s, "HC-001", "received")).toBe(true);
    expect(matchesListing(s, "DH-001", "sent")).toBe(false);
  });
});

describe("request and response signing (C9)", () => {
  const key = keyOf("CHPS-001");
  const pub = publicKeyOf(key);
  const req = { method: "POST", path: "/v1/events", body: utf8ToBytes('{"x":1}'), timestamp: "2026-12-14T10:00:00.000Z" };
  const now = Date.parse(req.timestamp);

  it("verifies a correctly signed request", () => {
    expect(verifyRequest(req, signRequest(req, key), pub, now)).toEqual({ ok: true });
  });
  it("rejects a request whose body, path or method changed after signing", () => {
    const sig = signRequest(req, key);
    expect(verifyRequest({ ...req, body: utf8ToBytes('{"x":2}') }, sig, pub, now).ok).toBe(false);
    expect(verifyRequest({ ...req, path: "/v1/events?x=1" }, sig, pub, now).ok).toBe(false);
    expect(verifyRequest({ ...req, method: "GET" }, sig, pub, now).ok).toBe(false);
  });
  it("rejects a stale or unparseable timestamp", () => {
    const sig = signRequest(req, key);
    expect(verifyRequest(req, sig, pub, now + 300_001)).toEqual({ ok: false, reason: "STALE" });
    expect(verifyRequest({ ...req, timestamp: "yesterday" }, sig, pub, now)).toEqual({ ok: false, reason: "BAD_TIMESTAMP" });
  });
  it("binds a signed response to the request it answers", () => {
    const sysKey = keyOf("BASELINE");
    const resp = { status: 200, body: utf8ToBytes("{}"), timestamp: req.timestamp, requestSignature: signRequest(req, key) };
    const sig = signResponse(resp, sysKey);
    expect(verifyResponse(resp, sig, publicKeyOf(sysKey))).toBe(true);
    expect(verifyResponse({ ...resp, requestSignature: "other" }, sig, publicKeyOf(sysKey))).toBe(false);
    expect(verifyResponse({ ...resp, status: 500 }, sig, publicKeyOf(sysKey))).toBe(false);
  });
});
