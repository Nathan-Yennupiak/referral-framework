// One-shot init container: load the facility registry into the database, as the OWNER (the application role may
// only read it). Idempotent: an entry already present must be identical, or init fails.
//   node src/init.ts <registry.json>

import { readFileSync } from "node:fs";
import { canonicalJson, registryFileSchema, type RegistryEntry } from "@referral/common";
import pg from "pg";
import { env } from "./env.ts";

export async function loadRegistry(owner: pg.Pool | pg.Client, entries: readonly RegistryEntry[]): Promise<{ inserted: number; present: number }> {
  let inserted = 0;
  let present = 0;
  for (const e of entries) {
    const text = canonicalJson(e);
    const r = await owner.query("INSERT INTO registry (id, entry) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [e.id, text]);
    if (r.rowCount === 1) {
      inserted++;
      continue;
    }
    const cur = await owner.query<{ entry: string }>("SELECT entry FROM registry WHERE id = $1", [e.id]);
    if (cur.rows[0]?.entry !== text) throw new Error(`registry entry ${e.id} already exists with different content`);
    present++;
  }
  return { inserted, present };
}

if (import.meta.main) {
  const file = process.argv[2];
  if (file === undefined) throw new Error("usage: node src/init.ts <registry.json>");
  const registry = registryFileSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const client = new pg.Client({ connectionString: env("OWNER_DATABASE_URL") });
  await client.connect();
  const r = await loadRegistry(client, registry.entries);
  await client.end();
  console.error(`registry: ${r.inserted} inserted, ${r.present} already present`);
}
