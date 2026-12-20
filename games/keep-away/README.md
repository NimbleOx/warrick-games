# Keep Away

A multiplayer, browser-based bat-and-ball siege. Two to four players each guard a brick keep in one corner of a shared arena, sliding a paddle round it to turn the balls away and into somebody else's. A ball that gets past breaks a brick; one that reaches the core behind the bricks brings the whole keep down. Last keep standing takes the round. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/keep-away/g/K7Q2M`. Send either one to your friends.
- The host picks how many rounds win the match (first to 1, 2, 3, 5 or 7) and how many balls a round builds up to (1 to 4), and can add CPU opponents (easy, normal or hard).
- Your keep is always drawn bottom left, whichever corner you have. **←/→** slide your paddle round it (↑/↓ and WASD work too), or move the mouse and the paddle follows the pointer. On a touch screen there's a slider under the arena.
- Where the ball meets your paddle steers it: the middle sends it straight back out, the ends turn it by up to 30°.
- Hold **Space** (or the mouse button, or **Catch** on a touch screen) and the next ball to reach your paddle sticks to it. Slide to aim and let go: it flies straight out from the paddle, fast, and the brick it hits takes the bricks either side with it. A held ball flies off by itself after 1.2 seconds, and the catch takes 2 seconds to recharge. The meter in the HUD shows which.
- A round starts with one ball. Another arrives every 8 seconds, up to the game's setting, and one more each time a keep falls. Every ball speeds up as the round goes on.
- From 40 seconds in the paddles shrink, and at 1:40 they're gone. A round still going at 2:00 goes to the keep with the most bricks left; if the best are level it's a draw and nobody scores.
- Everyone moves round one corner each round.
- Reloading the page puts you back in your seat. Anyone who joins mid-match watches the current round and gets a keep from the next one, if a corner is free.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/keep-away -- --port 5208  # http://localhost:5208/keep-away/, with the Worker and Durable Object in workerd
npm test -w games/keep-away                    # simulation, CPU, prediction, game-rule and room tests (Node)
npm run sim -w games/keep-away                 # CPU-only rounds by the hundred: who wins from which corner, and how long rounds last
npm run typecheck -w games/keep-away
```

Dev-only URL options (ignored in production builds):

- `/?sandbox` plays offline against CPUs, with no server. `&cpus=hard,normal,easy` sets the opponents, `&balls=4` the most balls, and **R** starts a new round. Use it for tuning how the game feels.
- `?lag=150` adds 150 ms of round-trip delay to the socket, to try prediction locally.
- `?as=bob` makes this tab a separate player (its own token and name), so one browser can be several players.

## Deploying

`npm run deploy -w games/keep-away` builds it and deploys it to **https://warrick.games/keep-away/**. The root README explains how the games share warrick.games. `localStorage` keys start with `ka.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /keep-away/api/games            → allocate a code, initialize that room
   │   GET  /keep-away/api/games/:code      → does the game exist?
   └─WS─ /keep-away/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code.** It holds the game state, each player's secret token, and the chat/event log in storage. It talks to browsers over hibernatable WebSockets.
- **A 30 Hz loop, only during a round.** While a round is live and someone is connected, the room steps the shared simulation on the kit's tick loop. Between rounds the loop stops, and the countdown and the pause after a round run off the Durable Object alarm, so an idle game can hibernate.
- **The whole world goes out every tick.** A round is four paddles, four brick masks and a handful of balls, so a frame is a few short arrays of integers, and there is nothing to get out of step: a browser that missed anything is right again one frame later. Angles are whole steps of 0.1° and ball positions sit on a 1/16 grid, so a frame carries exactly what the room has.
- **One simulation, in the room and in every browser.** `src/shared/sim.ts` uses only `+ − × ÷` and sine and cosine tables built by the kit's deterministic maths, so stepping a frame forward gives the same world everywhere.
- **Browsers draw a little ahead.** Each one steps the newest frame forward by about its round trip (six ticks at most), which is the moment an input sent now lands in. Your own paddle moves at once and its recent positions are kept by tick, so a newer frame is stepped forward through the same moves and the server's copy arrives where you already drew it. When someone else's move changes where a ball is, the difference fades out over about 80 ms rather than jumping.
- **Clients send where the paddle should go**, not key presses: a target angle and whether catch is held. The room moves the paddle towards it at the paddle's speed, so keys, the mouse and the touch slider are all the same message, and a lost one is corrected by the next.
- **The round lives in memory only.** Deploying restarts every Durable Object and drops every socket. Clients reconnect on their own, and the interrupted round starts again from whole keeps with a fresh countdown. Scores are in storage and survive.
- **CPU players** read each ball's path off the walls to where it will cross their arc, with an error that depends on the level, and go there for the one arriving soonest. Normal ones sometimes catch; hard ones catch every time, and aim the shot at the weakest rival's core.
- **Each corner mirrors the first.** The simulation works in a corner's own units (the corner is the origin and both axes run into the arena), so every keep plays the same. The client turns the arena so your corner is bottom left.

### Layout

```
src/shared/    code used by both sides: constants, angle tables, the simulation, CPU players, protocol types
src/worker/    index.ts (routes), room.ts (Durable Object: input messages, the tick loop, picking a stalled round
               back up), game.ts (match rules)
src/client/    main.ts (the game screen and its hooks into the shell), predict.ts (one networked round: the
               server's clock, stepping ahead, your own paddle), input.ts (keyboard, mouse and touch),
               render.ts (canvas), local.ts (offline rounds: home-screen demo and sandbox), audio.ts (sounds)
test/          Vitest tests for the simulation, the CPUs, prediction, the match rules and the room;
               balance.sim.ts is the CPU-only report behind `npm run sim`
```

The room, lobby rules, router, socket (with the `?lag=` dev aid), home/lobby/chat shell and base styles come from `@warrick/kit` (`../../packages/kit`).

### Balance

`npm run sim -w games/keep-away` plays a few hundred CPU-only rounds in each line-up and prints who won from which corner and how long rounds ran. As tuned: four-keep rounds run about a minute (median 61–67 s, nine in ten done by 1:20), two-keep rounds about 45 s; with four equal CPUs each corner wins about a quarter (24–27% over 1,200 rounds); hard beats normal about 88% of the time head to head, and normal beats easy about 80%.

With three keeps the corner between the other two wins more (about 43% against 29% and 28% with three normal CPUs): balls leaving either neighbour's paddle fly past it more often than at it. That's why seats rotate every round.
