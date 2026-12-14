// Fault hooks (docs/plans/M2.md Section 5): each works when enabled. (Their absence when disabled is checked in
// conformance.it.ts, against the performance configuration.)

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkExportChain, type SignedExportManifest } from "../../src/export-format.ts";
import { ApiClient, deriveKey, freshUlidForTests, signEvent, verifyEventSignature, type SignedEvent, type UnsignedEvent } from "./client-helpers.ts";
import { TEST_SEED, testRegistry } from "./fixtures.ts";
import { startStack, type Stack } from "./stack.ts";

const registry = testRegistry();
const facilities = registry.entries.filter((e) => e.kind === "FACILITY").map((e) => e.id).sort();
const [A, B] = facilities as [string, string];
const READER = registry.entries.find((e) => e.kind === "READER")!.id;

const issue = (): SignedEvent => {
  const e: UnsignedEvent = {
    schema: "referral-event/v1",
    eventId: freshUlidForTests(),
    referralId: freshUlidForTests(),
    type: "ISSUE",
    fromFacility: A,
    toFacility: B,
    redirectTo: null,
    corrects: null,
    urgency: "URGENT",
    patientToken: "c3ludGhldGljLXRva2VuLWZvci1mYXVsdC10ZXN0cw",
    documentHash: null,
    reason: null,
    clientTimestamp: new Date().toISOString(),
    signer: A,
  };
  return signEvent(e, deriveKey(TEST_SEED, A));
};

let stack: Stack;
let client: ApiClient;
const as = (id: string, timeoutMs?: number) => new ApiClient({ ...client.opts, identity: { id, key: deriveKey(TEST_SEED, id) }, ...(timeoutMs ? { timeoutMs } : {}) });

beforeAll(async () => {
  stack = await startStack({ project: "rf-it-faults", registry, seed: TEST_SEED, faults: true, exportMode: "manual" });
  client = new ApiClient({ baseUrl: stack.baseUrl, serverPublicKey: stack.baselinePublicKey });
});
afterAll(() => stack?.down());

describe("fault hooks (FAULTS_ENABLED=true)", () => {
  it("requires the admin token", async () => {
    const res = await fetch(new URL("/admin/fault", stack.baseUrl), { method: "POST", body: JSON.stringify({ hook: "clear" }), headers: { "content-type": "application/json" } });
    expect(res.status).toBe(401);
  });

  it("stop closes every connection; clear restores service", async () => {
    expect((await stack.admin("/admin/fault", { hook: "stop" })).status).toBe(200);
    await expect(as(A).checkpoint()).rejects.toThrow();
    await expect(fetch(new URL("/health", stack.baseUrl))).rejects.toThrow();
    expect((await stack.admin("/admin/fault", { hook: "clear" })).status).toBe(200);
    expect((await as(A).checkpoint()).status).toBe(200);
  });

  it("refuse (reject) answers 503 UNAVAILABLE to the named facility only", async () => {
    await stack.admin("/admin/fault", { hook: "refuse", facilities: [A], mode: "reject" });
    const refused = await as(A).checkpoint();
    expect(refused.status).toBe(503);
    expect(refused.body).toEqual({ error: { code: "UNAVAILABLE", detail: "refused" } });
    expect(refused.signatureValid).toBe(true);
    expect((await as(B).checkpoint()).status).toBe(200);
    await stack.admin("/admin/fault", { hook: "clear" });
    expect((await as(A).checkpoint()).status).toBe(200);
  });

  it("refuse (ignore) never answers the named facility", async () => {
    await stack.admin("/admin/fault", { hook: "refuse", facilities: [A], mode: "ignore" });
    const started = Date.now();
    await expect(as(A, 1500).checkpoint()).rejects.toThrow();
    expect(Date.now() - started).toBeGreaterThanOrEqual(1400);
    expect((await as(B).checkpoint()).status).toBe(200);
    await stack.admin("/admin/fault", { hook: "clear" });
  });

  it("alter (modify) changes a committed event as owner; the facility signature then fails", async () => {
    const ev = issue();
    expect((await as(A).submitEvent(ev)).status).toBe(200);
    const r = await stack.admin("/admin/fault", { hook: "alter", action: "modify", eventId: ev.eventId, set: { urgency: "ROUTINE" } });
    expect(r.body.modified).toBe(1);
    const got = await as(B).getEvent(ev.eventId);
    const served = (got.body as { event: SignedEvent }).event;
    expect(served.urgency).toBe("ROUTINE");
    expect(got.signatureValid).toBe(true); // the custodian's service signs what it serves ...
    const key = registry.entries.find((e) => e.id === A)!.publicKey;
    expect(verifyEventSignature(served, key)).toBe(false); // ... but the facility's signature no longer verifies
  });

  it("alter (delete) removes a committed event as owner", async () => {
    const ev = issue();
    expect((await as(A).submitEvent(ev)).status).toBe(200);
    expect((await stack.admin("/admin/fault", { hook: "alter", action: "delete", eventId: ev.eventId })).body.deleted).toBe(1);
    expect((await as(A).getEvent(ev.eventId)).status).toBe(404);
  });

  it("selective-export leaves named events out of the next export, and the chain check detects it", async () => {
    // Start from a clean chain point.
    await stack.admin("/admin/export", { at: "2026-01-01T01:00:00.000Z" });
    const kept = issue();
    const hidden = issue();
    for (const e of [kept, hidden]) expect((await as(A).submitEvent(e)).status).toBe(200);
    await stack.admin("/admin/fault", { hook: "selective-export", eventIds: [hidden.eventId] });
    const out = await stack.admin("/admin/export", { at: "2026-01-01T02:00:00.000Z" });
    expect(out.status).toBe(200);
    expect(out.body.depositErrors).toEqual([]); // the escrow store accepts it: the manifest is consistent
    await stack.admin("/admin/fault", { hook: "clear" });

    const exportsList = (await as(READER).exports()).body as { exports: SignedExportManifest[] };
    const rows = (await stack.app.query("SELECT export_id, content_text FROM exports")).rows as { export_id: string; content_text: string }[];
    const committed = (await stack.app.query("SELECT idx::int AS idx, event_text FROM events")).rows as { idx: number; event_text: string }[];
    const last = exportsList.exports[exportsList.exports.length - 1]!;
    const result = checkExportChain({
      manifests: exportsList.exports,
      contents: new Map(rows.map((r) => [r.export_id, r.content_text])),
      baselinePublicKey: stack.baselinePublicKey,
      committedEvents: new Map(committed.map((c) => [c.idx, c.event_text])),
    });
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.includes(last.manifest.exportId) && p.includes("missing events"))).toBe(true);
  });
});
