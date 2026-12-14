import { describe, expect, it } from "vitest";

// M0 acceptance test: proves that the TypeScript + Vitest toolchain runs, locally and in CI.
// common/ is bundled into the chaincode, which Fabric runs on Node 22 (fabric-nodeenv:2.5.8),
// so this package must work on Node 22.12+ as well as on the host's Node 24.
describe("toolchain", () => {
  it("runs on a supported Node.js version (22.12+ or 24.x)", () => {
    const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
    const supported = (major === 22 && minor >= 12) || major === 24;
    expect(supported, `unsupported Node.js ${process.versions.node}`).toBe(true);
  });
});
