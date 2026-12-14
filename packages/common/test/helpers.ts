// Test fixtures: a small synthetic registry with keys derived from fixed strings (never real data).

import {
  buildRegistry,
  publicKeyOf,
  sha256Bytes,
  signEvent,
  utf8ToBytes,
  type EventType,
  type RegistryEntry,
  type SignedEvent,
  type UnsignedEvent,
} from "../src/index.ts";

export const keyOf = (id: string): Uint8Array => sha256Bytes(utf8ToBytes(`test-key:${id}`));

const facility = (id: string, tier: "CHPS" | "HEALTH_CENTRE" | "DISTRICT_HOSPITAL" | "REGIONAL_HOSPITAL" | "TEACHING_HOSPITAL", member: "GHS" | "TEACHING" | "CHAG" | "PRIVATE"): RegistryEntry => ({
  id,
  kind: "FACILITY",
  tier,
  member,
  publicKey: publicKeyOf(keyOf(id)),
});

export const FACILITIES = ["CHPS-001", "HC-001", "DH-001", "DH-002", "RH-001", "TH-001"] as const;

export const ENTRIES: RegistryEntry[] = [
  facility("CHPS-001", "CHPS", "GHS"),
  facility("HC-001", "HEALTH_CENTRE", "CHAG"),
  facility("DH-001", "DISTRICT_HOSPITAL", "GHS"),
  facility("DH-002", "DISTRICT_HOSPITAL", "PRIVATE"),
  facility("RH-001", "REGIONAL_HOSPITAL", "GHS"),
  facility("TH-001", "TEACHING_HOSPITAL", "TEACHING"),
  { id: "NHIA-01", kind: "READER", member: "NHIA", publicKey: publicKeyOf(keyOf("NHIA-01")) },
];

export const REGISTRY = buildRegistry(ENTRIES);

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** A valid, deterministic ULID-shaped id from a counter. */
export function testUlid(n: number): string {
  let s = "";
  let v = n;
  for (let i = 0; i < 25; i++) {
    s = CROCKFORD[v % 32]! + s;
    v = Math.floor(v / 32);
  }
  return `0${s}`;
}

export const PATIENT_TOKEN = "dGVzdC10b2tlbi1zeW50aGV0aWMtb25seS0wMDAwMDA"; // 43 chars, synthetic

export function base(type: EventType, over: Partial<UnsignedEvent> = {}): UnsignedEvent {
  return {
    schema: "referral-event/v1",
    eventId: testUlid(1),
    referralId: testUlid(1000),
    type,
    fromFacility: "CHPS-001",
    toFacility: "HC-001",
    redirectTo: null,
    corrects: null,
    urgency: type === "ISSUE" ? "URGENT" : null,
    patientToken: type === "ISSUE" ? PATIENT_TOKEN : null,
    documentHash: null,
    reason: null,
    clientTimestamp: "2026-01-01T00:00:00.000Z",
    signer: type === "ISSUE" ? "CHPS-001" : "HC-001",
    ...over,
  };
}

/** Sign with the key of `as` (defaults to the event's claimed signer). */
export function signed(e: UnsignedEvent, as: string = e.signer): SignedEvent {
  return signEvent(e, keyOf(as));
}
