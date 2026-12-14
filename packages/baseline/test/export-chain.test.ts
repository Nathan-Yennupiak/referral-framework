// Unit tests of the export chain check (docs/plans/M2.md Section 9): a valid chain passes; each kind of break fails.

import { canonicalJson, signExportManifest } from "@referral/common";
import { describe, expect, it } from "vitest";
import { checkExportChain, parseContent } from "../src/export-format.ts";
import { BASELINE_KEY, BASELINE_PUB, buildChain, eventText, makeExport, VALID_SPECS } from "./chain-fixture.ts";

const check = (c: ReturnType<typeof buildChain>, extra: Partial<Parameters<typeof checkExportChain>[0]> = {}) =>
  checkExportChain({ manifests: c.manifests, contents: c.contents, baselinePublicKey: BASELINE_PUB, committedEvents: c.committedEvents, committedAccessIds: c.committedAccessIds, ...extra });

const has = (problems: string[], text: string) => problems.some((p) => p.includes(text));

describe("export content format", () => {
  it("embeds stored event text byte for byte and parses back", () => {
    const { content } = makeExport(0, VALID_SPECS[1]!, null);
    const parsed = parseContent(content);
    expect(parsed.events.map((e) => e.text)).toEqual([5, 6, 7, 8, 9].map(eventText));
    expect(parsed.access).toHaveLength(3);
    for (const i of [5, 6, 7, 8, 9]) expect(content).toContain(`{"event":${eventText(i)},"index":${i},"kind":"EVENT"}\n`);
  });

  it("every line is RFC 8785 canonical JSON", () => {
    const { content } = makeExport(0, VALID_SPECS[1]!, null);
    for (const line of content.trimEnd().split("\n")) expect(canonicalJson(JSON.parse(line))).toBe(line);
  });
});

describe("export chain check", () => {
  it("passes a valid chain, including an empty heartbeat export", () => {
    const r = check(buildChain());
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.exports).toBe(4);
    expect(r.eventsCovered).toBe(12);
    expect(r.accessCovered).toBe(4);
  });

  it("fails on a bad manifest signature", () => {
    const c = buildChain();
    const m = c.manifests[1]!;
    c.manifests[1] = { ...m, manifest: { ...m.manifest, createdAt: "2026-01-01T05:00:00.000Z" } }; // changed after signing
    const r = check(c);
    expect(r.ok).toBe(false);
    expect(has(r.problems, "export 1") && has(r.problems, "signature does not verify")).toBe(true);
  });

  it("fails on a broken hash link", () => {
    const c = buildChain();
    const m = c.manifests[2]!;
    c.manifests[2] = signExportManifest({ ...m.manifest, previousExportHash: "0".repeat(64) }, BASELINE_KEY);
    const r = check(c);
    expect(has(r.problems, "previousExportHash does not link")).toBe(true);
  });

  it("fails on a gap in the index ranges", () => {
    const r = check(buildChain([VALID_SPECS[0]!, { fromIndex: 6, toIndex: 9, fromAccess: 0, toAccess: 2 }]));
    expect(has(r.problems, "(gap)")).toBe(true);
    expect(has(r.problems, "committed event 5 is in no export")).toBe(true);
  });

  it("fails on overlapping ranges", () => {
    const r = check(buildChain([VALID_SPECS[0]!, { fromIndex: 4, toIndex: 9, fromAccess: 0, toAccess: 2 }]));
    expect(has(r.problems, "(overlap)")).toBe(true);
    expect(has(r.problems, "appears in more than one export")).toBe(true);
  });

  it("fails when an event is missing from an export (selective export)", () => {
    const r = check(buildChain([VALID_SPECS[0]!, { fromIndex: 5, toIndex: 9, fromAccess: 0, toAccess: 2, omit: [7] }]));
    expect(has(r.problems, "missing events")).toBe(true);
    expect(has(r.problems, "committed event 7 is in no export")).toBe(true);
  });

  it("fails when a content file is altered", () => {
    const c = buildChain();
    const id = c.manifests[1]!.manifest.exportId;
    c.contents.set(id, c.contents.get(id)!.replace('"type":"ISSUE"', '"type":"DECLINE"'));
    expect(has(check(c).problems, "content hash does not match")).toBe(true);
  });

  it("fails when an exported event differs from the committed record", () => {
    const c = buildChain();
    c.committedEvents.set(3, canonicalJson({ altered: true }));
    expect(has(check(c).problems, "committed event 3 differs")).toBe(true);
  });

  it("fails when a committed access event is in no export", () => {
    const c = buildChain([VALID_SPECS[0]!, { fromIndex: 5, toIndex: 9, fromAccess: 0, toAccess: 1 }, { fromIndex: 10, toIndex: 11, fromAccess: 3, toAccess: 3 }]);
    const r = check(c);
    expect(has(r.problems, "fromAccessIndex 3 but expected 2")).toBe(true);
    expect(has(r.problems, "access event")).toBe(true);
  });

  it("fails when the escrow copy differs from the baseline's", () => {
    const c = buildChain();
    const escrowContents = new Map(c.contents);
    const id = c.manifests[0]!.manifest.exportId;
    escrowContents.set(id, `${escrowContents.get(id)!} `);
    const r = check(c, { escrow: { manifests: c.manifests.slice(0, 3), contents: escrowContents } });
    expect(has(r.problems, "escrow holds 3 manifests")).toBe(true);
    expect(has(r.problems, `escrow content of ${id} differs`)).toBe(true);
  });
});
