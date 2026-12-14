// Unit tests of the client protocol (docs/plans/M4.md Section 2), one rule at a time, with simulated time.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decide, type ClientIdentity, type ReferralState, type SignedEvent } from "@referral/common";
import { buildFollowUp, buildIssue } from "../src/build.ts";
import { FacilityClient, type ClientOptions } from "../src/client.ts";
import { measures } from "../src/journal.ts";
import { NetworkDown, NetworkSwitch, type Target, type Transport, type TransportAnswer } from "../src/transport.ts";
import { FaultyTransport } from "./faulty.ts";
import { MemoryServer } from "./memory-server.ts";
import { baselineKey, baselinePublicKey, keyOf, registry } from "./fixtures.ts";

const dirs: string[] = [];
const opened: FacilityClient[] = [];
afterEach(() => {
  for (const c of opened.splice(0)) c.close(); // Windows cannot delete an open SQLite file
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const TARGET: Target = { name: "memory", baseUrl: "http://memory.invalid", serverPublicKey: baselinePublicKey };

function setup(over: Partial<ClientOptions> & { server?: MemoryServer } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "client-unit-"));
  dirs.push(dir);
  const server = over.server ?? new MemoryServer({ registry, key: baselineKey });
  const clock = { now: Date.UTC(2026, 11, 14) };
  const net = new NetworkSwitch(server, () => clock.now);
  const faulty = new FaultyTransport(net);
  const open = (facilityId: string, extra: Partial<ClientOptions> = {}) => {
    const c = new FacilityClient({
      facilityId,
      key: keyOf(facilityId),
      dbPath: join(dir, `${facilityId}.sqlite`),
      targets: [TARGET],
      transport: faulty,
      network: net,
      registry,
      clock: () => clock.now,
      random: () => 0.5, // no jitter: waits are exact
      ...over,
      ...extra,
    });
    opened.push(c);
    return c;
  };
  return { server, net, faulty, clock, open, dir };
}

const issue = (from = "CHPS-001", to = "HC-001") => buildIssue({ from, to, urgency: "URGENT", referralReason: "TRAUMA" }, keyOf(from)).event;
function stateAfter(events: SignedEvent[]): ReferralState {
  let s: ReferralState | undefined;
  for (const e of events) {
    const d = decide(e, s, undefined, registry);
    if (d.kind !== "ACCEPTED") throw new Error(`fixture event rejected: ${d.kind}`);
    s = d.state;
  }
  return s!;
}

describe("recording (step 1)", () => {
  it("records offline, and keeps the queue across a restart", () => {
    const { net, open } = setup();
    net.set(false);
    const a = open("CHPS-001");
    const e = issue();
    expect(a.record(e).state).toBe("PENDING");
    a.close();
    const b = open("CHPS-001");
    expect(b.queue().map((q) => [q.eventId, q.state])).toEqual([[e.eventId, "PENDING"]]);
  });

  it("refuses an event it did not sign, a bad signature or a malformed event; accepts the same event twice as one", () => {
    const { open } = setup();
    const c = open("CHPS-001");
    expect(() => c.record(issue("CHPS-002"))).toThrow(/signs for CHPS-001/);
    const e = issue();
    expect(() => c.record({ ...e, urgency: "ROUTINE" })).toThrow(/signature/);
    expect(() => c.record({ ...e, urgency: null })).toThrow(/schema/);
    c.record(e);
    c.record(e);
    expect(c.queue()).toHaveLength(1);
  });

  it("refuses to open another facility's queue file", () => {
    const { open } = setup();
    open("CHPS-001").close();
    expect(() => open("CHPS-001", { facilityId: "CHPS-002", key: keyOf("CHPS-002"), dbPath: join(dirs[0]!, "CHPS-001.sqlite") })).toThrow(/belongs to CHPS-001/);
  });
});

describe("delivery", () => {
  it("commits with a verified receipt, then empties the queue", async () => {
    const { open } = setup();
    const c = open("CHPS-001");
    const e = issue();
    c.record(e);
    expect(await c.step()).toBe(1);
    const q = c.entryFor(e.eventId)!;
    expect(q.state).toBe("COMMITTED");
    expect(q.receipt?.kind).toBe("BASELINE_ACK");
    expect(q.committedIndex).toBe(0);
    expect(c.journal().at(-1)?.kind).toBe("QUEUE_EMPTY");
  });

  it("sends only the head of each referral's line: a later event waits for the earlier one (step 2)", async () => {
    const { open, faulty, clock } = setup();
    const a = open("CHPS-001");
    const e = issue();
    a.record(e);
    await a.step();
    // Two corrections of the same event: the rules accept them in either order, so only the client keeps the order.
    const s = stateAfter([e]);
    const c1 = buildFollowUp(s, { type: "CORRECTION", signer: "CHPS-001", corrects: e.eventId, reason: "WRONG_URGENCY" }, keyOf("CHPS-001")).event;
    const c2 = buildFollowUp(s, { type: "CORRECTION", signer: "CHPS-001", corrects: e.eventId, reason: "ENTERED_IN_ERROR" }, keyOf("CHPS-001")).event;
    a.record(c1);
    a.record(c2);
    faulty.arm("drop");
    expect(await a.step()).toBe(1); // only c1 is sent, and its request is dropped
    expect(a.entryFor(c2.eventId)!.attempts).toBe(0);
    clock.now += 1_000;
    await a.step();
    await a.step();
    expect([a.entryFor(c1.eventId)!.committedIndex, a.entryFor(c2.eventId)!.committedIndex]).toEqual([1, 2]);
  });

  it("is honest after a crash: an event whose answer was lost in a crash reads SUBMITTED, then is absorbed as a duplicate", async () => {
    const { open, faulty } = setup();
    const a = open("CHPS-001");
    const e = issue();
    a.record(e);
    faulty.arm("hang-after");
    void a.step();
    await faulty.fired; // the server has committed it; the answer never arrives
    a.close();
    const b = open("CHPS-001");
    expect(b.entryFor(e.eventId)!.state).toBe("SUBMITTED"); // outcome unknown, and the queue says so
    await b.step();
    expect(b.entryFor(e.eventId)!.state).toBe("COMMITTED");
    expect(b.journal().filter((j) => j.kind === "DUPLICATE_ABSORBED").map((j) => j.eventId)).toEqual([e.eventId]);
  });

  it("after a crash before the request left, resends and commits without a duplicate", async () => {
    const { open, faulty, server } = setup();
    const a = open("CHPS-001");
    const e = issue();
    a.record(e);
    faulty.arm("hang-before");
    void a.step();
    await faulty.fired;
    a.close();
    expect(server.events).toHaveLength(0);
    const b = open("CHPS-001");
    expect(b.entryFor(e.eventId)!.state).toBe("SUBMITTED");
    await b.step();
    expect(b.entryFor(e.eventId)!.state).toBe("COMMITTED");
    expect(b.journal().some((j) => j.kind === "DUPLICATE_ABSORBED")).toBe(false);
  });

  it("treats a rejection as final and never sends it again (SPEC §11.5)", async () => {
    const { open, server, clock } = setup();
    const a = open("CHPS-001");
    const h = open("HC-001");
    const e = issue();
    a.record(e);
    await a.step();
    // The referrer may not acknowledge: NOT_AUTHORISED.
    const ack = buildFollowUp(stateAfter([e]), { type: "ACKNOWLEDGE", signer: "CHPS-001" }, keyOf("CHPS-001")).event;
    a.record(ack);
    await a.step();
    expect(a.entryFor(ack.eventId)).toMatchObject({ state: "REJECTED", reasonCode: "NOT_AUTHORISED" });
    const before = server.requests;
    clock.now += 60_000;
    await a.step();
    expect(server.requests).toBe(before);
    void h;
  });

  it("sends later events of a referral after an earlier one is rejected, and the rules decide each (O-Q2)", async () => {
    const { open, net } = setup();
    const a = open("CHPS-001");
    const h = open("HC-001");
    const e = issue();
    a.record(e);
    await a.step();
    await h.refresh(e.referralId);
    // HC-001 goes offline and records Acknowledge, then Arrival, on its projection...
    net.set(false);
    const s0 = h.project(e.referralId).state!;
    const ack = buildFollowUp(s0, { type: "ACKNOWLEDGE", signer: "HC-001" }, keyOf("HC-001")).event;
    h.record(ack);
    const arrival = buildFollowUp(h.project(e.referralId).state!, { type: "ARRIVAL", signer: "HC-001" }, keyOf("HC-001")).event;
    h.record(arrival);
    expect(h.project(e.referralId).state!.status).toBe("ARRIVED");
    // ...while the referrer corrects the issue and nothing else changes; HC-001 reconnects.
    net.set(true);
    await h.step();
    await h.step();
    expect(h.entryFor(ack.eventId)!.state).toBe("COMMITTED");
    expect(h.entryFor(arrival.eventId)!.state).toBe("COMMITTED");

    // A conflicting case: HC-001 records Counter-referral while offline, but its own earlier event is rejected
    // first; the later event is still sent and gets its own reason code.
    const bad = buildFollowUp(stateAfter([e]), { type: "DECLINE", signer: "HC-001", reason: "NO_CAPACITY" }, keyOf("HC-001")).event;
    h.record(bad); // describes a state that no longer holds: rejected
    const later = buildFollowUp(h.project(e.referralId).state!, { type: "COUNTER_REFERRAL", signer: "HC-001" }, keyOf("HC-001")).event;
    h.record(later);
    await h.step();
    await h.step();
    expect(h.entryFor(bad.eventId)).toMatchObject({ state: "REJECTED", reasonCode: "INVALID_TRANSITION" });
    expect(h.entryFor(later.eventId)!.state).toBe("COMMITTED");
  });
});

describe("answers the client must not trust", () => {
  it("an unsigned answer (accept or reject) leaves the event unsettled, as an anomaly", async () => {
    const server = new MemoryServer({ registry, key: baselineKey, unsigned: true });
    const { open } = setup({ server });
    const a = open("CHPS-001");
    const e = issue();
    a.record(e);
    await a.step();
    expect(a.entryFor(e.eventId)!.state).toBe("SUBMITTED");
    expect(a.journal().filter((j) => j.kind === "ANOMALY")).toHaveLength(1);
    // An unsigned REJECTION is not trusted either: a forged "rejected" must not make a facility give up an event.
    const self = issue("CHPS-001", "CHPS-001"); // the rules reject this (a facility cannot refer to itself)
    a.record(self);
    await a.step();
    expect(a.entryFor(self.eventId)!.state).toBe("SUBMITTED");
    expect(a.journal().filter((j) => j.kind === "ANOMALY")).toHaveLength(2);
  });

  it("a receipt that does not verify leaves the event unsettled", async () => {
    const server = new MemoryServer({ registry, key: baselineKey, badReceipts: true });
    const { open } = setup({ server });
    const a = open("CHPS-001");
    const e = issue();
    a.record(e);
    await a.step();
    expect(a.entryFor(e.eventId)!.state).toBe("SUBMITTED");
    expect(a.journal().find((j) => j.kind === "ANOMALY")?.detail).toMatch(/UNVERIFIED_RECEIPT/);
  });
});

describe("retries and failover (steps 5 and 6)", () => {
  it("backs off 200, 400, 800, 1600 ms, then 2000 ms at the cap, without giving up (O-Q3, O-Q4)", async () => {
    const { open, net, clock } = setup();
    net.set(false);
    const a = open("CHPS-001");
    const e = issue();
    a.record(e);
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const sentAt = clock.now;
      await a.step();
      const q = a.entryFor(e.eventId)!;
      waits.push(q.nextAttemptAt - sentAt);
      clock.now = q.nextAttemptAt;
    }
    expect(waits).toEqual([200, 400, 800, 1600, 2000, 2000, 2000]);
    expect(a.entryFor(e.eventId)!.state).toBe("SUBMITTED");
    net.set(true);
    await a.step();
    expect(a.entryFor(e.eventId)!.state).toBe("COMMITTED");
  });

  it("fails over to the next target after 2 consecutive transient failures, and records it", async () => {
    const server = new MemoryServer({ registry, key: baselineKey });
    const refusing = new MemoryServer({ registry, key: baselineKey, unavailable: true });
    const routed: Transport = {
      request: (t: Target, id: ClientIdentity, m: "GET" | "POST", p: string, b?: unknown): Promise<TransportAnswer> => {
        if (t.name === "own-down") return Promise.reject(new NetworkDown());
        if (t.name === "own-refusing") return refusing.request(t, id, m, p, b);
        return server.request(t, id, m, p, b);
      },
    };
    for (const first of ["own-down", "own-refusing"]) {
      const { open, clock } = setup({ server });
      const a = open("CHPS-001", {
        transport: routed,
        targets: [
          { ...TARGET, name: first },
          { ...TARGET, name: "other" },
        ],
      });
      const e = issue();
      a.record(e);
      await a.step();
      clock.now += 10_000;
      await a.step(); // second failure: failover
      expect(a.journal().find((j) => j.kind === "FAILOVER")?.detail).toBe(`${first} -> other`);
      await a.step(); // no wait after a failover
      expect(a.entryFor(e.eventId)!.state).toBe("COMMITTED");
      a.close();
    }
  });
});

describe("offline knowledge and measures", () => {
  it("projects a referral from the last history read plus the facility's own unfinished events", async () => {
    const { open, net } = setup();
    const a = open("CHPS-001");
    const h = open("HC-001");
    const e = issue();
    a.record(e);
    await a.step();
    expect(h.project(e.referralId).state).toBeUndefined();
    await h.refresh(e.referralId);
    net.set(false);
    const ack = buildFollowUp(h.project(e.referralId).state!, { type: "ACKNOWLEDGE", signer: "HC-001" }, keyOf("HC-001")).event;
    h.record(ack);
    expect(h.project(e.referralId).state).toMatchObject({ status: "ACKNOWLEDGED", toFacility: "HC-001" });
    await expect(h.refresh(e.referralId)).rejects.toThrow(/unreachable/);
  });

  it("derives time from reconnection to empty queue, and rejections by reason", async () => {
    const { open, net, clock } = setup();
    const a = open("CHPS-001");
    net.set(false);
    clock.now += 1_000;
    const events = [issue(), issue(), issue("CHPS-001", "CHPS-001")]; // the last refers to itself: rejected
    for (const e of events) a.record(e);
    await a.step();
    clock.now += 5_000;
    net.set(true);
    const back = clock.now;
    clock.now += 2_000;
    await a.step();
    const m = measures(a.journal(), a.queue());
    expect(m.reconnections).toEqual([{ at: back, queueLength: 3, timeToEmptyMs: 2_000 }]);
    expect(m.committed).toBe(2);
    expect(m.rejectionsByReason).toEqual({ INVALID_TRANSITION: 1 });
    expect(m.transientFailures).toBe(3);
  });
});
