// RFC 8785 JSON Canonicalization Scheme (JCS). Every signature in the system covers these bytes.
// Library: `canonicalize`, by A. Rundgren, co-author of RFC 8785.

import canonicalize from "canonicalize";
import { utf8ToBytes } from "./bytes.ts";

/** The RFC 8785 canonical JSON text of a value. Throws if the value cannot be represented in JSON. */
export function canonicalJson(value: unknown): string {
  const text = canonicalize(value);
  if (text === undefined) throw new Error("value has no JSON representation");
  return text;
}

/** UTF-8 bytes of the canonical JSON text: what gets hashed and signed. */
export function canonicalBytes(value: unknown): Uint8Array {
  return utf8ToBytes(canonicalJson(value));
}
