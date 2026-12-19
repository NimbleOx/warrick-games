# Bump Start

A multiplayer, browser-based side-on stunt-driving game for up to 8 players. Everyone drives the same short stages at the same time, each on their own screen, with rivals shown as ghosts: hills, kickers over pits, lifts, drawbridges and seesaws, in a bouncy little car that wheelies, flips and wrecks. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name. On your own, it's you against your best times.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

**Status: in development.** The sim, the stages, the room and the match flow are done; so are twelve stages and CPU drivers (easy, normal, hard); and so is the screen, drawn in 3D with three.js in the Studio look. It isn't deployed yet.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/bump-start/g/K7Q2M`. Send either one to your friends. **Drive solo** starts a game on your own straight away.
- The host picks how many stages a match is: 3, 5 or 7, and can add CPU drivers (easy, normal or hard) to the empty seats. A match always gets harder as it goes: its stages come one from each part of the pool, gentlest first.
- **Keyboard:** → / ↑ / D / W for gas, ← / ↓ / A / S to brake (and reverse once stopped). In the air, gas tips the nose up and brake tips it down: land on your wheels.
- **Wrecks:** landing on your roof, falling into a pit or getting stuck on your side puts you back at the last checkpoint after a moment.
- **Each stage** ends 10 seconds after the first car is home (or at its time limit). Points by finishing order: 10, 8, 6, 5, 4, 3, 2, 1. Most points after the last stage wins.
- Reloading the page puts you back in your car. If you drop out mid-stage, your car rolls to a stop until you're back. Anyone who joins mid-match watches and drives from the next match.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/bump-start -- --port 5191  # http://localhost:5191/bump-start/, with the Worker and Durable Object in workerd
npm test -w games/bump-start                    # the car, the stages, your own car, and room tests (Node)
npm run typecheck -w games/bump-start
```

To try a two-player match in one browser, open the second player at `http://p2.localhost:5191/bump-start/` (another origin, so another player). In the console, `__bs.hold(["ArrowRight"])` holds keys, and `__bs.app.race` is the stage on screen.

**Determinism.** The browser and the worker must step every car the same, bit for bit (see `CLAUDE.md`). `test/sim.test.ts` replays a recorded 30-second drive over Lift Off and checks its hash. If you change the physics, the tuning or that stage on purpose, the golden hash there changes too.

**Stages.** `test/stages.test.ts` checks every stage is well formed (ground above the floor, checkpoints on flat ground, difficulty rising) and how a match picks its stages. `test/ai.test.ts` has a hard CPU drive every stage, inside the cap, without a wreck and with no leg between checkpoints over 7 s, replays its inputs, and drops a car along each stage to check nowhere traps it.

**CPU strength and cost.** The tables below come from

```bash
MEASURE=200 npx vitest run test/ai.test.ts --silent=false   # in games/bump-start; MEASURE=1 means 200 runs; STAGE=gap filters
```

which takes about 45 minutes. `test/room.test.ts` plays a whole match of CPUs to the results, and times seven hard CPUs in one room.

Measured over 200 runs per stage and level, in Node on a laptop. Wrecks count the times a car was put back; "longest leg" is the slowest stretch between checkpoints, which a wreck costs about that plus 2 s.

| Stage | CPU | Finished | Median time | Wrecks / run | Longest leg (median) | ms per game-second |
| --- | --- | --- | --- | --- | --- | --- |
| Rolling Start | easy | 100% | 17.7 s | 0.02 | 7.7 s | 4.1 |
| Rolling Start | normal | 100% | 17.0 s | 0.00 | 7.5 s | 7.0 |
| Rolling Start | hard | 100% | 15.7 s | 0.00 | 6.9 s | 9.6 |
| Washboard | easy | 100% | 27.9 s | 0.07 | 8.0 s | 4.4 |
| Washboard | normal | 100% | 24.1 s | 0.01 | 7.0 s | 7.2 |
| Washboard | hard | 100% | 20.9 s | 0.00 | 6.3 s | 10.0 |
| Steep Street | easy | 100% | 25.3 s | 0.17 | 6.8 s | 3.7 |
| Steep Street | normal | 100% | 22.6 s | 0.00 | 6.1 s | 6.2 |
| Steep Street | hard | 100% | 21.6 s | 0.00 | 5.8 s | 9.1 |
| Gap Year | easy | 100% | 16.9 s | 0.15 | 5.2 s | 6.4 |
| Gap Year | normal | 100% | 16.1 s | 0.01 | 5.0 s | 11.7 |
| Gap Year | hard | 100% | 16.2 s | 0.00 | 4.9 s | 15.2 |
| Teeter Town | easy | 100% | 31.8 s | 1.07 | 6.8 s | 10.5 |
| Teeter Town | normal | 100% | 24.0 s | 0.41 | 7.3 s | 18.7 |
| Teeter Town | hard | 100% | 22.9 s | 0.23 | 5.0 s | 23.4 |
| Brake Check | easy | 99% | 27.6 s | 0.59 | 7.4 s | 4.9 |
| Brake Check | normal | 100% | 25.0 s | 0.01 | 6.8 s | 8.6 |
| Brake Check | hard | 100% | 23.8 s | 0.00 | 6.5 s | 12.1 |
| Lift Off | easy | 100% | 25.4 s | 0.10 | 6.5 s | 9.2 |
| Lift Off | normal | 100% | 25.2 s | 0.02 | 7.7 s | 16.0 |
| Lift Off | hard | 100% | 21.5 s | 0.00 | 6.7 s | 20.0 |
| Drawbridge Row | easy | 100% | 20.0 s | 0.20 | 4.4 s | 12.5 |
| Drawbridge Row | normal | 100% | 19.3 s | 0.03 | 4.3 s | 21.3 |
| Drawbridge Row | hard | 100% | 19.1 s | 0.00 | 4.0 s | 29.6 |
| Swing Shift | easy | 100% | 28.3 s | 0.08 | 6.7 s | 11.2 |
| Swing Shift | normal | 100% | 23.6 s | 0.01 | 5.7 s | 18.7 |
| Swing Shift | hard | 100% | 20.7 s | 0.00 | 5.0 s | 24.0 |
| Elevator Pitch | easy | 96% | 35.5 s | 1.82 | 6.8 s | 7.9 |
| Elevator Pitch | normal | 100% | 23.5 s | 0.74 | 6.3 s | 16.8 |
| Elevator Pitch | hard | 100% | 23.4 s | 0.12 | 6.5 s | 24.4 |
| Canyon Hop | easy | 99% | 20.6 s | 0.40 | 6.5 s | 6.1 |
| Canyon Hop | normal | 100% | 20.4 s | 0.01 | 6.4 s | 11.5 |
| Canyon Hop | hard | 100% | 19.9 s | 0.00 | 6.2 s | 15.9 |
| Last Orders | easy | 100% | 25.3 s | 0.14 | 7.8 s | 9.2 |
| Last Orders | normal | 100% | 24.9 s | 0.01 | 6.5 s | 16.2 |
| Last Orders | hard | 100% | 24.4 s | 0.00 | 6.5 s | 20.2 |

ms of CPU per game-second: easy 7.6, normal 13.6, hard 18.0 (all 12.6). Over 400 matches of each length, one CPU of each level each time, with the finish grace and the cap as in a real stage (ties count as wins for each):

| Stages | CPU | Points / match | Match wins | Stage wins | Stages not finished |
| --- | --- | --- | --- | --- | --- |
| 3 | easy | 16.3 | 1% | 3% | 14% |
| 3 | normal | 23.5 | 3% | 8% | 2% |
| 3 | hard | 29.3 | 98% | 90% | 0% |
| 5 | easy | 28.3 | 0% | 3% | 11% |
| 5 | normal | 39.1 | 1% | 9% | 3% |
| 5 | hard | 48.7 | 100% | 90% | 0% |
| 7 | easy | 38.2 | 0% | 2% | 13% |
| 7 | normal | 54.9 | 0% | 7% | 2% |
| 7 | hard | 68.6 | 100% | 92% | 0% |

Easy's unfinished stages are mostly the 10-second grace running out on it. Dropping a car at rest every 300 units along every stage: 0 of 455 spots trap it (each one gets past the next checkpoint, or wrecks and is put back, within 25 s).

**Room cost.** Seven hard CPUs share a think budget of 1,200 sim ticks a frame. In `test/room.test.ts` (Gap Year) they take 59 ms of CPU per second of stage, a median 0.18 ms a frame, 12 ms at the 99th percentile and 16 ms at worst, of the 50 ms between frames. Over every stage, 57–154 ms per second, with the worst frame about 27 ms.

## Deploying

`npm run deploy -w games/bump-start` builds it and deploys it to **https://warrick.games/bump-start/**. The root README explains how the games share warrick.games. `localStorage` keys start with `bs.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /bump-start/api/games            → allocate a code, initialize that room
   │   GET  /bump-start/api/games/:code      → does the game exist?
   └─WS─ /bump-start/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code.** It holds the game state, each player's secret token, and the chat and event log in storage, and talks to browsers over hibernatable WebSockets, so idle games cost nothing.
- **Your car runs on your screen first.** The physics (`src/shared/sim.ts`) is deterministic, so your screen steps your car as you drive and sends your inputs ten times a second; the room steps the same car from them and is the judge of times. Hashes in the room's frames check the two agree, and if they don't, your screen takes the room's car.
- **The room runs the stage.** While a stage is driven, the room's tick loop runs twenty times a second: it steps every car and sends a frame with every car's position, angle and wheels. Rivals' cars are drawn as ghosts, a moment behind, smoothly between frames.
- **The stage lives in memory only**; the match's stages, points, settings and wins are in storage. A deploy starts the current stage again. **One alarm drives the countdowns** and the pause between stages. A game with no connections for 12 hours is deleted.

### Layout

```
src/shared/    constants, the stages (stages.ts), one car (sim.ts), your own car on your screen (local.ts),
               the CPU drivers (pilot.ts, ai.ts), protocol types
src/worker/    index.ts (routes), room.ts (Durable Object: drive messages, the tick loop, the countdowns),
               game.ts (the match, stages, points, results), race.ts (every car in the stage)
src/client/    main.ts (the shell, the loop, HUD and results), race.ts (the stage on screen: your car and the ghosts),
               view.ts (the 3D view and camera), world.ts (a stage in 3D from its data), car3d.ts (the car),
               theme.ts (scenery themes by stage index), particles.ts, controls.ts (keys and touch pedals),
               sfx.ts (sounds), attract.ts (home-screen demo)
test/          the car, the stages, the CPU drivers (and MEASURE=1), your own car, room tests
```

The room, lobby rules, router, socket, home/lobby/chat shell, base styles and the deterministic sin, cos and atan2 (`@warrick/kit/shared/dmath`) come from `@warrick/kit` (`../../packages/kit`).
