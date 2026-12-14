// Baseline storage: every database operation, as the restricted application role (referral_app).
//
// A write is one transaction (docs/plans/M2.md Section 2):
//   1. lock the referral's state row (SELECT ... FOR UPDATE)   -> writes to one referral are serialised
//   2. look up any stored event with the same eventId          -> idempotency
//   3. decide(...) from common/                                 -> the shared lifecycle rules, unchanged
//   4. take the global advisory lock; index = max(idx) + 1      -> gapless index (B-Q3), commits in index order
//   5. insert the event and its signed receipt; update the state
// A unique-key race (two first ISSUEs of one referral, or two copies of one event) rolls back and retries;
// the retry then sees the committed row and answers DUPLICATE or a rejection, never a second commit.

import {
  buildRegistry,
  canonicalJson,
  decide,
  registryEntrySchema,
  signBaselineReceipt,
  utf8ToBytes,
  type ReferralState,
  type Registry,
  type RejectionCode,
  type SignedEvent,
} from "@referral/common";
import pg from "pg";

const EVENT_INDEX_LOCK = 1;
const ACCESS_INDEX_LOCK = 2;
const MAX_RETRIES = 5;

export interface StoredEvent {
  index: number;
  eventText: string;
  referralId: string;
}

export type SubmitResult =
  | { kind: "COMMITTED" | "DUPLICATE"; eventId: string; index: number; committedAt: string; receiptText: string }
  | { kind: "REJECTED"; code: RejectionCode; detail: string };

export interface ReferralRow {
  state: ReferralState;
  lastIndex: number;
}

export class Store {
  readonly pool: pg.Pool;
  readonly key: Uint8Array;

  constructor(pool: pg.Pool, baselineKey: Uint8Array) {
    this.pool = pool;
    this.key = baselineKey;
  }

  async loadRegistry(): Promise<Registry> {
    const r = await this.pool.query<{ entry: string }>("SELECT entry FROM registry ORDER BY id");
    return buildRegistry(r.rows.map((row) => registryEntrySchema.parse(JSON.parse(row.entry))));
  }

  /** Submit one schema-valid signed event (SPEC.md Sections 8 and 9). */
  async submit(event: SignedEvent, registry: Registry): Promise<SubmitResult> {
    const text = canonicalJson(event);
    for (let attempt = 0; ; attempt++) {
      const c = await this.pool.connect();
      try {
        await c.query("BEGIN");
        const st = await c.query<{ state_text: string }>("SELECT state_text FROM referral_state WHERE referral_id = $1 FOR UPDATE", [event.referralId]);
        const state = st.rows[0] ? (JSON.parse(st.rows[0].state_text) as ReferralState) : undefined;
        const prior = await c.query<{ event_text: string; receipt_text: string; idx: string; committed_at: Date }>(
          "SELECT event_text, receipt_text, idx, committed_at FROM events WHERE event_id = $1",
          [event.eventId],
        );
        const stored = prior.rows[0];
        const d = decide(event, state, stored ? utf8ToBytes(stored.event_text) : undefined, registry);
        if (d.kind === "REJECTED") {
          await c.query("ROLLBACK");
          return { kind: "REJECTED", code: d.code, detail: d.detail };
        }
        if (d.kind === "DUPLICATE") {
          await c.query("COMMIT");
          return { kind: "DUPLICATE", eventId: event.eventId, index: Number(stored!.idx), committedAt: stored!.committed_at.toISOString(), receiptText: stored!.receipt_text };
        }
        await c.query("SELECT pg_advisory_xact_lock($1)", [EVENT_INDEX_LOCK]);
        const next = await c.query<{ idx: string; now: Date }>("SELECT coalesce(max(idx), -1) + 1 AS idx, clock_timestamp() AS now FROM events");
        const index = Number(next.rows[0]!.idx);
        const committedAt = next.rows[0]!.now.toISOString();
        const receipt = signBaselineReceipt({ kind: "BASELINE_ACK", eventId: event.eventId, index, committedAt }, this.key);
        const receiptText = canonicalJson(receipt);
        await c.query(
          "INSERT INTO events (idx, event_id, referral_id, event_text, receipt_text, committed_at) VALUES ($1, $2, $3, $4, $5, $6)",
          [index, event.eventId, event.referralId, text, receiptText, committedAt],
        );
        const s = d.state;
        const params = [s.referralId, JSON.stringify(s), s.fromFacility, s.toFacility, s.receivers, s.status, index];
        if (state === undefined) {
          await c.query(
            "INSERT INTO referral_state (referral_id, state_text, from_facility, to_facility, receivers, status, last_idx) VALUES ($1, $2, $3, $4, $5, $6, $7)",
            params,
          );
        } else {
          await c.query(
            "UPDATE referral_state SET state_text = $2, from_facility = $3, to_facility = $4, receivers = $5, status = $6, last_idx = $7 WHERE referral_id = $1",
            params,
          );
        }
        await c.query("COMMIT");
        return { kind: "COMMITTED", eventId: event.eventId, index, committedAt, receiptText };
      } catch (err) {
        await c.query("ROLLBACK").catch(() => undefined);
        const code = (err as { code?: string }).code;
        if ((code === "23505" || code === "40001" || code === "40P01") && attempt < MAX_RETRIES) continue;
        throw err;
      } finally {
        c.release();
      }
    }
  }

  /**
   * Run a read and record its access events in the same transaction (B-Q5).
   * `read` returns the result plus the access events to record (already signed).
   */
  async readWithAccess<T>(read: (c: pg.PoolClient) => Promise<{ result: T; access: { accessId: string; referralId: string; signedText: string }[] }>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const { result, access } = await read(c);
      if (access.length > 0) {
        await c.query("SELECT pg_advisory_xact_lock($1)", [ACCESS_INDEX_LOCK]);
        const next = await c.query<{ idx: string }>("SELECT coalesce(max(access_idx), -1) + 1 AS idx FROM access_events");
        let idx = Number(next.rows[0]!.idx);
        for (const a of access) {
          await c.query(
            "INSERT INTO access_events (access_idx, access_id, referral_id, signed_text, recorded_at) VALUES ($1, $2, $3, $4, clock_timestamp())",
            [idx++, a.accessId, a.referralId, a.signedText],
          );
        }
      }
      await c.query("COMMIT");
      return result;
    } catch (err) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  static async eventById(c: pg.PoolClient | pg.Pool, eventId: string): Promise<StoredEvent | undefined> {
    const r = await c.query<{ idx: string; event_text: string; referral_id: string }>("SELECT idx, event_text, referral_id FROM events WHERE event_id = $1", [eventId]);
    const row = r.rows[0];
    return row ? { index: Number(row.idx), eventText: row.event_text, referralId: row.referral_id } : undefined;
  }

  static async referral(c: pg.PoolClient | pg.Pool, referralId: string): Promise<ReferralRow | undefined> {
    const r = await c.query<{ state_text: string; last_idx: string }>("SELECT state_text, last_idx FROM referral_state WHERE referral_id = $1", [referralId]);
    const row = r.rows[0];
    return row ? { state: JSON.parse(row.state_text) as ReferralState, lastIndex: Number(row.last_idx) } : undefined;
  }

  static async referralEvents(c: pg.PoolClient | pg.Pool, referralId: string): Promise<StoredEvent[]> {
    const r = await c.query<{ idx: string; event_text: string; referral_id: string }>(
      "SELECT idx, event_text, referral_id FROM events WHERE referral_id = $1 ORDER BY idx",
      [referralId],
    );
    return r.rows.map((row) => ({ index: Number(row.idx), eventText: row.event_text, referralId: row.referral_id }));
  }

  static async history(c: pg.PoolClient | pg.Pool, from: number, limit: number): Promise<StoredEvent[]> {
    const r = await c.query<{ idx: string; event_text: string; referral_id: string }>(
      "SELECT idx, event_text, referral_id FROM events WHERE idx >= $1 ORDER BY idx LIMIT $2",
      [from, limit],
    );
    return r.rows.map((row) => ({ index: Number(row.idx), eventText: row.event_text, referralId: row.referral_id }));
  }

  async listReferrals(facility: string, role: "sent" | "received"): Promise<ReferralRow[]> {
    const sql =
      role === "sent"
        ? "SELECT state_text, last_idx FROM referral_state WHERE from_facility = $1 ORDER BY last_idx"
        : "SELECT state_text, last_idx FROM referral_state WHERE $1 = ANY (receivers) ORDER BY last_idx";
    const r = await this.pool.query<{ state_text: string; last_idx: string }>(sql, [facility]);
    return r.rows.map((row) => ({ state: JSON.parse(row.state_text) as ReferralState, lastIndex: Number(row.last_idx) }));
  }

  async accessEvents(referralId: string): Promise<string[]> {
    const r = await this.pool.query<{ signed_text: string }>("SELECT signed_text FROM access_events WHERE referral_id = $1 ORDER BY access_idx", [referralId]);
    return r.rows.map((row) => row.signed_text);
  }

  async headIndex(): Promise<number | null> {
    const r = await this.pool.query<{ idx: string | null }>("SELECT max(idx) AS idx FROM events");
    return r.rows[0]!.idx === null ? null : Number(r.rows[0]!.idx);
  }

  // ---- Exports ------------------------------------------------------------------------------------

  async lastExport(): Promise<{ signedManifest: string; toAccessIdx: number; seq: number } | undefined> {
    const r = await this.pool.query<{ signed_manifest: string; to_access_idx: string; export_seq: string }>(
      "SELECT signed_manifest, to_access_idx, export_seq FROM exports ORDER BY export_seq DESC LIMIT 1",
    );
    const row = r.rows[0];
    return row ? { signedManifest: row.signed_manifest, toAccessIdx: Number(row.to_access_idx), seq: Number(row.export_seq) } : undefined;
  }

  async eventsFrom(fromIndex: number, toIndex: number): Promise<{ index: number; eventId: string; eventText: string }[]> {
    const r = await this.pool.query<{ idx: string; event_id: string; event_text: string }>(
      "SELECT idx, event_id, event_text FROM events WHERE idx BETWEEN $1 AND $2 ORDER BY idx",
      [fromIndex, toIndex],
    );
    return r.rows.map((row) => ({ index: Number(row.idx), eventId: row.event_id, eventText: row.event_text }));
  }

  async accessFrom(fromIdx: number): Promise<{ accessIdx: number; signedText: string }[]> {
    const r = await this.pool.query<{ access_idx: string; signed_text: string }>(
      "SELECT access_idx, signed_text FROM access_events WHERE access_idx >= $1 ORDER BY access_idx",
      [fromIdx],
    );
    return r.rows.map((row) => ({ accessIdx: Number(row.access_idx), signedText: row.signed_text }));
  }

  async insertExport(e: { seq: number; exportId: string; signedManifest: string; fromAccessIdx: number; toAccessIdx: number; content: string; createdAt: string }): Promise<void> {
    await this.pool.query(
      "INSERT INTO exports (export_seq, export_id, signed_manifest, from_access_idx, to_access_idx, content_text, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [e.seq, e.exportId, e.signedManifest, e.fromAccessIdx, e.toAccessIdx, e.content, e.createdAt],
    );
  }

  async allExports(): Promise<string[]> {
    const r = await this.pool.query<{ signed_manifest: string }>("SELECT signed_manifest FROM exports ORDER BY export_seq");
    return r.rows.map((row) => row.signed_manifest);
  }

  async undeposited(): Promise<{ exportId: string; signedManifest: string; content: string }[]> {
    const r = await this.pool.query<{ export_id: string; signed_manifest: string; content_text: string }>(
      "SELECT e.export_id, e.signed_manifest, e.content_text FROM exports e LEFT JOIN export_deposits d USING (export_id) WHERE d.export_id IS NULL ORDER BY e.export_seq",
    );
    return r.rows.map((row) => ({ exportId: row.export_id, signedManifest: row.signed_manifest, content: row.content_text }));
  }

  async markDeposited(exportId: string, at: string): Promise<void> {
    await this.pool.query("INSERT INTO export_deposits (export_id, deposited_at) VALUES ($1, $2)", [exportId, at]);
  }
}
