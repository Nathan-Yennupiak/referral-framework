// Builds the console's web pages into dist/web, which the backend serves. `pnpm --filter @referral/console dev`
// runs Vite's dev server and forwards /api to a backend on 127.0.0.1:8100.
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/web",
  plugins: [react()],
  build: { outDir: "../../dist/web", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8100" } },
});
