import { describe, expect, it } from "vitest";
import { formatRow, parsePercent, parseSize, parseStatsLine, RESOURCES_HEADER } from "../src/resources.ts";

// A line as `docker stats --format json` (Docker 29.9.2) prints it; the container name is the test network's.
const LINE =
  '{"BlockIO":"0B / 0B","CPUPerc":"1.25%","Container":"3f2a","ID":"3f2a","MemPerc":"0.70%",' +
  '"MemUsage":"54.05MiB / 7.609GiB","Name":"peer0.org1.example.com","NetIO":"1kB / 2kB","PIDs":"17"}';

describe("parseSize", () => {
  it("reads binary units into MiB", () => {
    expect(parseSize("512KiB")).toBe(0.5);
    expect(parseSize("54.05MiB")).toBeCloseTo(54.05, 10);
    expect(parseSize("2GiB")).toBe(2048);
    expect(parseSize("1048576B")).toBe(1);
  });
  it("reads decimal units into MiB", () => {
    expect(parseSize("1MB")).toBeCloseTo(1e6 / 1048576, 12);
    expect(parseSize("2kB")).toBeCloseTo(2000 / 1048576, 12);
  });
  it("refuses what it does not understand", () => {
    expect(() => parseSize("12 parsecs")).toThrow(/unrecognised size/);
    expect(() => parseSize("")).toThrow();
    expect(() => parseSize("MiB")).toThrow();
  });
});

describe("parsePercent", () => {
  it("reads percentages; -- is NaN", () => {
    expect(parsePercent("1.25%")).toBe(1.25);
    expect(parsePercent("0%")).toBe(0);
    expect(parsePercent("--")).toBeNaN();
    expect(() => parsePercent("1.25")).toThrow();
  });
});

describe("parseStatsLine", () => {
  it("reads a docker stats JSON line", () => {
    expect(parseStatsLine(LINE)).toEqual({
      container: "peer0.org1.example.com",
      memMiB: 54.05,
      memLimitMiB: 7.609 * 1024,
      cpuPct: 1.25,
      pids: 17,
    });
  });
  it("strips terminal control codes", () => {
    expect(parseStatsLine("\x1b[2J\x1b[H" + LINE)?.container).toBe("peer0.org1.example.com");
  });
  it("skips blank lines and containers without a reading", () => {
    expect(parseStatsLine("")).toBeNull();
    expect(parseStatsLine("\x1b[2J\x1b[H")).toBeNull();
    expect(parseStatsLine('{"Name":"x","MemUsage":"-- / --","CPUPerc":"--","PIDs":"--"}')).toBeNull();
    expect(parseStatsLine('{"Name":"--","MemUsage":"1MiB / 2MiB","CPUPerc":"1%","PIDs":"1"}')).toBeNull();
  });
  it("throws on a malformed reading instead of dropping it", () => {
    expect(() => parseStatsLine('{"Name":"x","MemUsage":"lots","CPUPerc":"1%","PIDs":"1"}')).toThrow();
    expect(() => parseStatsLine("not json")).toThrow();
  });
});

describe("formatRow", () => {
  it("writes one CSV row matching the header", () => {
    const s = parseStatsLine(LINE)!;
    const row = formatRow(new Date("2026-12-14T12:00:01.500Z"), Date.parse("2026-12-14T12:00:00Z"), s);
    expect(row).toBe("2026-12-14T12:00:01.500Z,1500,peer0.org1.example.com,54.050,7791.616,1.25,17");
    expect(row.split(",").length).toBe(RESOURCES_HEADER.split(",").length);
  });
  it("leaves unknown values empty", () => {
    const row = formatRow(new Date(0), 0, { container: "c", memMiB: 1, memLimitMiB: 2, cpuPct: NaN, pids: NaN });
    expect(row).toBe("1970-01-01T00:00:00.000Z,0,c,1.000,2.000,,");
  });
});
