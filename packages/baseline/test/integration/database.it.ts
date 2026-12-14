// Database guarantees of the baseline (docs/plans/M2.md Section 9): the append-only triggers and the owner's
// weakness, serialised writes under concurrency with a gapless index, and access logging on/off.

import { ApiClient, deriveKey, freshUlidForTests, signEvent, type SignedEvent, type UnsignedEvent } from "./client-helpers.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_SEED, testRegistry } from "./fixtures.ts";
import { startStack, type Stack } from "./stack.ts";

const registry = testRegistry();
const facilities = registry.entries.filter((e) => e.kind === "FACILITY").map((e) => e.id).sort();
const [A, B] = facilities as [string, string];
const READER = registry.entries.find((e) => e.kind === "READER")!.id;

const issueOf = (referralId: string): UnsignedEvent => ({
  schema: "referral-event/v1",
  eventId: freshUlidForTests(),
  referralId,
  type: "ISSUE",
  fromFacility: A,
  toFacility: B,
  redirectTo: null,
  corrects: null,
  urgency: "ROUTINE",
  patientToken: "c3ludGhldGljLXRva2VuLWZvci1pbnRlZ3JhdGlvbg",
  documentHash: null,
  reason: null,
  clientTimestamp: new Date().toISOString(),
  signer: A,
});
const followUp = (referralId: string, type: "ACKNOWLEDGE" | "DECLINE"): UnsignedEvent => ({
  ...issueOf(referralId),
  eventId: freshUlidForTests(),
  type,
  urgency: null,
  patientToken: null,
  reason: type === "DECLINE" ? "NO_CAPACITY" : null,
  signer: B,
});
const sign = (e: UnsignedEvent): SignedEvent => signEvent(e, deriveKey(TEST_SEED, e.signer));

describe("baseline database (access logging on)", () => {
  let stack: Stack;
  let client: ApiClient;
  const as = (id: string) => client.as({ id, key: deriveKey(TEST_SEED, id) });
  beforeAll(async () => {
    stack = await startStack({ project: "rf-it-database", registry, seed: TEST_SEED });
    client = new ApiClient({ baseUrl: stack.baseUrl, serverPublicKey: stack.baselinePublicKey });
  });
  afterAll(() => stack?.down());

  it("referral_app cannot UPDATE or DELETE append-only tables; the owner can, leaving no audit trace", async () => {
    const issue = sign(issueOf(freshUlidForTests()));
    expect((await as(A).submitEvent(issue)).status).toBe(200);
    await as(READER).referralEvents(issue.referralId); // creates an access event
    const statements = [
      "UPDATE events SET event_text = event_text",
      "DELETE FROM events",
      "UPDATE access_events SET signed_text = signed_text",
      "DELETE FROM access_events",
      "UPDATE audit_log SET actor = actor",
      "DELETE FROM audit_log",
      "DELETE FROM referral_state",
      "INSERT INTO audit_log (table_name, row_key, actor) VALUES ('events', 'x', 'forged')",
      "INSERT INTO registry (id, entry) VALUES ('ZZ-999', '{}')",
    ];
    for (const sql of statements) await expect(stack.app.query(sql), sql).rejects.toThrow(/append-only|permission denied/);

    const auditBefore = (await stack.owner.query("SELECT count(*)::int AS n FROM audit_log")).rows[0].n as number;
    expect(auditBefore).toBeGreaterThanOrEqual(2); // the event insert and the access-event insert
    // The weakness under test (SPEC.md Section 9): the custodian, as owner, edits a committed event freely.
    const altered = (await stack.owner.query("UPDATE events SET event_text = replace(event_text, 'ROUTINE', 'EMERGENCY') WHERE event_id = $1", [issue.eventId])).rowCount;
    expect(altered).toBe(1);
    const auditAfter = (await stack.owner.query("SELECT count(*)::int AS n FROM audit_log")).rows[0].n as number;
    expect(auditAfter).toBe(auditBefore); // ... and its own audit table records nothing
  });

  it("50 parallel submissions to one referral give exactly one valid history, and the index stays gapless", async () => {
    const referralId = freshUlidForTests();
    expect((await as(A).submitEvent(sign(issueOf(referralId)))).status).toBe(200);
    const competing = Array.from({ length: 50 }, (_, i) => sign(followUp(referralId, i % 2 === 0 ? "ACKNOWLEDGE" : "DECLINE")));
    const results = await Promise.all(competing.map((e) => as(B).submitEvent(e)));
    const accepted = results.filter((r) => r.status === 200);
    expect(accepted).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(r.status).toBe(409);
      expect((r.body as { error: { code: string } }).error.code).toBe("INVALID_TRANSITION");
    }
    const history = await as(A).referralEvents(referralId);
    const events = (history.body as { events: { index: number; event: SignedEvent }[] }).events;
    expect(events.map((e) => e.event.type)).toEqual(["ISSUE", expect.stringMatching(/^(ACKNOWLEDGE|DECLINE)$/)]);
    const gapless = (await stack.app.query("SELECT count(*)::int AS n, coalesce(max(idx), -1)::int AS m FROM events")).rows[0];
    expect(gapless.n).toBe(gapless.m + 1);
  });

  it("parallel identical resubmissions all return the same receipt", async () => {
    const issue = sign(issueOf(freshUlidForTests()));
    const results = await Promise.all(Array.from({ length: 20 }, () => as(A).submitEvent(issue)));
    for (const r of results) expect(r.status).toBe(200);
    const bodies = results.map((r) => r.body as { duplicate: boolean; index: number; receipt: unknown });
    expect(bodies.filter((b) => !b.duplicate)).toHaveLength(1);
    for (const b of bodies) {
      expect(b.index).toBe(bodies[0]!.index);
      expect(b.receipt).toEqual(bodies[0]!.receipt);
    }
    const n = (await stack.app.query("SELECT count(*)::int AS n FROM events WHERE event_id = $1", [issue.eventId])).rows[0].n;
    expect(n).toBe(1);
  });

  it("parallel first ISSUEs of one referral: exactly one commits", async () => {
    const referralId = freshUlidForTests();
    const results = await Promise.all(Array.from({ length: 20 }, () => as(A).submitEvent(sign(issueOf(referralId)))));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) expect((r.body as { error: { code: string } }).error.code).toBe("INVALID_TRANSITION");
  });

  it("every successful read records exactly one access event", async () => {
    const issue = sign(issueOf(freshUlidForTests()));
    await as(A).submitEvent(issue);
    const count = async () => (await stack.app.query("SELECT count(*)::int AS n FROM access_events WHERE referral_id = $1", [issue.referralId])).rows[0].n as number;
    expect(await count()).toBe(0);
    await as(B).getEvent(issue.eventId);
    expect(await count()).toBe(1);
    await as(READER).referralEvents(issue.referralId);
    expect(await count()).toBe(2);
    await as(facilities[3]!).getEvent(issue.eventId); // FORBIDDEN: not recorded
    await as(A).accessEvents(issue.referralId); // reading the access log is not a read of the referral
    await as(A).listReferrals(A, "sent"); // summaries only
    expect(await count()).toBe(2);
  });
});

describe("baseline database (ACCESS_LOGGING=off)", () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await startStack({ project: "rf-it-nolog", registry, seed: TEST_SEED, accessLogging: false });
  });
  afterAll(() => stack?.down());

  it("records no access events", async () => {
    const client = new ApiClient({ baseUrl: stack.baseUrl, serverPublicKey: stack.baselinePublicKey });
    const as = (id: string) => client.as({ id, key: deriveKey(TEST_SEED, id) });
    const issue = sign(issueOf(freshUlidForTests()));
    expect((await as(A).submitEvent(issue)).status).toBe(200);
    expect((await as(B).getEvent(issue.eventId)).status).toBe(200);
    expect((await as(READER).referralEvents(issue.referralId)).status).toBe(200);
    expect((await stack.app.query("SELECT count(*)::int AS n FROM access_events")).rows[0].n).toBe(0);
  });
});
