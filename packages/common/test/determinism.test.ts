// The rule modules run inside the chaincode, where every endorsing peer must compute identical results.
// They may not read a clock, use randomness, touch the process, the filesystem or the network.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const RULE_MODULES = ["bytes.ts", "canonical.ts", "crypto.ts", "registry.ts", "event.ts", "lifecycle.ts", "read-rules.ts"];
const FORBIDDEN: [RegExp, string][] = [
  [/\bDate\b/, "Date (wall clock)"],
  [/\bperformance\b/, "performance (clock)"],
  [/Math\.random/, "Math.random"],
  [/\bcrypto\.(getRandomValues|randomUUID|randomBytes)/, "system randomness"],
  [/\bprocess\b/, "process"],
  [/from "node:/, "Node built-in module"],
  [/\brequire\(/, "require"],
  [/\bfetch\(/, "network"],
  [/\bset(Timeout|Interval|Immediate)\b/, "timers"],
];

describe("rule modules are deterministic", () => {
  for (const file of RULE_MODULES) {
    it(`${file} uses no clock, randomness, process, filesystem or network`, () => {
      const src = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, ""); // ignore comments
      for (const [re, what] of FORBIDDEN) expect(re.test(src), `${file} uses ${what}`).toBe(false);
    });
  }
});
