import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "fender-bender",
    entrypoint: "./src/worker/index.ts",
    compatibilityDate: "2026-10-01",
    observability: { enabled: true },
    // warrick.games is the hub Worker's Custom Domain (../../hub); a route on it takes precedence.
    // vite.config.ts sets the matching base path and nests the built assets under fender-bender/.
    triggers: [triggers.fetch({ pattern: "warrick.games/fender-bender*", zone: "warrick.games" })],
    // Serve only from warrick.games, so invite links always use it.
    workersDev: false,
    previewUrls: false,
    assets: {
      // Serve index.html for client-side routes like /fender-bender/g/ABCDE.
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/fender-bender/api/*"],
    },
    exports: { GameRoom: exports.durableObject({ storage: "sqlite" }) },
    env: { GAME_ROOM: bindings.durableObject({ worker: "fender-bender", exportName: "GameRoom" }) },
  },
});
