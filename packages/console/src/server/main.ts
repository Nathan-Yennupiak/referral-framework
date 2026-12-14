// Console backend entry point (demo stack only; never during measured runs). Configuration from the environment:
//   WORKLOAD_DIR     directory with registry.json and manifest.json (default: the thesis workload)
//   WORKLOAD_SEED    seed the registry keys derive from (default 20261214)
//   BASELINE_URL     the serving system (default http://127.0.0.1:8080)
//   CONSOLE_DATA_DIR where the facilities' queues (SQLite) and the synthetic documents are kept (default ./console-data)
//   WEB_DIR          built web pages (default: packages/console/dist/web)
//   HOST, PORT       where to listen (default 127.0.0.1:8100)

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createConsoleApp } from "./app.ts";
import { loadDemo } from "./identities.ts";
import { ConsoleStore } from "./documents.ts";
import { Facilities } from "./facilities.ts";

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const seed = Number(env.WORKLOAD_SEED ?? "20261214");
if (!Number.isSafeInteger(seed)) throw new Error("WORKLOAD_SEED must be an integer");

const demo = loadDemo(resolve(env.WORKLOAD_DIR ?? resolve(here, "../../../../results/workloads/thesis-seed-20261214")), seed);
const dataDir = resolve(env.CONSOLE_DATA_DIR ?? "console-data");
const app = await createConsoleApp({
  demo,
  store: new ConsoleStore(dataDir),
  facilities: new Facilities(demo, dataDir, env.BASELINE_URL ?? "http://127.0.0.1:8080", "baseline"),
  systemName: "baseline",
  webDir: resolve(env.WEB_DIR ?? resolve(here, "../../dist/web")),
  logger: true,
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void app.close().then(() => process.exit(0)));
await app.listen({ host: env.HOST ?? "127.0.0.1", port: Number(env.PORT ?? "8100") });
