import { describe, expect, it } from "vitest";
import { DISTRO, fromWslPath, toWslPath } from "../src/m5a/host.ts";

describe.runIf(process.platform === "win32")("WSL path mapping (Windows)", () => {
  it("maps a Windows path into WSL", () => {
    expect(toWslPath("D:\\DEVELOPMENT\\a b\\c.sh")).toBe("/mnt/d/DEVELOPMENT/a b/c.sh");
    expect(toWslPath("C:/x/y")).toBe("/mnt/c/x/y");
  });
  it("maps a WSL path to Windows' UNC view", () => {
    expect(fromWslPath("/home/fabric/fabric")).toBe(`\\\\wsl.localhost\\${DISTRO}\\home\\fabric\\fabric`);
  });
  it("refuses a relative WSL path", () => {
    expect(() => fromWslPath("home/fabric")).toThrow(/not an absolute/);
  });
});

describe.runIf(process.platform !== "win32")("path mapping (Linux: identity)", () => {
  it("leaves paths unchanged", () => {
    expect(toWslPath("/repo/x.sh")).toBe("/repo/x.sh");
    expect(fromWslPath("/home/u/fabric")).toBe("/home/u/fabric");
  });
});
