import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "warrick-games",
    compatibilityDate: "2026-10-01",
    workersDev: false,
    previewUrls: false,
    // No script: the hub is just static files (the deploy script names the folder, public).
    assets: {
      // Unknown paths, including games that aren't deployed yet, get public/404.html.
      notFoundHandling: "404-page",
    },
    // The hub owns warrick.games as a Custom Domain, so Cloudflare creates the apex DNS record and
    // certificate on deploy. Each game is its own Worker with a route on the same hostname, such as
    // warrick.games/crater-club*. Routes take precedence over a Custom Domain, so this Worker only
    // gets the paths no game claims.
    domains: ["warrick.games"],
  },
});
