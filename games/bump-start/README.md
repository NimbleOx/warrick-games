# Bump Start

A multiplayer, browser-based side-on stunt-driving game for up to 8 players. Everyone drives the same short stages at the same time, each on their own screen, with rivals shown as ghosts: hills, kickers over pits, lifts, drawbridges and seesaws, in a bouncy little car that wheelies, flips and wrecks. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name. On your own, it's you against your best times.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

**Status: live** at https://warrick.games/bump-start/.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/bump-start/g/K7Q2M`. Send either one to your friends. **Drive solo** starts a game on your own straight away.
- The host picks how many stages a match is: 3, 5 or 7, and can add CPU drivers (easy, normal or hard) to the empty seats. A match always gets harder as it goes: its stages come one from each part of the pool, gentlest first.
- **Keyboard:** → / ↑ / D / W for gas, ← / ↓ / A / S to brake (and reverse once stopped). In the air, gas tips the nose up and brake tips it down: land on your wheels.
- **Wrecks:** landing on your roof, falling into a pit or getting stuck on your side puts you back at the last checkpoint after a moment.
- **Each stage** ends 12 seconds after the first car is home (or at its time limit). Points by finishing order: 10, 8, 6, 5, 4, 3, 2, 1. Most points after the last stage wins.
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

**Stages.** `test/stages.test.ts` checks every stage is well formed (ground above the floor, checkpoints on flat ground, difficulty rising) and how a match picks its stages. `test/ai.test.ts` checks that holding gas isn't enough (at most two stages clean), has a hard CPU drive every stage, inside the cap, without a wreck and with no leg between checkpoints over 7 s, replays its inputs, and drops a car along each stage to check nowhere traps it.

**CPU strength and cost.** The tables below come from

```bash
MEASURE=200 npx vitest run test/ai.test.ts --silent=false   # in games/bump-start; MEASURE=1 means 200 runs; STAGE=gap filters
```

which takes about 45 minutes. `test/room.test.ts` plays a whole match of CPUs to the results, and times seven hard CPUs in one room.

**Speed is a decision.** A driver who holds gas and only keeps the car level in the air (`flatOut` in `test/ai.test.ts`) gets through clean only on Rolling Start; the test lets it have two, and checks every other stage catches it at least twice or for good. Crests, doubles, low roofs, shut gates, raised drawbridges and lifts catch it:

| Stage | Flat out | Wrecks |
| --- | --- | --- |
| Rolling Start | 21.4 s | 0 |
| Washboard | — | 5 |
| Steep Street | — | 16 |
| Gap Year | 33.1 s | 2 |
| Teeter Town | — | 16 |
| Brake Check | — | 16 |
| Lift Off | — | 11 |
| Drawbridge Row | 52.8 s | 9 |
| Swing Shift | — | 27 |
| Elevator Pitch | — | 18 |
| Canyon Hop | 33.9 s | 2 |
| Last Orders | — | 20 |

Measured over 200 runs per stage and level, in Node on a laptop. Wrecks count the times a car was put back; "longest leg" is the slowest stretch between checkpoints, which a wreck costs about that plus 2 s.

| Stage | CPU | Finished | Median time | Wrecks / run | Longest leg (median) | ms per game-second |
| --- | --- | --- | --- | --- | --- | --- |
| Rolling Start | easy | 100% | 24.0 s | 0.04 | 7.7 s | 4.1 |
| Rolling Start | normal | 100% | 23.2 s | 0.00 | 7.5 s | 6.9 |
| Rolling Start | hard | 100% | 21.3 s | 0.00 | 6.8 s | 9.1 |
| Washboard | easy | 98% | 26.0 s | 0.17 | 7.2 s | 4.8 |
| Washboard | normal | 100% | 22.1 s | 0.00 | 6.3 s | 8.6 |
| Washboard | hard | 100% | 21.2 s | 0.00 | 6.0 s | 12.1 |
| Steep Street | easy | 100% | 30.5 s | 0.10 | 7.4 s | 5.9 |
| Steep Street | normal | 100% | 27.5 s | 0.03 | 7.0 s | 10.3 |
| Steep Street | hard | 100% | 26.1 s | 0.00 | 6.7 s | 14.2 |
| Gap Year | easy | 100% | 21.8 s | 0.14 | 4.5 s | 7.0 |
| Gap Year | normal | 100% | 22.1 s | 0.00 | 4.4 s | 12.4 |
| Gap Year | hard | 100% | 20.5 s | 0.00 | 4.1 s | 15.9 |
| Teeter Town | easy | 100% | 29.6 s | 0.04 | 6.9 s | 10.6 |
| Teeter Town | normal | 100% | 26.1 s | 0.09 | 5.9 s | 17.3 |
| Teeter Town | hard | 100% | 21.6 s | 0.00 | 5.0 s | 23.2 |
| Brake Check | easy | 100% | 21.6 s | 0.04 | 6.5 s | 6.2 |
| Brake Check | normal | 100% | 18.8 s | 0.04 | 5.7 s | 10.5 |
| Brake Check | hard | 100% | 18.3 s | 0.00 | 5.5 s | 14.4 |
| Lift Off | easy | 100% | 27.5 s | 0.03 | 6.9 s | 9.3 |
| Lift Off | normal | 100% | 27.0 s | 0.01 | 7.0 s | 16.1 |
| Lift Off | hard | 100% | 23.9 s | 0.00 | 6.7 s | 19.9 |
| Drawbridge Row | easy | 100% | 24.5 s | 0.07 | 4.4 s | 11.2 |
| Drawbridge Row | normal | 100% | 24.2 s | 0.01 | 4.4 s | 19.2 |
| Drawbridge Row | hard | 100% | 19.3 s | 0.00 | 4.0 s | 24.9 |
| Swing Shift | easy | 100% | 30.9 s | 0.21 | 9.4 s | 9.3 |
| Swing Shift | normal | 100% | 23.7 s | 0.01 | 5.0 s | 17.1 |
| Swing Shift | hard | 100% | 23.5 s | 0.00 | 5.7 s | 20.9 |
| Elevator Pitch | easy | 100% | 23.5 s | 0.01 | 6.1 s | 11.3 |
| Elevator Pitch | normal | 100% | 23.4 s | 0.07 | 6.1 s | 18.3 |
| Elevator Pitch | hard | 100% | 23.4 s | 0.00 | 6.3 s | 24.3 |
| Canyon Hop | easy | 100% | 26.7 s | 0.16 | 5.7 s | 6.9 |
| Canyon Hop | normal | 100% | 25.9 s | 0.04 | 5.6 s | 12.1 |
| Canyon Hop | hard | 100% | 24.3 s | 0.00 | 5.2 s | 16.5 |
| Last Orders | easy | 100% | 25.7 s | 0.06 | 9.7 s | 8.6 |
| Last Orders | normal | 100% | 25.1 s | 0.03 | 6.7 s | 14.8 |
| Last Orders | hard | 100% | 24.5 s | 0.00 | 6.4 s | 18.9 |

ms of CPU per game-second: easy 8.0, normal 13.8, hard 17.9 (all 12.9). Over 400 matches of each length, one CPU of each level each time, with the finish grace and the cap as in a real stage (ties count as wins for each):

| Stages | CPU | Points / match | Match wins | Stage wins | Stages not finished |
| --- | --- | --- | --- | --- | --- |
| 3 | easy | 18.3 | 0% | 1% | 3% |
| 3 | normal | 23.4 | 3% | 7% | 2% |
| 3 | hard | 29.4 | 100% | 92% | 0% |
| 5 | easy | 30.6 | 0% | 1% | 3% |
| 5 | normal | 39.0 | 1% | 8% | 1% |
| 5 | hard | 49.1 | 100% | 92% | 0% |
| 7 | easy | 42.9 | 0% | 1% | 2% |
| 7 | normal | 54.8 | 0% | 6% | 1% |
| 7 | hard | 69.0 | 100% | 94% | 0% |

Easy's unfinished stages are mostly the 12-second grace running out on it. Dropping a car at rest every 300 units along every stage: 0 of 482 spots trap it (each one gets past the next checkpoint, or wrecks and is put back, within 25 s).

**Room cost.** Seven hard CPUs share a think budget of 1,200 sim ticks a frame, and work out their speed hints for a stage during its countdown (`prepareStage`, up to about 100 ms, once per stage per isolate). In `test/room.test.ts` (the first stage of a match, from the gentle end) they take 64–67 ms of CPU per second of stage, a median 0.2–2.8 ms a frame, 12–18 ms at the 99th percentile and 18–21 ms at worst, of the 50 ms between frames. The dearest frames are where all seven come up to a low roof together.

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
