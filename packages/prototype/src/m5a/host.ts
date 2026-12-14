// Helpers for driving the Fabric toolchain from the Windows host: WSL scripts, the Docker CLI, the file system.
import { execFile, spawn } from "node:child_process";
import { statfs } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

/** The WSL distribution that holds Fabric's tools on Windows (DECISIONS D-024, F-Q2). On Linux, none is needed. */
export const DISTRO = "Ubuntu-24.04";
const ON_WINDOWS = process.platform === "win32";

export const PROTOTYPE_DIR = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const REPO_DIR = resolve(PROTOTYPE_DIR, "../..");
export const SCRIPTS_DIR = resolve(PROTOTYPE_DIR, "scripts");

/** D:\a\b -> /mnt/d/a/b (WSL's view of a Windows path). Already-POSIX paths are returned unchanged. */
export function toWslPath(path: string): string {
  if (!ON_WINDOWS) return path;
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(path);
  if (!m) return path.replace(/\\/g, "/");
  return `/mnt/${m[1]!.toLowerCase()}/${m[2]!.replace(/\\/g, "/")}`;
}

/** /home/fabric/x -> \\wsl.localhost\Ubuntu-24.04\home\fabric\x (Windows' view of a WSL path). */
export function fromWslPath(path: string): string {
  if (!path.startsWith("/")) throw new Error(`not an absolute WSL path: ${path}`);
  if (!ON_WINDOWS) return path;
  return `\\\\wsl.localhost\\${DISTRO}${path.replace(/\//g, "\\")}`;
}

export interface RunResult {
  code: number;
  stdout: string;
}

/**
 * Run one of our bash scripts inside WSL. Output is appended to `log` (and kept in the result). A non-zero exit
 * rejects unless `allowFailure` is set.
 */
export function wslScript(
  script: string,
  args: string[],
  opts: { log?: { write(text: string): unknown }; allowFailure?: boolean; timeoutMs?: number } = {},
): Promise<RunResult> {
  const path = toWslPath(resolve(SCRIPTS_DIR, script));
  return new Promise((resolvePromise, reject) => {
    const [cmd, cmdArgs] = ON_WINDOWS ? ["wsl.exe", ["-d", DISTRO, "--", "bash", path, ...args]] : ["bash", [path, ...args]];
    const child = spawn(cmd, cmdArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    const onData = (d: Buffer) => {
      const text = d.toString("utf8");
      stdout += text;
      opts.log?.write(text);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const timer =
      opts.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            child.kill();
            reject(new Error(`${script} ${args.join(" ")}: timed out after ${opts.timeoutMs} ms`));
          }, opts.timeoutMs);
    child.on("error", reject);
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      const result = { code: code ?? -1, stdout };
      if (result.code !== 0 && !opts.allowFailure) {
        reject(new Error(`${script} ${args.join(" ")}: exit ${result.code}\n${stdout.slice(-2000)}`));
      } else resolvePromise(result);
    });
  });
}

/** Run the Docker CLI on the host and return its standard output. */
export function docker(args: string[], opts: { allowFailure?: boolean } = {}): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile("docker", args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err && !opts.allowFailure) reject(new Error(`docker ${args.join(" ")}: ${stderr || err.message}`));
      else resolvePromise(stdout);
    });
  });
}

/** Where Docker keeps its disk: Docker Desktop's disk image on Windows, /var/lib/docker on Linux. */
export const DOCKER_DISK_PATH = ON_WINDOWS ? (process.env["LOCALAPPDATA"] ?? "C:\\") : "/var/lib/docker";

/** Free space in GiB on the volume holding `path`. */
export async function freeGiB(path: string): Promise<number> {
  const s = await statfs(path);
  return (s.bavail * s.bsize) / 1024 ** 3;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
