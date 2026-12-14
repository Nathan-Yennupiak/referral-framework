// A transport wrapper that injects the faults of docs/plans/M4.md Section 4, on submissions only:
//   drop        the request never leaves (no answer)
//   lose        the request is delivered, the answer is lost (the client sees no answer)
//   hang-before the client crashes after marking SUBMITTED, before the request leaves
//   hang-after  the request is delivered and processed, then the client crashes before the answer arrives
// A "hang" never resolves: the test then abandons the client and opens a new one on the same file.

import type { ClientIdentity } from "@referral/common";
import { NetworkDown, type Target, type Transport, type TransportAnswer } from "../src/transport.ts";

export type Fault = "drop" | "lose" | "hang-before" | "hang-after";

export class FaultyTransport implements Transport {
  private readonly inner: Transport;
  private armed: Fault | undefined;
  /** Resolves when the armed fault has fired (for hang-after: once the server has processed the request). */
  fired: Promise<void> = Promise.resolve();
  private fire: () => void = () => undefined;
  /** Events the server newly committed whose answer the client never received. */
  readonly lostCommits = new Set<string>();

  constructor(inner: Transport) {
    this.inner = inner;
  }

  arm(f: Fault): void {
    this.armed = f;
    this.fired = new Promise((r) => (this.fire = r));
  }

  disarm(): void {
    this.armed = undefined;
    this.fire();
  }

  async request(target: Target, identity: ClientIdentity, method: "GET" | "POST", path: string, body?: unknown): Promise<TransportAnswer> {
    const f = method === "POST" ? this.armed : undefined;
    if (f === undefined) return this.inner.request(target, identity, method, path, body);
    this.armed = undefined;
    if (f === "drop") {
      this.fire();
      throw new NetworkDown();
    }
    if (f === "hang-before") {
      this.fire();
      return new Promise<never>(() => undefined);
    }
    const answer = await this.inner.request(target, identity, method, path, body);
    const b = answer.body as { duplicate?: boolean; eventId?: string } | undefined;
    if (answer.status === 200 && b?.duplicate === false && b.eventId) this.lostCommits.add(b.eventId);
    this.fire();
    if (f === "lose") throw new NetworkDown();
    return new Promise<never>(() => undefined);
  }
}
