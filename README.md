# Warrick Games

Multiplayer browser games for friends at **https://warrick.games**. No accounts: one person creates a game and shares the code or link.

One repo, one Cloudflare Worker per game. Each game is deployed on its own and served under its own path.

| Game | Path | Folder | Status | Dev port |
| --- | --- | --- | --- | --- |
| Hub page | `/` | `hub` | live | 5170 |
| Crater Club | `/crater-club/` | `games/crater-club` | live | 5173 |
| Light Cycles | `/light-cycles/` | `games/light-cycles` | live | 5174 |
| Ricochet Alley | `/ricochet-alley/` | `games/ricochet-alley` | live | 5176 |
| Boom Room | `/boom-room/` | `games/boom-room` | live | 5177 |
| Turf War | `/turf-war/` | `games/turf-war` | live | 5178 |
| Pill Panic | `/pill-panic/` | `games/pill-panic` | live | 5179 |
| Stack Attack | `/stack-attack/` | `games/stack-attack` | live | 5180 |
| Dice Dominion | `/dice-dominion/` | `games/dice-dominion` | live | 5181 |
| Double Trouble | `/double-trouble/` | `games/double-trouble` | live | 5182 |
| Corner Shop | `/corner-shop/` | `games/corner-shop` | live | 5183 |
| Box Office | `/box-office/` | `games/box-office` | live | 5184 |
| Liar's Dice | `/liars-dice/` | `games/liars-dice` | live | 5185 |
| Pocket Wars | `/pocket-wars/` | `games/pocket-wars` | live | 5186 |
| Base Jump | `/base-jump/` | `games/base-jump` | live | 5187 |
| Dust Up | `/dust-up/` | `games/dust-up` | live | 5188 |
| Shove Off | `/shove-off/` | `games/shove-off` | live | 5189 |
| Flip Side | `/flip-side/` | `games/flip-side` | live | 5190 |
| Bump Start | `/bump-start/` | `games/bump-start` | live | 5191 |
| Fender Bender | `/fender-bender/` | `games/fender-bender` | live | 5192 |
| Bow Out | `/bow-out/` | `games/bow-out` | live | 5193 |
| Dead Heat | `/dead-heat/` | `games/dead-heat` | live | 5194 |
| Milk Run | `/milk-run/` | `games/milk-run` | live | 5199 |
| Leg Up | `/leg-up/` | `games/leg-up` | live | 5202 |
| Tee Off | `/tee-off/` | `games/tee-off` | live | 5203 |
| Tail Spin | `/tail-spin/` | `games/tail-spin` | live | 5197 |
| Last Legs | `/last-legs/` | `games/last-legs` | live | 5198 |
| Sweep Stakes | `/sweep-stakes/` | `games/sweep-stakes` | live | 5196 |
| Land Grab | `/land-grab/` | `games/land-grab` | live | 5195 |
| Depth Charge | `/depth-charge/` | `games/depth-charge` | live | 5207 |
| Slippery Slope | `/slippery-slope/` | `games/slippery-slope` | live | 5204 |
| Chalk Up | `/chalk-up/` | `games/chalk-up` | live | 5200 |
| Keep Away | `/keep-away/` | `games/keep-away` | live | 5208 |
| Hot Streak | `/hot-streak/` | `games/hot-streak` | live | 5206 |
| Short Suit | `/short-suit/` | `games/short-suit` | not deployed yet | 5205 |

The dev ports are the ones in `.claude/launch.json`, so every game can run at the same time.

## Layout

```
hub/            the page at warrick.games/: static files on the Custom Domain warrick.games
games/<name>/   one game: Vite client, Worker, one Durable Object per room, on the route warrick.games/<name>*
packages/kit/   what the games share: rooms, the lobby, networking, the page shell, base styles, build config
```

This is an npm workspace. The shared tooling (Vite, the Cloudflare Vite plugin, the `cf` command, Vitest, TypeScript) is in the root `package.json`, with one `package-lock.json`.

The games' shared code lives in `packages/kit` (`@warrick/kit`; see its README): the Durable Object base, the lobby rules, the Worker router, the reconnecting socket, the home/lobby/chat shell, the sound core, HUD and canvas helpers (a turn clock, a kill feed, colour arithmetic), the base stylesheet and the Vite and TypeScript config. Each game keeps only its own rules, screen and look. Every game is built on it.

## Commands

```bash
npm install                            # once, at the root
npm run dev -w games/crater-club       # one game (or `npm run dev` inside its folder)
npm test                               # every workspace, the kit included
npm run typecheck
npm run format                         # oxfmt; `npm run format:check` only checks
npm run deploy -w games/crater-club    # deploy one game
npm run deploy -w hub
```

## How the routing works

- The hub's Worker has `warrick.games` as a Custom Domain. Cloudflare creates the apex DNS record and certificate for it on deploy, which is also what lets the game routes run: routes only work on a hostname with a proxied DNS record.
- Each game's Worker has a zone route on the same hostname, like `warrick.games/crater-club*`. Routes take precedence over a Custom Domain, so each game gets its own paths.
- Anything no game claims goes to the hub. Paths that don't match a file get `hub/public/404.html` with a 404 status. That includes games that aren't deployed yet.

## Adding a game

1. Create `games/<name>/`, give it a free port in `.claude/launch.json` and a row in the table above. Start from a game like it: Stack Attack or Turf War (real-time), Crater Club (turn-based), or Light Cycles (real-time rounds with timers between them). The hub has three tiers, each with a look of its own, and the game takes its tier's: a board, card or dice game starts from a Tabletop game such as Liar's Dice or Shove Off, and uses the kit's Tabletop theme.
2. Build it on `@warrick/kit` (see its README): `vite.config.ts` is `gameConfig("<name>")`, which sets Vite's `base` to `/<name>/` and nests the built client under `<name>/` in the build output (`.cloudflare/output/`) (Workers static assets are looked up by request path and ignore Vite's `base`); the Worker is `gameWorker("<name>")`, with its API under `/<name>/api/...`; the client's `Shell` builds every URL from `import.meta.env.BASE_URL`. Its `tsconfig.worker.json` includes the kit's `worker-runtime.d.ts`, and its own `worker-configuration.d.ts`, kept by hand, holds only its bindings.
3. Copy another game's `cloudflare.config.ts` and change the name in it: the route `warrick.games/<name>*` on the zone `warrick.games`, `workersDev: false`, `runWorkerFirst: ["/<name>/api/*"]`, and the `GameRoom` Durable Object as an export with its `GAME_ROOM` binding. Builds and deploys go through the `cf` command (`cf deploy`); nothing uses wrangler.
4. Pick its `localStorage` prefix (`cc`, `lc`, …) and pass it to the `Shell`: every game shares the warrick.games origin.
5. Write its `README.md` with the same sections as the other games' (Playing, Development, Deploying, How it works), and a `CLAUDE.md` with the rules and design its code keeps to.
6. Deploy the game, then give it a live card in `hub/public/index.html` (copy one; a game with solo play gets the Solo button too) and an icon in `hub/public/icons/` (see the hub's README), and deploy the hub.
7. Give it a sharing card, the picture a pasted link shows: `npm run share-cards` draws every game's from its hub card into `games/<name>/public/og.png` (and the hub's), and its `index.html` needs the same `og:` and `twitter:card` tags as the other games'.
