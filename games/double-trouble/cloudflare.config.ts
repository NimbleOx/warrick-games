import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "double-trouble",
    entrypoint: "./src/worker/index.ts",
    compatibilityDate: "2026-10-01",
    observability: { enabled: true },
    // warrick.games is the hub Worker's Custom Domain (../../hub); a route on it takes precedence.
    // vite.config.ts sets the matching base path and nests the built assets under double-trouble/.
    triggers: [triggers.fetch({ pattern: "warrick.games/double-trouble*", zone: "warrick.games" })],
    // Serve only from warrick.games, so invite links always use it.
    workersDev: false,
    previewUrls: false,
    assets: {
      // Serve index.html for client-side routes like /double-trouble/g/ABCDE.
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/double-trouble/api/*"],
    },
    exports: { GameRoom: exports.durableObject({ storage: "sqlite" }) },
    env: { GAME_ROOM: bindings.durableObject({ worker: "double-trouble", exportName: "GameRoom" }) },
  },
});
