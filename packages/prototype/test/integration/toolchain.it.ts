// M5a acceptance, as an integration test: "submit and query succeed" on fabric-samples' test network in BFT mode,
// through the Fabric Gateway client. It runs the same command as `pnpm toolchain:m5a`, with short phases, into a
// temporary folder (the measured runs are kept under results/). Needs the toolchain set up once with
// packages/prototype/scripts/setup-wsl.sh (inside WSL on Windows; directly on Linux), and no other stack running.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PROTOTYPE_DIR, REPO_DIR } from "../../src/m5a/host.ts";

describe("M5a toolchain proof (test network, BFT, TypeScript chaincode, Gateway client)", () => {
  it("submits and queries through the gateway; BFT tolerates one stopped orderer; no container OOM-killed", async () => {
    const out = mkdtempSync(join(tmpdir(), "m5a-it-"));
    const runner = resolve(PROTOTYPE_DIR, "src", "m5a", "run.ts");
    const args = [runner, "--run", "A", "--idle-seconds", "2", "--load-rate", "2", "--load-seconds", "5", "--out", out];
    const code = await new Promise<number>((done) => {
      const child = execFile(process.execPath, args, { cwd: REPO_DIR, maxBuffer: 64 * 1024 * 1024 }, (err) =>
        done(err ? ((err as { code?: number }).code ?? 1) : 0),
      );
      child.stdout?.pipe(process.stdout);
    });
    expect(existsSync(join(out, "summary.json")), `no summary in ${out}`).toBe(true);
    const summary = JSON.parse(readFileSync(join(out, "summary.json"), "utf8"));

    // The acceptance check.
    expect(summary.roundTrip?.failures).toEqual([]);
    expect(summary.roundTrip.passed).toBe(true);
    expect(summary.roundTrip.whoamiOrg1.value).toBe("Org1MSP");
    expect(summary.roundTrip.whoamiOrg2.value).toBe("Org2MSP");
    expect(summary.roundTrip.submit.ok).toBe(true);
    expect(summary.roundTrip.getMissing.ok).toBe(false);
    expect(summary.load.committed).toBe(summary.load.scheduled);

    // Pinned images actually ran: 4 orderers and 2 peers from the 3.1.5 images, chaincode from fabric-nodeenv 2.5.8.
    const containers = summary.containersAfterDeploy as { role: string; imageId: string; memoryLimitBytes: number }[];
    const ids = (role: string) => new Set(containers.filter((c) => c.role === role).map((c) => c.imageId));
    expect(containers.filter((c) => c.role === "orderer")).toHaveLength(4);
    expect(containers.filter((c) => c.role === "peer")).toHaveLength(2);
    expect(ids("orderer").size).toBe(1);
    expect(ids("peer").size).toBe(1);
    // The peer applies vm.docker.hostConfig.Memory to the chaincode containers it launches (F-Q1).
    const chaincode = containers.filter((c) => c.role === "chaincode");
    expect(chaincode).toHaveLength(2);
    for (const c of chaincode) expect(c.memoryLimitBytes).toBeGreaterThan(0);

    // BFT with 4 orderers: one stopped is tolerated, two are not, and ordering resumes when they return.
    expect(summary.ordererCheck.oneDown.ok).toBe(true);
    expect(summary.ordererCheck.twoDown.ok).toBe(false);
    expect(summary.ordererCheck.recovered.ok).toBe(true);

    expect((summary.containersAtEnd as { oomKilled: boolean }[]).some((c) => c.oomKilled)).toBe(false);
    expect(summary.samplerErrors).toEqual([]);
    expect(summary.samples).toBeGreaterThan(0);
    expect(code).toBe(0);
  }, 1_200_000);
});
