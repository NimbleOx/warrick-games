import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";

// Only for `npm run dev`: a static server for public/, which is deployed as it is (`cf deploy
// public`). Like the deployed hub, unknown paths get public/404.html with a 404 status.
export default defineConfig({
  root: "public",
  appType: "mpa",
  plugins: [
    {
      name: "hub-404",
      configureServer(server) {
        // These run before Vite serves pages, so pass on any path that is a page of the hub.
        return () => {
          server.middlewares.use((req, res, next) => {
            const root = server.config.root;
            const file = path.join(root, decodeURIComponent(new URL(req.url ?? "/", "http://hub").pathname));
            const page = file.endsWith(path.sep) ? path.join(file, "index.html") : file;
            if (page.startsWith(root) && fs.existsSync(page) && fs.statSync(page).isFile()) return next();
            res.statusCode = 404;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.end(fs.readFileSync(path.join(root, "404.html")));
          });
        };
      },
    },
  ],
});
