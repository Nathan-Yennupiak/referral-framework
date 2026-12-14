// The synthetic documents the console hashed into events (D-020), kept in one JSON file, rewritten atomically.
// Receipts are kept by each facility's offline client since M4 (docs/plans/M4.md Section 6).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SyntheticDocument } from "@referral/client";

export class ConsoleStore {
  private readonly dir: string;
  private readonly documents: Map<string, SyntheticDocument>;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "documents.json");
    this.documents = new Map(Object.entries(existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, SyntheticDocument>) : {}));
  }

  addDocument(hash: string, doc: SyntheticDocument): void {
    this.documents.set(hash, doc);
    const path = join(this.dir, "documents.json");
    writeFileSync(`${path}.tmp`, JSON.stringify(Object.fromEntries(this.documents), null, 1));
    renameSync(`${path}.tmp`, path);
  }

  document(hash: string): SyntheticDocument | undefined {
    return this.documents.get(hash);
  }
}
