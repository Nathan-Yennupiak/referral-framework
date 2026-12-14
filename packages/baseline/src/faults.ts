// Fault hooks (SPEC.md Section 9; docs/plans/M2.md Section 5). Present ONLY when FAULTS_ENABLED=true: otherwise
// the /admin/fault route is not registered and the service never receives the database owner's credentials.
//
//   stop              the service stops answering; every request's connection is closed at once (withdrawal)
//   alter             as the database OWNER, modify a committed event's stored content, or delete it
//   refuse            reject (503 UNAVAILABLE "refused") or ignore (never answer) requests from named facilities (B-Q7)
//   selective-export  future exports leave out the named events
//   clear             remove every active fault (stop, refuse, selective-export; an alteration is not undone)

import { canonicalJson } from "@referral/common";
import type pg from "pg";
import { z } from "zod";

export interface FaultState {
  stopped: boolean;
  refuse: { facilities: ReadonlySet<string>; mode: "reject" | "ignore" } | null;
  omitFromExport: ReadonlySet<string>;
}

export const noFaults = (): FaultState => ({ stopped: false, refuse: null, omitFromExport: new Set() });

const id = z.string().min(1).max(64);

export const faultRequestSchema = z.discriminatedUnion("hook", [
  z.object({ hook: z.literal("stop") }).strict(),
  z
    .object({
      hook: z.literal("alter"),
      action: z.enum(["modify", "delete"]),
      eventId: id,
      /** For modify: top-level fields of the stored event to overwrite, e.g. {"urgency": "ROUTINE"}. */
      set: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
  z.object({ hook: z.literal("refuse"), facilities: z.array(id).min(1), mode: z.enum(["reject", "ignore"]).default("reject") }).strict(),
  z.object({ hook: z.literal("selective-export"), eventIds: z.array(id).min(1) }).strict(),
  z.object({ hook: z.literal("clear") }).strict(),
]);
export type FaultRequest = z.infer<typeof faultRequestSchema>;

/** Apply a fault request. `owner` is a pool connected as the database owner (the custodian). */
export async function applyFault(state: FaultState, req: FaultRequest, owner: pg.Pool): Promise<{ state: FaultState; result: Record<string, unknown> }> {
  switch (req.hook) {
    case "stop":
      return { state: { ...state, stopped: true }, result: { stopped: true } };
    case "refuse":
      return { state: { ...state, refuse: { facilities: new Set(req.facilities), mode: req.mode } }, result: { refusing: req.facilities, mode: req.mode } };
    case "selective-export":
      return { state: { ...state, omitFromExport: new Set([...state.omitFromExport, ...req.eventIds]) }, result: { omitted: [...state.omitFromExport, ...req.eventIds] } };
    case "clear":
      return { state: noFaults(), result: { cleared: true } };
    case "alter": {
      if (req.action === "delete") {
        const r = await owner.query("DELETE FROM events WHERE event_id = $1", [req.eventId]);
        return { state, result: { deleted: r.rowCount } };
      }
      const cur = await owner.query<{ event_text: string }>("SELECT event_text FROM events WHERE event_id = $1", [req.eventId]);
      const row = cur.rows[0];
      if (row === undefined) return { state, result: { modified: 0 } };
      const altered = canonicalJson({ ...(JSON.parse(row.event_text) as Record<string, unknown>), ...(req.set ?? {}) });
      const r = await owner.query("UPDATE events SET event_text = $2 WHERE event_id = $1", [req.eventId, altered]);
      return { state, result: { modified: r.rowCount, eventText: altered } };
    }
  }
}
