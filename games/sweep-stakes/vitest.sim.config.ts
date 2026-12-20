import { defineConfig } from "vitest/config";

// CPU-only matches, to measure the CPUs' strength, speed and seat balance: `npm run sim`
// (seconds to a minute, so they're not part of `npm test`). See test/cpu.sim.ts for its settings.
export default defineConfig({
  test: { include: ["test/**/*.sim.ts"], testTimeout: 0 },
});
