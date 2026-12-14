// `pnpm fabric:setup`: one-time setup of the Fabric toolchain (packages/prototype/scripts/setup-wsl.sh), inside WSL on
// Windows, directly on Linux. Idempotent; prints what it installed.
import { wslScript } from "./host.ts";

const result = await wslScript("setup-wsl.sh", [], { log: process.stdout, allowFailure: true });
process.exitCode = result.code;
