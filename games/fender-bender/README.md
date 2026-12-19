# Fender Bender

A multiplayer, browser-based bumper-kart battle arena for up to 8 players. Everyone drives a round bumper kart in the same top-down arena, the roof of a car park, ramming each other and using pickups (rockets, mines, airbags and nitro) for the most knockouts in a timed round. CPU karts fill the empty seats, so a round is never short of karts to hit. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name. On your own, it's you against the CPUs.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object that runs the round in real time.

**Status: in development, not deployed.** The simulation, the room, the CPU drivers (easy, normal, hard) and the 3D screen are built and play together. The hub card and the sharing card (`og.png`) come after its first deploy.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/fender-bender/g/K7Q2M`. Send either one to your friends. The link `https://warrick.games/fender-bender/solo` (the hub's Solo button, once it has a card) starts a game on your own straight away, against CPU karts.
- **Keyboard:** ↑ / W for gas, ↓ / S to brake (and reverse once stopped), ← → / A D to steer, the kart's own left and right. Space (or Shift, Enter or X) uses what you hold. Brake while steering at speed and the back slides out.
- **Touch:** the first touch shows a thumb stick on the left: point it and the kart steers towards it, with the gas on while it's out. Brake and Use buttons sit on the right. A gamepad works too.
- **Karts** have weight: they accelerate, coast, slide when they turn too hard, bounce off each other and the walls, and get thrown by hits. Each has **3 hearts**.
- **Ramming:** drive nose first into another kart at ramming speed (420, near the top speed of 520), and at least 120 faster into the crash than it is, and it loses a heart. Head on at the same speed, nobody is hurt: you both bounce. Sliding sideways into a kart isn't a ram.
- **Pickups** sit on pads around the arena, each showing what it is. Drive over one to take it. You hold one at a time, and a pad refills 5–7 s after it's emptied.
  - **Bottle Rocket:** flies straight ahead, bending a little towards a kart in front, and blows up on a kart or a wall, or after 2.2 s. Every kart in the blast loses a heart, except the one that fired it.
  - **Banger:** a mine dropped behind you. It arms after 0.75 s and goes off when any kart comes near (yours too), or when a rocket or another blast reaches it. It fizzles out after 20 s; you can have three down at once.
  - **Airbag:** for 6 s, the next hit costs no heart (you're still thrown).
  - **Nitro:** 1.6 s at 860, which is ramming speed.
- **Hits and knockouts:** a hit costs a heart and makes the kart safe for a moment (it flashes). Lose your last heart and you're wrecked: a knockout for whoever did it. You're back 2.5 s later at the spawn point furthest from everyone, safe for 2 s, with three hearts and empty hands. Wreck yourself on your own Banger and the point goes to whoever hit you last, if that was in the last 4 s.
- **A round** is a 3-second countdown, then 2, 3 or 5 minutes (the host picks). Most knockouts wins; fewest times wrecked breaks a tie; still level is a draw. Wins are counted across rounds in the room.
- **CPU karts:** the host sets **Fill with CPUs** (Off, 4, 6 or 8 karts) and the fillers' level (Easy, Normal or Hard). At the start, CPUs are added until there are that many karts, and they leave when the round ends. The host can also add CPUs of any level in the lobby, who stay between rounds.
- **Solo.** On your own in the lobby, the start button reads **Play solo**: you against the fillers, for as many knockouts and as few wrecks as you can. There's nobody to beat, so no win is counted. With Fill Off and nobody else, the start is refused, and says why.
- **Joining mid-round:** you get a kart straight away if there are fewer than 8, or take the place of the filler with the fewest knockouts if there are 8. Otherwise you watch, the screen says why, and you play the next round. Leaving takes your kart out.
- Reloading the page puts you back in your kart. If you drop out mid-round, a Normal CPU drives your kart, marked away, until you're back.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/fender-bender -- --port 5192  # http://localhost:5192/fender-bender/, with the Worker and Durable Object in workerd
npm test -w games/fender-bender                    # handling, collisions, pickups, arenas, the frame, prediction, CPUs and room tests (Node)
npm run typecheck -w games/fender-bender
```

To try a two-player round in one browser, open the second player at `http://p2.localhost:5192/fender-bender/` (another origin, so another player). Editing worker code restarts the Durable Object, which also shows what a deploy does to a round in progress.

**Dev aids.** `?local` plays a round in the browser against CPUs, with no room (`&delay=` adds that many ms each way, `&secs=` sets the round length). The kit's `?lag=150` adds lag to the real room. In the console, `__fb` reaches the app, the view and the controls, and `__fb.hold(bits)` drives your kart.

**Tests.** The simulation's tests check the handling (top speed, turning circle, sliding, braking, coasting), walls and obstacles, the ram rule, each pickup and the knockout credit, and that the arena is symmetric with reachable pads. `test/protocol.test.ts` checks that a kart survives the frame and steps on like the room's. `test/predict.test.ts` checks your own kart runs ahead of the room, agrees with it, and takes corrections. `test/ai.test.ts` checks the CPUs find their way round obstacles, back out of corners, use their pickups, never get stuck, repeat from their seeds, and that Hard outscores Easy. `test/room.test.ts` runs the real room with fake sockets and timers: a whole solo round to the results, inputs, frames, joining, leaving and dropping out mid-round, a restart and a wake mid-round, an empty room, and the results.

## Measuring the CPUs

```bash
npm run measure -w games/fender-bender   # about 90 s; MEASURE_SCALE=0.25 runs a quarter of the rounds
```

It plays CPU-only 3-minute rounds on Top Deck, headless and on pinned seeds (so a run repeats), and prints each batch's strength by level, wins by seat with a chi-square, knockouts and hits a round, pickups taken and used, how long karts sit nearly still, and the time to simulate. It's kept out of `npm test` (`test/measure/`, with its own vitest config). **Run it before and after any change to the tuning or the drivers**, and update the record below.

Measured on a laptop in Node:

**Mixed rounds of 8** (the levels dealt to the seats in turn), 300 rounds:

| Level | Knockouts a kart | Wrecks a kart | Rounds won |
| --- | --- | --- | --- |
| Easy | 2.17 | 5.34 | 0 (0%) |
| Normal | 4.43 | 3.98 | 68 (23%) |
| Hard | 6.14 | 3.75 | 212 (71%) |

20 of the 300 were draws. 34.8 knockouts a round (31–39 from the 10th to the 90th percentile), and 111 hits: 48% rams, 31% Bottle Rockets, 21% Bangers, with 12.9 more taken by an Airbag.

**Lopsided fields**, 200 rounds each:

| Field | Level | Knockouts a kart | Wrecks a kart | Rounds won |
| --- | --- | --- | --- | --- |
| 1 Hard against 3 Easy | Hard | 6.32 | 1.58 | 185 (92.5%) |
| | Easy | 1.92 | 3.79 | 12 (6%) |
| 1 Easy against 3 Hard | Easy | 1.38 | 5.28 | 0 (0%) |
| | Hard | 4.51 | 3.33 | 196 (98%) |

**Seat balance**, Normal karts only (the spawn points are dealt at random, so no seat should be better):

| Field | Wins by seat | Draws | Chi-square |
| --- | --- | --- | --- |
| 8 Normal, 400 rounds | 51, 37, 38, 52, 54, 46, 40, 53 | 29 | 7.63 on 7 df (5% point 14.07): level |
| 4 Normal (the default field), 400 rounds | 92, 107, 82, 91 | 28 | 3.46 on 3 df (5% point 7.81): level |

With 8 Normal karts, a round has 33.2 knockouts (29–37) and 106 hits: 59% rams, 34% Bottle Rockets, 7% Bangers, and 9.8 taken by an Airbag. With 4 it has 13.3 knockouts (11–16) and 43 hits: 44% rams, 51% Bottle Rockets, 5% Bangers, and 7.9 taken by an Airbag. Karts sit nearly still (under 30 units/s) about 2% of the time on the track, never for long.

**Simulation time:** a 3-minute round of 8 CPUs takes about 81–86 ms to simulate, three quarters of it the pilots; a round of 4 takes about 40 ms.

## Deploying

`npm run deploy -w games/fender-bender` builds it and deploys it to **https://warrick.games/fender-bender/**. The root README explains how the games share warrick.games. `localStorage` keys start with `fb.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /fender-bender/api/games            → allocate a code, initialize that room
   │   GET  /fender-bender/api/games/:code      → does the game exist?
   └─WS─ /fender-bender/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code.** It holds the game state, each player's secret token, and the chat and event log in storage, and talks to browsers over hibernatable WebSockets, so idle games cost nothing.
- **No logins.** Each browser keeps a random token in `localStorage`. The room maps tokens to players, which is how a reload or reconnect gets you your kart back.
- **The room is the authority.** The world (`src/shared/sim.ts`) steps at 60 Hz and uses only its own seeded random numbers, so the same seed and inputs give the same round. While a round is on and someone is connected, the room's tick loop runs twenty times a second: it steps the world three times, with each player's queued inputs and a pilot for each CPU and for anyone who has dropped out, and sends everyone a frame. The loop stops when the round ends or everyone goes, so idle games can hibernate.
- **Browsers send only input changes** (`{t: "in", k, b}`: from tick `k` on, my input is `b`, the gas, brake, use and steering in eighths). The room queues them and applies each at its tick; a late one applies at once, and a use press that came and went between steps still counts.
- **Every frame is the whole round**: every kart as numbers, every rocket and Banger, every pad, and what happened since the last frame (bumps, hits, knockouts, blasts, pickups taken and used) for sounds, effects and the feed. A browser that reconnects or misses frames is right again at the next one; the welcome carries the newest.
- **Your own kart is predicted.** Your screen runs your kart a little ahead of the room, with the same `stepKart`, and on every frame takes the room's kart and replays your inputs since, with the other karts solid, so a bump is felt at once. What's left over is blended in over about 150 ms. The other karts are drawn coasting on from the newest frame. A timer drives it all, not animation frames, so a hidden tab keeps going.
- **The clock** is the state's `startAt`, the room's time at the round's first tick. If the room falls behind it (everyone went, or a slow moment), it moves the clock on rather than sprinting to catch up.
- **The round lives in memory only**; the settings, players, wins and results are in storage, with a checkpoint every 5 seconds of each player's knockouts and wrecks and the time left. A deploy restarts the room: the first player back gets a fresh countdown, with the scores and the time left as they were. A game with no connections for 12 hours is deleted.
- **CPU drivers** (`src/shared/ai.ts`) see only what a player sees. They go for pickups, chase karts to ram, find their way round obstacles through a graph worked out once per arena, steer round Bangers, back out when stuck, and use what they hold when it makes sense. The levels differ in how often they think, how well they aim and lead, and whether they dodge. See `CLAUDE.md` for the details.

### Layout

```
src/shared/    constants, the arenas (arenas.ts), the world (sim.ts), the CPU drivers (ai.ts),
               protocol types and the frame (protocol.ts)
src/worker/    index.ts (routes), room.ts (Durable Object: inputs, the tick loop, welcomes),
               game.ts (starting, the tick, inputs, joining, checkpoints and recovery, results)
src/client/    main.ts (the game screen and its hooks into the shell), view.ts (three.js), arena3d.ts,
               kart3d.ts and items3d.ts (models), particles.ts, predict.ts (your own kart),
               controls.ts (keys, touch, gamepad), sfx.ts (sounds), attract.ts (home-screen demo),
               local.ts and loopback.ts (?local)
test/          handling, collisions, pickups, arenas, the frame, prediction, CPUs, room tests;
               measure/ (the CPU measurement)
```

The room, lobby rules, router, socket, home/lobby/chat shell, Studio styles, build config and the deterministic sin, cos and atan2 (`@warrick/kit/shared/dmath`) come from `@warrick/kit` (`../../packages/kit`).
