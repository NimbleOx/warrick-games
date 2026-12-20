# Slippery Slope

A multiplayer, browser-based downhill sled race for up to 8 players, in 3D. Everyone rides a sled from the top of a mountain to the bottom, seen from behind their own sled. Gravity is the engine: you steer, tuck, brake and hop, round trees and rocks, over logs, off kickers and through speed gates. CPU riders fill the empty seats, so a race always has a field. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name. On your own, it's you against the CPUs, or against the clock.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object that runs the race in real time.

**Status: live** at https://warrick.games/slippery-slope/.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/slippery-slope/g/K7Q2M`. Send either one to your friends. The link `https://warrick.games/slippery-slope/solo` starts a race on your own straight away, against CPU riders.
- **Keyboard:** ← → / A D steer, ↑ / W tucks, ↓ / S brakes, Space (or Shift, Enter or X) hops. The camera sits behind your sled, so steering is always its own left and right.
- **Touch:** a thumb stick on the left steers by how far you push it left or right; push it up to tuck, pull it down to brake. A Hop button sits on the right. A gamepad works too.
- **The slope is the engine.** A sled speeds up by itself, more where it's steeper. **Tuck** for less drag and more speed, at the cost of turning less sharply. **Brake** digs your heels in; brake while steering at speed and the back slides round. Turning hard costs a little speed. From a crawl, tuck paddles you along, so you're never stranded.
- **The course** runs from the start gate to the finish line, with a run-out beyond it to stop in. The groomed **piste** in the middle is fast, the **powder** either side slows you to about half speed, and the **snow bank** at the tree line bounces you back.
- **Obstacles:** trees, rocks and logs. Hit one and you wipe out: you lose most of your speed, tumble for a second with no control, then flash for a second and a half, when nothing can wipe you out again. A **hop** clears a log and, well timed, a rock; nothing clears a tree. There's always a way through on the ground.
- **Kickers** are snow ramps: ride over one and you take off, further the faster you're going. Land it straight (pointing the way you're travelling) and you get a burst of speed; land it sideways and you wipe out. In the air you can't hop and can only turn a little.
- **Speed gates** (a pair of flags with chevrons on the snow) give a burst of speed. **Ice** is fast, but the runners hardly grip, so you can't turn on it.
- **Slipstream:** tuck in close behind another sled, in line with it, and you get a tow: less drag while you stay tucked, enough to close up and pull out to pass. Bumping another sled only pushes you both.
- **You're never stuck.** A snow bank turns a slow sled along it, and a slow sled resting against a tree or rock slips round it, so running into either only costs you time. A log you hop; hit one and you wipe out, but a sled going slowly isn't stopped by it and clambers over at a crawl, so you're never left sitting behind one.
- **Three courses** (the host picks): **Marmot Meadow** (a green run: broad sunny sweeps with room to learn), **Owlwood** (a blue run: twisting down through the pines, with logs to hop) and **Frostbite Face** (a black run: steep, icy and fast under a dusk sky, with big kickers).
- **A race** is a 3-second countdown at the gate, then one run. The grid is dealt at random each race, and at GO everyone gets a push-off.
- **Finishing:** first over the line wins. Once the first sled finishes, everyone else has 30 seconds; then the race ends and whoever is still on the hill is placed by how far down they got. A finished sled slides to a stop in the run-out as a ghost. Wins are counted across races in the room.
- **The screen** shows your place, the race clock, your speed in km/h, your best time on the course (kept in your browser), the order with the gaps, and the run as a strip from gate to line with everyone on it. It tells you when you've wiped out and on what, your air time, a clean landing's burst, when you're on ice, in powder or in a tow, when you're going the wrong way, and how long is left once someone has finished.
- **CPU riders:** the host sets **Fill with CPUs** (Off, 4, 6 or 8 sleds) and the fillers' level (Easy, Normal or Hard). At the start, CPUs are added until there are that many sleds, and they leave when the race ends. The host can also add CPUs of any level in the lobby, who stay between races.
- **Solo.** On your own in the lobby, the start button reads **Race solo**: you against the fillers. There's nobody to beat, so no win is counted. With Fill Off and nobody else, you race the clock alone.
- **Joining mid-race:** you watch (the camera follows the leader, and the screen says why) and race in the next one. Leaving takes your sled out.
- Reloading the page puts you back on your sled. If you drop out mid-race, a Normal CPU rides your sled, marked away, until you're back.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/slippery-slope -- --port 5204  # http://localhost:5204/slippery-slope/, with the Worker and Durable Object in workerd
npm test -w games/slippery-slope                    # the courses, the simulation, the frame, prediction, CPUs and room tests (Node)
npm run typecheck -w games/slippery-slope
```

To try a two-player race in one browser, open the second player at `http://p2.localhost:5204/slippery-slope/` (another origin, so another player). Editing worker code restarts the Durable Object, which also shows what a deploy does to a race in progress.

**Dev aids.** `?local` plays a race in the browser against CPUs, with no room (`&delay=` adds that many ms each way, `&course=<id>` and `&sleds=` set the race). `?view` shows the 3D view on its own over a CPU race, with no HUD (`&course=`, `&focus=<slot>`, `&mode=chase|overview|cinematic|intro`, `&sleds=`, `&seed=`, `&demo=1` to force wipeouts, air and bursts, `&pause=1` to step it from `__view.frame()`). The kit's `?lag=150` adds lag to the real room. In the console, `__sl` reaches the app, the shell, the view and the controls: `__sl.hold(bits)` rides your sled, and `__sl.frame()` draws a frame when the page gets no animation frames (a hidden preview pane).

**Tests.** `test/courses.test.ts` checks every course keeps the rules (the bends' radius, no two stretches too close, the run's length and steepness, the grid behind the gate, every feature inside the banks, and a way through on the ground from gate to line). The simulation's tests check the handling (speeds by steepness and tuck, the brake, carving, grip and sliding, powder, banks, slipping round a tree or rock, clambering over a log, ice, the paddle), the air (hops, kickers, clearing a log and a rock, straight and sideways landings), wipeouts, bumps, the tow, speed gates, finishing, the finish window and the cap, and that the same seed and inputs give the same race. `test/protocol.test.ts` checks a sled survives the frame. `test/predict.test.ts` checks your own sled runs ahead of the room, agrees with it (in the air and through a wipeout too) and takes corrections. `test/ai.test.ts` checks the CPUs finish every course, order by level, recover when stopped, turned uphill, pinned on a bank or pressed against the end of a log, dodge and hop, land kickers straight, repeat from their seeds and never read what a player couldn't see. `test/room.test.ts` runs the real room with fake sockets and timers: starting (solo, alone against the clock, two humans), inputs, frames, dropping out and coming back, leaving, joining late, a whole race to the results, shared places, a restart and a wake mid-race, and the results.

## Measuring the CPUs

```bash
npm run measure -w games/slippery-slope        # about 30 s; MEASURE_SCALE scales the race counts
```

It runs CPU-only races on pinned seeds (`test/measure/`, with its own vitest config, so `npm test` doesn't run it) and prints the tables below; `MEASURE_ONLY=times`, `mixed` or `fair` runs one part. It asserts nothing. Run it before and after changing the tuning, a course or the pilots: one race tells you nothing. As measured on 2026-12-20:

**Run times** in seconds. "Fastest" is one sled thinking every tick, with its pace swept from 0.9 to 1.6; "alone" is one sled of the level on its own; the rest is 90 races of six of the level (540 runs).

| Course | Fastest (pace) | Level | Alone | Median | Best | Worst | DNF | vs next level up | vs fastest |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Marmot Meadow | 54.88 (0.93) | Hard | 54.83 | 56.02 | 54.17 | 60.53 | 0 | | +2.1% |
| | | Normal | 60.15 | 60.10 | 58.42 | 65.02 | 0 | +7.3% | +9.5% |
| | | Easy | 67.60 | 67.90 | 65.75 | 70.78 | 0 | +13.0% | +23.7% |
| Owlwood | 59.10 (1.25) | Hard | 62.28 | 62.13 | 61.72 | 65.72 | 0 | | +5.1% |
| | | Normal | 67.17 | 66.67 | 65.45 | 71.30 | 0 | +7.3% | +12.8% |
| | | Easy | 76.23 | 76.23 | 73.80 | 82.35 | 0 | +14.3% | +29.0% |
| Frostbite Face | 63.63 (1.55) | Hard | 67.58 | 67.32 | 66.87 | 69.10 | 0 | | +5.8% |
| | | Normal | 72.63 | 71.70 | 70.33 | 80.02 | 0 | +6.5% | +12.7% |
| | | Easy | 79.32 | 79.35 | 76.83 | 85.88 | 0 | +10.7% | +24.7% |

**On the way down**, in the same fields. "Straight" is the share of kickers taken that were landed straight.

| Course | Level | Falls a run | Tree/rock/log/landing | Kicks a run | Straight | Gates a run | Hops a run | Towed | Powder | Still |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Marmot | Hard | 0.01 | 4/0/0/0 | 1.81 | 100% | 3.11 | 0.00 | 30% | 0.0% | 0.0% |
| Marmot | Normal | 0.04 | 9/12/0/0 | 1.74 | 100% | 3.29 | 0.00 | 26% | 0.0% | 0.0% |
| Marmot | Easy | 0.09 | 40/7/0/0 | 1.96 | 62% | 3.39 | 0.00 | 37% | 0.0% | 0.0% |
| Owlwood | Hard | 0.00 | 0/1/0/0 | 1.92 | 100% | 3.76 | 0.01 | 64% | 0.0% | 0.0% |
| Owlwood | Normal | 0.09 | 7/37/7/0 | 1.87 | 100% | 3.73 | 0.01 | 60% | 0.0% | 0.0% |
| Owlwood | Easy | 0.28 | 22/83/46/0 | 1.93 | 59% | 2.96 | 0.00 | 46% | 0.0% | 0.0% |
| Frostbite | Hard | 0.01 | 2/5/0/0 | 3.97 | 100% | 2.64 | 0.15 | 60% | 0.0% | 0.0% |
| Frostbite | Normal | 0.09 | 13/24/9/0 | 3.93 | 100% | 2.46 | 0.20 | 53% | 0.2% | 0.0% |
| Frostbite | Easy | 0.42 | 72/74/83/0 | 2.80 | 61% | 0.85 | 0.00 | 43% | 0.4% | 0.1% |

**Strength by level:** 300 races of 2 Easy, 2 Normal and 2 Hard, the grid dealt at random, the three courses in turn.

| Level | Wins | Mean place | On the podium | Falls a run | DNF |
| --- | --- | --- | --- | --- | --- |
| Hard | 97.7% | 1.64 | 97.3% | 0.01 | 0 |
| Normal | 2.3% | 3.37 | 52.7% | 0.05 | 0 |
| Easy | 0% | 5.50 | 0% | 0.28 | 0 |

A Normal finished ahead of a Hard in 6.8% of pairs; an Easy never finished ahead of a Normal or a Hard. The median gap from first to second was 1.28 s, and from first to last 13.3 s.

**An even field:** 400 races of eight Normals.

- **Slots are fair.** Wins by slot: 51, 39, 47, 52, 58, 48, 64, 41 (chi-square 9.60 on 7 degrees of freedom, p = 0.21).
- **The grid still matters.** Wins by grid place, pole to eighth: 28, 63, 103, 82, 4, 21, 38, 61. The front row wins 69% (an even share is 50%). It was 75% before the rows were brought closer and staggered, and 64% with a tow strong enough to lift a tucked sled's top speed by about 29%; the tow is now about 15%, which costs some passing. Owlwood is most of it: its bends hold every sled to the same speed, so there it's a procession (1.0 lead changes a race). The grid is dealt at random each race, so over a few races it evens out.
- **The racing is close.** 3.6 lead changes a race (Marmot Meadow 6.6, Owlwood 1.0, Frostbite Face 3.2; 8% of races have none), a median 0.08 s from first to second at the line (under 0.5 s in 87% of races), 2.1 s from first to last.
- **Wipeouts:** 0.66 a race between the eight. 0.1% of the time in the powder, none nearly still. Every sled finished every race.

**Cost:** a race of eight CPUs simulates in about 23 ms on a laptop (six in 18 ms), about 40% of it the pilots (0.26 µs a sled a tick).

## Deploying

`npm run deploy -w games/slippery-slope` builds it and deploys it to **https://warrick.games/slippery-slope/**. The root README explains how the games share warrick.games, and what a new game still needs once it's live (a Studio card and picture on the hub, and its sharing card). `localStorage` keys start with `sl.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /slippery-slope/api/games            → allocate a code, initialize that room
   │   GET  /slippery-slope/api/games/:code      → does the game exist?
   └─WS─ /slippery-slope/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code.** It holds the game state, each player's secret token, and the chat and event log in storage, and talks to browsers over hibernatable WebSockets, so idle games cost nothing.
- **No logins.** Each browser keeps a random token in `localStorage`. The room maps tokens to players, which is how a reload or reconnect gets you your sled back.
- **A course is data** (`src/shared/courses.ts`): the control points of a line down the mountain, how steep it is along the way, the piste's and powder's widths, where the kickers, speed gates, ice and obstacles are, a seed for the obstacles placed by rule, and a theme. It's built once into evenly spaced samples of the centre line with the ground's height at each, every feature in its place, a way through on the ground, and for the CPUs a speed limit for every stretch. The course is level from side to side, so height depends only on how far down the run you are, and the world stays flat in plan with a height above the snow for sleds in the air.
- **The room is the authority.** The world (`src/shared/sim.ts`) steps at 60 Hz and uses only its own seeded random numbers, so the same seed and inputs give the same race. While a race is on and someone is connected, the room's tick loop runs twenty times a second: it steps the world three times, with each player's queued inputs and a pilot for each CPU and for anyone who has dropped out, and sends everyone a frame. The loop stops when the race ends or everyone goes, so idle games can hibernate.
- **Browsers send only input changes** (`{t: "in", k, b}`: from tick `k` on, my input is `b`, the tuck, brake, hop and steering in eighths). The room queues them and applies each at its tick; a late one applies at once, and a hop that came and went between steps still counts.
- **Every frame is the whole race**: the clock, every sled as numbers, and what happened since the last frame (bumps, banks, wipeouts, takeoffs, landings, gates, finishes) for sounds, effects and the banner. Nothing else in the world changes, so a browser that reconnects or misses frames is right again at the next one; the welcome carries the newest.
- **Your own sled is predicted.** Your screen runs your sled a little ahead of the room, with the same `stepSled`, and on every frame takes the room's sled and replays your inputs since, with the other sleds solid, so a bump is felt at once. What's left over is blended in over about 150 ms. The other sleds are drawn coasting on from the newest frame. A timer drives it all, not animation frames, so a hidden tab keeps going.
- **The race lives in memory only**; the settings, players, wins and results are in storage, with a checkpoint every 5 seconds of the race time and each sled's place on the course. A deploy restarts the room: the first player back gets a fresh countdown with every sled standing on the course where it was. A game with no connections for 12 hours is deleted.
- **CPU riders** (`src/shared/ai.ts`) see only what a player sees. They plan a line down each course that keeps clear of the obstacles (and, above Easy, takes the speed gates and kickers), slow for the bends ahead, hop what they can't get round, line up their landings, find tows and pass. The levels differ in pace, how often they think, how well they hold the line and what they attempt. See `CLAUDE.md` for the details.
- **The screen** is three.js: the mountain, forest and scenery are built from the course's data and its theme, and the camera rides behind your sled.

### Layout

```
src/shared/    constants, the courses (courses.ts), the tuning (tune.ts), the world (sim.ts),
               the CPU riders (ai.ts), protocol types and the frame (protocol.ts)
src/worker/    index.ts (routes), room.ts (Durable Object: inputs, the tick loop, welcomes),
               game.ts (starting, the tick, inputs, checkpoints and recovery, results)
src/client/    boot.ts (the entry), main.ts (the game screen and its hooks into the shell),
               view.ts (three.js and the camera), course3d.ts, sled3d.ts and geo3d.ts (models),
               particles.ts, predict.ts (your own sled), controls.ts (keys, touch, gamepad),
               strip.ts (the run down the side), gaps.ts (the gaps in the order), sfx.ts (sounds),
               attract.ts (home-screen demo), local.ts and loopback.ts (?local), dev-view.ts (?view)
test/          courses, handling, the air, the world, the frame, prediction, CPUs, room tests;
               measure/ (the CPU measurement)
```

The room, lobby rules, router, socket, home/lobby/chat shell, Studio styles, build config and the deterministic sin, cos and atan2 (`@warrick/kit/shared/dmath`) come from `@warrick/kit` (`../../packages/kit`).
