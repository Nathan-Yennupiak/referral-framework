// Reference test vectors for the cryptographic and encoding building blocks.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  bytesToHex,
  canonicalJson,
  fromBase64Url,
  hexToBytes,
  publicKeyOf,
  sha256Hex,
  signMessage,
  toBase64Url,
  utf8ToBytes,
  verifyMessage,
} from "../src/index.ts";

describe("SHA-256 (FIPS 180-4 known answers)", () => {
  it("hashes the empty string", () => {
    expect(sha256Hex(new Uint8Array())).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
  it('hashes "abc"', () => {
    expect(sha256Hex(utf8ToBytes("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("Ed25519 (RFC 8032 Section 7.1 test vectors)", () => {
  const vectors = [
    {
      name: "TEST 1 (empty message)",
      secret: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
      public: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
      message: "",
      signature:
        "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
    },
    {
      name: "TEST 2 (one byte)",
      secret: "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
      public: "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
      message: "72",
      signature:
        "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
    },
  ];
  for (const v of vectors) {
    it(`${v.name}: public key, signature and verification match`, () => {
      const sk = hexToBytes(v.secret);
      const msg = hexToBytes(v.message);
      expect(bytesToHex(fromBase64Url(publicKeyOf(sk)))).toBe(v.public);
      const sig = signMessage(sk, msg);
      expect(bytesToHex(fromBase64Url(sig))).toBe(v.signature);
      expect(verifyMessage(toBase64Url(hexToBytes(v.public)), msg, sig)).toBe(true);
    });
  }
  it("rejects a signature over a different message, and malformed inputs, without throwing", () => {
    const sk = hexToBytes(vectors[1]!.secret);
    const pub = publicKeyOf(sk);
    const sig = signMessage(sk, utf8ToBytes("a"));
    expect(verifyMessage(pub, utf8ToBytes("b"), sig)).toBe(false);
    expect(verifyMessage("not-a-key", utf8ToBytes("a"), sig)).toBe(false);
    expect(verifyMessage(pub, utf8ToBytes("a"), "%%%")).toBe(false);
    expect(verifyMessage(pub, utf8ToBytes("a"), sig.slice(0, 85))).toBe(false);
  });
});

describe("RFC 8785 JSON canonicalization", () => {
  it("matches the RFC 8785 Section 3.2.2 example (numbers, strings, literals)", () => {
    const input = {
      numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 0.000000000000000000000000001],
      string: "€$\u000f\nA'B\"\\\\\"/",
      literals: [null, true, false],
    };
    expect(canonicalJson(input)).toBe(
      String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\u000f\nA'B\"\\\\\"/"}`,
    );
  });
  it("sorts keys by UTF-16 code units (RFC 8785 Section 3.2.3 example)", () => {
    const input = {
      "€": "Euro Sign",
      "\r": "Carriage Return",
      "דּ": "Hebrew Letter Dalet With Dagesh",
      "1": "One",
      "😀": "Emoji: Grinning Face",
      "\u0080": "Control",
      "ö": "Latin Small Letter O With Diaeresis",
    };
    const keys = Object.keys(JSON.parse(canonicalJson(input)) as object);
    // JSON.parse re-orders integer-like keys ("1") first, so compare the text order instead.
    const text = canonicalJson(input);
    const order = ["\\r", "1", "\u0080", "ö", "€", "😀", "דּ"].map((k) => text.indexOf(`"${k}"`));
    expect(order.every((pos, i) => pos >= 0 && (i === 0 || pos > order[i - 1]!))).toBe(true);
    expect(keys).toHaveLength(7);
  });
  it("is independent of the order in which keys were inserted", () => {
    expect(canonicalJson({ b: 1, a: [true, { d: null, c: "x" }] })).toBe(canonicalJson({ a: [true, { c: "x", d: null }], b: 1 }));
  });
  it("throws for values with no JSON representation", () => {
    expect(() => canonicalJson(undefined)).toThrow();
  });
});

describe("base64url", () => {
  it("round-trips any byte string (property)", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 100 }), (bytes) => {
        expect(bytesToHex(fromBase64Url(toBase64Url(bytes)))).toBe(bytesToHex(bytes));
      }),
    );
  });
  it("matches RFC 4648 test vectors (without padding)", () => {
    const cases: [string, string][] = [["", ""], ["f", "Zg"], ["fo", "Zm8"], ["foo", "Zm9v"], ["foob", "Zm9vYg"], ["fooba", "Zm9vYmE"], ["foobar", "Zm9vYmFy"]];
    for (const [plain, enc] of cases) expect(toBase64Url(utf8ToBytes(plain))).toBe(enc);
  });
  it("rejects invalid characters, impossible lengths and non-canonical trailing bits", () => {
    expect(() => fromBase64Url("Zm9v+")).toThrow();
    expect(() => fromBase64Url("Z")).toThrow();
    expect(() => fromBase64Url("Zh")).toThrow(); // "Zg" is the only canonical encoding of "f"
  });
});
