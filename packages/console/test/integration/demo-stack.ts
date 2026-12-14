// Integration-test harness for the demo stack (deploy/demo/compose.yaml: the baseline stack plus the console), on
// test ports bound to 127.0.0.1, with a synthetic registry and workload manifest written to a temporary directory.

import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson, type RegistryFile } from "@referral/common";
import type { WorkloadConfig } from "@referral/workload/config";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const COMPOSE = join(REPO, "deploy/demo/compose.yaml");

export const PORTS = { console: 18100, baseline: 18080, escrow: 18090, postgres: 15432 } as const;

export interface DemoStack {
  consoleUrl: string;
  baselineUrl: string;
  project: string;
  down: () => void;
}

export async function startDemoStack(project: string, registry: RegistryFile, config: WorkloadConfig, seed: number): Promise<DemoStack> {
  const dir = mkdtempSync(join(tmpdir(), `${project}-`));
  writeFileSync(join(dir, "registry.json"), `${canonicalJson(registry)}\n`);
  writeFileSync(join(dir, "manifest.json"), `${canonicalJson({ config })}\n`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WORKLOAD_DIR: dir,
    WORKLOAD_SEED: String(seed),
    PG_PORT: String(PORTS.postgres),
    BASELINE_PORT: String(PORTS.baseline),
    ESCROW_PORT: String(PORTS.escrow),
    CONSOLE_PORT: String(PORTS.console),
  };
  const compose = (args: string[]) =>
    execFileSync("docker", ["compose", "-p", project, "-f", COMPOSE, ...args], { env, stdio: ["ignore", "inherit", "inherit"], timeout: 900_000 });
  compose(["down", "-v", "--remove-orphans"]);
  try {
    compose(["up", "-d", "--build", "--wait"]);
  } catch (err) {
    compose(["down", "-v"]);
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  const consoleUrl = `http://127.0.0.1:${PORTS.console}`;
  for (let attempt = 0; ; attempt++) {
    try {
      if ((await fetch(new URL("/health", consoleUrl))).status === 200) break;
    } catch (err) {
      if (attempt >= 10) throw err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return {
    consoleUrl,
    baselineUrl: `http://127.0.0.1:${PORTS.baseline}`,
    project,
    down: () => {
      if (process.env["KEEP_STACK"] !== "1") compose(["down", "-v"]);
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
