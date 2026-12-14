// Entry point of the escrow store (container "escrow"), held by the MINISTRY identity.

import { deriveKey, publicKeyOf, SYSTEM_IDS } from "@referral/common";
import { createEscrowApp } from "./escrow.ts";
import { env, envInt } from "./env.ts";

const seed = envInt("WORKLOAD_SEED");
const app = createEscrowApp({
  dataDir: env("ESCROW_DATA_DIR", "/data"),
  baselinePublicKey: publicKeyOf(deriveKey(seed, SYSTEM_IDS.baseline)),
  ministryKey: deriveKey(seed, SYSTEM_IDS.ministry),
});
await app.listen({ host: "0.0.0.0", port: envInt("PORT", 8090) });
console.error("escrow store listening");
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void app.close().then(() => process.exit(0)));
