// The offline facility client (SPEC.md Section 11; the protocol is docs/plans/M4.md Section 2 and
// docs/ARCHITECTURE.md Section 9).
//
//   record(event)  signs (or accepts the facility's signed event) and stores it PENDING. Needs no network (R7).
//   step()         sends the head of each referral's line (oldest unfinished event), up to `parallelism` at once.
//   run()/stop()   keeps stepping in the background.
//   refresh(id)    reads a referral's history (a read: the serving system records an access event, R8) and keeps
//                  it, so the facility can build correct events while offline.
//   project(id)    the referral as this facility believes it is: last history read plus its own unfinished events,
//                  replayed through the shared rules.
//
// Decisions (D-022): rejected events are final and never retried; transient failures are retried without a time
// limit, with capped backoff; later events of a referral are sent even if an earlier one was rejected, and the shared
// rules decide each one.

import {
  canonicalJson,
  decide,
  eventCanonicalBytes,
  parseEvent,
  publicKeyOf,
  referralEventsResponseSchema,
  REJECTION_CODES,
  signEvent,
  submitEventResponseSchema,
  verifyBaselineReceipt,
  verifyEventSignature,
  errorResponseSchema,
  type ClientIdentity,
  type Receipt,
  type ReferralState,
  type Registry,
  type RejectionCode,
  type SignedEvent,
  type UnsignedEvent,
} from "@referral/common";
import { ClientStore, type JournalKind, type QueueRow } from "./store.ts";
import type { NetworkSwitch, Target, Transport } from "./transport.ts";

/** Retry and parallelism settings (CONFIG; values approved as O-Q4, DECISIONS D-022). */
export interface ClientConfig {
  backoffInitialMs: number;
  backoffCapMs: number;
  /** Relative jitter: each wait is multiplied by a factor in [1 - jitter, 1 + jitter]. */
  jitter: number;
  /** Consecutive transient failures on one target before moving the event to the next target. */
  failoverAfter: number;
  /** Referrals sent in parallel. */
  parallelism: number;
  requestTimeoutMs: number;
}

export const DEFAULT_CLIENT_CONFIG: Readonly<ClientConfig> = {
  backoffInitialMs: 200,
  backoffCapMs: 2_000,
  jitter: 0.2,
  failoverAfter: 2,
  parallelism: 4,
  requestTimeoutMs: 10_000,
};

export interface ClientOptions {
  facilityId: string;
  key: Uint8Array;
  /** SQLite file of this facility's queue (created if missing). */
  dbPath: string;
  /** Ordered: the facility's own member's gateway (or the baseline) first. */
  targets: readonly Target[];
  transport: Transport;
  /** The simulated connectivity switch, if any: its changes are journaled (Section 3). */
  network?: NetworkSwitch;
  /** Facility registry, for projecting a referral's state with the shared rules. */
  registry: Registry;
  config?: Partial<ClientConfig>;
  /** Clock (ms). Tests use a simulated clock. */
  clock?: () => number;
  /** Random numbers in [0, 1), for jitter. */
  random?: () => number;
}

export interface QueueEntry extends Omit<QueueRow, "eventText"> {
  event: SignedEvent;
}

export class ClientApiError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(status: number, code: string, detail: string) {
    super(detail);
    this.status = status;
    this.code = code;
  }
}

const REJECTIONS = new Set<string>(REJECTION_CODES);

export class FacilityClient {
  readonly facilityId: string;
  readonly config: Readonly<ClientConfig>;
  private readonly key: Uint8Array;
  private readonly publicKey: string;
  private readonly identity: ClientIdentity;
  private readonly store: ClientStore;
  private readonly targets: readonly Target[];
  private readonly transport: Transport;
  private readonly registry: Registry;
  private readonly clock: () => number;
  private readonly random: () => number;
  private readonly inFlight = new Set<number>();
  private readonly unsubscribe: (() => void) | undefined;
  private running = false;
  private wake: (() => void) | undefined;
  private loop: Promise<void> | undefined;

  constructor(o: ClientOptions) {
    if (o.targets.length === 0) throw new Error("the client needs at least one target");
    this.facilityId = o.facilityId;
    this.key = o.key;
    this.publicKey = publicKeyOf(o.key);
    this.identity = { id: o.facilityId, key: o.key };
    this.targets = o.targets;
    this.transport = o.transport;
    this.registry = o.registry;
    this.config = { ...DEFAULT_CLIENT_CONFIG, ...o.config };
    this.clock = o.clock ?? Date.now;
    this.random = o.random ?? Math.random;
    this.store = new ClientStore(o.dbPath, o.facilityId);
    this.store.tx(() => this.store.journal(this.clock(), "OPENED", null, null));
    this.unsubscribe = o.network?.onChange((online, at) => {
      if (this.store.isClosed) return;
      this.store.tx(() => this.store.journal(at, online ? "NETWORK_ON" : "NETWORK_OFF", null, null));
      this.wake?.();
    });
  }

  // ------------------------------------------------------------------------------------------------ recording

  /** Sign an event with this facility's key and queue it. */
  recordUnsigned(event: UnsignedEvent): SignedEvent {
    const signed = signEvent(event, this.key);
    this.record(signed);
    return signed;
  }

  /**
   * Queue a signed event (step 1). Works offline. The event must pass the shared schema and be signed by this
   * facility. Recording the same event again is a no-op; a different event under the same eventId is refused.
   */
  record(event: SignedEvent): QueueEntry {
    const parsed = parseEvent(event);
    if (!parsed.ok) throw new Error(`event does not pass the shared schema: ${parsed.detail}`);
    if (event.signer !== this.facilityId) throw new Error(`this client signs for ${this.facilityId}, not ${event.signer}`);
    if (!verifyEventSignature(event, this.publicKey)) throw new Error("the event's signature does not verify with this facility's key");
    const text = new TextDecoder().decode(eventCanonicalBytes(event));
    const existing = this.store.byEventId(event.eventId);
    if (existing !== undefined) {
      if (existing.eventText !== text) throw new Error(`eventId ${event.eventId} is already queued with different content`);
      return this.entry(existing);
    }
    this.store.tx(() => {
      this.store.insert({ eventId: event.eventId, referralId: event.referralId, type: event.type, eventText: text, createdAt: this.clock() });
      this.store.journal(this.clock(), "RECORDED", event.eventId, event.type);
    });
    this.wake?.();
    return this.entry(this.store.byEventId(event.eventId)!);
  }

  // ------------------------------------------------------------------------------------------------ delivery

  /**
   * One pass (steps 2 to 6): send every referral's head-of-line event whose backoff has expired, up to
   * `parallelism` at once, and wait for the answers. Returns how many were sent.
   */
  async step(): Promise<number> {
    if (this.store.isClosed) return 0;
    const now = this.clock();
    const due = this.store
      .heads()
      .filter((r) => r.nextAttemptAt <= now && !this.inFlight.has(r.seq))
      .slice(0, Math.max(0, this.config.parallelism - this.inFlight.size));
    await Promise.all(due.map((r) => this.send(r)));
    return due.length;
  }

  /** Keep delivering in the background until stop(). */
  run(): void {
    if (this.running) return;
    this.running = true;
    this.loop = (async () => {
      while (this.running && !this.store.isClosed) {
        await this.step();
        if (!this.running || this.store.isClosed) break;
        const waiting = this.store.heads().filter((r) => !this.inFlight.has(r.seq));
        const next = waiting.length === 0 ? 1_000 : Math.max(0, Math.min(...waiting.map((r) => r.nextAttemptAt)) - this.clock());
        if (next > 0) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, Math.min(next, 1_000));
            this.wake = () => {
              clearTimeout(t);
              resolve();
            };
          });
          this.wake = undefined;
        }
      }
    })();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
  }

  /** Wait until an event is final, or until `timeoutMs` passes. Returns its entry either way. */
  async waitSettled(eventId: string, timeoutMs: number): Promise<QueueEntry | undefined> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const row = this.store.isClosed ? undefined : this.store.byEventId(eventId);
      if (row === undefined || row.state === "COMMITTED" || row.state === "REJECTED" || Date.now() >= end) {
        return row === undefined ? undefined : this.entry(row);
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  private async send(row: QueueRow): Promise<void> {
    this.inFlight.add(row.seq);
    try {
      const target = this.targets[row.target % this.targets.length]!;
      // Mark SUBMITTED before sending: after a crash from here on, the event may or may not have arrived.
      this.store.tx(() => {
        this.store.markSubmitted(row.seq);
        this.store.journal(this.clock(), "SEND", row.eventId, target.name);
      });
      let answer;
      try {
        answer = await this.transport.request(target, this.identity, "POST", "/v1/events", JSON.parse(row.eventText));
      } catch (err) {
        return this.transient(row, "TRANSIENT", `no answer from ${target.name}: ${(err as Error).message}`);
      }
      if (this.store.isClosed) return; // the client was closed (or crashed) while waiting
      this.classify(row, target, answer.status, answer.body, answer.signatureValid);
    } finally {
      this.inFlight.delete(row.seq);
    }
  }

  /** Step 4: decide what an answer means. */
  private classify(row: QueueRow, target: Target, status: number, body: unknown, signatureValid: boolean | null): void {
    if (signatureValid !== true) {
      return this.transient(row, "ANOMALY", `answer from ${target.name} (status ${status}) is not signed by it`);
    }
    if (status === 200) {
      const ok = submitEventResponseSchema.safeParse(body);
      if (!ok.success || ok.data.eventId !== row.eventId) {
        return this.transient(row, "ANOMALY", `unexpected answer from ${target.name}`);
      }
      const receipt = ok.data.receipt;
      if (!this.receiptValid(receipt, row.eventId, ok.data.index, target)) {
        return this.transient(row, "ANOMALY", `UNVERIFIED_RECEIPT from ${target.name}`);
      }
      const now = this.clock();
      this.store.tx(() => {
        this.store.markCommitted(row.seq, receipt, ok.data.index, now);
        this.store.journal(now, "COMMITTED", row.eventId, `index ${ok.data.index}`);
        if (ok.data.duplicate) this.store.journal(now, "DUPLICATE_ABSORBED", row.eventId, null);
        this.noteEmpty(now);
      });
      return;
    }
    const err = errorResponseSchema.safeParse(body);
    if (err.success && REJECTIONS.has(err.data.error.code)) {
      const now = this.clock();
      const code = err.data.error.code as RejectionCode;
      this.store.tx(() => {
        this.store.markRejected(row.seq, code, err.data.error.detail, now);
        this.store.journal(now, "REJECTED", row.eventId, code);
        this.noteEmpty(now);
      });
      return;
    }
    if (status === 503 || (err.success && err.data.error.code === "UNAVAILABLE")) {
      return this.transient(row, "TRANSIENT", `${target.name} unavailable (${status})`);
    }
    return this.transient(row, "ANOMALY", `${target.name} answered ${status}${err.success ? ` ${err.data.error.code}` : ""}`);
  }

  private receiptValid(r: Receipt, eventId: string, index: number, target: Target): boolean {
    if (r.eventId !== eventId) return false;
    if (r.kind === "BASELINE_ACK") return r.index === index && verifyBaselineReceipt(r, target.serverPublicKey);
    // A Fabric receipt is a transaction id and block position; the gateway's response signature covers it.
    return true;
  }

  /** Steps 5 and 6: count the failure, back off, and fail over after `failoverAfter` in a row. */
  private transient(row: QueueRow, kind: JournalKind, detail: string): void {
    if (this.store.isClosed) return;
    const now = this.clock();
    let consecutive = row.consecutiveFailures + 1;
    let target = row.target;
    let failover: string | undefined;
    if (consecutive >= this.config.failoverAfter && this.targets.length > 1) {
      const from = this.targets[target % this.targets.length]!.name;
      target = (target + 1) % this.targets.length;
      failover = `${from} -> ${this.targets[target]!.name}`;
      consecutive = 0;
    }
    const base = Math.min(this.config.backoffCapMs, this.config.backoffInitialMs * 2 ** row.consecutiveFailures);
    const wait = failover === undefined ? Math.round(base * (1 + this.config.jitter * (2 * this.random() - 1))) : 0;
    this.store.tx(() => {
      this.store.markTransient(row.seq, consecutive, target, now + wait);
      this.store.journal(now, kind, row.eventId, detail);
      if (failover !== undefined) this.store.journal(now, "FAILOVER", row.eventId, failover);
    });
  }

  private noteEmpty(at: number): void {
    if (this.store.queueLength() === 0) this.store.journal(at, "QUEUE_EMPTY", null, null);
  }

  // ------------------------------------------------------------------------------------------------ reading

  /**
   * Read a referral's history from the serving system and keep it (Section 2.3). Tries each target in order.
   * Throws ClientApiError for an answer that is an error (for example FORBIDDEN), or the last network error.
   */
  async refresh(referralId: string): Promise<{ event: SignedEvent; index: number }[]> {
    let lastError: unknown;
    for (const target of this.targets) {
      let answer;
      try {
        answer = await this.transport.request(target, this.identity, "GET", `/v1/referrals/${referralId}/events`);
      } catch (err) {
        lastError = err;
        continue;
      }
      if (answer.signatureValid !== true) {
        lastError = new ClientApiError(502, "UNVERIFIED_RESPONSE", `${target.name}'s answer is not signed by it`);
        continue;
      }
      if (answer.status !== 200) {
        const e = errorResponseSchema.safeParse(answer.body);
        throw new ClientApiError(answer.status, e.success ? e.data.error.code : "UNAVAILABLE", e.success ? e.data.error.detail : `status ${answer.status}`);
      }
      const history = referralEventsResponseSchema.parse(answer.body).events;
      if (!this.store.isClosed) this.store.saveHistory(referralId, canonicalJson(history), this.clock());
      return history;
    }
    throw lastError;
  }

  /** The last history read for a referral, if any. */
  knownHistory(referralId: string): { event: SignedEvent; index: number }[] | undefined {
    const text = this.store.history(referralId);
    return text === undefined ? undefined : (JSON.parse(text) as { event: SignedEvent; index: number }[]);
  }

  /**
   * The referral as this facility believes it is: the last history read, plus this facility's committed events not
   * yet in it (by committed index), plus its unfinished events (in recording order), replayed through the shared
   * rules. Events the rules would not accept are left out of the projection (the serving system will decide them).
   */
  project(referralId: string): { state: ReferralState | undefined; events: SignedEvent[] } {
    const cached = this.knownHistory(referralId) ?? [];
    const known = new Set(cached.map((e) => e.event.eventId));
    const own = this.store.forReferral(referralId);
    const committed = own
      .filter((r) => r.state === "COMMITTED" && !known.has(r.eventId))
      .map((r) => ({ event: JSON.parse(r.eventText) as SignedEvent, index: r.committedIndex! }));
    const base = [...cached, ...committed].sort((a, b) => a.index - b.index).map((e) => e.event);
    const unfinished = own.filter((r) => r.state === "PENDING" || r.state === "SUBMITTED").map((r) => JSON.parse(r.eventText) as SignedEvent);
    let state: ReferralState | undefined;
    const events: SignedEvent[] = [];
    for (const e of [...base, ...unfinished]) {
      const d = decide(e, state, undefined, this.registry);
      if (d.kind === "ACCEPTED") {
        state = d.state;
        events.push(e);
      }
    }
    return { state, events };
  }

  // ------------------------------------------------------------------------------------------------ inspection

  queue(): QueueEntry[] {
    return this.store.all().map((r) => this.entry(r));
  }

  entryFor(eventId: string): QueueEntry | undefined {
    const r = this.store.byEventId(eventId);
    return r === undefined ? undefined : this.entry(r);
  }

  receipt(eventId: string): Receipt | undefined {
    return this.store.byEventId(eventId)?.receipt ?? undefined;
  }

  queueLength(): number {
    return this.store.queueLength();
  }

  journal() {
    return this.store.journalRows();
  }

  get isClosed(): boolean {
    return this.store.isClosed;
  }

  /** Close the queue file. Anything in flight is abandoned, exactly as in a crash; nothing is lost. */
  close(): void {
    this.running = false;
    this.wake?.();
    this.unsubscribe?.();
    this.store.close();
  }

  private entry(r: QueueRow): QueueEntry {
    const { eventText, ...rest } = r;
    return { ...rest, event: JSON.parse(eventText) as SignedEvent };
  }
}
