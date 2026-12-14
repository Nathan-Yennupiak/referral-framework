// The facility clients embedded in the console (SPEC.md Section 13; docs/plans/M4.md Section 6): one offline client
// per facility, each with its own SQLite queue file and its own simulated network switch. Every event the console
// records goes through its facility's queue, online or not, and every read a facility makes goes through its switch,
// so an offline facility can neither send nor read, exactly like a facility that has lost its connection.

import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FacilityClient, HttpTransport, NetworkSwitch, type Target, type TransportAnswer } from "@referral/client";
import type { Receipt } from "@referral/common";
import type { Demo } from "./identities.ts";

export interface Facility {
  client: FacilityClient;
  net: NetworkSwitch;
}

export class Facilities {
  private readonly demo: Demo;
  private readonly dir: string;
  private readonly target: Target;
  private readonly http: HttpTransport;
  private readonly open = new Map<string, Facility>();

  constructor(demo: Demo, dataDir: string, systemUrl: string, systemName: string) {
    this.demo = demo;
    this.dir = join(dataDir, "queues");
    mkdirSync(this.dir, { recursive: true });
    this.target = { name: systemName, baseUrl: systemUrl, serverPublicKey: demo.serverPublicKey };
    this.http = new HttpTransport(10_000);
    // Reopen every queue a previous run left, so nothing recorded earlier is forgotten.
    for (const f of readdirSync(this.dir)) {
      const id = /^([A-Z]{2,6}-\d{2,3})\.sqlite$/.exec(f)?.[1];
      if (id !== undefined && demo.registry.get(id)?.kind === "FACILITY") this.get(id);
    }
  }

  /** The facility's client and switch, opened (and started) on first use. Facilities only: NHIA signs no events. */
  get(id: string): Facility {
    const existing = this.open.get(id);
    if (existing) return existing;
    const key = this.demo.keys.get(id);
    if (key === undefined || this.demo.registry.get(id)?.kind !== "FACILITY") throw new Error(`${id} is not a facility`);
    const net = new NetworkSwitch(this.http);
    const client = new FacilityClient({
      facilityId: id,
      key,
      dbPath: join(this.dir, `${id}.sqlite`),
      targets: [this.target],
      transport: net,
      network: net,
      registry: this.demo.registry,
    });
    client.run();
    const f = { client, net };
    this.open.set(id, f);
    return f;
  }

  has(id: string): boolean {
    return this.open.has(id) || existsSync(join(this.dir, `${id}.sqlite`));
  }

  online(id: string): boolean {
    return this.open.get(id)?.net.online ?? true;
  }

  /** A read as `id`: through the facility's switch (so it fails while offline); a reader reads directly. */
  read(id: string, path: string): Promise<TransportAnswer> {
    const key = this.demo.keys.get(id)!;
    const via = this.demo.registry.get(id)?.kind === "FACILITY" ? this.get(id).net : this.http;
    return via.request(this.target, { id, key }, "GET", path);
  }

  /** A receipt for an event, from whichever facility's queue holds it. */
  receipt(eventId: string): Receipt | undefined {
    for (const f of this.open.values()) {
      const r = f.client.receipt(eventId);
      if (r !== undefined) return r;
    }
    return undefined;
  }

  allReceipts(): Map<string, Receipt> {
    const out = new Map<string, Receipt>();
    for (const f of this.open.values()) for (const q of f.client.queue()) if (q.receipt) out.set(q.eventId, q.receipt);
    return out;
  }

  async close(): Promise<void> {
    for (const f of this.open.values()) {
      await f.client.stop();
      f.client.close();
    }
    this.open.clear();
  }
}
