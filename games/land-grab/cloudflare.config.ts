import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "land-grab",
    entrypoint: "./src/worker/index.ts",
    compatibilityDate: "2026-10-01",
    observability: { enabled: true },
    // warrick.games is the hub Worker's Custom Domain (../../hub); a route on it takes precedence.
    // vite.config.ts sets the matching base path and nests the built assets under land-grab/.
    triggers: [triggers.fetch({ pattern: "warrick.games/land-grab*", zone: "warrick.games" })],
    // Serve only from warrick.games, so invite links always use it.
    workersDev: false,
    previewUrls: false,
    assets: {
      // Serve index.html for client-side routes like /land-grab/g/ABCDE.
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/land-grab/api/*"],
    },
    exports: { GameRoom: exports.durableObject({ storage: "sqlite" }) },
    env: { GAME_ROOM: bindings.durableObject({ worker: "land-grab", exportName: "GameRoom" }) },
  },
});
