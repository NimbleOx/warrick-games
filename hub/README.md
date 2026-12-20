# Hub

The page at **https://warrick.games/**: a list of the games, each linking to its own path. It's static files in `public/`, deployed as a Cloudflare Worker with no script on the Custom Domain `warrick.games`. The [root README](../README.md) explains how the game routes take precedence over it.

```bash
npm run dev -w hub      # a Vite static server for public/ (the root .claude/launch.json uses 5170)
npm run deploy -w hub   # cf deploy public
```

The hub deploys with the `cf` command, as the games do. `cloudflare.config.ts` holds the Worker's settings and its Custom Domain, and the deploy script names the folder of static files. `vite.config.ts` is only the dev server: it serves `public/` as it is, with `404.html` for unknown paths. `cf` uses whichever Cloudflare login is active, so sign in as the one that owns warrick.games (`npx cf auth whoami` shows it).

- Keep the hub's own files at paths no game will use (`/style.css`, `/favicon.svg`, `/icons/`, `/studio/`).
- Unknown paths get `public/404.html`.
- When a game goes live, give its card in `public/index.html` the title link (`<a class="game-link" href="/<name>/">`), which covers the whole card. A game with solo play also gets a Solo button beside Play (`<a class="tag tag-solo" href="/<name>/solo">`), which starts a solo game straight away (see the kit's README).
- The page has three sections, each a `<section class="tier">` with its own heading: **Studio** first, then **Arcade**, then **Tabletop**. A game is in Studio when it uses the kit's Studio theme (`@warrick/kit/style-studio.css`). The other games are split by how they play: board, card and dice games played a turn at a time go in Tabletop, and use the kit's Tabletop theme (`@warrick/kit/style-tabletop.css`); everything else (real-time games, and turn-based ones that play like a video game, such as Crater Club) goes in Arcade. Arcade and Tabletop cards have the same markup: `<div class="game live">` in that section's `<ul class="games">`, each with an icon (below). The section they're in decides how they look (see Tabletop cards).
- Each section has a look of its own, the same one its games have: Arcade is the pixel font on a dark grid, Studio is a rounded sans with a picture of each game, and Tabletop is a games table. A section's name is set the same way in its heading and in the nav.
- Under the logo, `<nav class="tier-nav">` has one link per section, and stays at the top of the screen as the page scrolls. The script at the foot of the page counts each section's games for its link and marks the section on screen as the current one, so a new game needs no change there. A new section needs a link of its own, whose `href` is the `id` of that section's heading.
- Before attaching a custom domain, check DNS against the zone's authoritative nameservers (`dig @mina.ns.cloudflare.com <name>`), not the local resolver, which caches the "doesn't exist" answer for 30 minutes.

## Studio cards

A Studio card is led by a picture of the game, with its text below. Copy Bump Start's in `public/index.html`:

- `<div class="studio-card">` in a `<li>` of `<ul class="studio-games">`, two cards to a row (one on a screen 720px wide or narrower). Inside, in order: the picture, then `.studio-body` with the kicker (`<p class="studio-kind">`, two to four words on what kind of game it is), the title link (`<h2><a class="game-link" href="/<name>/">`, which covers the whole card, as on arcade cards), the description (`<p class="studio-blurb">`, two sentences at most) and the actions (Play, and Solo for a game with solo play, the same `tag-play` and `tag-solo` as arcade cards).
- No icon tile and no pixel font: the card is set in Nunito, Studio's face, loaded with the page's other fonts.
- The share-card script (`npm run share-cards`) reads the picture, kicker and title from the card, so keep those class names.

### Pictures

- One per Studio game, at `public/studio/<name>.svg`, `.png` or `.jpg` (the share-card script reads only those three), in `<img class="studio-pic" src="/studio/<name>.…" alt="" width="…" height="…">`. The `alt` stays empty: the title next to it says what the picture is.
- 16:9, at least 1280×720. The card crops anything else to 16:9 (`object-fit: cover`), and the share card crops it to 1200×630, so keep what matters away from the top and bottom edges, and the left third clear enough to set the game's name over.
- A real screenshot of the game, once it's live. Until then, an original drawing of it (Bump Start's is a placeholder SVG): no art, characters or look from any other game.
- Keep it light (under ~300 KB): it's on the hub's first screen.

## Tabletop cards

The Tabletop section is drawn as a games table: its `<ul class="games">` is a felt mat in a wooden rail, and each game's card is a bone-coloured card dealt onto it, with its title in Fraunces and its text in Cabin (the Tabletop theme's faces, loaded with the page's other fonts) and green buttons. The markup is an Arcade card's, icon included: the rules under `.tier-tabletop` in `public/style.css` do the rest, so a new Tabletop game needs only its card and its icon. The colours are the custom properties `--felt`, `--bone` and `--ink` at the top of that file. The share-card script draws a Tabletop game's sharing picture the same way: felt in the game's own colour, its icon on a card, and its name in Fraunces.

## Icons

Each Arcade and Tabletop game has a 32×32 SVG in `public/icons/<name>.svg`. They're one set, so a new icon follows the same rules:

- The tile is `<rect width="32" height="32" rx="6">` filled with its hue's **tile** tone. Every hue's colors have the same chroma (OKLCH), so no icon is louder than the others.
- One hue leads the icon and its tile. Use one more hue at most, plus the neutrals. Pick a lead hue its neighbours on the page don't use.
- Keep the artwork inside 3–29. Ground or grid lines that run off the edge are clipped to the tile (`<clipPath id="tile">`).
- Flat fills, main strokes 2–2.5 wide, details 1.5. No opacity, gradients or `<text>`: draw glyphs as paths.

| Hue | tile | dk | lo | base | hi | Used by |
| --- | --- | --- | --- | --- | --- | --- |
| red | `#29100d` | `#4f2420` | `#9d352f` | `#ed6257` | `#f5b5ad` | Boom Room, Box Office |
| orange | `#271204` | `#4c290e` | `#b05a03` | `#ff8c2b` | `#ffd9c1` | Crater Club, Pocket Wars, Dead Heat |
| amber | `#221601` | `#432f01` | `#ad7e01` | `#f7b503` | `#ffeccc` | Double Trouble, Keep Away, Hot Streak |
| lime | `#131c06` | `#293911` | `#608718` | `#91c639` | `#d7f0ba` | Corner Shop, Base Jump |
| green | `#081e0e` | `#163c20` | `#1d8843` | `#43c96d` | `#bcedc5` | Turf War, Tail Spin, Sweep Stakes, Depth Charge |
| teal | `#011e1a` | `#033c36` | `#04877c` | `#0cc8b9` | `#a8f2e8` | Dice Dominion |
| cyan | `#001d21` | `#013a42` | `#038797` | `#04c7df` | `#adf2ff` | Light Cycles, Flip Side |
| blue | `#0a192b` | `#1a3453` | `#2366b4` | `#53a0ff` | `#b3d4fe` | Liar's Dice |
| indigo | `#14162b` | `#2b2f53` | `#585db7` | `#8c95ff` | `#cad1fe` | Ricochet Alley, Shove Off |
| violet | `#1c1328` | `#392a4e` | `#7c54ae` | `#ba86fe` | `#e0cdfe` | Stack Attack |
| magenta | `#241020` | `#472540` | `#a14d92` | `#ec7bd6` | `#feccf2` | Dust Up |
| rose | `#280f15` | `#4e232c` | `#a83f59` | `#f96b8d` | `#ffc1cb` | Pill Panic, Short Suit |

Neutrals: ink `#0b0d17` (pips, eyes), `#20263f`, `#3a4370`, `#8d94b8`, paper `#eef0fa` (dice, dots).

### Tabletop icons

A Tabletop game's icon is drawn on felt, not on a dark tile, and it's also the game's favicon (`games/<name>/public/favicon.svg` is the same file). The rules above hold, with these changes:

- The tile is filled with the game's felt: its `--cloth`, or the shade of its `--accent` the kit's Tabletop theme mixes (the colour its sharing picture has). Short Suit uses its cutting mat.
- A fine line runs just inside the tile, like the one inside a home card: `<rect x="1.75" y="1.75" width="28.5" height="28.5" rx="4.5" fill="none" stroke-width="0.75">`, in the felt mixed a quarter of the way to bone. It goes over anything clipped to the tile and under the pieces.
- Pieces are bone `#f3e9d2` with warm ink `#2a2118`, in place of paper and ink. A piece that lies flat (a die, a card, a marble, a dot, a tile) has an edge under it: the same shape about 1 lower, in bone's edge `#b3a17a` or the piece's own **lo** tone.
- The lead hue's **lo**, **base** and **hi** tones are used as before; its **tile** tone isn't.

| Game | felt | line |
| --- | --- | --- |
| Dice Dominion | `#1d3f30` | `#516755` |
| Corner Shop | `#1c3c37` | `#50655b` |
| Box Office | `#4a2525` | `#74534c` |
| Liar's Dice | `#24324a` | `#545d6c` |
| Pocket Wars | `#293f26` | `#59674e` |
| Shove Off | `#2c314a` | `#5a5c6c` |
| Depth Charge | `#0c2a38` | `#44575d` |
| Hot Streak | `#2a201a` | `#584d43` |
| Short Suit | `#1d4639` | `#536d5d` |
