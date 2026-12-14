// The console backend (docs/plans/M3.md Section 4; since M4, docs/plans/M4.md Section 6). The browser sends plain
// JSON naming the acting identity. Each facility acts through its own embedded offline client: events are signed and
// queued there and delivered when the facility is online; reads go through the facility's simulated network switch.
// It is a demonstration tool: not a measured component (SPEC.md Section 13).
//
// No user accounts: SPEC.md Section 13 allows no authentication beyond the facility switcher, and the backend is
// published only on 127.0.0.1.

import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import { ClientApiError, measures, NetworkDown, type QueueEntry } from "@referral/client";
import {
  accessEventsResponseSchema,
  errorResponseSchema,
  listReferralsResponseSchema,
  registryIdSchema,
  replayHistory,
  ulidSchema,
  URGENCIES,
  verifyAccessEvent,
  type SignedEvent,
} from "@referral/common";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import { allowedActions } from "./actions.ts";
import { runChecks } from "./checks.ts";
import { buildFollowUp, buildIssue, FOLLOW_UP_TYPES, type Built } from "./events.ts";
import type { Facilities } from "./facilities.ts";
import { identityInfo, type Demo } from "./identities.ts";
import type { ConsoleStore } from "./documents.ts";

export interface ConsoleOptions {
  demo: Demo;
  store: ConsoleStore;
  facilities: Facilities;
  systemName: string;
  /** Built web pages; omitted in tests. */
  webDir?: string;
  logger?: boolean;
  /** How long a submission waits for its outcome while online before answering "queued" (default 8 s). */
  settleWaitMs?: number;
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
const offline = (id: string) => new ConsoleError(503, "OFFLINE", `${id} is offline: this needs the network`);

/** What the browser sees of a queued event. */
function queueView(q: QueueEntry) {
  return {
    seq: q.seq,
    eventId: q.eventId,
    referralId: q.referralId,
    type: q.type,
    state: q.state,
    reasonCode: q.reasonCode,
    reasonDetail: q.reasonDetail,
    committedIndex: q.committedIndex,
    attempts: q.attempts,
    transientFailures: q.transientFailures,
    createdAt: new Date(q.createdAt).toISOString(),
    settledAt: q.settledAt === null ? null : new Date(q.settledAt).toISOString(),
  };
}

export async function createConsoleApp(o: ConsoleOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: o.logger ?? false });
  const { demo, store, facilities } = o;

  /** A read as `as`. Turns error answers into ConsoleErrors, and a lost connection into OFFLINE. */
  const read = async (as: string, path: string) => {
    let res;
    try {
      res = await facilities.read(as, path);
    } catch (err) {
      if (err instanceof NetworkDown) throw offline(as);
      throw new ConsoleError(502, "UNAVAILABLE", `the ${o.systemName} did not answer: ${(err as Error).message}`);
    }
    if (res.status >= 400) {
      const e = errorResponseSchema.safeParse(res.body);
      throw new ConsoleError(res.status, e.success ? e.data.error.code : "UNAVAILABLE", e.success ? e.data.error.detail : `status ${res.status}`);
    }
    return res;
  };

  /** A facility's latest history of a referral: fresh when online (kept by its client), its last copy when offline. */
  const historyFor = async (as: string, referralId: string): Promise<{ events: { event: SignedEvent; index: number }[]; fresh: boolean }> => {
    if (demo.registry.get(as)?.kind !== "FACILITY") {
      const res = await read(as, `/v1/referrals/${referralId}/events`);
      if (res.signatureValid !== true) throw new ConsoleError(502, "UNVERIFIED_RESPONSE", "the answer is not signed by the serving system");
      return { events: (res.body as { events: { event: SignedEvent; index: number }[] }).events, fresh: true };
    }
    const { client } = facilities.get(as);
    try {
      return { events: await client.refresh(referralId), fresh: true };
    } catch (err) {
      if (err instanceof ClientApiError) throw new ConsoleError(err.status, err.code, err.message);
      if (!(err instanceof NetworkDown)) throw new ConsoleError(502, "UNAVAILABLE", (err as Error).message);
      return { events: client.knownHistory(referralId) ?? [], fresh: false };
    }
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
  app.addHook("onClose", async () => facilities.close());

  const asQuery = z.object({ as: registryIdSchema, facility: registryIdSchema.optional() }).strict();
  const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const r = schema.safeParse(value);
    if (!r.success) throw bad(r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
    return r.data;
  };
  const facilityOf = (id: string) => {
    if (demo.registry.get(id)?.kind !== "FACILITY") throw bad(`${id} is not a facility`);
    return facilities.get(id);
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
    const lists = [];
    for (const role of ["sent", "received"] as const) {
      const res = await read(q.as, `/v1/referrals?facility=${facility}&role=${role}`);
      lists.push(...listReferralsResponseSchema.parse(res.body).referrals.map((r) => ({ ...r, role })));
    }
    return { facility, referrals: lists.sort((a, b) => b.lastIndex - a.lastIndex) };
  });

  // Timeline: the referral's history (fresh, or this facility's last copy when offline), its own queued events for
  // the referral, receipts held, the actions the rules allow, and the console checks.
  app.get("/api/referrals/:referralId", async (req) => {
    const { referralId } = parse(z.object({ referralId: ulidSchema }), req.params);
    const q = parse(asQuery, req.query);
    const isFacility = demo.registry.get(q.as)?.kind === "FACILITY";
    const { events: history, fresh } = await historyFor(q.as, referralId);
    const local = isFacility ? facilities.get(q.as).client.queue().filter((e) => e.referralId === referralId && e.state !== "COMMITTED") : [];
    if (history.length === 0 && local.length === 0) throw new ConsoleError(404, "NOT_FOUND", fresh ? "no such referral" : `${q.as} is offline and has no copy of this referral`);
    const projection = isFacility ? facilities.get(q.as).client.project(referralId) : undefined;
    const replay = replayHistory(history.map((e) => e.event), demo.registry);
    const shown = projection?.state ?? (replay.ok ? replay.state : undefined);
    return {
      referralId,
      fresh,
      online: isFacility ? facilities.online(q.as) : true,
      state: shown ? { status: shown.status, fromFacility: shown.fromFacility, toFacility: shown.toFacility } : null,
      events: history.map(({ event, index }) => {
        const document = event.documentHash === null ? undefined : store.document(event.documentHash);
        return {
          index,
          event,
          receipt: facilities.receipt(event.eventId) ?? null,
          document: document === undefined ? null : { kind: document.kind, referralReason: document.referralReason },
        };
      }),
      queued: local.map(queueView),
      allowed: isFacility ? allowedActions(projection!.events, q.as, demo.registry, demo.keys.get(q.as)) : [],
      // Checks are run only on an answer just received and verified; an offline copy is labelled as such instead.
      checks: fresh
        ? runChecks({ events: history, responseSignatureValid: true, receipts: facilities.allReceipts(), registry: demo.registry, serverPublicKey: demo.serverPublicKey })
        : null,
    };
  });

  app.get("/api/referrals/:referralId/access", async (req) => {
    const { referralId } = parse(z.object({ referralId: ulidSchema }), req.params);
    const q = parse(asQuery, req.query);
    const res = await read(q.as, `/v1/access-events?referralId=${referralId}`);
    const body = accessEventsResponseSchema.parse(res.body);
    return {
      referralId,
      accessEvents: body.accessEvents.map((a) => ({ ...a.access, servedBy: a.servedBy, signatureValid: verifyAccessEvent(a, demo.serverPublicKey) })),
    };
  });

  // Record through the facility's queue. While online, wait briefly for the outcome so the answer can say what
  // happened; while offline, answer at once: the event is queued and will be sent on reconnection.
  const submit = async (as: string, built: Built) => {
    const { client, net } = facilityOf(as);
    if (built.document !== null && built.event.documentHash !== null) store.addDocument(built.event.documentHash, built.document);
    client.record(built.event);
    const entry = net.online ? await client.waitSettled(built.event.eventId, o.settleWaitMs ?? 8_000) : client.entryFor(built.event.eventId);
    return { online: net.online, ...queueView(entry!) };
  };

  const issueBody = z
    .object({ as: registryIdSchema, to: registryIdSchema, urgency: z.enum(URGENCIES), referralReason: z.string() })
    .strict();
  app.post("/api/referrals", async (req) => {
    const b = parse(issueBody, req.body);
    if (demo.registry.get(b.as)?.kind !== "FACILITY") throw bad(`${b.as} cannot issue referrals`);
    if (!demo.reasonCodes.REFERRAL.includes(b.referralReason)) throw bad(`unknown referral reason ${b.referralReason}`);
    if (!demo.registry.has(b.to)) throw bad(`unknown facility ${b.to}`);
    return submit(b.as, buildIssue({ from: b.as, to: b.to, urgency: b.urgency, referralReason: b.referralReason }, demo.keys.get(b.as)!));
  });

  // One of the seven follow-up events, built on the facility's view of the referral: refreshed from the serving
  // system when online (a read: an access event, R8), its last copy plus its own queued events when offline.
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

    const { events, fresh } = await historyFor(b.as, referralId);
    if (fresh && !replayHistory(events.map((e) => e.event), demo.registry).ok) {
      throw new ConsoleError(409, "UNVERIFIED_HISTORY", "the history does not pass the shared rules; refusing to build on it");
    }
    const { state } = facilities.get(b.as).client.project(referralId);
    if (state === undefined) throw new ConsoleError(409, "UNKNOWN_REFERRAL", `${b.as} has no copy of this referral; open it while online first`);
    const built = buildFollowUp(
      state,
      { type: b.type, signer: b.as, redirectTo: b.redirectTo ?? null, corrects: b.corrects ?? null, reason: b.reason ?? null },
      demo.keys.get(b.as)!,
    );
    return submit(b.as, built);
  });

  // The offline toggle and the queue panel (SPEC §13.6).
  app.get("/api/facilities/:id/queue", async (req) => {
    const { id } = parse(z.object({ id: registryIdSchema }), req.params);
    const { client, net } = facilityOf(id);
    const queue = client.queue();
    const m = measures(client.journal(), queue);
    return {
      facility: id,
      online: net.online,
      waiting: client.queueLength(),
      queue: queue.map(queueView).reverse(),
      measures: {
        committed: m.committed,
        rejected: m.rejected,
        rejectionsByReason: m.rejectionsByReason,
        duplicatesAbsorbed: m.duplicatesAbsorbed,
        transientFailures: m.transientFailures,
        failovers: m.failovers,
        lastReconnection: m.reconnections.at(-1) ?? null,
      },
    };
  });

  app.post("/api/facilities/:id/network", async (req) => {
    const { id } = parse(z.object({ id: registryIdSchema }), req.params);
    const { online } = parse(z.object({ online: z.boolean() }).strict(), req.body);
    const { net } = facilityOf(id);
    net.set(online);
    return { facility: id, online: net.online };
  });

  if (o.webDir !== undefined && existsSync(o.webDir)) {
    await app.register(fastifyStatic, { root: o.webDir });
  }
  app.get("/health", async () => ({ status: "ok" }));
  return app;
}
