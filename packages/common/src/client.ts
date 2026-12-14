// Shared API v1 client: signs every request (decision C9) and verifies the serving system's signature on
// every response. Used by the conformance suite, and later by the facility client, verifier and scenario
// runner, so they all speak to both systems in exactly the same way.

import { HEADERS, signRequest, verifyResponse } from "./api.ts";
import { canonicalJson } from "./canonical.ts";
import { utf8ToBytes } from "./bytes.ts";
import type { SignedEvent } from "./event.ts";

export interface ClientIdentity {
  /** Registry id of the caller, e.g. "CHPS-014" or "NHIA-01". */
  id: string;
  /** The caller's Ed25519 private key. */
  key: Uint8Array;
}

export interface ApiResponse<T = unknown> {
  status: number;
  /** Parsed JSON body (undefined if the body is not JSON). */
  body: T;
  text: string;
  /** Value of x-served-by. */
  servedBy: string | null;
  /**
   * Whether the response signature verified against `serverPublicKey`:
   * true / false, or null when no server key was given.
   */
  signatureValid: boolean | null;
}

export interface ApiClientOptions {
  baseUrl: string;
  identity?: ClientIdentity;
  /** Public key (base64url) of the serving system, to verify response signatures. */
  serverPublicKey?: string;
  timeoutMs?: number;
}

export class ApiClient {
  readonly opts: ApiClientOptions;

  constructor(opts: ApiClientOptions) {
    this.opts = opts;
  }

  /** Same server and key, acting as another identity. */
  as(identity: ClientIdentity): ApiClient {
    return new ApiClient({ ...this.opts, identity });
  }

  async request<T = unknown>(method: "GET" | "POST", pathWithQuery: string, body?: unknown, overrides: { timestamp?: string; signature?: string } = {}): Promise<ApiResponse<T>> {
    const text = body === undefined ? "" : canonicalJson(body);
    const headers: Record<string, string> = {};
    let requestSignature = "";
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.opts.identity) {
      const timestamp = overrides.timestamp ?? new Date().toISOString();
      requestSignature =
        overrides.signature ?? signRequest({ method, path: pathWithQuery, body: utf8ToBytes(text), timestamp }, this.opts.identity.key);
      headers[HEADERS.signer] = this.opts.identity.id;
      headers[HEADERS.timestamp] = timestamp;
      headers[HEADERS.signature] = requestSignature;
    }
    const res = await fetch(new URL(pathWithQuery, this.opts.baseUrl), {
      method,
      headers,
      ...(body === undefined ? {} : { body: text }),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
    });
    const raw = new Uint8Array(await res.arrayBuffer());
    const resText = new TextDecoder().decode(raw);
    let parsed: unknown;
    try {
      parsed = resText.length > 0 ? JSON.parse(resText) : undefined;
    } catch {
      parsed = undefined;
    }
    let signatureValid: boolean | null = null;
    if (this.opts.serverPublicKey) {
      const sig = res.headers.get(HEADERS.signature);
      const ts = res.headers.get(HEADERS.timestamp);
      signatureValid =
        sig !== null && ts !== null && verifyResponse({ status: res.status, body: raw, timestamp: ts, requestSignature }, sig, this.opts.serverPublicKey);
    }
    return { status: res.status, body: parsed as T, text: resText, servedBy: res.headers.get(HEADERS.servedBy), signatureValid };
  }

  submitEvent(event: SignedEvent) {
    return this.request("POST", "/v1/events", event);
  }
  getEvent(eventId: string) {
    return this.request("GET", `/v1/events/${eventId}`);
  }
  referralEvents(referralId: string) {
    return this.request("GET", `/v1/referrals/${referralId}/events`);
  }
  listReferrals(facility: string, role: "sent" | "received") {
    return this.request("GET", `/v1/referrals?facility=${encodeURIComponent(facility)}&role=${role}`);
  }
  history(from: number, limit: number) {
    return this.request("GET", `/v1/history?from=${from}&limit=${limit}`);
  }
  accessEvents(referralId: string) {
    return this.request("GET", `/v1/access-events?referralId=${encodeURIComponent(referralId)}`);
  }
  checkpoint() {
    return this.request("GET", "/v1/checkpoint");
  }
  exports() {
    return this.request("GET", "/v1/exports");
  }
  health() {
    return this.request("GET", "/health");
  }
}
