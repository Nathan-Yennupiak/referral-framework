// What the console keeps on disk: the receipts it received and the synthetic documents it hashed into events.
// One JSON file each, rewritten atomically (write, then rename). The offline client (M4) takes over receipts.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { receiptSchema, type Receipt } from "@referral/common";
import { z } from "zod";
import type { SyntheticDocument } from "./events.ts";

const receiptsFileSchema = z.record(z.string(), receiptSchema);

export class ConsoleStore {
  private readonly dir: string;
  private readonly receipts: Map<string, Receipt>;
  private readonly documents: Map<string, SyntheticDocument>;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.receipts = new Map(Object.entries(receiptsFileSchema.parse(this.read("receipts.json"))));
    this.documents = new Map(Object.entries(this.read("documents.json") as Record<string, SyntheticDocument>));
  }

  receipt(eventId: string): Receipt | undefined {
    return this.receipts.get(eventId);
  }

  allReceipts(): ReadonlyMap<string, Receipt> {
    return this.receipts;
  }

  addReceipt(r: Receipt): void {
    this.receipts.set(r.eventId, r);
    this.write("receipts.json", Object.fromEntries(this.receipts));
  }

  addDocument(hash: string, doc: SyntheticDocument): void {
    this.documents.set(hash, doc);
    this.write("documents.json", Object.fromEntries(this.documents));
  }

  document(hash: string): SyntheticDocument | undefined {
    return this.documents.get(hash);
  }

  private read(name: string): unknown {
    const path = join(this.dir, name);
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  }

  private write(name: string, value: unknown): void {
    const path = join(this.dir, name);
    writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 1));
    renameSync(`${path}.tmp`, path);
  }
}
