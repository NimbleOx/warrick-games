/**
 * The page's entry: the game, or with `?check` the view's dev page (`view-check.ts`), which takes
 * the page over. One page, so both work on the dev server and on a build.
 */
if (new URLSearchParams(location.search).has("check")) void import("./view-check");
else void import("./main");
