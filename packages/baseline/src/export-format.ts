// Escrow export format and chain check (docs/plans/M2.md Section 3). Pure: no I/O, no clock.
//
// Content file (NDJSON, UTF-8, every line ends with "\n"):
//   line 1:  {"exportId":..,"fromAccessIndex":..,"fromIndex":..,"kind":"HEADER","toAccessIndex":..,"toIndex":..}
//   then one line per event, in index order:          {"event":<stored canonical text>,"index":n,"kind":"EVENT"}
//   then one line per access event, in access order:  {"accessIndex":n,"kind":"ACCESS","signed":<stored text>}
// Event and access-event text is embedded exactly as stored, byte for byte (not re-serialised), so an export
// carries what the database actually held. Keys in every line are in RFC 8785 order.
//
// Manifest: {exportId, fromIndex, toIndex, count, contentHash, previousExportHash, createdAt}, where count is the
// number of EVENT lines, contentHash = SHA-256 of the content file, and previousExportHash = SHA-256 of the
// previous signed manifest's canonical bytes (null for the first). An empty export (B-Q8) has toIndex = fromIndex - 1.

import {
  canonicalJson,
  exportManifestHash,
  sha256Hex,
  signedExportManifestSchema,
  utf8ToBytes,
  verifyExportManifest,
  type SignedEvent,
} from "@referral/common";
import type { z } from "zod";

export type SignedExportManifest = z.infer<typeof signedExportManifestSchema>;

export interface ContentHeader {
  kind: "HEADER";
  exportId: string;
  fromIndex: number;
  toIndex: number;
  fromAccessIndex: number;
  toAccessIndex: number;
}

export interface ExportedEvent {
  index: number;
  text: string;
}

export interface ExportedAccess {
  accessIndex: number;
  text: string;
}

export function buildContent(header: Omit<ContentHeader, "kind">, events: readonly ExportedEvent[], access: readonly ExportedAccess[]): string {
  const lines = [canonicalJson({ kind: "HEADER", ...header })];
  for (const e of events) lines.push(`{"event":${e.text},"index":${e.index},"kind":"EVENT"}`);
  for (const a of access) lines.push(`{"accessIndex":${a.accessIndex},"kind":"ACCESS","signed":${a.text}}`);
  return lines.map((l) => `${l}\n`).join("");
}

export interface ParsedContent {
  header: ContentHeader;
  events: { index: number; event: SignedEvent; text: string }[];
  access: { accessIndex: number; accessId: string; referralId: string; text: string }[];
}

/** Parse a content file. Throws on any line that is not one of the three shapes. */
export function parseContent(content: string): ParsedContent {
  if (!content.endsWith("\n")) throw new Error("content does not end with a newline");
  const lines = content.slice(0, -1).split("\n");
  const header = JSON.parse(lines[0]!) as ContentHeader;
  if (header.kind !== "HEADER") throw new Error("first line is not a HEADER");
  const events: ParsedContent["events"] = [];
  const access: ParsedContent["access"] = [];
  for (const line of lines.slice(1)) {
    const v = JSON.parse(line) as { kind: string; index?: number; event?: SignedEvent; accessIndex?: number; signed?: { access: { accessId: string; referralId: string } } };
    if (v.kind === "EVENT" && typeof v.index === "number" && v.event) {
      events.push({ index: v.index, event: v.event, text: canonicalJson(v.event) });
    } else if (v.kind === "ACCESS" && typeof v.accessIndex === "number" && v.signed) {
      access.push({ accessIndex: v.accessIndex, accessId: v.signed.access.accessId, referralId: v.signed.access.referralId, text: canonicalJson(v.signed) });
    } else {
      throw new Error(`unrecognised content line: ${line.slice(0, 80)}`);
    }
  }
  return { header, events, access };
}

export interface ChainInput {
  /** Signed manifests in export order. */
  manifests: readonly SignedExportManifest[];
  /** Content file of each export, by exportId. */
  contents: ReadonlyMap<string, string>;
  /** The baseline's public key (base64url). */
  baselinePublicKey: string;
  /**
   * What the system committed, if known (from the database or /v1/history): index -> canonical event text,
   * and access-event ids in access order. Each one up to the last export must appear in exactly one export.
   */
  committedEvents?: ReadonlyMap<number, string>;
  committedAccessIds?: readonly string[];
  /** The escrow holder's copies, to be compared byte for byte. */
  escrow?: { manifests: readonly SignedExportManifest[]; contents: ReadonlyMap<string, string> };
}

export interface ChainResult {
  ok: boolean;
  problems: string[];
  exports: number;
  eventsCovered: number;
  accessCovered: number;
}

/** Check an export chain (docs/plans/M2.md Section 3). Lists every problem found, not just the first. */
export function checkExportChain(input: ChainInput): ChainResult {
  const problems: string[] = [];
  let previous: SignedExportManifest | null = null;
  let nextIndex = 0;
  let nextAccess = 0;
  const seenEvents = new Map<number, string>();
  const seenAccess = new Set<string>();

  input.manifests.forEach((m, i) => {
    const at = `export ${i} (${m.manifest.exportId})`;
    if (!signedExportManifestSchema.safeParse(m).success) problems.push(`${at}: manifest does not match the schema`);
    if (!verifyExportManifest(m, input.baselinePublicKey)) problems.push(`${at}: manifest signature does not verify`);
    const expectedPrev = previous === null ? null : exportManifestHash(previous);
    if (m.manifest.previousExportHash !== expectedPrev) problems.push(`${at}: previousExportHash does not link to the previous manifest`);
    if (m.manifest.fromIndex !== nextIndex) {
      problems.push(`${at}: fromIndex ${m.manifest.fromIndex} but expected ${nextIndex} (${m.manifest.fromIndex > nextIndex ? "gap" : "overlap"})`);
    }
    if (m.manifest.toIndex < m.manifest.fromIndex - 1) problems.push(`${at}: toIndex ${m.manifest.toIndex} is before fromIndex - 1`);

    const content = input.contents.get(m.manifest.exportId);
    if (content === undefined) {
      problems.push(`${at}: content file missing`);
    } else {
      if (sha256Hex(utf8ToBytes(content)) !== m.manifest.contentHash) problems.push(`${at}: content hash does not match the manifest`);
      try {
        const c = parseContent(content);
        const h = c.header;
        if (h.exportId !== m.manifest.exportId || h.fromIndex !== m.manifest.fromIndex || h.toIndex !== m.manifest.toIndex) {
          problems.push(`${at}: content header does not match the manifest`);
        }
        if (c.events.length !== m.manifest.count) problems.push(`${at}: count ${m.manifest.count} but content has ${c.events.length} events`);
        const expectedEvents = m.manifest.toIndex - m.manifest.fromIndex + 1;
        if (c.events.length !== expectedEvents) {
          problems.push(`${at}: range ${m.manifest.fromIndex}..${m.manifest.toIndex} needs ${expectedEvents} events but content has ${c.events.length} (missing events)`);
        }
        c.events.forEach((e, k) => {
          if (e.index !== m.manifest.fromIndex + k) problems.push(`${at}: event line ${k} has index ${e.index}, expected ${m.manifest.fromIndex + k}`);
          if (seenEvents.has(e.index)) problems.push(`${at}: event index ${e.index} appears in more than one export`);
          seenEvents.set(e.index, e.text);
        });
        if (h.fromAccessIndex !== nextAccess) problems.push(`${at}: fromAccessIndex ${h.fromAccessIndex} but expected ${nextAccess}`);
        if (c.access.length !== h.toAccessIndex - h.fromAccessIndex + 1) problems.push(`${at}: access range does not match its ${c.access.length} access events`);
        c.access.forEach((a, k) => {
          if (a.accessIndex !== h.fromAccessIndex + k) problems.push(`${at}: access line ${k} has accessIndex ${a.accessIndex}, expected ${h.fromAccessIndex + k}`);
          if (seenAccess.has(a.accessId)) problems.push(`${at}: access event ${a.accessId} appears in more than one export`);
          seenAccess.add(a.accessId);
        });
        nextAccess = h.toAccessIndex + 1;
      } catch (err) {
        problems.push(`${at}: content cannot be parsed: ${(err as Error).message}`);
      }
    }
    nextIndex = Math.max(nextIndex, m.manifest.toIndex + 1);
    previous = m;
  });

  // Every committed event and access event up to the last export appears in exactly one export, unchanged.
  if (input.committedEvents) {
    for (const [index, text] of input.committedEvents) {
      if (index >= nextIndex) continue; // committed after the last export: not due yet
      const exported = seenEvents.get(index);
      if (exported === undefined) problems.push(`committed event ${index} is in no export`);
      else if (exported !== text) problems.push(`committed event ${index} differs from its exported copy`);
    }
    for (const index of seenEvents.keys()) {
      if (!input.committedEvents.has(index)) problems.push(`exported event ${index} is not among the committed events`);
    }
  }
  if (input.committedAccessIds) {
    input.committedAccessIds.slice(0, nextAccess).forEach((id) => {
      if (!seenAccess.has(id)) problems.push(`committed access event ${id} is in no export`);
    });
  }

  // The escrow holder's copies are byte-identical.
  if (input.escrow) {
    const e = input.escrow;
    if (e.manifests.length !== input.manifests.length) problems.push(`escrow holds ${e.manifests.length} manifests, the baseline ${input.manifests.length}`);
    input.manifests.forEach((m, i) => {
      const other = e.manifests[i];
      if (other === undefined || canonicalJson(other) !== canonicalJson(m)) problems.push(`escrow manifest ${i} differs`);
      if (e.contents.get(m.manifest.exportId) !== input.contents.get(m.manifest.exportId)) problems.push(`escrow content of ${m.manifest.exportId} differs`);
    });
  }

  return { ok: problems.length === 0, problems, exports: input.manifests.length, eventsCovered: seenEvents.size, accessCovered: seenAccess.size };
}
