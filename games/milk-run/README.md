# Milk Run

A multiplayer, browser-based lap racer for up to 8 players. Everyone drives a souped-up milk float round a village at dawn, seen from behind their own float, with pickups from the milk round (a gold-top boost, a runaway churn, spilt milk and bubble wrap). CPU floats fill the empty seats, so a race always has a field. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name. On your own, it's you against the CPUs, or against the clock.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object that runs the race in real time.

**Status: not deployed yet.** It will be at https://warrick.games/milk-run/.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/milk-run/g/K7Q2M`. Send either one to your friends. The link `https://warrick.games/milk-run/solo` (the hub's Solo button, once it has a card) starts a race on your own straight away, against CPU floats.
- **Keyboard:** ↑ / W for gas, ↓ / S to brake (and reverse once stopped), ← → / A D to steer. Space (or Shift, Enter or X) uses what you hold. Brake while steering at speed and the back slides out. The camera sits behind your float, so steering is always its own left and right.
- **Touch:** a thumb stick on the left steers by how far you push it left or right, with the gas on while it's out; pull it down to brake. A Use button sits on the right. A gamepad works too.
- **The track** is a loop of road with a grass verge each side and a wall beyond it. The road is fast (top speed 600), the verge slows a float to about half that, and a wall bounces it back. There are no shortcuts.
- **Three tracks** (the host picks): **Village Green** (wide sweepers round the green: the gentle one), **Dairy Lane** (twisty lanes between hedgerows, with a hairpin) and **Harbour Road** (fast along the sea front, with a hairpin by the slipway).
- **A race** is a 3-second countdown on the grid, then 2, 3 or 5 laps (the host picks). The grid is two abreast behind the line, in an order dealt at random each race. A lap counts when you cross the line the right way having gone all the way round.
- **Finishing:** first to complete the laps wins. Once the first float finishes, everyone else has 30 seconds; then the race ends and whoever is still on the road is placed by how far they got. A finished float rolls to a stop as a ghost. Wins are counted across races in the room.
- **Slipstream:** tuck in close behind another float, in line with it, and you get a tow: a little more speed, enough to pull out and pass.
- **Pickups:** rows of milk crates sit across the road. Drive through one to get a pickup, one at a time; the crate is back 3 s later. What you get depends on your place: floats at the back get more Gold Tops and Churns, floats at the front more Spilt Milk and Bubble Wrap, and the leader never gets a Churn.
  - **Gold Top:** a boost, 1.5 s at 860.
  - **Runaway Churn:** a milk churn rolls off down the road ahead of you, following the track and drifting towards the nearest float in front. It spins out the first float it touches, and is gone after 4 s.
  - **Spilt Milk:** a puddle dropped behind you. The first float through it spins out (you too, a lap later), and then it's gone. It dries up after 30 s; you can have three down at once.
  - **Bubble Wrap:** for 8 s, the next hit doesn't spin you out.
- **A hit** (a Churn or a puddle) costs most of your speed and spins you round, with no engine for a second. Then you flash for 1.5 s and can't be hit again. Bumping another float only pushes you both; a wall costs speed.
- **The screen** shows your place, the lap, the race clock, your best lap (and your best ever on this track, kept in your browser), the order with the gaps, a map of the track with everyone on it, and what you hold. It tells you when it's the final lap, when you're going the wrong way, when you've been spun out and by what, and how long is left once someone has finished.
- **CPU floats:** the host sets **Fill with CPUs** (Off, 4, 6 or 8 floats) and the fillers' level (Easy, Normal or Hard). At the start, CPUs are added until there are that many floats, and they leave when the race ends. The host can also add CPUs of any level in the lobby, who stay between races.
- **Solo.** On your own in the lobby, the start button reads **Race solo**: you against the fillers. There's nobody to beat, so no win is counted. With Fill Off and nobody else, you race the clock alone.
- **Joining mid-race:** you watch (the camera follows the leader, and the screen says why) and race in the next one. Leaving takes your float out.
- Reloading the page puts you back in your float. If you drop out mid-race, a Normal CPU drives your float, marked away, until you're back.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/milk-run -- --port 5194  # http://localhost:5194/milk-run/, with the Worker and Durable Object in workerd
npm test -w games/milk-run                    # the simulation, tracks, the frame, prediction, CPUs and room tests (Node)
npm run typecheck -w games/milk-run
```

To try a two-player race in one browser, open the second player at `http://p2.localhost:5194/milk-run/` (another origin, so another player). Editing worker code restarts the Durable Object, which also shows what a deploy does to a race in progress.

**Dev aids.** `?local` plays a race in the browser against CPUs, with no room (`&delay=` adds that many ms each way, `&laps=`, `&track=<id>` and `&karts=` set the race). `?view` shows the 3D view on its own over a CPU race, with no HUD (`&track=`, `&focus=<slot>`, `&mode=chase|overview|cinematic|intro|attract`, `&karts=`, `&demo=1` to force pickups and hits, `&pause=1` to step it from `__view.frame()`). The kit's `?lag=150` adds lag to the real room. In the console, `__mr` reaches the app, the view and the controls: `__mr.hold(bits)` drives your float, and `__mr.frame()` draws a frame when the page gets no animation frames (a hidden preview pane).

**Tests.** `test/tracks.test.ts` checks every track keeps the rules (no fold in the inside wall, no two stretches of road too close, the lap's length, the grid and crates on the road) and that a float can be followed all the way round. The simulation's tests check the handling (top speed, grip, the verge, walls), honest laps (a full lap counts, backing over the line and forward again doesn't), finishing, the finish window and the cap, each pickup, hits and the dealing by place, and that the same seed and inputs give the same race. `test/tow.test.ts` checks the slipstream: when a float gets a tow, how it builds and fades, and what it does. `test/protocol.test.ts` checks a float survives the frame. `test/predict.test.ts` checks your own float runs ahead of the room, agrees with it and takes corrections. `test/ai.test.ts` checks the CPUs finish on every track, order by level, recover when turned round or parked on a wall, avoid puddles, use what they hold, repeat from their seeds and never look at another float's hand. `test/room.test.ts` runs the real room with fake sockets and timers: starting (solo, alone against the clock, two humans), inputs, frames, dropping out and coming back, leaving, joining late, a whole race to the results, shared places, a restart and a wake mid-race, and the results.

## Measuring the CPUs

```bash
npm run measure -w games/milk-run        # a minute or so; MEASURE_SCALE=0.25 runs a quarter of the races
```

It runs CPU-only races on pinned seeds (`test/measure/`, with its own vitest config, so `npm test` doesn't run it) and prints lap times by track and level, strength by level in mixed races, wins by slot and by grid place with a chi-square, the gaps at the line, lead changes, hits by cause, pickups taken and used, wall knocks, and the time to simulate. Run it before and after changing the tuning, a track or the pilots: one race tells you nothing. As measured on 2026-12-20:

**Lap times** in seconds. "Fastest found" is the quickest lap a search over the racing line's pace found; "alone" is one float with no pickups; "field" is the median lap of six floats of the level, with pickups.

| Track         | Fastest found | Hard alone | Hard field | Normal field | Easy field |
| ------------- | ------------- | ---------- | ---------- | ------------ | ---------- |
| Village Green | 25.77         | 26.53      | 26.53      | 28.28        | 31.95      |
| Dairy Lane    | 25.10         | 26.03      | 26.60      | 28.40        | 31.50      |
| Harbour Road  | 31.77         | 32.27      | 32.50      | 34.25        | 38.32      |

Hard is 1.6–3.7% off the fastest lap found. In a field, Normal laps 5.4–6.8% slower than Hard, and Easy 10.9–13.0% slower than Normal.

**Strength by level:** 300 races of 2 Easy, 2 Normal and 2 Hard, the grid dealt at random, the three tracks in turn.

| Level  | Wins | Mean place | On the podium | Median lap |
| ------ | ---- | ---------- | ------------- | ---------- |
| Hard   | 298  | 1.58       | 98.7%         | 27.37 s    |
| Normal | 2    | 3.42       | 51.3%         | 29.28 s    |
| Easy   | 0    | 5.50       | 0%            | 32.45 s    |

**An even field:** 400 races of 8 Normals.

- **Slots are fair.** Wins by slot: 44, 49, 51, 45, 47, 55, 49, 60 (chi-square 3.96 on 7 degrees of freedom, p = 0.78).
- **The grid matters a little.** Wins by grid place, pole first: 55, 75, 58, 51, 65, 40, 29, 27. Pole wins 13.8% (an even share is 12.5%), the front row 32.5%, the back row 14%. The grid is dealt at random each race, so over a few races it evens out.
- **The racing is close.** 10.3 lead changes a race (4.8% of races have none), 0.5 s from first to second at the line, 3.9 s from first to last.
- **Hits:** 13.5 a race (5.6 from Churns, 7.9 from Spilt Milk), with another 1.8 taken by Bubble Wrap.
- **Pickups** taken a race: Gold Top 8.4, Runaway Churn 6.3, Spilt Milk 9.3, Bubble Wrap 9.4, and nearly all of them used.
- **Driving:** 3.7 wall knocks a race between the eight, 0.9% of the time on the verge, 0.1% nearly still. Every float finished every race.

The slipstream and the pilots' passing are what make it close. Before them, the front row won 65% of these races and half of them had no lead change.

**Cost:** a 3-lap race of 8 CPUs simulates in about 35 ms on a laptop, a third of it the pilots (about 0.2 µs a float a tick).

## Deploying

`npm run deploy -w games/milk-run` builds it and deploys it to **https://warrick.games/milk-run/**. The root README explains how the games share warrick.games. `localStorage` keys start with `mr.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /milk-run/api/games            → allocate a code, initialize that room
   │   GET  /milk-run/api/games/:code      → does the game exist?
   └─WS─ /milk-run/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code.** It holds the game state, each player's secret token, and the chat and event log in storage, and talks to browsers over hibernatable WebSockets, so idle games cost nothing.
- **No logins.** Each browser keeps a random token in `localStorage`. The room maps tokens to players, which is how a reload or reconnect gets you your float back.
- **A track is data** (`src/shared/tracks.ts`): the control points of a closed loop, the road's and verge's widths, where the crate rows are, and a theme. It's built once into evenly spaced samples of the centre line, with the grid, the crates, and for the CPUs a racing line and a speed limit for every stretch. A float is found on it by the nearest stretch of centre line near where it was last, which is what keeps laps honest.
- **The room is the authority.** The world (`src/shared/sim.ts`) steps at 60 Hz and uses only its own seeded random numbers, so the same seed and inputs give the same race. While a race is on and someone is connected, the room's tick loop runs twenty times a second: it steps the world three times, with each player's queued inputs and a pilot for each CPU and for anyone who has dropped out, and sends everyone a frame. The loop stops when the race ends or everyone goes, so idle games can hibernate.
- **Browsers send only input changes** (`{t: "in", k, b}`: from tick `k` on, my input is `b`, the gas, brake, use and steering in eighths). The room queues them and applies each at its tick; a late one applies at once, and a use press that came and went between steps still counts.
- **Every frame is the whole race**: every float as numbers, every churn and puddle, every crate, and what happened since the last frame (bumps, hits, crates taken, pickups used, laps, finishes) for sounds, effects and the banner. A browser that reconnects or misses frames is right again at the next one; the welcome carries the newest.
- **Your own float is predicted.** Your screen runs your float a little ahead of the room, with the same `stepKart`, and on every frame takes the room's float and replays your inputs since, with the other floats solid, so a bump is felt at once. What's left over is blended in over about 150 ms. The other floats are drawn coasting on from the newest frame. A timer drives it all, not animation frames, so a hidden tab keeps going.
- **The clock** is the state's `startAt`, the room's time at the race's first tick. If the room falls behind it (everyone went, or a slow moment), it moves the clock on rather than sprinting to catch up.
- **The race lives in memory only**; the settings, players, wins and results are in storage, with a checkpoint every 5 seconds of the race time and each float's lap, place on the track and times. A deploy restarts the room: the first player back gets a fresh countdown with every float standing on the track where it was, its laps and times as they were. A game with no connections for 12 hours is deleted.
- **CPU drivers** (`src/shared/ai.ts`) see only what a player sees. They follow a racing line, keep to a speed limit for the bends ahead, move over to pass, dodge puddles they notice, turn round when they've been spun, and use what they hold when it makes sense. The levels differ in pace, how often they think, how well they hold the line and how carefully they use pickups. See `CLAUDE.md` for the details.
- **The screen** is three.js: the track, walls and scenery are built from the track's data and its theme, and the camera rides behind your float.

### Layout

```
src/shared/    constants, the tracks (tracks.ts), the tuning (tune.ts), the world (sim.ts),
               the CPU drivers (ai.ts), protocol types and the frame (protocol.ts)
src/worker/    index.ts (routes), room.ts (Durable Object: inputs, the tick loop, welcomes),
               game.ts (starting, the tick, inputs, checkpoints and recovery, results)
src/client/    boot.ts (the entry), main.ts (the game screen and its hooks into the shell),
               view.ts (three.js and the camera), track3d.ts, float3d.ts and items3d.ts (models),
               particles.ts, predict.ts (your own float), controls.ts (keys, touch, gamepad),
               minimap.ts, gaps.ts (the gaps in the order), sfx.ts (sounds),
               attract.ts (home-screen demo), local.ts and loopback.ts (?local), dev-view.ts (?view)
test/          tracks, handling, laps, pickups, the slipstream, collisions, the frame, prediction, CPUs,
               room tests;
               measure/ (the CPU measurement)
```

The room, lobby rules, router, socket, home/lobby/chat shell, Studio styles, build config and the deterministic sin, cos and atan2 (`@warrick/kit/shared/dmath`) come from `@warrick/kit` (`../../packages/kit`).
