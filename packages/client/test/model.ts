// The client's property test (SPEC.md Section 11; docs/plans/M4.md Section 5), written once and run against any
// serving system: the in-memory server (unit, many runs) and the real baseline (integration, the acceptance run).
//
// Each run: four facilities, each with its own client, SQLite file and network switch, perform a random sequence
// of commands: record events (valid ones, and ones that conflict because another facility acted meanwhile), go
// offline and online, crash mid-submission, lose answers, let time pass. Then everyone reconnects and drains.
//
// Checked against WHAT THE SERVING SYSTEM HOLDS, not what the clients believe:
//   1. every recorded event is COMMITTED or REJECTED, every REJECTED one with a shared rejection code;
//   2. every COMMITTED event is in the record exactly once, byte-identical, at its receipt's index; no REJECTED
//      event is in the record; every event in the record is COMMITTED in its facility's queue;
//   3. per referral, one client's committed events are in the record in the order they were recorded;
//   4. duplicates absorbed match the answers the test caused to be lost.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { canonicalJson, REJECTION_CODES, type Registry, type SignedEvent, type Urgency } from "@referral/common";
import { buildFollowUp, buildIssue, FOLLOW_UP_TYPES, type FollowUpType } from "../src/build.ts";
import { FacilityClient, type ClientConfig } from "../src/client.ts";
import { NetworkSwitch, type Target, type Transport } from "../src/transport.ts";
import { FaultyTransport } from "./faulty.ts";

export const FACILITIES = ["CHPS-001", "HC-001", "DH-001", "CHPS-002"] as const;
const REDIRECT_POOL = ["HC-001", "DH-001", "DH-002", "TH-001", "CHPS-001"];
const REASONS: Record<string, string[]> = {
  REDIRECT: ["NO_BED", "NO_SPECIALIST"],
  DECLINE: ["NO_CAPACITY", "OUT_OF_SCOPE"],
  CORRECTION: ["WRONG_URGENCY", "ENTERED_IN_ERROR"],
};

const fac = fc.integer({ min: 0, max: FACILITIES.length - 1 });
export type Command =
  | { k: "issue"; f: number; t: number; urgency: Urgency }
  | { k: "act"; f: number; r: number; type: FollowUpType; pick: number }
  | { k: "refresh"; f: number; r: number }
  | { k: "net"; f: number; on: boolean }
  | { k: "step"; f: number }
  | { k: "crash"; f: number; point: "hang-before" | "hang-after" }
  | { k: "lose"; f: number }
  | { k: "drop"; f: number }
  | { k: "tick"; ms: number };

export const commandArb = (maxTickMs: number): fc.Arbitrary<Command> =>
  fc.oneof(
    { weight: 5, arbitrary: fc.record({ k: fc.constant("issue" as const), f: fac, t: fac, urgency: fc.constantFrom<Urgency>("ROUTINE", "URGENT", "EMERGENCY") }) },
    { weight: 8, arbitrary: fc.record({ k: fc.constant("act" as const), f: fac, r: fc.nat(), type: fc.constantFrom(...FOLLOW_UP_TYPES), pick: fc.nat() }) },
    { weight: 2, arbitrary: fc.record({ k: fc.constant("refresh" as const), f: fac, r: fc.nat() }) },
    { weight: 3, arbitrary: fc.record({ k: fc.constant("net" as const), f: fac, on: fc.boolean() }) },
    { weight: 6, arbitrary: fc.record({ k: fc.constant("step" as const), f: fac }) },
    { weight: 2, arbitrary: fc.record({ k: fc.constant("crash" as const), f: fac, point: fc.constantFrom("hang-before" as const, "hang-after" as const) }) },
    { weight: 2, arbitrary: fc.record({ k: fc.constant("lose" as const), f: fac }) },
    { weight: 2, arbitrary: fc.record({ k: fc.constant("drop" as const), f: fac }) },
    { weight: 2, arbitrary: fc.record({ k: fc.constant("tick" as const), ms: fc.integer({ min: 0, max: maxTickMs }) }) },
  );

export interface World {
  /** The serving system, as a transport (in-memory, or HTTP to the real baseline). */
  server: Transport;
  targets: Target[];
  registry: Registry;
  keyOf: (id: string) => Uint8Array;
  clock: () => number;
  /** Let time pass: simulated (advance the clock) or real (sleep). */
  advance: (ms: number) => Promise<void>;
  /** What the serving system holds: every committed event, with its index and canonical text. */
  truth: () => Promise<{ eventId: string; index: number; text: string }[]>;
  config?: Partial<ClientConfig>;
  /** Exact duplicate check (property 4). Needs every in-flight answer settled at a crash: true in memory. */
  exactDuplicates: boolean;
  /** How many drain rounds to allow at the end before declaring failure. */
  maxDrainRounds: number;
}

export interface RunReport {
  recorded: number;
  committed: number;
  rejected: number;
  crashes: number;
  lostAnswers: number;
  duplicatesAbsorbed: number;
  offlineToggles: number;
  rejectionsByReason: Record<string, number>;
}

const settle = () => new Promise<void>((r) => setImmediate(r));

export async function runModel(world: World, commands: readonly Command[]): Promise<RunReport> {
  const dir = mkdtempSync(join(tmpdir(), "client-model-"));
  const switches = FACILITIES.map(() => new NetworkSwitch(world.server, world.clock));
  const faulty = switches.map((s) => new FaultyTransport(s));
  const open = (i: number) =>
    new FacilityClient({
      facilityId: FACILITIES[i]!,
      key: world.keyOf(FACILITIES[i]!),
      dbPath: join(dir, `${FACILITIES[i]}.sqlite`),
      targets: world.targets,
      // Faults sit inside the switch: a crash or lost answer can only happen to a request that left the facility.
      transport: faulty[i]!,
      network: switches[i]!,
      registry: world.registry,
      clock: world.clock,
      ...(world.config ? { config: world.config } : {}),
    });
  const clients = FACILITIES.map((_, i) => open(i));
  const referrals: string[] = [];
  const report: RunReport = { recorded: 0, committed: 0, rejected: 0, crashes: 0, lostAnswers: 0, duplicatesAbsorbed: 0, offlineToggles: 0, rejectionsByReason: {} };

  try {
    for (const c of commands) {
      switch (c.k) {
        case "issue": {
          const from = FACILITIES[c.f]!;
          const built = buildIssue({ from, to: FACILITIES[c.t]!, urgency: c.urgency, referralReason: "TRAUMA" }, world.keyOf(from), new Date(world.clock()));
          clients[c.f]!.record(built.event);
          referrals.push(built.event.referralId);
          report.recorded += 1;
          break;
        }
        case "act": {
          if (referrals.length === 0) break;
          const client = clients[c.f]!;
          const referralId = referrals[c.r % referrals.length]!;
          let { state } = client.project(referralId);
          if (state === undefined && switches[c.f]!.online) {
            await client.refresh(referralId).catch(() => undefined);
            state = client.project(referralId).state;
          }
          if (state === undefined) break;
          const signer = FACILITIES[c.f]!;
          const reasons = REASONS[c.type];
          const event: SignedEvent = buildFollowUp(
            state,
            {
              type: c.type,
              signer,
              redirectTo: REDIRECT_POOL[c.pick % REDIRECT_POOL.length]!,
              corrects: state.history[c.pick % state.history.length]!.eventId,
              reason: reasons ? reasons[c.pick % reasons.length]! : null,
            },
            world.keyOf(signer),
            new Date(world.clock()),
          ).event;
          client.record(event);
          report.recorded += 1;
          break;
        }
        case "refresh": {
          if (referrals.length === 0 || !switches[c.f]!.online) break;
          await clients[c.f]!.refresh(referrals[c.r % referrals.length]!).catch(() => undefined);
          break;
        }
        case "net":
          if (switches[c.f]!.online !== c.on) report.offlineToggles += 1;
          switches[c.f]!.set(c.on);
          break;
        case "step":
          await clients[c.f]!.step();
          break;
        case "lose":
        case "drop": {
          faulty[c.f]!.arm(c.k);
          await clients[c.f]!.step();
          faulty[c.f]!.disarm();
          break;
        }
        case "crash": {
          // Start a delivery that hangs at the chosen point, then abandon the client and reopen its file.
          faulty[c.f]!.arm(c.point);
          const pass = clients[c.f]!.step();
          await Promise.race([faulty[c.f]!.fired, pass]);
          faulty[c.f]!.disarm();
          await settle(); // let any other in-flight answers of the same pass arrive (or not) before the crash
          clients[c.f]!.close();
          clients[c.f] = open(c.f);
          report.crashes += 1;
          break;
        }
        case "tick":
          await world.advance(c.ms);
          break;
      }
    }

    // Reconnect everyone and drain every queue.
    for (const s of switches) s.set(true);
    for (const f of faulty) f.disarm();
    let rounds = 0;
    while (clients.some((c) => c.queueLength() > 0)) {
      if (++rounds > world.maxDrainRounds) {
        throw new Error(`queues did not drain: ${clients.map((c) => `${c.facilityId}=${c.queueLength()}`).join(", ")}`);
      }
      await Promise.all(clients.map((c) => c.step()));
      if (clients.some((c) => c.queueLength() > 0)) await world.advance(world.config?.backoffCapMs ?? 2_500);
    }

    // ---- the properties, against the serving system's record --------------------------------------------------
    const truth = await world.truth();
    const inRecord = new Map<string, { index: number; text: string }[]>();
    for (const t of truth) inRecord.set(t.eventId, [...(inRecord.get(t.eventId) ?? []), t]);
    const committedIds = new Set<string>();
    const absorbed = new Set<string>();
    const lost = new Set<string>();
    for (const [i, client] of clients.entries()) {
      for (const id of faulty[i]!.lostCommits) lost.add(id);
      for (const j of client.journal()) if (j.kind === "DUPLICATE_ABSORBED" && j.eventId) absorbed.add(j.eventId);
      const queue = client.queue();
      for (const q of queue) {
        // Property 1.
        if (q.state !== "COMMITTED" && q.state !== "REJECTED") throw new Error(`${q.eventId} ended ${q.state}`);
        const copies = inRecord.get(q.eventId) ?? [];
        if (q.state === "REJECTED") {
          if (q.reasonCode === null || !(REJECTION_CODES as readonly string[]).includes(q.reasonCode)) throw new Error(`${q.eventId} rejected without a shared code`);
          if (copies.length > 0) throw new Error(`${q.eventId} is REJECTED in the queue but in the record`);
          report.rejected += 1;
          report.rejectionsByReason[q.reasonCode] = (report.rejectionsByReason[q.reasonCode] ?? 0) + 1;
        } else {
          // Property 2.
          if (copies.length !== 1) throw new Error(`${q.eventId} is in the record ${copies.length} times`);
          if (copies[0]!.index !== q.committedIndex) throw new Error(`${q.eventId}: receipt index ${q.committedIndex}, record index ${copies[0]!.index}`);
          if (canonicalJson(JSON.parse(copies[0]!.text)) !== canonicalJson(q.event)) throw new Error(`${q.eventId}: the record holds different content`);
          committedIds.add(q.eventId);
          report.committed += 1;
        }
      }
      // Property 3: per referral, recording order = record order.
      const byReferral = new Map<string, number[]>();
      for (const q of queue) if (q.state === "COMMITTED") byReferral.set(q.referralId, [...(byReferral.get(q.referralId) ?? []), q.committedIndex!]);
      for (const [referralId, indexes] of byReferral) {
        for (let k = 1; k < indexes.length; k++) {
          if (indexes[k]! <= indexes[k - 1]!) throw new Error(`${client.facilityId}: order not preserved in referral ${referralId}: ${indexes.join(",")}`);
        }
      }
    }
    for (const t of truth) if (!committedIds.has(t.eventId)) throw new Error(`${t.eventId} is in the record but no queue has it COMMITTED`);
    // Property 4.
    for (const id of lost) if (!absorbed.has(id)) throw new Error(`answer for ${id} was lost but no duplicate was absorbed`);
    if (world.exactDuplicates) for (const id of absorbed) if (!lost.has(id)) throw new Error(`duplicate absorbed for ${id} without a lost answer`);
    report.duplicatesAbsorbed = absorbed.size;
    report.lostAnswers = lost.size;
    return report;
  } finally {
    for (const c of clients) c.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
