/**
 * The page's entry: the game, or in dev with `?view` the 3D view on its own (`dev-view.ts`).
 * The check is on `import.meta.env.DEV`, so a build has only the game.
 */
if (import.meta.env.DEV && new URLSearchParams(location.search).has("view")) void import("./dev-view");
else void import("./main");
