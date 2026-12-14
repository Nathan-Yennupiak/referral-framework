import { defineConfig } from "vitest/config";

// Integration tests: need Docker. Run locally with `pnpm test:integration`; in CI only on demand (the integration
// job). Files are named *.it.ts so the unit run (`pnpm test`) never picks them up. They start and stop Docker
// stacks, so they run one file at a time.
export default defineConfig({
  test: {
    include: ["packages/*/test/integration/**/*.it.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 600_000,
    // The shared conformance suite imports Vitest itself: process it in this run, not as an external module.
    server: { deps: { inline: [/@referral\/common/, /packages[\\/]common/] } },
  },
});
