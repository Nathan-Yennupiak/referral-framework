// The console backend (docs/plans/M3.md Section 4). The browser sends plain JSON naming the acting identity; this
// backend builds and signs events and API v1 requests as that identity, talks to the serving system only through the
// shared API, and returns what it answered. It is a demonstration tool: not a measured component (SPEC.md Section 13).
//
// No user accounts: SPEC.md Section 13 allows no authentication beyond the facility switcher, and the backend is
// published only on 127.0.0.1.

import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import {
  accessEventsResponseSchema,
  ApiClient,
  errorResponseSchema,
  listReferralsResponseSchema,
  referralEventsResponseSchema,
  registryIdSchema,
  replayHistory,
  submitEventResponseSchema,
  ulidSchema,
  URGENCIES,
  verifyAccessEvent,
  verifyBaselineReceipt,
  type ApiResponse,
  type SignedEvent,
} from "@referral/common";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import { allowedActions } from "./actions.ts";
import { runChecks } from "./checks.ts";
import { buildFollowUp, buildIssue, FOLLOW_UP_TYPES, type Built } from "./events.ts";
import { identityInfo, type Demo } from "./identities.ts";
import type { ConsoleStore } from "./receipts.ts";

export interface ConsoleOptions {
  demo: Demo;
  store: ConsoleStore;
  /** Base URL of the serving system (the baseline in M3). */
  systemUrl: string;
  systemName: string;
  /** Built web pages; omitted in tests. */
  webDir?: string;
  logger?: boolean;
}

class ConsoleError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, detail: string) {
    super(detail);
    this.status = status;
    this.code = code;
  }
}

const bad = (detail: string) => new ConsoleError(400, "INVALID_REQUEST", detail);

export async function createConsoleApp(o: ConsoleOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: o.logger ?? false });
  const { demo, store } = o;
  const base = new ApiClient({ baseUrl: o.systemUrl, serverPublicKey: demo.serverPublicKey, timeoutMs: 15_000 });

  const clientFor = (id: string): ApiClient => {
    const key = demo.keys.get(id);
    if (key === undefined || !demo.registry.has(id)) throw bad(`unknown identity ${id}`);
    return base.as({ id, key });
  };

  /** Call the serving system; turn its error answers and network failures into ConsoleErrors. */
  const call = async <T>(p: Promise<ApiResponse<T>>): Promise<ApiResponse<T>> => {
    let res: ApiResponse<T>;
    try {
      res = await p;
    } catch (err) {
      throw new ConsoleError(502, "UNAVAILABLE", `the ${o.systemName} did not answer: ${(err as Error).message}`);
    }
    if (res.status >= 400) {
      const e = errorResponseSchema.safeParse(res.body);
      throw new ConsoleError(res.status, e.success ? e.data.error.code : "UNAVAILABLE", e.success ? e.data.error.detail : res.text.slice(0, 200));
    }
    return res;
  };

  const fetchHistory = async (as: string, referralId: string) => {
    const res = await call(clientFor(as).request("GET", `/v1/referrals/${referralId}/events`));
    return { res, body: referralEventsResponseSchema.parse(res.body) };
  };

  app.setErrorHandler((err: unknown, _req, reply: FastifyReply) => {
    if (err instanceof ConsoleError) return reply.code(err.status).send({ error: { code: err.code, detail: err.message } });
    if (err instanceof z.ZodError) return reply.code(502).send({ error: { code: "UNAVAILABLE", detail: `unexpected answer: ${err.message}` } });
    const e = err as { statusCode?: number; message?: string };
    if (typeof e.statusCode === "number" && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: { code: "INVALID_REQUEST", detail: e.message ?? "bad request" } });
    }
    app.log.error(err);
    return reply.code(500).send({ error: { code: "INTERNAL", detail: "console backend error" } });
  });

  const asQuery = z.object({ as: registryIdSchema, facility: registryIdSchema.optional() }).strict();
  const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const r = schema.safeParse(value);
    if (!r.success) throw bad(r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
    return r.data;
  };

  app.get("/api/config", async () => ({
    system: { name: o.systemName },
    identities: demo.entries.map(identityInfo),
    demoPath: demo.demoPath,
    reasonCodes: demo.reasonCodes,
    urgencies: URGENCIES,
  }));

  // Inbox: the shared listing for sent and received referrals. A reader (NHIA) names the facility to look at.
  app.get("/api/inbox", async (req) => {
    const q = parse(asQuery, req.query);
    const me = demo.registry.get(q.as);
    if (me === undefined) throw bad(`unknown identity ${q.as}`);
    const facility = me.kind === "READER" ? q.facility : q.as;
    if (facility === undefined) return { facility: null, referrals: [] };
    if (me.kind === "FACILITY" && q.facility !== undefined && q.facility !== q.as) throw bad("a facility sees only its own inbox");
    const client = clientFor(q.as);
    const [sent, received] = await Promise.all(
      (["sent", "received"] as const).map(async (role) => {
        const res = await call(client.request("GET", `/v1/referrals?facility=${facility}&role=${role}`));
        return listReferralsResponseSchema.parse(res.body).referrals.map((r) => ({ ...r, role }));
      }),
    );
    const referrals = [...sent!, ...received!].sort((a, b) => b.lastIndex - a.lastIndex);
    return { facility, referrals };
  });

  // Timeline: the referral's history, with receipts held, the actions the rules allow, and the console checks.
  app.get("/api/referrals/:referralId", async (req) => {
    const { referralId } = parse(z.object({ referralId: ulidSchema }), req.params);
    const q = parse(asQuery, req.query);
    const { res, body } = await fetchHistory(q.as, referralId);
    const events = body.events.map((e) => e.event);
    const replay = replayHistory(events, demo.registry);
    return {
      referralId,
      servedBy: res.servedBy,
      state: replay.ok && replay.state ? { status: replay.state.status, fromFacility: replay.state.fromFacility, toFacility: replay.state.toFacility } : null,
      events: body.events.map(({ event, index }) => {
        const document = event.documentHash === null ? undefined : store.document(event.documentHash);
        return {
          index,
          event,
          receipt: store.receipt(event.eventId) ?? null,
          document: document === undefined ? null : { kind: document.kind, referralReason: document.referralReason },
        };
      }),
      allowed: allowedActions(events, q.as, demo.registry, demo.keys.get(q.as)),
      checks: runChecks({
        events: body.events,
        responseSignatureValid: res.signatureValid,
        receipts: store.allReceipts(),
        registry: demo.registry,
        serverPublicKey: demo.serverPublicKey,
      }),
    };
  });

  app.get("/api/referrals/:referralId/access", async (req) => {
    const { referralId } = parse(z.object({ referralId: ulidSchema }), req.params);
    const q = parse(asQuery, req.query);
    const res = await call(clientFor(q.as).request("GET", `/v1/access-events?referralId=${referralId}`));
    const body = accessEventsResponseSchema.parse(res.body);
    return {
      referralId,
      accessEvents: body.accessEvents.map((a) => ({ ...a.access, servedBy: a.servedBy, signatureValid: verifyAccessEvent(a, demo.serverPublicKey) })),
    };
  });

  const submit = async (as: string, built: Built) => {
    const res = await call(clientFor(as).request("POST", "/v1/events", built.event));
    const body = submitEventResponseSchema.parse(res.body);
    const receiptValid = body.receipt.kind === "BASELINE_ACK" && verifyBaselineReceipt(body.receipt, demo.serverPublicKey);
    if (receiptValid) store.addReceipt(body.receipt);
    if (built.document !== null && built.event.documentHash !== null) store.addDocument(built.event.documentHash, built.document);
    return { eventId: body.eventId, referralId: built.event.referralId, index: body.index, committedAt: body.committedAt, receiptValid, responseSignatureValid: res.signatureValid };
  };

  // New referral (ISSUE). Every field is a list choice (R4); the referral reason goes into the document (D-020).
  const issueBody = z
    .object({ as: registryIdSchema, to: registryIdSchema, urgency: z.enum(URGENCIES), referralReason: z.string() })
    .strict();
  app.post("/api/referrals", async (req) => {
    const b = parse(issueBody, req.body);
    if (demo.registry.get(b.as)?.kind !== "FACILITY") throw bad(`${b.as} cannot issue referrals`);
    if (!demo.reasonCodes.REFERRAL.includes(b.referralReason)) throw bad(`unknown referral reason ${b.referralReason}`);
    if (!demo.registry.has(b.to)) throw bad(`unknown facility ${b.to}`);
    const built = buildIssue({ from: b.as, to: b.to, urgency: b.urgency, referralReason: b.referralReason }, demo.keys.get(b.as)!);
    return submit(b.as, built);
  });

  // One of the seven follow-up events. The current state comes from the serving system (a read, so it records an
  // access event, R8); the serving system then applies the shared rules to the submitted event.
  const actionBody = z
    .object({
      as: registryIdSchema,
      type: z.enum(FOLLOW_UP_TYPES),
      redirectTo: registryIdSchema.optional(),
      corrects: ulidSchema.optional(),
      reason: z.string().optional(),
    })
    .strict();
  app.post("/api/referrals/:referralId/actions", async (req) => {
    const { referralId } = parse(z.object({ referralId: ulidSchema }), req.params);
    const b = parse(actionBody, req.body);
    if (demo.registry.get(b.as)?.kind !== "FACILITY") throw bad(`${b.as} cannot sign events`);
    if (b.type === "REDIRECT" || b.type === "DECLINE" || b.type === "CORRECTION") {
      if (b.reason === undefined || !demo.reasonCodes[b.type].includes(b.reason)) throw bad(`${b.type} needs a reason code from the list`);
    } else if (b.reason !== undefined) throw bad(`${b.type} carries no reason code`);
    if ((b.type === "REDIRECT") !== (b.redirectTo !== undefined)) throw bad("redirectTo is required on REDIRECT, and only there");
    if ((b.type === "CORRECTION") !== (b.corrects !== undefined)) throw bad("corrects is required on CORRECTION, and only there");

    const { body } = await fetchHistory(b.as, referralId);
    const events: SignedEvent[] = body.events.map((e) => e.event);
    const replay = replayHistory(events, demo.registry);
    if (!replay.ok || replay.state === undefined) throw new ConsoleError(409, "UNVERIFIED_HISTORY", "the history does not pass the shared rules; refusing to build on it");
    const built = buildFollowUp(
      replay.state,
      { type: b.type, signer: b.as, redirectTo: b.redirectTo ?? null, corrects: b.corrects ?? null, reason: b.reason ?? null },
      demo.keys.get(b.as)!,
    );
    return submit(b.as, built);
  });

  if (o.webDir !== undefined && existsSync(o.webDir)) {
    await app.register(fastifyStatic, { root: o.webDir });
  }
  app.get("/health", async () => ({ status: "ok" }));
  return app;
}
