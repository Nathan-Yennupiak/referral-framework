// The facility client's persistent store (docs/plans/M4.md Section 2; DECISIONS D-022, O-Q1: node:sqlite).
//
// One SQLite file per facility. Every state change is one transaction, written BEFORE the client acts on it:
// in particular an event is marked SUBMITTED before it is sent, so that after a crash at any point its state
// correctly says what may have happened. WAL journal with synchronous=FULL: a committed change survives a crash.

import { DatabaseSync } from "node:sqlite";
import type { Receipt, RejectionCode } from "@referral/common";

export const QUEUE_STATES = ["PENDING", "SUBMITTED", "COMMITTED", "REJECTED"] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

export interface QueueRow {
  seq: number;
  eventId: string;
  referralId: string;
  type: string;
  /** The signed event's canonical JSON: exactly the bytes that are sent, every time. */
  eventText: string;
  state: QueueState;
  reasonCode: RejectionCode | null;
  reasonDetail: string | null;
  receipt: Receipt | null;
  committedIndex: number | null;
  attempts: number;
  transientFailures: number;
  consecutiveFailures: number;
  target: number;
  nextAttemptAt: number;
  createdAt: number;
  settledAt: number | null;
}

/** Journal entry kinds (Section 2.4). Every one carries the queue length (non-final events) after it. */
export const JOURNAL_KINDS = [
  "RECORDED",
  "SEND",
  "COMMITTED",
  "DUPLICATE_ABSORBED",
  "REJECTED",
  "TRANSIENT",
  "ANOMALY",
  "FAILOVER",
  "NETWORK_OFF",
  "NETWORK_ON",
  "QUEUE_EMPTY",
  "OPENED",
] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];

export interface JournalRow {
  id: number;
  at: number;
  kind: JournalKind;
  eventId: string | null;
  detail: string | null;
  queueLength: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS queue (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  referral_id TEXT NOT NULL,
  type TEXT NOT NULL,
  event_text TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'SUBMITTED', 'COMMITTED', 'REJECTED')),
  reason_code TEXT,
  reason_detail TEXT,
  receipt TEXT,
  committed_index INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  transient_failures INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  target INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  CHECK ((state = 'COMMITTED') = (receipt IS NOT NULL)),
  CHECK ((state = 'REJECTED') = (reason_code IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS queue_by_referral ON queue (referral_id, seq);
CREATE TABLE IF NOT EXISTS referrals (
  referral_id TEXT PRIMARY KEY,
  history TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  event_id TEXT,
  detail TEXT,
  queue_length INTEGER NOT NULL
);
`;

type SqlRow = Record<string, unknown>;

function toRow(r: SqlRow): QueueRow {
  return {
    seq: Number(r.seq),
    eventId: String(r.event_id),
    referralId: String(r.referral_id),
    type: String(r.type),
    eventText: String(r.event_text),
    state: r.state as QueueState,
    reasonCode: (r.reason_code as RejectionCode | null) ?? null,
    reasonDetail: (r.reason_detail as string | null) ?? null,
    receipt: r.receipt === null ? null : (JSON.parse(String(r.receipt)) as Receipt),
    committedIndex: r.committed_index === null ? null : Number(r.committed_index),
    attempts: Number(r.attempts),
    transientFailures: Number(r.transient_failures),
    consecutiveFailures: Number(r.consecutive_failures),
    target: Number(r.target),
    nextAttemptAt: Number(r.next_attempt_at),
    createdAt: Number(r.created_at),
    settledAt: r.settled_at === null ? null : Number(r.settled_at),
  };
}

export class ClientStore {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(path: string, facilityId: string) {
    this.db = new DatabaseSync(path, { timeout: 5_000 });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    this.db.exec(SCHEMA);
    const owner = this.db.prepare("SELECT value FROM meta WHERE key = 'facility'").get() as SqlRow | undefined;
    if (owner === undefined) this.db.prepare("INSERT INTO meta (key, value) VALUES ('facility', ?)").run(facilityId);
    else if (owner.value !== facilityId) {
      this.db.close();
      throw new Error(`this queue file belongs to ${String(owner.value)}, not ${facilityId}`);
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }

  /** Run `fn` in one transaction (BEGIN IMMEDIATE ... COMMIT). */
  tx<T>(fn: () => T): T {
    if (this.closed) throw new Error("client store is closed");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  queueLength(): number {
    const r = this.db.prepare("SELECT count(*) AS n FROM queue WHERE state IN ('PENDING', 'SUBMITTED')").get() as SqlRow;
    return Number(r.n);
  }

  journal(at: number, kind: JournalKind, eventId: string | null, detail: string | null): void {
    this.db
      .prepare("INSERT INTO journal (at, kind, event_id, detail, queue_length) VALUES (?, ?, ?, ?, ?)")
      .run(at, kind, eventId, detail, this.queueLength());
  }

  insert(e: { eventId: string; referralId: string; type: string; eventText: string; createdAt: number }): void {
    this.db
      .prepare("INSERT INTO queue (event_id, referral_id, type, event_text, state, created_at) VALUES (?, ?, ?, ?, 'PENDING', ?)")
      .run(e.eventId, e.referralId, e.type, e.eventText, e.createdAt);
  }

  byEventId(eventId: string): QueueRow | undefined {
    const r = this.db.prepare("SELECT * FROM queue WHERE event_id = ?").get(eventId) as SqlRow | undefined;
    return r === undefined ? undefined : toRow(r);
  }

  all(): QueueRow[] {
    return (this.db.prepare("SELECT * FROM queue ORDER BY seq").all() as SqlRow[]).map(toRow);
  }

  forReferral(referralId: string): QueueRow[] {
    return (this.db.prepare("SELECT * FROM queue WHERE referral_id = ? ORDER BY seq").all(referralId) as SqlRow[]).map(toRow);
  }

  /**
   * The head of each referral's line: its oldest event that is not final (Section 2.2, step 2). Only these may be
   * sent; the next event of a referral waits until its predecessor is COMMITTED or REJECTED.
   */
  heads(): QueueRow[] {
    const rows = this.db
      .prepare(
        `SELECT q.* FROM queue q
         JOIN (SELECT referral_id, min(seq) AS seq FROM queue WHERE state IN ('PENDING', 'SUBMITTED') GROUP BY referral_id) h
           ON q.seq = h.seq
         ORDER BY q.seq`,
      )
      .all() as SqlRow[];
    return rows.map(toRow);
  }

  markSubmitted(seq: number): void {
    this.db.prepare("UPDATE queue SET state = 'SUBMITTED', attempts = attempts + 1 WHERE seq = ? AND state IN ('PENDING', 'SUBMITTED')").run(seq);
  }

  markCommitted(seq: number, receipt: Receipt, index: number, at: number): void {
    this.db
      .prepare(
        "UPDATE queue SET state = 'COMMITTED', receipt = ?, committed_index = ?, settled_at = ?, consecutive_failures = 0 WHERE seq = ? AND state = 'SUBMITTED'",
      )
      .run(JSON.stringify(receipt), index, at, seq);
  }

  markRejected(seq: number, code: RejectionCode, detail: string, at: number): void {
    this.db
      .prepare("UPDATE queue SET state = 'REJECTED', reason_code = ?, reason_detail = ?, settled_at = ?, consecutive_failures = 0 WHERE seq = ? AND state = 'SUBMITTED'")
      .run(code, detail, at, seq);
  }

  markTransient(seq: number, consecutive: number, target: number, nextAttemptAt: number): void {
    this.db
      .prepare("UPDATE queue SET transient_failures = transient_failures + 1, consecutive_failures = ?, target = ?, next_attempt_at = ? WHERE seq = ?")
      .run(consecutive, target, nextAttemptAt, seq);
  }

  saveHistory(referralId: string, historyJson: string, at: number): void {
    this.db
      .prepare("INSERT INTO referrals (referral_id, history, fetched_at) VALUES (?, ?, ?) ON CONFLICT (referral_id) DO UPDATE SET history = excluded.history, fetched_at = excluded.fetched_at")
      .run(referralId, historyJson, at);
  }

  history(referralId: string): string | undefined {
    const r = this.db.prepare("SELECT history FROM referrals WHERE referral_id = ?").get(referralId) as SqlRow | undefined;
    return r === undefined ? undefined : String(r.history);
  }

  journalRows(): JournalRow[] {
    return (this.db.prepare("SELECT * FROM journal ORDER BY id").all() as SqlRow[]).map((r) => ({
      id: Number(r.id),
      at: Number(r.at),
      kind: r.kind as JournalKind,
      eventId: (r.event_id as string | null) ?? null,
      detail: (r.detail as string | null) ?? null,
      queueLength: Number(r.queue_length),
    }));
  }
}
