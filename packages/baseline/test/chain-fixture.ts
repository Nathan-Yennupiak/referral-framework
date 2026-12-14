// Fixture: a valid export chain built from synthetic event and access-event text (no database).

import { canonicalJson, deriveKey, exportManifestHash, publicKeyOf, sha256Hex, signExportManifest, SYSTEM_IDS, utf8ToBytes } from "@referral/common";
import { buildContent, type SignedExportManifest } from "../src/export-format.ts";

export const SEED = 7;
export const BASELINE_KEY = deriveKey(SEED, SYSTEM_IDS.baseline);
export const BASELINE_PUB = publicKeyOf(BASELINE_KEY);

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function fixtureUlid(n: number): string {
  let s = "";
  let v = n;
  for (let i = 0; i < 25; i++) {
    s = CROCKFORD[v % 32]! + s;
    v = Math.floor(v / 32);
  }
  return `0${s}`;
}

export const eventText = (index: number) => canonicalJson({ eventId: fixtureUlid(10_000 + index), referralId: fixtureUlid(20_000 + (index % 3)), type: "ISSUE" });
export const accessText = (k: number) =>
  canonicalJson({ access: { accessId: fixtureUlid(30_000 + k), referralId: fixtureUlid(20_000), reader: "NHIA-01" }, servedBy: "BASELINE", signature: "x" });

export interface Spec {
  fromIndex: number;
  toIndex: number;
  fromAccess: number;
  toAccess: number;
  /** Event indexes to leave out of the content (count follows what is included). */
  omit?: number[];
  previous?: SignedExportManifest | null | "auto";
}

export function makeExport(n: number, s: Spec, previous: SignedExportManifest | null): { manifest: SignedExportManifest; content: string } {
  const exportId = fixtureUlid(40_000 + n);
  const events = [];
  for (let i = s.fromIndex; i <= s.toIndex; i++) if (!s.omit?.includes(i)) events.push({ index: i, text: eventText(i) });
  const access = [];
  for (let k = s.fromAccess; k <= s.toAccess; k++) access.push({ accessIndex: k, text: accessText(k) });
  const content = buildContent({ exportId, fromIndex: s.fromIndex, toIndex: s.toIndex, fromAccessIndex: s.fromAccess, toAccessIndex: s.toAccess }, events, access);
  const manifest = signExportManifest(
    {
      exportId,
      fromIndex: s.fromIndex,
      toIndex: s.toIndex,
      count: events.length,
      contentHash: sha256Hex(utf8ToBytes(content)),
      previousExportHash: previous === null ? null : exportManifestHash(previous),
      createdAt: new Date(Date.UTC(2026, 0, 1, n)).toISOString(),
    },
    BASELINE_KEY,
  );
  return { manifest, content };
}

/** A valid chain: exports of 0..4, 5..9 (plus access 0..2), an empty heartbeat, then 10..11 (access 3). */
export const VALID_SPECS: Spec[] = [
  { fromIndex: 0, toIndex: 4, fromAccess: 0, toAccess: -1 },
  { fromIndex: 5, toIndex: 9, fromAccess: 0, toAccess: 2 },
  { fromIndex: 10, toIndex: 9, fromAccess: 3, toAccess: 2 },
  { fromIndex: 10, toIndex: 11, fromAccess: 3, toAccess: 3 },
];

export function buildChain(specs: Spec[] = VALID_SPECS) {
  const manifests: SignedExportManifest[] = [];
  const contents = new Map<string, string>();
  let prev: SignedExportManifest | null = null;
  specs.forEach((s, n) => {
    const { manifest, content } = makeExport(n, s, prev);
    manifests.push(manifest);
    contents.set(manifest.manifest.exportId, content);
    prev = manifest;
  });
  const committedEvents = new Map<number, string>();
  for (let i = 0; i <= 11; i++) committedEvents.set(i, eventText(i));
  const committedAccessIds = [0, 1, 2, 3].map((k) => fixtureUlid(30_000 + k));
  return { manifests, contents, committedEvents, committedAccessIds };
}
