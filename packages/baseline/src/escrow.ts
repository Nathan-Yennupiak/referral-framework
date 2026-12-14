// The escrow store, held by the MINISTRY identity in its own container and volume (docs/plans/M2.md Section 3).
//
// It keeps deposits append-only on disk and checks each one before accepting it (B-Q6):
//   - the manifest matches the schema and its signature verifies with the baseline's key;
//   - previousExportHash links to the last accepted manifest (null for the first), and fromIndex continues
//     the last accepted toIndex (no gap, no overlap);
//   - the content's SHA-256 equals the manifest's contentHash.
// It never overwrites an exportId. Re-depositing identical bytes is accepted (idempotent); anything else is refused.
// Responses are signed with the MINISTRY key, so the copies it returns are attributable.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  canonicalJson,
  exportManifestHash,
  HEADERS,
  sha256Hex,
  signResponse,
  signedExportManifestSchema,
  SYSTEM_IDS,
  utf8ToBytes,
  verifyExportManifest,
} from "@referral/common";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { SignedExportManifest } from "./export-format.ts";

const depositSchema = z.object({ signedManifest: signedExportManifestSchema, content: z.string() }).strict();

export interface EscrowOptions {
  dataDir: string;
  baselinePublicKey: string;
  ministryKey: Uint8Array;
  bodyLimitBytes?: number;
}

export function createEscrowApp(opts: EscrowOptions): FastifyInstance {
  const manifestsFile = join(opts.dataDir, "manifests.ndjson");
  const contentDir = join(opts.dataDir, "content");
  mkdirSync(contentDir, { recursive: true });

  const accepted: SignedExportManifest[] = existsSync(manifestsFile)
    ? readFileSync(manifestsFile, "utf8")
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => signedExportManifestSchema.parse(JSON.parse(l)))
    : [];
  const byId = new Map(accepted.map((m) => [m.manifest.exportId, m]));

  const app = Fastify({ logger: false, bodyLimit: opts.bodyLimitBytes ?? 64 * 1024 * 1024 });

  app.addHook("onSend", async (_req, reply, payload) => {
    const body = typeof payload === "string" ? utf8ToBytes(payload) : Buffer.isBuffer(payload) ? new Uint8Array(payload) : new Uint8Array();
    const timestamp = new Date().toISOString();
    reply.header(HEADERS.servedBy, SYSTEM_IDS.ministry);
    reply.header(HEADERS.timestamp, timestamp);
    reply.header(HEADERS.signature, signResponse({ status: reply.statusCode, body, timestamp, requestSignature: "" }, opts.ministryKey));
    return payload;
  });

  app.get("/health", async () => ({ status: "ok" }));

  app.post("/deposits", async (req, reply) => {
    const parsed = depositSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_DEPOSIT", detail: parsed.error.message } });
    const { signedManifest: m, content } = parsed.data;
    const existing = byId.get(m.manifest.exportId);
    if (existing !== undefined) {
      const same = canonicalJson(existing) === canonicalJson(m) && readFileSync(join(contentDir, `${m.manifest.exportId}.ndjson`), "utf8") === content;
      return same
        ? reply.code(200).send({ status: "ALREADY_HELD", exportId: m.manifest.exportId })
        : reply.code(409).send({ error: { code: "EXPORT_ID_TAKEN", detail: `${m.manifest.exportId} is already held with different content` } });
    }
    if (!verifyExportManifest(m, opts.baselinePublicKey)) {
      return reply.code(422).send({ error: { code: "BAD_SIGNATURE", detail: "manifest signature does not verify with the baseline key" } });
    }
    const last = accepted[accepted.length - 1];
    const expectedPrev = last === undefined ? null : exportManifestHash(last);
    const expectedFrom = last === undefined ? 0 : last.manifest.toIndex + 1;
    if (m.manifest.previousExportHash !== expectedPrev || m.manifest.fromIndex !== expectedFrom) {
      return reply.code(409).send({
        error: { code: "CHAIN_BREAK", detail: `expected previousExportHash ${String(expectedPrev)} and fromIndex ${expectedFrom}` },
      });
    }
    if (sha256Hex(utf8ToBytes(content)) !== m.manifest.contentHash) {
      return reply.code(422).send({ error: { code: "CONTENT_HASH", detail: "content does not match the manifest's contentHash" } });
    }
    // Content first (exclusive create: never overwrite), then the manifest line that makes it count.
    writeFileSync(join(contentDir, `${m.manifest.exportId}.ndjson`), content, { flag: "wx" });
    appendFileSync(manifestsFile, `${canonicalJson(m)}\n`);
    accepted.push(m);
    byId.set(m.manifest.exportId, m);
    return reply.code(201).send({ status: "ACCEPTED", exportId: m.manifest.exportId });
  });

  app.get("/exports", async () => ({ exports: accepted }));

  app.get<{ Params: { exportId: string } }>("/exports/:exportId/content", async (req, reply) => {
    if (!byId.has(req.params.exportId)) return reply.code(404).send({ error: { code: "NOT_FOUND", detail: "no such export" } });
    return reply.type("application/x-ndjson; charset=utf-8").send(readFileSync(join(contentDir, `${req.params.exportId}.ndjson`), "utf8"));
  });

  return app;
}
