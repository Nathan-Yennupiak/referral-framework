// Which buttons the acting facility gets (docs/plans/M3.md Section 5).
//
// The console adds no rules of its own. For each follow-up type it builds a candidate event signed with the acting
// facility's key and asks the shared decide() whether it would be accepted. Nothing is submitted here.
//
// Two lists need a value inside the event: the redirect targets and the correctable events. Signing one candidate
// per facility for every page view would be slow, so those lists are filtered directly, and a property test
// (test/actions.test.ts) checks that they equal exactly what decide() accepts.

import { decide, replayHistory, type Registry, type ReferralState, type SignedEvent } from "@referral/common";
import { buildFollowUp, FOLLOW_UP_TYPES, type FollowUpType } from "./events.ts";

export interface AllowedAction {
  type: FollowUpType;
  /** REDIRECT only: the facilities the rules allow as the new receiver. */
  redirectTargets?: string[];
  /** CORRECTION only: the events this facility may correct. */
  correctable?: string[];
}

/** Redirect targets that the rules accept (C4): registered facilities other than the current receiver and referrer. */
export function redirectTargetsFor(state: ReferralState, registry: Registry): string[] {
  return [...registry.values()]
    .filter((e) => e.kind === "FACILITY" && e.id !== state.toFacility && e.id !== state.fromFacility)
    .map((e) => e.id)
    .sort();
}

/** Events the acting facility may correct (C5): earlier non-correction events it signed. */
export function correctableBy(state: ReferralState, acting: string): string[] {
  return state.history.filter((h) => h.signer === acting && h.type !== "CORRECTION").map((h) => h.eventId);
}

/**
 * The follow-up types the shared rules would accept from `acting` now. Empty for a reader (NHIA), for an unknown
 * identity, and for a history the rules do not accept.
 */
export function allowedActions(
  events: readonly SignedEvent[],
  acting: string,
  registry: Registry,
  key: Uint8Array | undefined,
): AllowedAction[] {
  if (key === undefined || registry.get(acting)?.kind !== "FACILITY" || events.length === 0) return [];
  const replay = replayHistory(events, registry);
  if (!replay.ok || replay.state === undefined) return [];
  const state = replay.state;
  const redirectTargets = redirectTargetsFor(state, registry);
  const correctable = correctableBy(state, acting);

  const out: AllowedAction[] = [];
  for (const type of FOLLOW_UP_TYPES) {
    if (type === "REDIRECT" && redirectTargets.length === 0) continue;
    if (type === "CORRECTION" && correctable.length === 0) continue;
    const candidate = buildFollowUp(
      state,
      {
        type,
        signer: acting,
        redirectTo: type === "REDIRECT" ? redirectTargets[0]! : null,
        corrects: type === "CORRECTION" ? correctable[0]! : null,
        reason: null,
      },
      key,
    ).event;
    if (decide(candidate, state, undefined, registry).kind !== "ACCEPTED") continue;
    if (type === "REDIRECT") out.push({ type, redirectTargets });
    else if (type === "CORRECTION") out.push({ type, correctable });
    else out.push({ type });
  }
  return out;
}
