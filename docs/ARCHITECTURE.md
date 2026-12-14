# Architecture

This document grows milestone by milestone. It currently covers the **shared domain model** (M1): what a
referral record is, the rules that govern it, and how every piece of it is signed. The four layers of the
framework (governance, data, identity and access, integration), the offline protocol and the trust
assumptions of each component are added as they are built (M2–M6).

Fabric terms are defined where they first appear, from M5 onwards.

---

## 1. One shared model, two systems

The baseline and the prototype must differ only in how the shared record is stored, ordered and replicated
(SPEC.md Section 2, rule 4; Chapter Three §3.5). Everything else lives in one package, `packages/common`,
and both systems use it unchanged:

| Module | What it defines |
| --- | --- |
| `event.ts` | The referral event: its fields, which fields each type may carry, and how it is signed |
| `lifecycle.ts` | The rules: which events are accepted in which state, signed by whom, and the error code for each rejection |
| `registry.ts` | The facility registry: who may take part, with which public key |
| `read-rules.ts` | Who may read which referral |
| `api.ts` | The HTTP API both systems serve, and how requests and responses are signed |
| `canonical.ts`, `crypto.ts`, `bytes.ts` | Canonical JSON (RFC 8785), SHA-256, Ed25519 (RFC 8032), base64url |

The prototype's chaincode will run the same `lifecycle.ts`; the verifier uses it to replay histories.

## 2. A referral is a sequence of signed events

A referral is never a row that gets updated. It is a list of **events**, each signed by the facility that
produced it:

```
ISSUE  ->  ACKNOWLEDGE  ->  ARRIVAL  ->  COUNTER_REFERRAL
  \-> REDIRECT (to another facility; may repeat)
  \-> DECLINE                \-> NON_ARRIVAL
CORRECTION may be appended at any point
```

The current **state** of a referral is computed by applying its events in committed order. Nothing is
overwritten. A correction is a new event that points at the event it corrects (R3).

An event carries metadata and hashes only (R4):
- identifiers: ULIDs for the event and the referral, plus facility identifiers;
- the event type;
- an urgency and a random patient **token**, on `ISSUE` only;
- an optional SHA-256 hash of a referral document, never the document itself;
- a short reason code;
- a timestamp;
- the signer, and the signature.

Every field is always present (`null` where it does not apply), and unknown fields are rejected. An event
therefore has exactly one canonical form, and nothing extra can be smuggled into the record.

## 3. The rules (SPEC.md Section 8)

| From state | Event | To state | Must be signed by |
| --- | --- | --- | --- |
| (none) | ISSUE | ISSUED | the referring facility (`fromFacility`) |
| ISSUED | ACKNOWLEDGE | ACKNOWLEDGED | the current receiving facility (`toFacility`) |
| ISSUED | REDIRECT | ISSUED, with a new receiving facility | the current receiving facility |
| ISSUED | DECLINE | DECLINED (final) | the current receiving facility |
| ACKNOWLEDGED | ARRIVAL | ARRIVED | the current receiving facility |
| ACKNOWLEDGED | NON_ARRIVAL | NOT_ARRIVED (final) | the current receiving facility |
| ARRIVED | COUNTER_REFERRAL | CLOSED (final) | the current receiving facility |
| any | CORRECTION | unchanged | the facility that signed the corrected event |

**Order of checks.** Both systems must give the same answer for the same bad event, so the checks always run
in this order (decision C2):

1. **Malformed input** → `INVALID_EVENT`.
2. **Same `eventId` already stored**: identical bytes → accepted as a duplicate, and the original receipt is returned (so a retry is safe); different bytes → `DUPLICATE_CONFLICT`.
3. **Signer not a registered facility** → `NOT_AUTHORISED`.
4. **Signature does not verify with the signer's registered key** → `BAD_SIGNATURE`.
5. **Signer not the one the table requires** → `NOT_AUTHORISED`.
6. **Transition not allowed** → `INVALID_TRANSITION`. This also covers the event's parties not matching the referral's current state, or an invalid redirect or correction target.

**No input/output inside the rules.** `decide(event, state, storedSameId, registry)` is a pure function. The
caller fetches what it needs and passes it in. This is what allows the same code to run in a PostgreSQL
service, in Fabric chaincode (where every endorsing peer must compute the same result) and in the verifier.
A test fails the build if a rule module touches a clock, randomness, timers, the process, files or the
network.

**Replaying a history.** `replayHistory(events, registry)` re-applies a referral's whole history from
scratch. It reports the first event that the rules would have rejected. This is how the verifier will
detect, after the fact, an invalid change that colluding members managed to commit (SPEC.md Section 12;
scenario E3(e)).

## 4. Signatures

Everything that matters is signed with **Ed25519** (RFC 8032), always over **canonical JSON** (RFC 8785).
Canonical JSON sorts keys and fixes number and string formatting, so a given value always has exactly the
same bytes, and the signature therefore depends on content, not formatting.

| What | Signed by | Covers |
| --- | --- | --- |
| An event | The facility in `signer` | Every field of the event except `signature` |
| An API request | The calling facility (or NHIA) | `{method, path, bodySha256, timestamp}`; requests more than 5 minutes from the server's clock are rejected |
| An API response | The serving system (the baseline's key, or the member's key for a gateway) | `{status, bodySha256, timestamp, requestSignature}`, which binds each response to the request it answers |
| An access event | The serving system | The access record (who read which referral, when) |

Verification is strict (RFC 8032, not the more permissive ZIP-215 rules), so one event cannot have two
different valid signatures (DECISIONS D-011).

## 5. Who may read what (decisions C7 and C8)

- A facility may read a referral it sent or received. That includes one it received and later redirected elsewhere, because it held the referral.
- NHIA, registered as a `READER`, may read every referral but can never sign an event.
- Every successful read is recorded as an access event (R8), from M2 onwards.

## 6. The synthetic workload

`packages/workload` generates the referral traffic of a stylised region. The parameters are in
`docs/EXPERIMENTS.md`. The generator is fully determined by its seed:
- random choices come from a seeded `xoroshiro128+` generator;
- facility keys are derived from the seed;
- ULIDs use the synthetic clock;
- Ed25519 signatures are deterministic.

The same seed therefore gives byte-identical files on any machine. CI checks this on both Node versions
against a pinned checksum.

Replay is **open-loop**: each event is sent at its scheduled time whether or not earlier requests have
answered, so a slow system cannot reduce its own load. Events of one referral are kept at least 10 seconds
apart in the schedule (M1-Q5), and never reordered.
