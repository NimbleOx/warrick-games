# Last Legs

A multiplayer, browser-based knockout obstacle race for up to 8 players. Everyone runs the same side-on course along a funfair pier: hammers, sweepers, seesaws, belts, springboards and pits, put together differently every round. Only the first few across the line go through to the next round, until one runner wins the final. CPU runners fill the empty places, so a match always starts with a full field. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name. On your own, it's you against the CPUs.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object that runs the race in real time.

**Status: live** at https://warrick.games/last-legs/.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/last-legs/g/K7Q2M`. Send either one to your friends. The link `https://warrick.games/last-legs/solo` starts a match on your own straight away, against CPU runners.
- **Keyboard:** ← → or A D to run, Space (or ↑ or W) to jump, Shift (or ↓ or S) to dive. Hold jump for a higher, longer jump; tap it for a hop.
- **Touch:** ◀ ▶ on the left (slide your thumb across to turn round), a big Jump and a smaller Dive on the right. A gamepad works too: the stick or the pad, A to jump, B or X to dive.
- **Your runner** is one of the Legs: a round body on two long legs, with some weight to it. It takes a moment to get up to speed and to stop, and is carried by whatever it stands on. Runners on their feet don't get in each other's way: the pier is wide, and a pack runs side by side.
- **A dive** throws you forward and low, faster than running for a moment; then you slide to a stop and get up. Over the ground it's slower than running, so it's for the last stretch of a gap, and for other runners: dive into one who's on their feet and you knock them over. A runner sent tumbling by a hazard jolts whoever they fly into.
- **Hazards knock you over.** Anything moving at you fast (a sweeper's blade, a hammer, a ball, a stamper coming down) sends you tumbling, with no control until you've come to rest and got up. Things that are hardly moving just stop you.
- **Fall in the sea** and you're put back at the last flag 0.8 s later. There's a flag at the start of every section. For a moment after, nobody can shove you.
- **A course** is a start, 5 to 7 obstacle sections picked from the eleven (never the same one twice), and the finish line. Everyone runs the same course; each round has a new one, longer and harder as the match goes on. The sections:
  - **Stepping Stones:** short platforms with pits between, some a step up or down.
  - **Sweepers:** long blades turning through slots in the deck. Jump one as it lies flat, or wait.
  - **Hammer Lane:** hammers swinging across the deck at body height, with pits to be knocked into.
  - **Tipping Point:** planks on pivots over a pit, which tip under whoever stands on them.
  - **Wrong Way:** belts that carry you back, and one that hurries you on.
  - **Springboards:** pads down in the pits that throw you up to a high ledge.
  - **Ferries:** a platform that carries you over a wide pit, and a lift up to a ledge.
  - **Pelter:** balls bowled along the deck at you, and on harder courses at head height too.
  - **Stampers:** blocks that drop through slots in the deck and lift out again.
  - **Lob Lane:** balls lobbed in arcs across a lane with pits in it.
  - **Treadmill:** belts running backwards, with a pit behind each and a hammer over it.
- **A match** is a series of rounds. With 7 or 8 runners, the first 5 across the line go through, then the first 3, then the final. With 6: 4, 2, the final. With 5: 3, the final. With 4: 2, the final. With 2 or 3 it's one race, first across wins.
- **A round** is a 3-second countdown, then run. When the first runner crosses the line, everyone else has **20 seconds**. The round ends when the places are filled, when everyone's across, or when the time runs out (two minutes at most if nobody finishes). Places nobody ran into go to whoever got furthest. **The screen shows how many places are left and the countdown the whole time**, with everyone's place and how far along they are.
- **Knocked out?** You keep watching, and ← → (or ◀ ▶) switch which runner you follow.
- **CPU runners:** the host sets **Fill with CPUs** (8 runners, or Off) and their level (Easy, Normal or Hard). At the start, CPUs are added until there are 8 runners, and they leave when the match ends. The host can also add CPUs of any level in the lobby, who stay between matches.
- **Solo.** On your own in the lobby, the start button reads **Play solo**: you against seven CPUs. There's nobody to beat but them, so no win is counted. With Fill Off and nobody else, the start is refused, and says why.
- **Joining mid-match:** you take a seat in the lobby and watch until the next match. Leaving takes your runner out.
- Reloading the page puts you back in your runner. If you drop out mid-round, a Normal CPU runs for you, marked away, until you're back.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/last-legs -- --port 5198  # http://localhost:5198/last-legs/, with the Worker and Durable Object in workerd
npm test -w games/last-legs                    # physics, round rules, courses, sections, the frame, prediction, CPUs and room tests (Node)
npm run typecheck -w games/last-legs
```

To try a two-player match in one browser, open the second player at `http://p2.localhost:5198/last-legs/` (another origin, so another player). Stopping and starting the dev server restarts the Durable Object with its storage kept, which shows what a deploy does to a round in progress: the round starts over on the same course.

**Dev aids.**

- `?local` plays a match in the browser against CPUs, with no room. `&delay=75` adds that many ms each way; `&ids=stones,belts` picks the sections and `&d=0.5` how hard; `&runners=4` sets the field; `&gap=2000` shortens the interval; `&watch` leaves you out, to watch.
- `?plain` draws the round as flat shapes, to tell a drawing problem from a simulation one.
- The kit's `?lag=150` adds lag to the real room.
- `?check` is the view on its own: `&ids=hammers,pads&d=1` for any sections at any difficulty, `&play=1` to run it yourself, `&gallery=1` for every pose side by side, `&speed=0.25` for slow motion (the file's header lists the rest, and its keys).
- In the console, `__ll` reaches the app, the shell, the view and the controls; `__ll.hold(bits)` holds your runner's controls (1 left, 2 right, 4 jump, 8 dive) and `__ll.watch(dir)` switches whom you follow.

**Tests.** `test/sim.test.ts` checks the running, jumping and diving, each kind of piece (pits and checkpoints, hammers and sweepers, belts, pads, lifts, seesaws, balls), runners against each other, and the round's rules: the countdown, the places, the 20 seconds, ties on the line, places filled by distance, and that the same inputs give the same round. `test/course.test.ts` checks the match's shape, how courses are planned and built, and where the moving pieces are at a given tick. `test/sections.test.ts` checks every section is well formed at every difficulty. `test/predict.test.ts` checks your own runner answers at once, agrees with the room across lag, and takes corrections. `test/ai.test.ts` checks every level of CPU gets through every section alone, that a field of 8 all reach the line, and that a whole CPU match finishes. `test/room.test.ts` runs the real room with fake sockets and timers: a whole match to the results, inputs, frames, a reconnect, a restart mid-round, an empty room, leaving and joining mid-match.

## Adding an obstacle section

Write a `SectionDef` in `src/shared/sections.ts` and put it in `SECTIONS`:

```ts
/** Leap Year: three pits, each wider than the last. */
const leaps: SectionDef = {
  id: "leaps",
  name: "Leap Year",
  build(b) {
    for (let i = 0; i < 3; i++) {
      b.pit(b.scale(100, 130) + i * 15);
      b.flat(b.rand(160, 220));
    }
  },
};
```

That's all of it. The simulation knows only the pieces a section is made of (decks, moving blocks, belts, pads, turning bars, seesaws, cannons), the screen draws pieces by their look, the CPU runners find their way by trying things out on the real course, and the tests and the measurement walk the list. The header of `sections.ts` has the rules a section keeps to; `/last-legs/?check&ids=leaps&play=1` shows it and lets you run it, and `npm run measure` says how the CPUs fare on it.

## Measuring the CPUs

```bash
npm run measure -w games/last-legs   # about 13 minutes; MEASURE_SCALE=0.1 runs a tenth of it
```

It runs CPU runners headless on pinned seeds (so a run repeats) and prints: each section on its own for each level and difficulty (got through or not, time, falls and knocks); the same sections for a runner with no pilot that only holds right, or holds right and jumps at every edge; whole matches of 8 with mixed levels (strength by level, dives and shoves); fields of one level (place on the grid against going through and winning, with a chi-square); round and match lengths; and the time it all took. It's kept out of `npm test` (`test/measure/`, with its own vitest config). **Run it before and after any change to `TUNE`, the sections or the pilots**, and update the record below.

Measured on a laptop in Node:

**Strength**, 300 matches of 8: 3 Hard, 3 Normal and 2 Easy, dealt to random slots:

| Level | Won the match | Out in round 1 | Out in round 2 | Out in the final | Rounds won a runner |
| --- | --- | --- | --- | --- | --- |
| Hard | 261 (29% a runner) | 13% | 15% | 43% | 1.88 |
| Normal | 39 (4%) | 34% | 39% | 23% | 0.97 |
| Easy | 0 | 80% | 19% | 2% | 0.22 |

**Dives and shoves**, a runner a round. A shove is a dive that knocks someone over.

| Field | Level | Dives | Shoves given | Shoved | Fell after its own dive |
| --- | --- | --- | --- | --- | --- |
| Mixed | Hard | 0.19 | 0.19 | 0.10 | 0 |
| | Normal | 0.10 | 0.09 | 0.16 | 0 |
| | Easy | 0.15 | 0.09 | 0.20 | 0 |
| 8 Hard | | 0.20 | 0.17 | 0.17 | 0 |
| 8 Normal | | 0.10 | 0.10 | 0.10 | 0 |
| 8 Easy | | 0.16 | 0.11 | 0.11 | 0 |

**Grid place**, fields of one level. Place 1 is the front of round 1's grid, each place 8 units further back. A 2×8 chi-square on going through round 1, and 8 cells on winning (5% point 14.07 on 7 df):

| Field | Won the match, by place | Through round 1, by place | Chi-square: through / won |
| --- | --- | --- | --- |
| 8 Hard, 150 matches | 20 16 28 19 20 11 17 19 | 62 62 65 63 63 57 65 63% | 2.4 / 8.5: within chance |
| 8 Normal, 300 matches | 44 31 43 46 28 34 42 32 | 60 63 67 65 60 66 58 61% | 8.9 / 9.1: within chance |
| 8 Easy, 150 matches | 17 20 21 20 15 17 23 17 | 65 67 65 69 56 61 61 56% | 10.6 / 2.6: within chance |

This is why runners on their feet don't touch. When they were solid and the grid was 28 units a place, the front place in Normal fields went through round 1 75% of the time against 57 to 59% at the back (chi-square 46), dives or no dives: a queue on the pier favours whoever starts in front. It also made Easy look better in mixed fields than it is, because it held up the faster runners behind it: now 80% of Easy runners go out in round 1, where 58% did then.

**Each section on its own**, 30 seeds for each level and difficulty. All 990 runs got through. Median seconds from the section's start to its end at d = 0.2 / 0.6 / 1, and falls plus knocks a run at d = 1:

| Section | Hard | Normal | Easy | Falls + knocks at d = 1 (H / N / E) |
| --- | --- | --- | --- | --- |
| Stepping Stones | 6.5 / 6.5 / 6.2 | 6.5 / 6.3 / 6.0 | 6.5 / 6.4 / 6.0 | 0 / 0 / 0 |
| Sweepers | 4.6 / 4.6 / 4.7 | 4.7 / 4.8 / 4.7 | 5.1 / 5.3 / 5.0 | 0 / 0 / 0.34 |
| Hammer Lane | 4.1 / 4.1 / 5.1 | 4.4 / 4.5 / 5.8 | 4.5 / 4.7 / 6.8 | 0.07 / 0.47 / 1.47 |
| Tipping Point | 3.9 / 3.8 / 3.9 | 3.9 / 4.0 / 3.8 | 4.1 / 4.0 / 4.0 | 0 / 0 / 0 |
| Wrong Way | 5.0 / 5.0 / 5.0 | 5.2 / 5.2 / 5.3 | 5.3 / 5.5 / 5.7 | 0 / 0 / 0.1 |
| Springboards | 4.2 / 6.2 / 6.3 | 4.2 / 6.2 / 6.4 | 4.2 / 6.2 / 6.4 | 0 / 0 / 0 |
| Ferries | 6.0 / 6.0 / 5.8 | 6.0 / 6.2 / 6.0 | 6.6 / 6.7 / 6.2 | 0.06 / 0.34 / 3.03 |
| Pelter | 3.8 / 3.8 / 3.8 | 3.9 / 3.9 / 3.9 | 3.9 / 4.0 / 3.9 | 0 / 0 / 0 |
| Stampers | 6.2 / 5.5 / 6.7 | 6.0 / 5.7 / 6.8 | 6.2 / 5.8 / 7.0 | 0 / 0.06 / 0.4 |
| Lob Lane | 4.1 / 4.1 / 4.2 | 4.2 / 4.2 / 4.2 | 4.3 / 4.3 / 4.3 | 0 / 0 / 0.13 |
| Treadmill | 5.2 / 4.9 / 5.5 | 5.7 / 5.5 / 5.9 | 6.2 / 6.3 / 8.2 | 0.13 / 0.66 / 1.7 |

Hard all but never falls or is knocked over (0.13 a run at worst, on Treadmill). Easy's trouble is the top difficulty: about three falls or knocks a run on Ferries, and one or two on Hammer Lane and Treadmill, and it still gets there.

**Mindless runners:** holding right gets through nothing, except Sweepers at d = 0.2 on 3 seeds of 12 and Lob Lane at d ≥ 0.6 on 1 of 12, each with several knocks. Holding right and jumping at every edge gets over Stepping Stones and Wrong Way every time, and over most Sweepers, Stampers and Lob Lane runs and about half of Hammer Lane, Tipping Point and Ferries runs, mostly knocked over a few times on the way. It gets over one Treadmill run in three to six, and never over Springboards or Pelter.

**Simulation time:** a pilot costs about 26 µs a tick on average (Hard about 40, the others less), so 7 CPUs cost 11 ms of CPU a game-second (0.18 ms a tick), and a field of 8 about 13 ms: around 1% of a core for the room. The slowest 1% of ticks for 8 pilots take up to 1.1 ms. Stepping the world is 1.1 µs a tick.

**Lengths**, mixed fields: a match of 8 lasts 99 game-seconds, counting each round's last moment (Hard fields 97, Normal 101, Easy 112). From the start to decided, the median round 1 lasts 26.9 s (first across at 24.4 s), round 2 31.7 s (29.8 s), and the final 35.7 s.

## Deploying

`npm run deploy -w games/last-legs` builds it and deploys it to **https://warrick.games/last-legs/**. The root README explains how the games share warrick.games. `localStorage` keys start with `ll.`. Its hub card is in `hub/public/index.html`, with the picture `hub/public/studio/last-legs.jpg` (a frame of the game's own canvas, from `?check`), and `npm run share-cards -- last-legs` draws the sharing card (`public/og.png`) from them.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /last-legs/api/games            → allocate a code, initialize that room
   │   GET  /last-legs/api/games/:code      → does the game exist?
   └─WS─ /last-legs/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code.** It holds the game state, each player's secret token, and the chat and event log in storage, and talks to browsers over hibernatable WebSockets, so idle games cost nothing.
- **No logins.** Each browser keeps a random token in `localStorage`. The room maps tokens to players, which is how a reload or reconnect gets you your runner back.
- **The room is the authority.** The world (`src/shared/sim.ts`) steps at 60 Hz. A step uses only the world and the runners' inputs: the course is laid out from its seed before the round, and every hazard's position depends only on the tick. So the same course and inputs give the same round. While a round is on and someone is connected, the room's tick loop runs twenty times a second: it steps the world three times, with each player's queued inputs and a pilot for each CPU and for anyone who has dropped out, and sends everyone a frame. The loop stops between rounds and when everyone goes, so idle games can hibernate.
- **Browsers send only input changes** (`{t: "in", run, k, b}`: in this round, from tick `k` on, my input is `b`: left, right, jump, dive). The room queues them and applies each at its tick; a late one applies at once, and a jump or dive that came and went between steps still counts.
- **Every frame is the whole round**: every runner as numbers, the seesaws, how many places are filled and when the time runs out, and what happened since the last frame (jumps, knocks, shoves, falls, finishes) for sounds, effects and the feed. Hazards aren't sent at all: the browser works them out from the tick. A browser that reconnects or misses frames is right again at the next one; the welcome carries the newest.
- **Your own runner is predicted.** Your browser runs the whole round a little ahead of the room, with the same code, and on every frame takes the room's world and replays your inputs since. So your runner answers at once, and so do the things it touches. What a frame changes is blended in over about 150 ms; being put back at a flag is taken at once. A timer drives it all, not animation frames, so a hidden tab keeps going.
- **The clock** is the state's `startAt`, the room's time at the round's first tick. If the room falls behind it (everyone went, or a slow moment), it moves the clock on rather than sprinting to catch up.
- **The round lives in memory only**; the settings, players, wins, the course's seed, the grid and the results are in storage. A deploy restarts the room: the first player back gets the same round again, on the same course and grid, from a fresh countdown. A game with no connections for 12 hours is deleted.
- **CPU runners** (`src/shared/ai.ts`) don't know the sections. Several times a second each tries a couple of dozen plans (run, wait, back off, hop or jump, at different moments) on the real course from where it is, a second and a half ahead, and takes the one that gets furthest without a fall or a knock. Now and then one dives at a rival just ahead, when the deck is clear to slide on. The levels differ in how often they think, how far ahead they look, how many plans they try, and how often they doze, dither or slip. See `CLAUDE.md` for the details.

### Layout

```
src/shared/    constants, the course's pieces and builder (course.ts), the sections (sections.ts),
               the world (sim.ts), the CPU runners (ai.ts), protocol types and the frame (protocol.ts)
src/worker/    index.ts (routes), room.ts (Durable Object: inputs, the tick loop, welcomes),
               game.ts (the match, its rounds, the tick, inputs, recovery, results)
src/client/    main.ts (the game screen and its hooks into the shell), view.ts (the canvas: camera,
               name tags), scene.ts (the pier and the course), runner-art.ts (the Legs), fx.ts
               (particles), view-api.ts (what main.ts asks of a view), plain-view.ts (?plain),
               predict.ts (your own runner), controls.ts (keys, touch, gamepad), sfx.ts (sounds),
               attract.ts (home-screen demo), local.ts and loopback.ts (?local),
               view-check.ts (?check), boot.ts (picks the game or ?check)
test/          physics and round rules, courses, sections, the frame, prediction, CPUs, room tests;
               measure/ (the CPU measurement)
```

The room, lobby rules, router, socket, home/lobby/chat shell, Studio styles, build config and the deterministic sin and cos (`@warrick/kit/shared/dmath`) come from `@warrick/kit` (`../../packages/kit`).
