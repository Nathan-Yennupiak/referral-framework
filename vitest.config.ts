import { defineConfig } from "vitest/config";

// One Vitest project per workspace package. Packages are added milestone by milestone.
export default defineConfig({
  test: {
    projects: ["packages/*"],
  },
});
