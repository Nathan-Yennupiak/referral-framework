// Entry point of the baseline service (container "baseline").

import { deriveKey, SYSTEM_IDS } from "@referral/common";
import pg from "pg";
import { env, envBool, envInt } from "./env.ts";
import { Exporter } from "./exporter.ts";
import { noFaults } from "./faults.ts";
import { createBaselineApp } from "./server.ts";
import { Store } from "./store.ts";

const seed = envInt("WORKLOAD_SEED");
const key = deriveKey(seed, SYSTEM_IDS.baseline);
const pool = new pg.Pool({ connectionString: env("DATABASE_URL"), max: envInt("DB_POOL_MAX", 20) });
const store = new Store(pool, key);
const faultsEnabled = envBool("FAULTS_ENABLED", false);
const exportMode = env("EXPORT_MODE", "interval");
if (exportMode !== "interval" && exportMode !== "manual") throw new Error("EXPORT_MODE must be interval or manual");
const faultState = { current: noFaults() };

// The registry is loaded into the database by the init container, as the owner. Wait for it.
let registry = await store.loadRegistry().catch(() => new Map());
for (let i = 0; registry.size === 0; i++) {
  if (i === 120) throw new Error("registry is still empty after 120 s");
  await new Promise((r) => setTimeout(r, 1000));
  registry = await store.loadRegistry().catch(() => new Map());
}

const exporter = new Exporter({
  store,
  key,
  escrowUrl: process.env["ESCROW_URL"] || null,
  omitted: () => faultState.current.omitFromExport,
  log: (m) => console.error(m),
});

const adminToken = faultsEnabled || exportMode === "manual" ? env("ADMIN_TOKEN") : "";
const app = createBaselineApp({
  store,
  registry,
  key,
  exporter,
  accessLogging: envBool("ACCESS_LOGGING", true),
  ...(faultsEnabled ? { faults: { ownerPool: new pg.Pool({ connectionString: env("OWNER_DATABASE_URL"), max: 2 }), adminToken, state: faultState } } : {}),
  ...(exportMode === "manual" ? { manualExport: { adminToken } } : {}),
});

if (exportMode === "interval") {
  const minutes = envInt("EXPORT_INTERVAL_MINUTES", 60);
  setInterval(() => {
    exporter.exportNow(new Date()).catch((err: unknown) => console.error("export failed:", err));
  }, minutes * 60_000);
}

await app.listen({ host: "0.0.0.0", port: envInt("PORT", 8080) });
console.error(
  `baseline listening: registry ${registry.size} entries, access logging ${envBool("ACCESS_LOGGING", true) ? "on" : "off"}, ` +
    `faults ${faultsEnabled ? "ENABLED" : "disabled"}, export ${exportMode}`,
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app.close().then(() => pool.end()).then(() => process.exit(0));
  });
}
