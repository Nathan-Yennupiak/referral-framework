// M5a toolchain proof, one command (plan docs/plans/M5a.md, Sections 2.3 to 2.6):
//
//   node packages/prototype/src/m5a/run.ts --run A                      unmodified test network, measured
//   node packages/prototype/src/m5a/run.ts --run B --limits <file>      the same, inside the proposed limits
//
// Run A: bring up fabric-samples' test network in BFT mode (4 orderers, 2 peers), create the channel, deploy the
// trivial TypeScript chaincode, do the Gateway round trip, put it under load, check BFT with one and two orderers
// stopped, and sample every container's memory throughout. Run B repeats it after applying the proposed memory
// limits to every container with `docker update` and setting Fabric's log level to WARNING through each node's
// operations endpoint, so that fabric-samples itself stays unmodified.
//
// Output: results/m5a-toolchain-<run>-<UTC time>/ with summary.json, resources.csv, phases.csv, load.csv,
// containers.json and network.log. Peaks and proposed limits are then computed by analysis/m5a_memory.py.
import { execFileSync } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { startSampler } from "@referral/metrics/resources";
import { loadPhase, ordererCheck, roundTrip } from "./checks.ts";
import { openConnection, ORG1, ORG2, CHAINCODE, CHANNEL } from "./gateway.ts";
import { docker, DOCKER_DISK_PATH, freeGiB, fromWslPath, REPO_DIR, PROTOTYPE_DIR, sleep, toWslPath, wslScript } from "./host.ts";

const { values: opts } = parseArgs({
  options: {
    run: { type: "string", default: "A" },
    limits: { type: "string" },
    out: { type: "string" },
    "idle-seconds": { type: "string", default: "120" },
    "load-rate": { type: "string", default: "10" },
    "load-seconds": { type: "string", default: "180" },
    "skip-orderer-check": { type: "boolean", default: false },
  },
});

const RUN = opts.run!.toUpperCase();
if (RUN !== "A" && RUN !== "B") throw new Error("--run must be A or B");
if (RUN === "B" && !opts.limits) throw new Error("--run B needs --limits <limits.json from analysis/m5a_memory.py>");
const IDLE_S = Number(opts["idle-seconds"]);
const LOAD_RATE = Number(opts["load-rate"]);
const LOAD_S = Number(opts["load-seconds"]);
/** Stop if free space on the Docker disk's volume falls below this (plan risk R-d; agreed 14 December 2026). */
const MIN_FREE_GIB = 10;
const OPERATIONS_PORTS = [9443, 9446, 9447, 9448, 9444, 9445]; // orderer 1-4, peer0.org1, peer0.org2

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const outDir = resolve(opts.out ?? join(REPO_DIR, "results", `m5a-toolchain-${RUN.toLowerCase()}-${stamp}`));
mkdirSync(outDir, { recursive: true });
const log = createWriteStream(join(outDir, "network.log"), { encoding: "utf8" });
const t0 = Date.now();
const phases: string[] = ["phase,start_utc,end_utc,start_ms,end_ms"];
const say = (msg: string) => {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  log.write(line + "\n");
};

async function phase<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const start = Date.now();
  say(`phase ${name}: start`);
  try {
    return await fn();
  } finally {
    const end = Date.now();
    phases.push(`${name},${new Date(start).toISOString()},${new Date(end).toISOString()},${start - t0},${end - t0}`);
    writeFileSync(join(outDir, "phases.csv"), phases.join("\n") + "\n");
    say(`phase ${name}: done in ${((end - start) / 1000).toFixed(1)} s`);
  }
}

async function network(...args: string[]) {
  return wslScript("test-network.sh", args, { log, timeoutMs: 20 * 60_000 });
}

interface ContainerInfo {
  id: string;
  name: string;
  /** peer, orderer, chaincode (run by a peer), chaincode-build (the peer's npm install step during deploy), other. */
  role: string;
  image: string;
  imageId: string;
  repoDigests: string[];
  memoryLimitBytes: number;
  memorySwapBytes: number;
  state: string;
  oomKilled: boolean;
  restartCount: number;
}

async function inspectAll(): Promise<ContainerInfo[]> {
  const ids = (await docker(["ps", "-aq"])).split(/\s+/).filter(Boolean);
  if (ids.length === 0) return [];
  const raw = JSON.parse(await docker(["inspect", ...ids])) as any[];
  const out: ContainerInfo[] = [];
  for (const c of raw) {
    const imageId = c.Image as string;
    const img = JSON.parse(await docker(["image", "inspect", imageId]))[0];
    const name = String(c.Name).replace(/^\//, "");
    const role = roleOf(name, String(img.Config?.Labels?.["org.opencontainers.image.description"] ?? ""));
    out.push({
      id: c.Id,
      name,
      role,
      image: c.Config.Image,
      imageId,
      repoDigests: img.RepoDigests ?? [],
      memoryLimitBytes: c.HostConfig.Memory,
      memorySwapBytes: c.HostConfig.MemorySwap,
      state: c.State.Status,
      oomKilled: c.State.OOMKilled,
      restartCount: c.RestartCount,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** A container's role from its name and image labels (see ContainerInfo.role). */
function roleOf(name: string, imageDescription: string): string {
  if (/^peer\d/.test(name)) return "peer";
  if (/^orderer\d*\./.test(name)) return "orderer";
  if (name.startsWith("dev-peer")) return "chaincode";
  if (imageDescription.includes("Node.js Smart Contracts")) return "chaincode-build";
  return "other";
}

/** Inspect one container by name, for its role; "gone" if it no longer exists. */
async function roleByName(name: string): Promise<string> {
  const out = await docker(["inspect", "--format", "{{.Image}}", name], { allowFailure: true });
  const imageId = out.trim();
  if (!imageId) return "gone";
  const desc = await docker(["image", "inspect", "--format", '{{index .Config.Labels "org.opencontainers.image.description"}}', imageId], {
    allowFailure: true,
  });
  return roleOf(name, desc.trim());
}

/** The analysis script's container key: chaincode containers are named after their peer, not the hash. */
function limitKey(name: string): string {
  const m = /^dev-(peer\d+\.org\d+\.example\.com)-/.exec(name);
  return m ? `chaincode@${m[1]}` : name;
}

async function applyLimits(limitsMiB: Record<string, number>, which: (name: string) => boolean): Promise<Record<string, number>> {
  const applied: Record<string, number> = {};
  for (const c of await inspectAll()) {
    if (c.state !== "running" || !which(c.name)) continue;
    const mib = limitsMiB[limitKey(c.name)];
    if (mib === undefined) throw new Error(`no proposed limit for container ${c.name} (${limitKey(c.name)})`);
    // --memory-swap equal to --memory: no swap for the container.
    await docker(["update", "--memory", `${mib}m`, "--memory-swap", `${mib}m`, c.name]);
    applied[c.name] = mib;
    say(`limit ${c.name}: ${mib} MiB`);
  }
  return applied;
}

async function setLogLevelWarning(): Promise<Record<number, string>> {
  const result: Record<number, string> = {};
  for (const port of OPERATIONS_PORTS) {
    const res = await fetch(`http://localhost:${port}/logspec`, { method: "PUT", body: JSON.stringify({ spec: "warning" }) });
    const check = await fetch(`http://localhost:${port}/logspec`).then((r) => r.json() as Promise<{ spec: string }>);
    result[port] = `PUT ${res.status}; now ${check.spec}`;
    if (res.status !== 204 && res.status !== 200) throw new Error(`logspec on :${port} returned ${res.status}`);
    // Fabric reports the level back in its short form ("warn").
    if (check.spec !== "warn" && check.spec !== "warning") throw new Error(`logspec on :${port} is ${check.spec}`);
  }
  return result;
}

async function main() {
  const summary: Record<string, unknown> = { run: RUN, startedUtc: new Date(t0).toISOString(), outDir };
  const save = () => writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");

  // Preflight: one stack at a time, and enough disk.
  const running = (await docker(["ps", "--format", "{{.Names}}"])).split(/\s+/).filter(Boolean);
  if (running.length > 0) throw new Error(`other containers are running; stop them first (one stack at a time): ${running.join(", ")}`);
  const free = await freeGiB(DOCKER_DISK_PATH);
  summary["freeGiBBefore"] = Number(free.toFixed(2));
  if (free < MIN_FREE_GIB) throw new Error(`only ${free.toFixed(1)} GiB free on the Docker disk's volume; need ${MIN_FREE_GIB}`);
  const dockerInfo = JSON.parse(await docker(["info", "--format", "{{json .}}"]));
  summary["host"] = {
    node: process.version,
    dockerServer: dockerInfo.ServerVersion,
    dockerMemTotalBytes: dockerInfo.MemTotal,
    dockerCpus: dockerInfo.NCPU,
    kernel: dockerInfo.KernelVersion,
    swapLimitSupport: dockerInfo.SwapLimit,
  };
  const limits: Record<string, number> | undefined =
    RUN === "B" ? (JSON.parse(readFileSync(resolve(opts.limits!), "utf8")).limitsMiB as Record<string, number>) : undefined;
  summary["limitsProposedMiB"] = limits ?? null;
  save();

  // Containers that existed before this run are never touched or attributed to it.
  const before = new Set((await docker(["ps", "-aq", "--no-trunc"])).split(/\s+/).filter(Boolean));
  const seen = new Map<string, ContainerInfo>();
  const remember = (list: ContainerInfo[]) => {
    for (const c of list) if (!before.has(c.id)) seen.set(c.id, c);
    return list;
  };

  const fabricHome = (await wslScript("test-network.sh", ["--home"])).stdout.trim();
  const organizations = fromWslPath(`${fabricHome}/fabric-samples/test-network/organizations`);

  // Every container the sampler sees is inspected at first sight, while it still exists: the peers' chaincode build
  // containers live only seconds and are named at random.
  const sampledRoles = new Map<string, Promise<string>>();
  const sampler = startSampler(join(outDir, "resources.csv"), t0, (name) => sampledRoles.set(name, roleByName(name)));
  try {
    await phase("down-before", () => network("down"));
    await phase("up", () => network("up", "-bft"));
    if (limits) {
      summary["limitsAppliedNodesMiB"] = await applyLimits(limits, (n) => !n.startsWith("dev-"));
      summary["logspec"] = await setLogLevelWarning();
    }
    await phase("create-channel", () => network("createChannel", "-bft", "-c", CHANNEL));
    await phase("idle-1", () => sleep(IDLE_S * 1000));
    const staged = (
      await wslScript("stage-chaincode.sh", [toWslPath(join(PROTOTYPE_DIR, "toolchain", "chaincode-hello")), CHAINCODE], { log })
    ).stdout.trim().split("\n").pop()!;
    await phase("deploy", () => network("deployCC", "-c", CHANNEL, "-ccn", CHAINCODE, "-ccp", staged, "-ccl", "typescript"));
    if (limits) summary["limitsAppliedChaincodeMiB"] = await applyLimits(limits, (n) => n.startsWith("dev-"));
    summary["containersAfterDeploy"] = remember(await inspectAll());
    save();

    const org1 = await openConnection(organizations, ORG1);
    const org2 = await openConnection(organizations, ORG2);
    try {
      const rt = await phase("round-trip", () => roundTrip(org1, org2, `m5a-${stamp}`, `hello-${process.pid}-${t0}`));
      summary["roundTrip"] = rt;
      save();
      say(rt.passed ? "round trip PASSED" : `round trip FAILED: ${rt.failures.join("; ")}`);
      summary["load"] = await phase("load", () => loadPhase(org1, LOAD_RATE, LOAD_S, join(outDir, "load.csv")));
      save();
      await phase("idle-2", () => sleep(IDLE_S * 1000));
      if (!opts["skip-orderer-check"]) {
        summary["ordererCheck"] = await phase("orderer-check", () => ordererCheck(org1, stamp));
        save();
      }
    } finally {
      org1.close();
      org2.close();
    }
    summary["containersAtEnd"] = remember(await inspectAll());
  } finally {
    await sampler.stop();
    summary["samples"] = sampler.count();
    summary["samplerErrors"] = sampler.errors();
    save();
    // Roles of every container this run created, for analysis/m5a_memory.py.
    const roles: Record<string, string> = Object.fromEntries([...seen.values()].map((c) => [c.name, c.role]));
    for (const [name, role] of sampledRoles) roles[name] ??= await role;
    writeFileSync(join(outDir, "roles.json"), JSON.stringify(roles, null, 2) + "\n");
    await phase("down-after", () => network("down"));
    // network.sh down leaves the peers' chaincode build containers behind ("Created"). Remove the ones this run
    // created, and their untagged images; nothing else.
    const builds = [...seen.values()].filter((c) => c.role === "chaincode-build");
    if (builds.length) {
      await docker(["rm", ...builds.map((c) => c.id)], { allowFailure: true });
      for (const imageId of new Set(builds.map((c) => c.imageId))) {
        const tags = (await docker(["image", "inspect", "--format", "{{len .RepoTags}}", imageId], { allowFailure: true })).trim();
        if (tags === "0") await docker(["image", "rm", imageId], { allowFailure: true });
      }
      summary["chaincodeBuildContainersRemoved"] = builds.map((c) => c.name);
    }
    summary["freeGiBAfter"] = Number((await freeGiB(DOCKER_DISK_PATH)).toFixed(2));
    summary["finishedUtc"] = new Date().toISOString();
    summary["gitCommit"] = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_DIR, encoding: "utf8" }).trim();
    summary["gitDirty"] = execFileSync("git", ["status", "--porcelain"], { cwd: REPO_DIR, encoding: "utf8" }).trim() !== "";
    save();
  }
  const rt = summary["roundTrip"] as { passed?: boolean } | undefined;
  const oom = ((summary["containersAtEnd"] as ContainerInfo[] | undefined) ?? []).filter((c) => c.oomKilled).map((c) => c.name);
  say(`out: ${outDir}`);
  say(`round trip: ${rt?.passed ? "passed" : "FAILED"}; OOM-killed containers: ${oom.length ? oom.join(", ") : "none"}`);
  if (!rt?.passed || oom.length) process.exitCode = 1;
}

main().catch((e) => {
  say(`ERROR: ${(e as Error).stack ?? e}`);
  process.exitCode = 1;
});
