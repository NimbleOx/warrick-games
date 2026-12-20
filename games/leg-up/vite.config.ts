import fs from "node:fs";
import path from "node:path";
import { gameConfig } from "@warrick/kit/vite";
import type { Plugin } from "vite";

/** The dev-only pages: the view's gallery and the HUD's dev page. The build never includes them. */
const DEV_PAGES = ["gallery.html", "ui.html"];

/**
 * The dev-only pages (`DEV_PAGES`), at /leg-up/<page> in dev. The Cloudflare plugin's asset worker
 * looks pages up without the base path and would answer with index.html, so this serves each
 * page itself, ahead of it.
 */
function devPages(): Plugin {
  return {
    name: "leg-up-dev-pages",
    apply: "serve",
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const page = req.url?.split("?")[0].replace(/^\/leg-up\//, "");
        if (!req.url || !page || !DEV_PAGES.includes(page)) return next();
        try {
          const file = path.resolve(server.config.root, page);
          const html = await server.transformIndexHtml(req.url, fs.readFileSync(file, "utf8"));
          res.setHeader("Content-Type", "text/html");
          res.end(html);
        } catch (e) {
          next(e);
        }
      });
    },
  };
}

// Served at warrick.games/leg-up/, next to the hub and the other games (see cloudflare.config.ts).
export default gameConfig("leg-up", { plugins: [devPages()] });
