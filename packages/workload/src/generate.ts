// Synthetic workload generator (SPEC.md Section 14). Same seed + same configuration -> byte-identical files.
// All data is synthetic: facility keys are derived from the seed, patient tokens are random bytes.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  canonicalJson,
  publicKeyOf,
  sha256Bytes,
  sha256Hex,
  signEvent,
  toBase64Url,
  utf8ToBytes,
  type EventType,
  type RegistryEntry,
  type RegistryFile,
  type SignedEvent,
  type UnsignedEvent,
  type Urgency,
} from "@referral/common";
import { ulid } from "ulid";
import type { WorkloadConfig } from "./config.ts";
import { decisionProbabilities, modelExpectations, referenceLoads, type ReferenceLoads } from "./model.ts";
import { buildRegion, initialTargets, originWeight, redirectTargets, type Region } from "./region.ts";
import { Rng } from "./rng.ts";

export const NHIA_READER_ID = "NHIA-01";
const MS_PER_YEAR = 365 * 24 * 3600 * 1000;

/** Synthetic Ed25519 private key of a registry entry, derived from the workload seed. */
export function deriveKey(seed: number, id: string): Uint8Array {
  return sha256Bytes(utf8ToBytes(`referral-framework/workload-key/v1|seed=${seed}|id=${id}`));
}

export function buildRegistryFile(region: Region, seed: number): RegistryFile {
  const entries: RegistryEntry[] = region.facilities.map((f) => ({
    id: f.id,
    kind: "FACILITY" as const,
    tier: f.tier,
    member: f.member,
    publicKey: publicKeyOf(deriveKey(seed, f.id)),
  }));
  entries.push({ id: NHIA_READER_ID, kind: "READER", member: "NHIA", publicKey: publicKeyOf(deriveKey(seed, NHIA_READER_ID)) });
  return { schema: "facility-registry/v1", entries };
}

export interface WorkloadItem {
  offsetMs: number;
  event: SignedEvent;
}

interface Draft {
  t: number; // ms since start of workload
  seq: number; // generation order within the referral
  isCorrection: boolean;
  type: EventType;
  eventId: string;
  signer: string;
  redirectTo: string | null;
  corrects: string | null;
  reason: string | null;
  documentHash: string | null;
}

export interface Simulated {
  referralId: string;
  origin: string;
  urgency: Urgency;
  patientToken: string;
  events: UnsignedEvent[]; // in per-referral committed order, with offsets below
  offsets: number[];
  countsTowardAnchor: boolean;
}

const URGENCY_ORDER: readonly Urgency[] = ["ROUTINE", "URGENT", "EMERGENCY"];

/** Simulate one referral starting at time t0 (ms). Consumes the RNG in a fixed order. */
export function simulateReferral(region: Region, c: WorkloadConfig, rng: Rng, t0: number, origin: string): Simulated {
  const epoch = Date.parse(c.syntheticEpoch);
  const prng = () => rng.float();
  const newId = (t: number) => ulid(epoch + Math.round(t), prng);

  const referralId = newId(t0);
  const target = rng.weighted(initialTargets(region, c, origin));
  const urgency = rng.weighted(URGENCY_ORDER.map((u) => [u, c.urgencyMix[u]] as const));
  const patientToken = toBase64Url(rng.bytes(32));
  const docHash = () => sha256Hex(rng.bytes(32)); // hash of a synthetic document; the document is not kept

  const main: Draft[] = [];
  let seq = 0;
  const push = (d: Omit<Draft, "seq" | "isCorrection" | "eventId">) => main.push({ ...d, seq: seq++, isCorrection: false, eventId: newId(d.t) });
  push({ t: t0, type: "ISSUE", signer: origin, redirectTo: null, corrects: null, reason: null, documentHash: docHash() });

  let receiver = target;
  let t = t0;
  let anchor = c.anchor.definition === "NAMED" && receiver === region.teachingHospital;
  for (let stage = 0; ; stage++) {
    t += rng.exp(c.delaysMinutes.decision * 60_000);
    const targets = redirectTargets(region, receiver, origin);
    const { a, r, d } = decisionProbabilities(c, stage < c.maxRedirects && targets.length > 0);
    const choice = rng.weighted([["ACKNOWLEDGE", a], ["REDIRECT", r], ["DECLINE", d]] as const);
    if (choice === "REDIRECT") {
      const next = rng.pick(targets);
      push({ t, type: "REDIRECT", signer: receiver, redirectTo: next, corrects: null, reason: rng.pick(c.reasonCodes.REDIRECT), documentHash: null });
      receiver = next;
      if (c.anchor.definition === "NAMED" && receiver === region.teachingHospital) anchor = true;
      continue;
    }
    if (choice === "DECLINE") {
      push({ t, type: "DECLINE", signer: receiver, redirectTo: null, corrects: null, reason: rng.pick(c.reasonCodes.DECLINE), documentHash: null });
      break;
    }
    push({ t, type: "ACKNOWLEDGE", signer: receiver, redirectTo: null, corrects: null, reason: null, documentHash: null });
    t += rng.exp(c.delaysMinutes.arrivalOutcome * 60_000);
    const arrived = rng.bernoulli(c.outcomes.arrive);
    push({ t, type: arrived ? "ARRIVAL" : "NON_ARRIVAL", signer: receiver, redirectTo: null, corrects: null, reason: null, documentHash: null });
    if (arrived && c.anchor.definition === "ARRIVED" && receiver === region.teachingHospital) anchor = true;
    if (arrived && rng.bernoulli(c.outcomes.counterReferral)) {
      t += rng.exp(c.delaysMinutes.counterReferral * 60_000);
      push({ t, type: "COUNTER_REFERRAL", signer: receiver, redirectTo: null, corrects: null, reason: null, documentHash: docHash() });
    }
    break;
  }

  // Corrections: each non-correction event is later corrected with probability `correction`, by its signer.
  const corrections: Draft[] = [];
  for (const e of main) {
    if (!rng.bernoulli(c.outcomes.correction)) continue;
    const tc = e.t + rng.exp(c.delaysMinutes.correction * 60_000);
    corrections.push({
      t: tc,
      seq: seq++,
      isCorrection: true,
      type: "CORRECTION",
      eventId: newId(tc),
      signer: e.signer,
      redirectTo: null,
      corrects: e.eventId,
      reason: rng.pick(c.reasonCodes.CORRECTION),
      documentHash: null,
    });
  }

  // Committed order within the referral: by rounded time, main events before corrections at the same
  // millisecond, then generation order. Each event repeats the referral's parties as they stand when it
  // is applied (decision C1), so they are computed by walking that order.
  const ordered = [...main, ...corrections].sort(
    (x, y) => Math.round(x.t) - Math.round(y.t) || Number(x.isCorrection) - Number(y.isCorrection) || x.seq - y.seq,
  );
  let currentTo = target;
  const events: UnsignedEvent[] = [];
  const offsets: number[] = [];
  for (const d of ordered) {
    events.push({
      schema: "referral-event/v1",
      eventId: d.eventId,
      referralId,
      type: d.type,
      fromFacility: origin,
      toFacility: currentTo,
      redirectTo: d.redirectTo,
      corrects: d.corrects,
      urgency: d.type === "ISSUE" ? urgency : null,
      patientToken: d.type === "ISSUE" ? patientToken : null,
      documentHash: d.documentHash,
      reason: d.reason,
      clientTimestamp: new Date(epoch + Math.round(d.t)).toISOString(),
      signer: d.signer,
    });
    offsets.push(Math.round(d.t));
    if (d.type === "REDIRECT") currentTo = d.redirectTo!;
  }
  return { referralId, origin, urgency, patientToken, events, offsets, countsTowardAnchor: anchor };
}

export interface Workload {
  region: Region;
  registry: RegistryFile;
  items: WorkloadItem[];
  referrals: number;
  anchorCount: number;
  loads: ReferenceLoads;
}

/**
 * Generate a workload: Poisson arrivals at the 1x regional referral rate over `durationDays`.
 * `sign: false` skips signing (fast; used only by the model cross-check test).
 */
export function generateWorkload(c: WorkloadConfig, seed: number, opts: { sign?: boolean } = {}): Workload {
  const sign = opts.sign ?? true;
  const region = buildRegion(c);
  const loads = referenceLoads(region, c); // refuses PROPOSED configurations
  const registry = buildRegistryFile(region, seed);
  const keys = new Map(registry.entries.map((e) => [e.id, deriveKey(seed, e.id)]));
  const rng = new Rng(seed);
  const meanGapMs = MS_PER_YEAR / loads.referralsPerYear1x;
  const durationMs = c.durationDays * 24 * 3600 * 1000;
  const origins = region.facilities.map((f) => [f.id, originWeight(c, f)] as const).filter(([, w]) => w > 0);

  const rows: { offsetMs: number; referral: number; seq: number; event: UnsignedEvent }[] = [];
  let referrals = 0;
  let anchorCount = 0;
  for (let t = rng.exp(meanGapMs); t < durationMs; t += rng.exp(meanGapMs)) {
    const s = simulateReferral(region, c, rng, t, rng.weighted(origins));
    s.events.forEach((event, i) => rows.push({ offsetMs: s.offsets[i]!, referral: referrals, seq: i, event }));
    referrals++;
    if (s.countsTowardAnchor) anchorCount++;
  }
  rows.sort((x, y) => x.offsetMs - y.offsetMs || x.referral - y.referral || x.seq - y.seq);
  const items = rows.map((r) => ({
    offsetMs: r.offsetMs,
    event: sign ? signEvent(r.event, keys.get(r.event.signer)!) : ({ ...r.event, signature: "" } as SignedEvent),
  }));
  return { region, registry, items, referrals, anchorCount, loads };
}

export interface WrittenWorkload {
  manifest: Record<string, unknown>;
  eventsSha256: string;
}

/** Write events.ndjson, registry.json and manifest.json (all deterministic: no timestamps, no host data). */
export function writeWorkload(dir: string, c: WorkloadConfig, seed: number, w: Workload): WrittenWorkload {
  mkdirSync(dir, { recursive: true });
  const eventsText = w.items.map((i) => canonicalJson({ offsetMs: i.offsetMs, event: i.event })).join("\n") + "\n";
  const registryText = canonicalJson(w.registry) + "\n";
  writeFileSync(join(dir, "events.ndjson"), eventsText);
  writeFileSync(join(dir, "registry.json"), registryText);
  const eventsSha256 = sha256Hex(utf8ToBytes(eventsText));
  const byType: Record<string, number> = {};
  for (const i of w.items) byType[i.event.type] = (byType[i.event.type] ?? 0) + 1;
  const model = modelExpectations(w.region, c);
  // Bailey et al. (2019) check (M1-Q3, option A): referrals district hospitals originate / referrals they receive.
  const isDH = (id: string | null) => id !== null && w.region.byId.get(id)?.tier === "DISTRICT_HOSPITAL";
  const dhOriginated = w.items.filter((i) => i.event.type === "ISSUE" && isDH(i.event.fromFacility)).length;
  const dhReceived = new Set(
    w.items
      .filter((i) => (i.event.type === "ISSUE" && isDH(i.event.toFacility)) || (i.event.type === "REDIRECT" && isDH(i.event.redirectTo)))
      .map((i) => i.event.referralId),
  ).size;
  const manifest = {
    schema: "workload-manifest/v1",
    status: c.status, // TEST manifests are fixtures, never thesis values
    seed,
    calibrationVersion: c.calibrationVersion,
    config: c,
    files: {
      events: { name: "events.ndjson", sha256: eventsSha256, lines: w.items.length },
      registry: { name: "registry.json", sha256: sha256Hex(utf8ToBytes(registryText)), entries: w.registry.entries.length },
    },
    referrals: w.referrals,
    events: w.items.length,
    eventsByType: byType,
    referenceLoads: w.loads,
    crossCheck: {
      note: "Simulated averages from this file versus the exact model. They differ by sampling noise only.",
      modelEventsPerReferral: model.eventsPerReferral,
      simulatedEventsPerReferral: w.referrals > 0 ? w.items.length / w.referrals : null,
      modelAnchorProbability: model.anchorProbability,
      simulatedAnchorFraction: w.referrals > 0 ? w.anchorCount / w.referrals : null,
    },
    calibrationChecks: {
      baileyDistrictOnwardShare: {
        source: "Bailey et al. (2019): district hospitals referred 9% of complicated obstetric cases onwards",
        note: "Check only (M1-Q3). Denominators differ: all referrals here, complicated obstetric cases there.",
        districtOriginated: dhOriginated,
        districtReceived: dhReceived,
        ratio: dhReceived > 0 ? dhOriginated / dhReceived : null,
        published: 0.09,
      },
    },
  };
  writeFileSync(join(dir, "manifest.json"), canonicalJson(manifest) + "\n");
  return { manifest, eventsSha256 };
}
