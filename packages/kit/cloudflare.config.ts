import { defineConfig } from "cf/config";

// Not a Worker: this only tells `npm run cf-typegen -w packages/kit` which Workers runtime to
// write the types for, into worker-runtime.d.ts. Every game's worker is checked against that
// file, so keep this date the same as the games' own `compatibilityDate`.
export default defineConfig({
  worker: {
    name: "warrick-kit-types",
    compatibilityDate: "2026-10-01",
  },
});
