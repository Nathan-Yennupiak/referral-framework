// How the facility client reaches the shared record (docs/plans/M4.md Sections 2.2 and 3).
//
// - A Target is one serving system: the baseline, or (M5b) one member's gateway, with the key its responses and
//   receipts are signed with. The client has an ordered list: its own member's gateway first.
// - A Transport sends one signed API v1 request to a target. HttpTransport uses the shared ApiClient, exactly as
//   every other tool does, so both systems are reached in the same way (rule 4).
// - NetworkSwitch simulates loss of connectivity: while off, every request fails as a dropped connection would.
//   The client is not told; it only sees failures, as a real facility would.

import { ApiClient, type ClientIdentity } from "@referral/common";

export interface Target {
  /** A label for journals and failover records, e.g. "baseline" or "gateway-GHS". */
  name: string;
  baseUrl: string;
  /** Public key (base64url) the target signs responses (and, for the baseline, receipts) with. */
  serverPublicKey: string;
}

export interface TransportAnswer {
  status: number;
  body: unknown;
  /** Whether the response signature verified against the target's key. */
  signatureValid: boolean | null;
}

export interface Transport {
  /** Send one request. Throws on network failure (no answer). */
  request(target: Target, identity: ClientIdentity, method: "GET" | "POST", path: string, body?: unknown): Promise<TransportAnswer>;
}

/** The error a request fails with when there is no connectivity. */
export class NetworkDown extends Error {
  constructor() {
    super("network unreachable (simulated)");
    this.name = "NetworkDown";
  }
}

export class HttpTransport implements Transport {
  private readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    this.timeoutMs = timeoutMs;
  }

  async request(target: Target, identity: ClientIdentity, method: "GET" | "POST", path: string, body?: unknown): Promise<TransportAnswer> {
    const client = new ApiClient({ baseUrl: target.baseUrl, serverPublicKey: target.serverPublicKey, identity, timeoutMs: this.timeoutMs });
    const res = await client.request(method, path, body);
    return { status: res.status, body: res.body, signatureValid: res.signatureValid };
  }
}

export type NetworkListener = (online: boolean, at: number) => void;

/** Simulated connectivity for one facility (Section 3). Wraps the real transport. */
export class NetworkSwitch implements Transport {
  private readonly inner: Transport;
  private readonly clock: () => number;
  private readonly listeners = new Set<NetworkListener>();
  private on = true;

  constructor(inner: Transport, clock: () => number = Date.now) {
    this.inner = inner;
    this.clock = clock;
  }

  get online(): boolean {
    return this.on;
  }

  set(online: boolean): void {
    if (online === this.on) return;
    this.on = online;
    const at = this.clock();
    for (const l of this.listeners) l(online, at);
  }

  onChange(l: NetworkListener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  async request(target: Target, identity: ClientIdentity, method: "GET" | "POST", path: string, body?: unknown): Promise<TransportAnswer> {
    if (!this.on) throw new NetworkDown();
    const answer = await this.inner.request(target, identity, method, path, body);
    // Connectivity lost while the request was in flight: the answer never arrives.
    if (!this.on) throw new NetworkDown();
    return answer;
  }
}
