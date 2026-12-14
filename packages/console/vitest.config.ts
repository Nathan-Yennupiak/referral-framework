// Unit tests for the console (Node). Kept separate from vite.config.ts, whose root is the web pages.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { root: ".", include: ["test/**/*.test.ts"] },
});
