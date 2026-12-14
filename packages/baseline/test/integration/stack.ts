// Integration-test harness: start and stop a baseline stack with Docker Compose (the same compose files a user
// runs), on test ports bound to 127.0.0.1, with a synthetic registry written to a temporary directory.

import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson, deriveKey, publicKeyOf, SYSTEM_IDS, type RegistryEntry, type RegistryFile } from "@referral/common";
import pg from "pg";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const COMPOSE = join(REPO, "deploy/baseline/compose.yaml");
const COMPOSE_FAULTS = join(REPO, "deploy/baseline/compose.faults.yaml");

export const PORTS = { baseline: 18080, escrow: 18090, postgres: 15432 } as const;
export const ADMIN_TOKEN = "integration-test-admin-token";
const OWNER_PW = "lab-owner-only";
const APP_PW = "lab-app-only";

export interface StackOptions {
  project: string;
  registry: RegistryFile;
  seed: number;
  faults?: boolean;
  exportMode?: "interval" | "manual";
  accessLogging?: boolean;
}

export interface Stack {
  baseUrl: string;
  escrowUrl: string;
  seed: number;
  registry: readonly RegistryEntry[];
  baselinePublicKey: string;
  ministryPublicKey: string;
  owner: pg.Pool;
  app: pg.Pool;
  admin: (path: string, body: unknown) => Promise<{ status: number; body: any }>;
  down: () => void;
}

function compose(opts: StackOptions, env: NodeJS.ProcessEnv, args: string[]): void {
  const files = ["-f", COMPOSE, ...(opts.faults ? ["-f", COMPOSE_FAULTS] : [])];
  execFileSync("docker", ["compose", "-p", opts.project, ...files, ...args], { env, stdio: ["ignore", "inherit", "inherit"], timeout: 600_000 });
}

export async function startStack(opts: StackOptions): Promise<Stack> {
  const dir = mkdtempSync(join(tmpdir(), `${opts.project}-`));
  writeFileSync(join(dir, "registry.json"), `${canonicalJson(opts.registry)}\n`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WORKLOAD_DIR: dir,
    WORKLOAD_SEED: String(opts.seed),
    PG_PORT: String(PORTS.postgres),
    BASELINE_PORT: String(PORTS.baseline),
    ESCROW_PORT: String(PORTS.escrow),
    EXPORT_MODE: opts.exportMode ?? "interval",
    ACCESS_LOGGING: opts.accessLogging === false ? "off" : "on",
    ADMIN_TOKEN,
    OWNER_DB_PASSWORD: OWNER_PW,
    APP_DB_PASSWORD: APP_PW,
  };
  compose(opts, env, ["down", "-v", "--remove-orphans"]); // a clean start, even after an aborted run
  try {
    compose(opts, env, ["up", "-d", "--build", "--wait"]);
  } catch (err) {
    compose(opts, env, ["down", "-v"]); // never leave a half-started stack holding the test ports
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  const owner = new pg.Pool({ connectionString: `postgres://custodian:${OWNER_PW}@127.0.0.1:${PORTS.postgres}/referrals`, max: 4 });
  const app = new pg.Pool({ connectionString: `postgres://referral_app:${APP_PW}@127.0.0.1:${PORTS.postgres}/referrals`, max: 4 });
  const baseUrl = `http://127.0.0.1:${PORTS.baseline}`;
  // fetch keeps connections alive: one pooled from a previous stack on the same port fails once. Probe until clean.
  for (let attempt = 0; ; attempt++) {
    try {
      const ok = await Promise.all([fetch(new URL("/health", baseUrl)), fetch(new URL(`http://127.0.0.1:${PORTS.escrow}/health`))]);
      if (ok.every((r) => r.status === 200)) break;
    } catch (err) {
      if (attempt >= 10) throw err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return {
    baseUrl,
    escrowUrl: `http://127.0.0.1:${PORTS.escrow}`,
    seed: opts.seed,
    registry: opts.registry.entries,
    baselinePublicKey: publicKeyOf(deriveKey(opts.seed, SYSTEM_IDS.baseline)),
    ministryPublicKey: publicKeyOf(deriveKey(opts.seed, SYSTEM_IDS.ministry)),
    owner,
    app,
    admin: async (path, body) => {
      const res = await fetch(new URL(path, baseUrl), {
        method: "POST",
        headers: { "content-type": "application/json", "x-admin-token": ADMIN_TOKEN },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : undefined };
    },
    down: () => {
      void owner.end();
      void app.end();
      if (process.env["KEEP_STACK"] !== "1") compose(opts, env, ["down", "-v"]);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Sample `docker stats` for a project's containers until stopped; returns the peak memory per container (MiB). */
export function sampleMemory(project: string): { stop: () => Promise<Record<string, number>> } {
  const peak: Record<string, number> = {};
  let running = true;
  const toMiB = (s: string) => {
    const m = /^([\d.]+)\s*([KMG]i?B)$/.exec(s.trim());
    if (!m) return NaN;
    const f = { KiB: 1 / 1024, KB: 1 / 1024, MiB: 1, MB: 1, GiB: 1024, GB: 1024 }[m[2]!] ?? NaN;
    return Number(m[1]) * f;
  };
  const loop = (async () => {
    while (running) {
      const out = await new Promise<string>((res) =>
        execFile("docker", ["stats", "--no-stream", "--format", "{{.Name}};{{.MemUsage}}"], (_e, stdout) => res(stdout ?? "")),
      );
      for (const line of out.split("\n")) {
        const [name, usage] = line.split(";");
        if (!name?.startsWith(`${project}-`) || usage === undefined) continue;
        const mib = toMiB(usage.split("/")[0]!);
        if (Number.isFinite(mib)) peak[name] = Math.max(peak[name] ?? 0, mib);
      }
    }
  })();
  return {
    stop: async () => {
      running = false;
      await loop;
      return peak;
    },
  };
}
