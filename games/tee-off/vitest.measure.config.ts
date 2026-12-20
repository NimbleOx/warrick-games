import { defineConfig } from "vitest/config";

// The CPU measurement (`npm run measure`): hundreds of headless CPU-only rounds, so it's kept out
// of `npm test` and given all the time it needs. Its tables go straight to the terminal.
export default defineConfig({
  test: {
    include: ["test/measure/**/*.measure.ts"],
    testTimeout: 0,
    disableConsoleIntercept: true,
  },
});
