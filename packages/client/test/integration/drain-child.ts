// Child process for the SIGKILL test: opens a facility's queue file and delivers until the queue is empty.
// Usage: node drain-child.ts <dbPath> <facilityId> <baseUrl> <serverPublicKey>

import { FacilityClient } from "../../src/client.ts";
import { HttpTransport } from "../../src/transport.ts";
import { keyOf, registry } from "../fixtures.ts";

const [dbPath, facilityId, baseUrl, serverPublicKey] = process.argv.slice(2) as [string, string, string, string];
const client = new FacilityClient({
  facilityId,
  key: keyOf(facilityId),
  dbPath,
  targets: [{ name: "baseline", baseUrl, serverPublicKey }],
  transport: new HttpTransport(10_000),
  registry,
});
client.run();
while (client.queueLength() > 0) await new Promise((r) => setTimeout(r, 20));
await client.stop();
client.close();
process.stdout.write("DRAINED\n");
