// Unit tests of the escrow store (B-Q6), in-process via Fastify inject, on a temporary directory.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveKey, HEADERS, publicKeyOf, signExportManifest, SYSTEM_IDS, utf8ToBytes, verifyResponse } from "@referral/common";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEscrowApp } from "../src/escrow.ts";
import { BASELINE_PUB, buildChain, SEED } from "./chain-fixture.ts";

const MINISTRY_KEY = deriveKey(SEED, SYSTEM_IDS.ministry);
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "escrow-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const app = () => createEscrowApp({ dataDir: dir, baselinePublicKey: BASELINE_PUB, ministryKey: MINISTRY_KEY });
const deposit = (a: ReturnType<typeof app>, signedManifest: unknown, content: string) =>
  a.inject({ method: "POST", url: "/deposits", payload: { signedManifest, content } });

describe("escrow store", () => {
  it("accepts a valid chain in order, stores byte-identical copies, and keeps them across restarts", async () => {
    const c = buildChain();
    const a = app();
    for (const m of c.manifests) expect((await deposit(a, m, c.contents.get(m.manifest.exportId)!)).statusCode).toBe(201);
    await a.close();

    const b = app(); // a restart reads the append-only files back
    const list = await b.inject({ method: "GET", url: "/exports" });
    expect(list.json().exports).toEqual(c.manifests);
    for (const m of c.manifests) {
      const res = await b.inject({ method: "GET", url: `/exports/${m.manifest.exportId}/content` });
      expect(res.body).toBe(c.contents.get(m.manifest.exportId));
    }
    // The next link must continue from the reloaded state: re-depositing the first is idempotent, not a fork.
    expect((await deposit(b, c.manifests[0], c.contents.get(c.manifests[0]!.manifest.exportId)!)).statusCode).toBe(200);
  });

  it("signs every response with the MINISTRY key", async () => {
    const res = await app().inject({ method: "GET", url: "/exports" });
    expect(res.headers[HEADERS.servedBy]).toBe("MINISTRY");
    const ok = verifyResponse(
      { status: res.statusCode, body: utf8ToBytes(res.body), timestamp: String(res.headers[HEADERS.timestamp]), requestSignature: "" },
      String(res.headers[HEADERS.signature]),
      publicKeyOf(MINISTRY_KEY),
    );
    expect(ok).toBe(true);
  });

  it("refuses a manifest whose signature does not verify", async () => {
    const c = buildChain();
    const m = c.manifests[0]!;
    const forged = signExportManifest(m.manifest, deriveKey(SEED + 1, SYSTEM_IDS.baseline));
    const res = await deposit(app(), forged, c.contents.get(m.manifest.exportId)!);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("BAD_SIGNATURE");
  });

  it("refuses a deposit that does not link to the last accepted manifest", async () => {
    const c = buildChain();
    const a = app();
    await deposit(a, c.manifests[0], c.contents.get(c.manifests[0]!.manifest.exportId)!);
    const skip = c.manifests[2]!; // skips export 1
    const res = await deposit(a, skip, c.contents.get(skip.manifest.exportId)!);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("CHAIN_BREAK");
  });

  it("refuses content that does not match the manifest's hash", async () => {
    const c = buildChain();
    const m = c.manifests[0]!;
    const res = await deposit(app(), m, `${c.contents.get(m.manifest.exportId)!}x`);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("CONTENT_HASH");
  });

  it("never overwrites an exportId", async () => {
    const c = buildChain();
    const a = app();
    const m = c.manifests[0]!;
    await deposit(a, m, c.contents.get(m.manifest.exportId)!);
    const res = await deposit(a, m, `${c.contents.get(m.manifest.exportId)!} `);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("EXPORT_ID_TAKEN");
  });
});
