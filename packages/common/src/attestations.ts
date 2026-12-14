// Signed statements made by a serving system: receipts, access events and export manifests.
// Shared so that the baseline, the gateways and the verifier sign and check exactly the same bytes.

import { canonicalBytes } from "./canonical.ts";
import { sha256Hex, signMessage, verifyMessage } from "./crypto.ts";
import type { z } from "zod";
import type { accessEventSchema, baselineReceiptSchema, exportManifestSchema, signedAccessEventSchema, signedExportManifestSchema } from "./api.ts";

type BaselineReceipt = z.infer<typeof baselineReceiptSchema>;
type AccessEvent = z.infer<typeof accessEventSchema>;
type SignedAccessEvent = z.infer<typeof signedAccessEventSchema>;
type ExportManifest = z.infer<typeof exportManifestSchema>;
type SignedExportManifest = z.infer<typeof signedExportManifestSchema>;

/** Baseline receipt: signature over canonical {kind, eventId, index, committedAt}. */
export function signBaselineReceipt(r: Omit<BaselineReceipt, "signature">, key: Uint8Array): BaselineReceipt {
  const body = { kind: r.kind, eventId: r.eventId, index: r.index, committedAt: r.committedAt };
  return { ...body, signature: signMessage(key, canonicalBytes(body)) };
}

export function verifyBaselineReceipt(r: BaselineReceipt, publicKey: string): boolean {
  const { signature, ...body } = r;
  return verifyMessage(publicKey, canonicalBytes(body), signature);
}

export function signAccessEvent(access: AccessEvent, servedBy: string, key: Uint8Array): SignedAccessEvent {
  return { access, servedBy, signature: signMessage(key, canonicalBytes({ access, servedBy })) };
}

export function verifyAccessEvent(a: SignedAccessEvent, publicKey: string): boolean {
  return verifyMessage(publicKey, canonicalBytes({ access: a.access, servedBy: a.servedBy }), a.signature);
}

export function signExportManifest(manifest: ExportManifest, key: Uint8Array): SignedExportManifest {
  return { manifest, signature: signMessage(key, canonicalBytes(manifest)) };
}

export function verifyExportManifest(m: SignedExportManifest, publicKey: string): boolean {
  return verifyMessage(publicKey, canonicalBytes(m.manifest), m.signature);
}

/** Hash of a signed manifest: what the next manifest's previousExportHash must equal. */
export function exportManifestHash(m: SignedExportManifest): string {
  return sha256Hex(canonicalBytes(m));
}
