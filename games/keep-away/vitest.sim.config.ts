import { defineConfig } from "vitest/config";

// The CPU balance report (`npm run sim`): hundreds of CPU-only rounds, printed, not asserted.
export default defineConfig({
  test: { include: ["test/**/*.sim.ts"], testTimeout: 120_000 },
});
