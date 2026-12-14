// A real crash (docs/plans/M4.md Section 4): a child process delivers a queue to the baseline and is killed with
// SIGKILL part-way through; a new process on the same file finishes. The three properties are then checked against
// what the baseline holds.

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Stack } from "@referral/baseline/testing/stack";
import { buildFollowUp, buildIssue } from "../../src/build.ts";
import { FacilityClient } from "../../src/client.ts";
import { NetworkSwitch } from "../../src/transport.ts";
import { keyOf, registry } from "../fixtures.ts";
import { httpTransport, nextIndex, recordFrom, startBaseline, targetsFor } from "./baseline-world.ts";

const CHILD = join(dirname(fileURLToPath(import.meta.url)), "drain-child.ts");
let stack: Stack;
let dir: string;

beforeAll(async () => {
  stack = await startBaseline("referral-it-client-kill");
  dir = mkdtempSync(join(tmpdir(), "client-kill-"));
}, 600_000);
afterAll(() => {
  stack?.down();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const startChild = (db: string): ChildProcess =>
  spawn(process.execPath, [CHILD, db, "CHPS-001", stack.baseUrl, stack.baselinePublicKey], { stdio: ["ignore", "pipe", "inherit"] });

const exited = (c: ChildProcess) => new Promise<number | null>((r) => c.on("exit", (code) => r(code)));

function states(db: string): Record<string, number> {
  const d = new DatabaseSync(db, { readOnly: true });
  try {
    const rows = d.prepare("SELECT state, count(*) AS n FROM queue GROUP BY state").all() as { state: string; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.state, Number(r.n)]));
  } finally {
    d.close();
  }
}

describe("a real crash mid-delivery", () => {
  it("loses nothing, commits nothing twice and keeps per-referral order after SIGKILL", async () => {
    const db = join(dir, "CHPS-001.sqlite");
    const from = await nextIndex(stack);

    // Record 60 referrals offline, each with two corrections queued behind its ISSUE (order matters).
    const net = new NetworkSwitch(httpTransport());
    net.set(false);
    const client = new FacilityClient({ facilityId: "CHPS-001", key: keyOf("CHPS-001"), dbPath: db, targets: targetsFor(stack), transport: net, network: net, registry });
    for (let i = 0; i < 60; i++) {
      const issue = buildIssue({ from: "CHPS-001", to: "HC-001", urgency: "URGENT", referralReason: "TRAUMA" }, keyOf("CHPS-001")).event;
      client.record(issue);
      const s = client.project(issue.referralId).state!;
      for (const reason of ["WRONG_URGENCY", "ENTERED_IN_ERROR"]) {
        client.record(buildFollowUp(s, { type: "CORRECTION", signer: "CHPS-001", corrects: issue.eventId, reason }, keyOf("CHPS-001")).event);
      }
    }
    client.close();
    expect(states(db)).toEqual({ PENDING: 180 });

    // Deliver in a child process, and kill it hard once some events are committed.
    const first = startChild(db);
    const firstExit = exited(first);
    for (;;) {
      const s = states(db);
      if ((s.COMMITTED ?? 0) >= 30) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    first.kill("SIGKILL");
    expect(await firstExit).not.toBe(0);
    const atKill = states(db);
    expect(atKill.COMMITTED ?? 0).toBeLessThan(180);

    // A new process on the same file finishes the job.
    const second = startChild(db);
    let out = "";
    second.stdout!.on("data", (d) => (out += String(d)));
    expect(await exited(second)).toBe(0);
    expect(out).toContain("DRAINED");

    // Check against the record.
    const reopened = new FacilityClient({ facilityId: "CHPS-001", key: keyOf("CHPS-001"), dbPath: db, targets: targetsFor(stack), transport: httpTransport(), registry });
    const queue = reopened.queue();
    const record = await recordFrom(stack, from);
    reopened.close();
    expect(queue.every((q) => q.state === "COMMITTED")).toBe(true);
    expect(record).toHaveLength(180);
    const byId = new Map(record.map((r) => [r.eventId, r]));
    for (const q of queue) expect(byId.get(q.eventId)?.index).toBe(q.committedIndex);
    const perReferral = new Map<string, number[]>();
    for (const q of queue) perReferral.set(q.referralId, [...(perReferral.get(q.referralId) ?? []), q.committedIndex!]);
    for (const idx of perReferral.values()) expect(idx).toEqual([...idx].sort((a, b) => a - b));
    console.log(`SIGKILL test: at the kill ${JSON.stringify(atKill)}; after restart all 180 committed, each once, in order`);
  }, 300_000);
});
