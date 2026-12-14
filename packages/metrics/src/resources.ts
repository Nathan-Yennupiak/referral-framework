// Per-container resource sampler (SPEC.md Section 3: "a small script polling the Docker API (`docker stats`-equivalent)
// at 1 s intervals, written to `resources.csv`"). No Prometheus, no cAdvisor.
//
// It runs `docker stats --format json` as one long stream. Docker refreshes every container about once a second and
// adds containers that start later (for example the chaincode containers the peers launch). Every raw sample is
// written, never just a peak: peaks and limits are computed afterwards from the file by scripts in analysis/ (rule 1).
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { createInterface } from "node:readline";

export const RESOURCES_HEADER = "utc,t_ms,container,mem_mib,mem_limit_mib,cpu_pct,pids";

export interface Sample {
  container: string;
  memMiB: number;
  memLimitMiB: number;
  cpuPct: number;
  pids: number;
}

const UNITS: Record<string, number> = {
  b: 1 / (1024 * 1024),
  kib: 1 / 1024,
  mib: 1,
  gib: 1024,
  tib: 1024 * 1024,
  // Decimal units, which Docker uses in some fields and versions.
  kb: 1000 / (1024 * 1024),
  mb: 1e6 / (1024 * 1024),
  gb: 1e9 / (1024 * 1024),
  tb: 1e12 / (1024 * 1024),
};

/** "10.5MiB" -> 10.5 (MiB). Throws on anything it does not understand, so a format change cannot pass silently. */
export function parseSize(text: string): number {
  const m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z]+)\s*$/.exec(text);
  const unit = m?.[2]?.toLowerCase();
  const factor = unit === undefined ? undefined : UNITS[unit];
  if (!m || factor === undefined) throw new Error(`unrecognised size: ${JSON.stringify(text)}`);
  return Number(m[1]) * factor;
}

/** "1.25%" -> 1.25. "--" (a container that is starting or stopping) -> NaN. */
export function parsePercent(text: string): number {
  const t = text.trim();
  if (t === "--" || t === "") return Number.NaN;
  const m = /^([0-9]+(?:\.[0-9]+)?)%$/.exec(t);
  if (!m) throw new Error(`unrecognised percentage: ${JSON.stringify(text)}`);
  return Number(m[1]);
}

/**
 * One line of `docker stats --format json` -> a sample, or null for lines that carry no reading (blank lines, terminal
 * control codes, a container reported as "--" while it starts or stops).
 */
export function parseStatsLine(line: string): Sample | null {
  // Docker may prefix a refresh with "clear screen" escape codes.
  // eslint-disable-next-line no-control-regex
  const clean = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim();
  if (clean === "") return null;
  const raw = JSON.parse(clean) as Record<string, unknown>;
  const name = String(raw["Name"] ?? "");
  const mem = String(raw["MemUsage"] ?? "");
  if (name === "" || name === "--") return null;
  if (mem.startsWith("--") || mem.trim() === "") return null;
  const [used, limit] = mem.split("/");
  if (used === undefined || limit === undefined) throw new Error(`unrecognised MemUsage: ${JSON.stringify(mem)}`);
  const pidsText = String(raw["PIDs"] ?? "");
  return {
    container: name,
    memMiB: parseSize(used),
    memLimitMiB: parseSize(limit),
    cpuPct: parsePercent(String(raw["CPUPerc"] ?? "")),
    pids: pidsText === "--" || pidsText === "" ? Number.NaN : Number(pidsText),
  };
}

export function formatRow(at: Date, t0: number, s: Sample): string {
  const num = (n: number, d: number) => (Number.isFinite(n) ? n.toFixed(d) : "");
  return [
    at.toISOString(),
    String(at.getTime() - t0),
    s.container,
    num(s.memMiB, 3),
    num(s.memLimitMiB, 3),
    num(s.cpuPct, 2),
    Number.isFinite(s.pids) ? String(s.pids) : "",
  ].join(",");
}

export interface Sampler {
  /** Samples written so far. */
  readonly count: () => number;
  /** Lines Docker sent that could not be parsed (kept in the error log; a non-zero count is reported). */
  readonly errors: () => string[];
  stop(): Promise<void>;
}

/**
 * Start sampling every container into `csvPath`. Times are relative to `t0` (ms since the epoch). `onNewContainer`
 * is called once per container name, at its first sample, while the container still exists (some live only seconds).
 */
export function startSampler(csvPath: string, t0 = Date.now(), onNewContainer?: (name: string) => void): Sampler {
  const out: WriteStream = createWriteStream(csvPath, { encoding: "utf8" });
  out.write(RESOURCES_HEADER + "\n");
  let count = 0;
  const errors: string[] = [];
  const seen = new Set<string>();
  const child: ChildProcess = spawn("docker", ["stats", "--format", "json"], { stdio: ["ignore", "pipe", "pipe"] });
  const rl = createInterface({ input: child.stdout! });
  rl.on("line", (line) => {
    try {
      const s = parseStatsLine(line);
      if (s) {
        if (!seen.has(s.container)) {
          seen.add(s.container);
          onNewContainer?.(s.container);
        }
        out.write(formatRow(new Date(), t0, s) + "\n");
        count++;
      }
    } catch (e) {
      errors.push(`${(e as Error).message} :: ${line.slice(0, 200)}`);
    }
  });
  child.stderr!.on("data", (d: Buffer) => errors.push(`stderr: ${d.toString().trim()}`));
  const exited = new Promise<void>((resolve) => child.on("close", () => resolve()));
  return {
    count: () => count,
    errors: () => [...errors],
    async stop() {
      child.kill();
      await exited;
      rl.close();
      await new Promise<void>((resolve) => out.end(resolve));
    },
  };
}
