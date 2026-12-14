// The escrow exporter (docs/plans/M2.md Section 3). Builds one export at a time from everything committed since
// the previous export, stores the signed manifest in `exports`, then deposits every not-yet-deposited export in
// the MINISTRY escrow store. A failed deposit is retried at the next export; it never blocks the chain.

import { canonicalJson, exportManifestHash, sha256Hex, signExportManifest, signedExportManifestSchema, utf8ToBytes } from "@referral/common";
import { ulid } from "ulid";
import { buildContent, type SignedExportManifest } from "./export-format.ts";
import type { Store } from "./store.ts";

export interface ExporterOptions {
  store: Store;
  key: Uint8Array;
  escrowUrl: string | null;
  /** Fault hook (selective-export): eventIds to leave out of future exports. */
  omitted: () => ReadonlySet<string>;
  log?: (msg: string) => void;
}

export interface ExportOutcome {
  signedManifest: SignedExportManifest;
  deposited: string[];
  depositErrors: string[];
}

export class Exporter {
  readonly opts: ExporterOptions;
  #running: Promise<unknown> = Promise.resolve();

  constructor(opts: ExporterOptions) {
    this.opts = opts;
  }

  /** Run one export as of `at` (the real clock, or a simulated hour boundary in manual mode). Serialised. */
  exportNow(at: Date): Promise<ExportOutcome> {
    const run = this.#running.then(() => this.#export(at));
    this.#running = run.catch(() => undefined);
    return run;
  }

  async #export(at: Date): Promise<ExportOutcome> {
    const { store } = this.opts;
    const last = await store.lastExport();
    const lastManifest = last ? signedExportManifestSchema.parse(JSON.parse(last.signedManifest)) : null;
    const fromIndex = lastManifest ? lastManifest.manifest.toIndex + 1 : 0;
    const fromAccessIndex = last ? last.toAccessIdx + 1 : 0;

    // The index is gapless and assigned in commit order under a lock (store.ts), so everything up to the
    // current maximum is committed: reading max() gives a stable prefix.
    const head = await store.headIndex();
    const toIndex = head === null || head < fromIndex ? fromIndex - 1 : head;
    const omitted = this.opts.omitted();
    const events = (await store.eventsFrom(fromIndex, toIndex)).filter((e) => !omitted.has(e.eventId));
    const access = await store.accessFrom(fromAccessIndex);
    const toAccessIndex = access.length > 0 ? access[access.length - 1]!.accessIdx : fromAccessIndex - 1;

    const exportId = ulid(at.getTime());
    const content = buildContent(
      { exportId, fromIndex, toIndex, fromAccessIndex, toAccessIndex },
      events.map((e) => ({ index: e.index, text: e.eventText })),
      access.map((a) => ({ accessIndex: a.accessIdx, text: a.signedText })),
    );
    const signedManifest = signExportManifest(
      {
        exportId,
        fromIndex,
        toIndex,
        count: events.length,
        contentHash: sha256Hex(utf8ToBytes(content)),
        previousExportHash: lastManifest ? exportManifestHash(lastManifest) : null,
        createdAt: at.toISOString(),
      },
      this.opts.key,
    );
    await store.insertExport({
      seq: last ? last.seq + 1 : 0,
      exportId,
      signedManifest: canonicalJson(signedManifest),
      fromAccessIdx: fromAccessIndex,
      toAccessIdx: toAccessIndex,
      content,
      createdAt: at.toISOString(),
    });
    const { deposited, errors } = await this.depositPending();
    return { signedManifest, deposited, depositErrors: errors };
  }

  /** Deposit, in order, every export the escrow store has not yet accepted. Stops at the first failure. */
  async depositPending(): Promise<{ deposited: string[]; errors: string[] }> {
    const deposited: string[] = [];
    const errors: string[] = [];
    if (this.opts.escrowUrl === null) return { deposited, errors: ["no escrow store configured"] };
    for (const p of await this.opts.store.undeposited()) {
      try {
        const res = await fetch(new URL("/deposits", this.opts.escrowUrl), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ signedManifest: JSON.parse(p.signedManifest), content: p.content }),
          signal: AbortSignal.timeout(30_000),
        });
        if (res.status !== 200 && res.status !== 201) {
          errors.push(`${p.exportId}: escrow answered ${res.status} ${await res.text()}`);
          break;
        }
        await this.opts.store.markDeposited(p.exportId, new Date().toISOString());
        deposited.push(p.exportId);
      } catch (err) {
        errors.push(`${p.exportId}: ${(err as Error).message}`);
        break;
      }
    }
    for (const e of errors) this.opts.log?.(`escrow deposit failed: ${e}`);
    return { deposited, errors };
  }
}
