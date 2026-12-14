// Property tests (fast-check) for the lifecycle rules, over random sequences of events: valid and invalid
// transitions, wrong signers, wrong keys, duplicates and conflicting duplicates across three referrals.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  decide,
  EVENT_TYPES,
  eventCanonicalBytes,
  FINAL_STATUSES,
  parseEvent,
  replayHistory,
  verifyEventSignature,
  type EventType,
  type ReferralState,
  type SignedEvent,
  type Status,
} from "../src/index.ts";
import { base, FACILITIES, REGISTRY, signed, testUlid } from "./helpers.ts";

/** Every (from, event, to) the SPEC.md Section 8 table allows. "-" = referral does not exist. */
const ALLOWED = new Set([
  "-|ISSUE|ISSUED",
  "ISSUED|ACKNOWLEDGE|ACKNOWLEDGED",
  "ISSUED|REDIRECT|ISSUED",
  "ISSUED|DECLINE|DECLINED",
  "ACKNOWLEDGED|ARRIVAL|ARRIVED",
  "ACKNOWLEDGED|NON_ARRIVAL|NOT_ARRIVED",
  "ARRIVED|COUNTER_REFERRAL|CLOSED",
  ...["ISSUED", "ACKNOWLEDGED", "DECLINED", "ARRIVED", "NOT_ARRIVED", "CLOSED"].map((s) => `${s}|CORRECTION|${s}`),
]);

/** True about 80% of the time: sequences must be mostly valid to reach the deeper states. */
const mostly = fc.integer({ min: 0, max: 9 }).map((n) => n < 8);

const command = fc.record({
  // NEXT = the referral's natural next event for its current state (half of all commands).
  type: fc.oneof(
    fc.constant<"NEXT">("NEXT"),
    fc.constantFrom<EventType | "RESUBMIT" | "CONFLICT">(...EVENT_TYPES, "RESUBMIT", "CONFLICT"),
  ),
  referral: fc.nat(2),
  consistent: mostly, // use the referral's current parties (true) or random ones
  signerPick: fc.nat(FACILITIES.length - 1),
  rightSigner: mostly,
  rightKey: mostly,
  pick: fc.nat(50),
});

const NEXT_BY_STATUS: Record<Status, EventType[]> = {
  ISSUED: ["ACKNOWLEDGE", "REDIRECT", "DECLINE"],
  ACKNOWLEDGED: ["ARRIVAL", "NON_ARRIVAL"],
  ARRIVED: ["COUNTER_REFERRAL"],
  DECLINED: ["CORRECTION"],
  NOT_ARRIVED: ["CORRECTION"],
  CLOSED: ["CORRECTION"],
};

interface Store {
  events: Map<string, Uint8Array>;
  accepted: Map<string, SignedEvent[]>;
  states: Map<string, ReferralState>;
  log: { from: Status | "-"; type: EventType; to: Status; before?: ReferralState; after: ReferralState }[];
}

type Command = typeof command extends fc.Arbitrary<infer T> ? T : never;

function runCommands(cmds: Command[]): Store {
  const store: Store = { events: new Map(), accepted: new Map(), states: new Map(), log: [] };
  let counter = 1;
  const all: SignedEvent[] = [];
  for (const raw of cmds) {
    const st = store.states.get(testUlid(100_000 + raw.referral));
    const options = st ? NEXT_BY_STATUS[st.status] : (["ISSUE"] as EventType[]);
    const c = raw.type === "NEXT" ? { ...raw, type: options[raw.pick % options.length]! } : { ...raw, type: raw.type };
    const commandReferralId = testUlid(100_000 + c.referral);
    const commandState = store.states.get(commandReferralId);
    let event: SignedEvent;
    if (c.type === "RESUBMIT" || c.type === "CONFLICT") {
      if (all.length === 0) continue;
      const prior = all[c.pick % all.length]!;
      const { signature: _sig, ...unsignedPrior } = prior;
      event = c.type === "RESUBMIT" ? prior : signed({ ...unsignedPrior, clientTimestamp: "2026-02-02T00:00:00.000Z" });
    } else {
      const randomFacility = FACILITIES[c.signerPick]!;
      const state = commandState;
      const from = c.consistent && state ? state.fromFacility : c.type === "ISSUE" ? randomFacility : FACILITIES[(c.signerPick + 1) % FACILITIES.length]!;
      let to = c.consistent && state ? state.toFacility : FACILITIES[(c.signerPick + 2) % FACILITIES.length]!;
      if (c.type === "ISSUE" && to === from) to = FACILITIES[(c.signerPick + 3) % FACILITIES.length]!;
      const history = state?.history ?? [];
      const corrected = history.length > 0 ? history[c.pick % history.length]! : undefined;
      const rightSigner =
        c.type === "ISSUE" ? from : c.type === "CORRECTION" ? (corrected?.signer ?? from) : (state?.toFacility ?? to);
      const signer = c.rightSigner ? rightSigner : randomFacility;
      const unsigned = base(c.type, {
        eventId: testUlid(counter++),
        referralId: commandReferralId,
        fromFacility: from,
        toFacility: to,
        signer,
        redirectTo: c.type === "REDIRECT" ? FACILITIES[c.pick % FACILITIES.length]! : null,
        corrects: c.type === "CORRECTION" ? (corrected?.eventId ?? testUlid(999_999)) : null,
        reason: c.type === "REDIRECT" || c.type === "DECLINE" || c.type === "CORRECTION" ? "TEST_REASON" : null,
      });
      event = signed(unsigned, c.rightKey ? signer : FACILITIES[(c.signerPick + 1) % FACILITIES.length]!);
      all.push(event);
    }
    // Decide against the state of the referral the event itself names (a resubmitted or conflicting
    // event may belong to a different referral than the one this command picked).
    const referralId = event.referralId;
    const state = store.states.get(referralId);
    const d = decide(event, state, store.events.get(event.eventId), REGISTRY);
    if (d.kind === "ACCEPTED") {
      store.log.push({ from: state?.status ?? "-", type: event.type, to: d.state.status, ...(state ? { before: state } : {}), after: d.state });
      store.states.set(referralId, d.state);
      store.events.set(event.eventId, eventCanonicalBytes(event));
      store.accepted.set(referralId, [...(store.accepted.get(referralId) ?? []), event]);
    }
    // Idempotency must hold for every stored event at every point.
    const stored = store.events.get(event.eventId);
    if (stored !== undefined) {
      const again = decide(event, store.states.get(referralId), stored, REGISTRY);
      const same = Buffer.from(stored).equals(Buffer.from(eventCanonicalBytes(event)));
      expect(again.kind === "DUPLICATE" ? "DUP" : again.kind === "REJECTED" ? again.code : "ACCEPTED").toBe(same ? "DUP" : "DUPLICATE_CONFLICT");
    }
  }
  return store;
}

const cmds = fc.array(command, { minLength: 1, maxLength: 60 });

describe("lifecycle properties (fast-check)", () => {
  it("(0) the random sequences reach every row of the transition table (the properties are not vacuous)", () => {
    const reached = new Set<string>();
    for (const c of fc.sample(cmds, { numRuns: 400, seed: 42 })) {
      for (const t of runCommands(c).log) reached.add(`${t.from === "-" ? "-" : "S"}|${t.type}`);
    }
    for (const type of EVENT_TYPES) expect(reached.has(`${type === "ISSUE" ? "-" : "S"}|${type}`), type).toBe(true);
  }, 60_000);

  it("(1) only transitions in the SPEC.md table are ever accepted", () => {
    fc.assert(
      fc.property(cmds, (c) => {
        for (const t of runCommands(c).log) expect(ALLOWED.has(`${t.from}|${t.type}|${t.to}`), `${t.from}|${t.type}|${t.to}`).toBe(true);
      }),
      { numRuns: 300 },
    );
  }, 60_000);

  it("(2) final states accept nothing but CORRECTION", () => {
    fc.assert(
      fc.property(cmds, (c) => {
        for (const t of runCommands(c).log) {
          if (t.from !== "-" && FINAL_STATUSES.includes(t.from)) expect(t.type).toBe("CORRECTION");
        }
      }),
      { numRuns: 300 },
    );
  }, 60_000);

  it("(3) a CORRECTION never changes status or parties, and never removes history", () => {
    fc.assert(
      fc.property(cmds, (c) => {
        for (const t of runCommands(c).log.filter((l) => l.type === "CORRECTION")) {
          expect(t.after.status).toBe(t.before!.status);
          expect(t.after.fromFacility).toBe(t.before!.fromFacility);
          expect(t.after.toFacility).toBe(t.before!.toFacility);
          expect(t.after.receivers).toEqual(t.before!.receivers);
          expect(t.after.history.slice(0, -1)).toEqual(t.before!.history);
        }
      }),
      { numRuns: 300 },
    );
  }, 60_000);

  it("(4) identical resubmission is absorbed; altered bytes under the same eventId conflict (checked inside the run)", () => {
    fc.assert(fc.property(cmds, (c) => void runCommands(c)), { numRuns: 300 });
  }, 60_000);

  it("(5) replaying each referral's accepted history from scratch reproduces its state", () => {
    fc.assert(
      fc.property(cmds, (c) => {
        const store = runCommands(c);
        for (const [referralId, events] of store.accepted) {
          const r = replayHistory(events, REGISTRY);
          expect(r.ok).toBe(true);
          if (r.ok) expect(r.state).toEqual(store.states.get(referralId));
        }
      }),
      { numRuns: 300 },
    );
  }, 60_000);

  it("(6) changing any single character of a signed event's JSON makes it unparseable or unverifiable", () => {
    const event = signed(base("ISSUE", { eventId: testUlid(7), documentHash: "a".repeat(64), reason: null }));
    const text = JSON.stringify(event);
    const pubKey = (REGISTRY.get(event.signer) as { publicKey: string }).publicKey;
    fc.assert(
      fc.property(fc.nat(text.length - 1), fc.integer({ min: 32, max: 126 }), (pos, code) => {
        const ch = String.fromCharCode(code);
        fc.pre(text[pos] !== ch);
        const mutated = text.slice(0, pos) + ch + text.slice(pos + 1);
        let parsed: unknown;
        try {
          parsed = JSON.parse(mutated);
        } catch {
          return; // not even JSON: rejected
        }
        const p = parseEvent(parsed);
        if (!p.ok) return; // schema rejects it
        expect(verifyEventSignature(p.event, pubKey)).toBe(false);
      }),
      { numRuns: 3000 },
    );
  }, 60_000);
});
