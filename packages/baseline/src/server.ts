// The baseline service: shared API v1 (SPEC.md Section 7) over one custodian's PostgreSQL database.
//
// - Every /v1 request must be signed by a registered facility or reader (decision C9); the signer may differ from
//   the event's signer (a relay may submit on a facility's behalf: the event signature is what counts).
// - Every response, errors included, is signed with the baseline's key and bound to the request signature.
// - Reads apply the shared read rules and record a signed access event in the same transaction (B-Q5).

import {
  canonicalJson,
  canRead,
  HEADERS,
  HTTP_STATUS,
  parseEvent,
  registryIdSchema,
  signAccessEvent,
  signResponse,
  signedExportManifestSchema,
  SYSTEM_IDS,
  ulidSchema,
  verifyRequest,
  type ApiErrorCode,
  type Registry,
  type RegistryEntry,
} from "@referral/common";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type pg from "pg";
import { ulid } from "ulid";
import { z } from "zod";
import type { Exporter } from "./exporter.ts";
import { applyFault, faultRequestSchema, noFaults, type FaultState } from "./faults.ts";
import { Store } from "./store.ts";

declare module "fastify" {
  interface FastifyRequest {
    caller: RegistryEntry | null;
    rawBody: Uint8Array | null;
  }
}

export const HISTORY_DEFAULT_LIMIT = 100;
export const HISTORY_MAX_LIMIT = 1000;

export interface BaselineOptions {
  store: Store;
  registry: Registry;
  key: Uint8Array;
  exporter: Exporter;
  /** ACCESS_LOGGING (docs/plans/M2.md Section 4); default on. Off exists only for E2's with/without comparison. */
  accessLogging: boolean;
  /** Present only when FAULTS_ENABLED=true. */
  faults?: { ownerPool: pg.Pool; adminToken: string; state: { current: FaultState } };
  /** Present only when EXPORT_MODE=manual: POST /admin/export triggers an export at a given (simulated) time. */
  manualExport?: { adminToken: string };
  requestToleranceMs?: number;
}

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  constructor(code: ApiErrorCode, detail: string) {
    super(detail);
    this.code = code;
  }
}

const sendError = (reply: FastifyReply, code: ApiErrorCode, detail: string) => reply.code(HTTP_STATUS[code]).send({ error: { code, detail } });

const empty = new Uint8Array();

export function createBaselineApp(o: BaselineOptions): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  const faults = o.faults?.state ?? { current: noFaults() };

  // Keep every body as raw bytes: the request signature covers them exactly.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  app.decorateRequest("caller", null);
  app.decorateRequest("rawBody", null); // set for every request in preHandler

  // Fault hooks that act before anything else: withdrawal and refusal. Admin routes are never affected.
  app.addHook("onRequest", async (req, reply) => {
    if (req.url.startsWith("/admin/")) return;
    const f = faults.current;
    if (f.stopped) {
      reply.hijack();
      req.raw.socket.destroy();
      return;
    }
    const signer = req.headers[HEADERS.signer];
    if (f.refuse !== null && typeof signer === "string" && f.refuse.facilities.has(signer)) {
      if (f.refuse.mode === "ignore") {
        reply.hijack(); // never answered: the client waits until it times out
        return;
      }
      return sendError(reply, "UNAVAILABLE", "refused");
    }
  });

  // Authenticate every /v1 request (decision C9).
  app.addHook("preHandler", async (req, reply) => {
    req.rawBody = Buffer.isBuffer(req.body) ? new Uint8Array(req.body) : empty;
    if (!req.url.startsWith("/v1/")) return;
    const signer = req.headers[HEADERS.signer];
    const timestamp = req.headers[HEADERS.timestamp];
    const signature = req.headers[HEADERS.signature];
    if (typeof signer !== "string" || typeof timestamp !== "string" || typeof signature !== "string") {
      return sendError(reply, "UNAUTHENTICATED", "missing x-signer, x-timestamp or x-signature");
    }
    const entry = o.registry.get(signer);
    if (entry === undefined) return sendError(reply, "UNAUTHENTICATED", `${signer} is not registered`);
    const check = verifyRequest({ method: req.method, path: req.url, body: req.rawBody ?? empty, timestamp }, signature, entry.publicKey, Date.now(), o.requestToleranceMs);
    if (!check.ok) return sendError(reply, "UNAUTHENTICATED", `request ${check.reason}`);
    req.caller = entry;
  });

  // Sign every response, bound to the request it answers.
  app.addHook("onSend", async (req, reply, payload) => {
    const body = typeof payload === "string" ? new TextEncoder().encode(payload) : Buffer.isBuffer(payload) ? new Uint8Array(payload) : empty;
    const timestamp = new Date().toISOString();
    const sig = req.headers[HEADERS.signature];
    reply.header(HEADERS.servedBy, SYSTEM_IDS.baseline);
    reply.header(HEADERS.timestamp, timestamp);
    reply.header(HEADERS.signature, signResponse({ status: reply.statusCode, body, timestamp, requestSignature: typeof sig === "string" ? sig : "" }, o.key));
    return payload;
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return sendError(reply, err.code, err.message);
    const status = (err as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) return sendError(reply, "INVALID_REQUEST", (err as Error).message);
    console.error(err);
    return sendError(reply, "UNAVAILABLE", "internal error");
  });

  app.setNotFoundHandler((_req, reply) => sendError(reply, "NOT_FOUND", "no such route"));

  const caller = (req: FastifyRequest): RegistryEntry => req.caller!;

  /** Build the signed access event for a read of one referral, or none when access logging is off. */
  const accessFor = (req: FastifyRequest, referralIds: Iterable<string>) => {
    if (!o.accessLogging) return [];
    const reader = caller(req);
    const timestamp = new Date().toISOString();
    return [...referralIds].map((referralId) => {
      const access = { accessId: ulid(), referralId, reader: reader.id, readerMember: reader.member, path: req.url.slice(0, 256), timestamp };
      return { accessId: access.accessId, referralId, signedText: canonicalJson(signAccessEvent(access, SYSTEM_IDS.baseline, o.key)) };
    });
  };

  app.get("/health", async () => ({ status: "ok" }));

  app.post("/v1/events", async (req, reply) => {
    let input: unknown;
    try {
      input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(req.rawBody ?? empty));
    } catch {
      return sendError(reply, "INVALID_EVENT", "body is not JSON");
    }
    const parsed = parseEvent(input);
    if (!parsed.ok) return sendError(reply, "INVALID_EVENT", parsed.detail);
    const r = await o.store.submit(parsed.event, o.registry);
    if (r.kind === "REJECTED") return sendError(reply, r.code, r.detail);
    return reply.code(200).send({ eventId: r.eventId, index: r.index, committedAt: r.committedAt, receipt: JSON.parse(r.receiptText), duplicate: r.kind === "DUPLICATE" });
  });

  app.get<{ Params: { eventId: string } }>("/v1/events/:eventId", async (req) => {
    if (!ulidSchema.safeParse(req.params.eventId).success) throw new ApiError("INVALID_REQUEST", "eventId is not a ULID");
    return o.store.readWithAccess(async (c) => {
      const ev = await Store.eventById(c, req.params.eventId);
      if (ev === undefined) throw new ApiError("NOT_FOUND", "no such event");
      const ref = await Store.referral(c, ev.referralId);
      if (ref === undefined || !canRead(caller(req), ref.state)) throw new ApiError("FORBIDDEN", "not a party to this referral");
      return { result: { event: JSON.parse(ev.eventText), index: ev.index }, access: accessFor(req, [ev.referralId]) };
    });
  });

  app.get<{ Params: { referralId: string } }>("/v1/referrals/:referralId/events", async (req) => {
    if (!ulidSchema.safeParse(req.params.referralId).success) throw new ApiError("INVALID_REQUEST", "referralId is not a ULID");
    return o.store.readWithAccess(async (c) => {
      const ref = await Store.referral(c, req.params.referralId);
      if (ref === undefined) throw new ApiError("NOT_FOUND", "no such referral");
      if (!canRead(caller(req), ref.state)) throw new ApiError("FORBIDDEN", "not a party to this referral");
      const events = await Store.referralEvents(c, req.params.referralId);
      return {
        result: { referralId: req.params.referralId, events: events.map((e) => ({ event: JSON.parse(e.eventText), index: e.index })) },
        access: accessFor(req, [req.params.referralId]),
      };
    });
  });

  const listQuery = z.object({ facility: registryIdSchema, role: z.enum(["sent", "received"]) }).strict();
  app.get("/v1/referrals", async (req) => {
    const q = listQuery.safeParse(req.query);
    if (!q.success) throw new ApiError("INVALID_REQUEST", "expected ?facility={id}&role=sent|received");
    const who = caller(req);
    if (who.kind !== "READER" && who.id !== q.data.facility) throw new ApiError("FORBIDDEN", "a facility may list only its own referrals");
    const rows = await o.store.listReferrals(q.data.facility, q.data.role);
    return {
      referrals: rows.map((r) => ({ referralId: r.state.referralId, status: r.state.status, fromFacility: r.state.fromFacility, toFacility: r.state.toFacility, lastIndex: r.lastIndex })),
    };
  });

  const historyQuery = z
    .object({
      from: z.coerce.number().int().nonnegative().default(0),
      limit: z.coerce.number().int().min(1).max(HISTORY_MAX_LIMIT).default(HISTORY_DEFAULT_LIMIT),
    })
    .strict();
  app.get("/v1/history", async (req) => {
    const q = historyQuery.safeParse(req.query);
    if (!q.success) throw new ApiError("INVALID_REQUEST", `expected ?from={index}&limit={1..${HISTORY_MAX_LIMIT}}`);
    // B-Q4: the bulk export of every event is for readers (NHIA) only.
    if (caller(req).kind !== "READER") throw new ApiError("FORBIDDEN", "only a reader may read the full history");
    return o.store.readWithAccess(async (c) => {
      const rows = await Store.history(c, q.data.from, q.data.limit + 1);
      const page = rows.slice(0, q.data.limit);
      const next = rows.length > q.data.limit ? rows[q.data.limit]!.index : null;
      return {
        result: { events: page.map((e) => ({ event: JSON.parse(e.eventText), index: e.index })), next },
        access: accessFor(req, new Set(page.map((e) => e.referralId))), // one per referral returned (B-Q4)
      };
    });
  });

  const accessQuery = z.object({ referralId: ulidSchema }).strict();
  app.get("/v1/access-events", async (req) => {
    const q = accessQuery.safeParse(req.query);
    if (!q.success) throw new ApiError("INVALID_REQUEST", "expected ?referralId={ulid}");
    const ref = await Store.referral(o.store.pool, q.data.referralId);
    if (ref === undefined) throw new ApiError("NOT_FOUND", "no such referral");
    if (!canRead(caller(req), ref.state)) throw new ApiError("FORBIDDEN", "not a party to this referral");
    return { accessEvents: (await o.store.accessEvents(q.data.referralId)).map((t) => JSON.parse(t)) };
  });

  app.get("/v1/checkpoint", async () => {
    const last = await o.store.lastExport();
    return {
      kind: "BASELINE_EXPORT",
      headIndex: await o.store.headIndex(),
      latestExport: last ? signedExportManifestSchema.parse(JSON.parse(last.signedManifest)) : null,
    };
  });

  app.get("/v1/exports", async () => ({ exports: (await o.store.allExports()).map((t) => JSON.parse(t)) }));

  // ---- Admin: present only when enabled -----------------------------------------------------------------
  const adminAuth = (req: FastifyRequest, token: string) => {
    if (req.headers["x-admin-token"] !== token) throw new ApiError("UNAUTHENTICATED", "admin token required");
  };
  const adminBody = (req: FastifyRequest): unknown => {
    try {
      return JSON.parse(new TextDecoder().decode(req.rawBody ?? empty));
    } catch {
      throw new ApiError("INVALID_REQUEST", "body is not JSON");
    }
  };

  if (o.faults !== undefined) {
    const f = o.faults;
    app.post("/admin/fault", async (req) => {
      adminAuth(req, f.adminToken);
      const parsed = faultRequestSchema.safeParse(adminBody(req));
      if (!parsed.success) throw new ApiError("INVALID_REQUEST", parsed.error.message);
      const { state, result } = await applyFault(f.state.current, parsed.data, f.ownerPool);
      f.state.current = state;
      return { hook: parsed.data.hook, ...result };
    });
  }

  if (o.manualExport !== undefined) {
    const token = o.manualExport.adminToken;
    const exportBody = z.object({ at: z.iso.datetime({ offset: false }) }).strict();
    app.post("/admin/export", async (req) => {
      adminAuth(req, token);
      const parsed = exportBody.safeParse(adminBody(req));
      if (!parsed.success) throw new ApiError("INVALID_REQUEST", "expected {at: ISO 8601 UTC time}");
      return o.exporter.exportNow(new Date(parsed.data.at));
    });
  }

  return app;
}
