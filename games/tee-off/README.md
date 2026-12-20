# Tee Off

A multiplayer, browser-based mini golf game for up to 8 players. Everyone putts on the same hole at the same time, on their own screen: drag back from your ball, let go, and putt again as soon as it stops. Nine top-down holes with banks, sand, water, slopes, bumpers, boost pads, tunnels, jump ramps and moving blockers. Fewest strokes wins. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name. On your own, you play three CPU golfers.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

**Status: live** at https://warrick.games/tee-off/.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/tee-off/g/K7Q2M`. Send either one to your friends. **Play solo** starts a match against three CPU golfers (easy, normal and hard) straight away.
- The host picks a match of **9 holes** or **3** (a quick game: one hole from each third of the course, so it still gets harder), whether **balls bump** each other or pass through, and can add CPU golfers (easy, normal or hard) to the empty seats.
- **Putting:** drag back anywhere on the hole and let go. The ball goes the opposite way; the longer the drag, the harder the putt. A guide line at your ball shows both. Escape (or a second finger) lets the drag go. You can putt again as soon as your ball has stopped: nobody takes turns.
- **Water** costs a stroke and puts your ball back where you putted from; so does landing off the green after a jump. If someone else knocks your ball in, it goes back with no stroke.
- **Each hole** has a par, a stroke limit and a time limit, all on screen. Using your last stroke without holing out, or running out of time, ends your hole with the penalty score: the stroke limit plus 2.
- When you've holed out you watch the others finish. Between holes the **scorecard** shows everyone's strokes so far.
- **Fewest strokes** over the match wins. Equal strokes are split by who took less time over their holes.
- Reloading the page puts you back at your ball. If everyone still playing drops out, the hole ends for them 10 seconds later. Anyone who joins mid-match watches and plays from the next match.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/tee-off -- --port 5203   # http://localhost:5203/tee-off/, with the Worker and Durable Object in workerd
npm test -w games/tee-off                     # the ball, the holes, the course, the CPU golfers, the prediction and room tests (Node)
npm run typecheck -w games/tee-off
```

To try a two-player match in one browser, open the second player at `http://p2.localhost:5203/tee-off/` (another origin, so another player). `?lag=150` adds lag to the room. In the console, `__to.putt(angle, power)` putts (radians from +x towards +y, power 0–1), and `__to.net` is the hole on screen.

**The renderer's dev page** is at `http://localhost:5203/tee-off/dev` (the file `tee-off/dev.html`; it isn't in the build): `?hole=<index or id>` shows a hole with four balls on a local world, drag to putt, `[` and `]` change hole, `?cpu=1` lets CPU golfers play, `?balls=8`, `?portrait=1`, and buttons fire each effect and sound.

**Drawing the course.** `TEE_OFF_DRAW=<dir> npm run measure -w games/tee-off -- draw` writes a PNG of every hole (and one sheet of all nine) with its features, the areas its movers sweep and the fewest-putt line a search finds.

## The course and the CPU golfers, measured

`npm run measure -w games/tee-off -- cpu` plays CPU golfers only, on the real simulation with the room's think budget, and prints these tables (`RUNS=300` by default; `HOLE=<id or index>` for one hole). It takes about half an hour. The numbers below are from 300 solo rounds per hole and level, 200 nine-hole matches and 300 three-hole matches per line-up.

**Every hole, alone.** Mean strokes, and how often the golfer holed out inside the stroke and time limits. Nobody ran out of time: on every hole nine easy rounds in ten were over inside 35 seconds, and the shortest limit is 60.

| Hole | Par, limit, time | Easy | Normal | Hard | Holed out: easy, normal, hard |
| --- | --- | ---: | ---: | ---: | --- |
| 1 Opening Line | 2, 6, 60 s | 2.67 | 2.53 | 2.01 | 100%, 100%, 100% |
| 2 Bank Holiday | 2, 6, 60 s | 2.81 | 2.51 | 2.14 | 100%, 100%, 100% |
| 3 Over the Hill | 3, 7, 75 s | 4.09 | 3.50 | 2.91 | 100%, 100%, 100% |
| 4 Walk the Plank | 3, 7, 75 s | 3.63 | 3.16 | 2.76 | 99%, 100%, 100% |
| 5 Bumper Crop | 3, 7, 75 s | 4.33 | 4.02 | 2.87 | 96%, 98%, 100% |
| 6 Fast Lane | 3, 7, 75 s | 3.95 | 3.15 | 2.74 | 99%, 100%, 100% |
| 7 Mind the Gap | 3, 7, 90 s | 3.84 | 3.34 | 2.51 | 99%, 99%, 100% |
| 8 Castaway | 3, 7, 90 s | 3.97 | 3.71 | 3.12 | 99%, 100%, 100% |
| 9 Long Way Round | 4, 8, 90 s | 4.94 | 4.41 | 3.42 | 99%, 99%, 100% |
| **The round** | par 26 | 34.2 | 30.3 | 24.5 | |

- **Par is what a hard golfer scores**, rounded: its mean is within 0.6 of par on every hole, and its median is par on seven of the nine (one under on Mind the Gap and Long Way Round, where the bold line pays). A normal golfer is about half a stroke over par a hole, an easy one about a stroke.
- **Holes in one are rare:** 3% of hard rounds on Opening Line, none elsewhere.
- The stroke limit is par + 4. A golfer who uses it up scores the limit + 2.

**Matches of four, with bumping.** Share of matches won.

| Line-up | 9 holes | 3 holes |
| --- | --- | --- |
| easy, normal, hard, hard | 0%, 2%, 46%, 53% | 3%, 11%, 46%, 40% |
| four easy, by seat | 23%, 23%, 23%, 31% | 24%, 24%, 26%, 26% |
| four normal, by seat | 24%, 28%, 23%, 27% | 28%, 23%, 22%, 28% |
| four hard, by seat | 24%, 25%, 25%, 27% | 28%, 29%, 24%, 20% |

Levels are well apart over nine holes; three holes leave a weaker golfer a chance. Seats are even as far as this many matches can tell: the two widest spreads (four easy over nine holes, four hard over three) are what chance gives about one time in four and one in ten, and in the second every seat has the same mean strokes, 9.9 to 10.0. In company a hard golfer takes about five strokes more over nine holes than alone (29.6 against 24.5): balls in the way, and less time to think each.

**What the room pays.** Seven hard golfers and the shared budget of 32 trial putts a room tick: a tick costs 1 to 3.5 ms at the median and 6 to 15 ms at the 99th percentile (the worst seen, 18 ms, on Long Way Round), against a tick of 50 ms. A golfer waits 1.6 to 2.5 seconds at the median between its ball stopping and its next putt.

## Deploying

`npm run deploy -w games/tee-off` builds it and deploys it to **https://warrick.games/tee-off/**. The root README explains how the games share warrick.games. `localStorage` keys start with `to.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /tee-off/api/games            → allocate a code, initialize that room
   │   GET  /tee-off/api/games/:code      → does the game exist?
   └─WS─ /tee-off/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code.** It holds the game state, each player's secret token, and the chat and event log in storage, and talks to browsers over hibernatable WebSockets, so idle games cost nothing.
- **One simulation, three users.** `src/shared/sim.ts` is the whole hole: balls, movers, hazards, strokes and limits, as plain data stepped 60 times a second. The room steps it and is the authority. Each screen steps its own copy a little ahead of the room, so your putt shows the moment you let go. The CPU golfers step copies to try putts before they play one.
- **The room runs the hole.** While a hole is on, the room's tick loop runs twenty times a second: it plays the putts whose tick has come, lets the CPU golfers think, steps the world and sends a frame with every ball and what just happened. With every ball at rest it sends one every half second.
- **Putts carry their tick.** A screen stamps each putt with the tick it showed it on, and the room plays it on that same tick, so the two agree. Each frame is the truth: the screen steps it on to its own present and blends in whatever is left over.
- **The hole lives in memory only**; the match (its holes, the card, settings and wins) is in storage, with a checkpoint of the balls every 2 seconds. After a deploy the hole carries on from the checkpoint. **One alarm drives** the pause on the scorecard between holes. A game with no connections for 12 hours is deleted.
- **Holes are data.** A hole is a `HoleDef` in `src/shared/course.ts`: its outline, walls, blocks and a list of features. Nothing else knows a hole by name, so a new hole needs no change to the simulation, the room or the screen. `CLAUDE.md` has the rules a hole must keep (the tests enforce them).

### Layout

```
src/shared/    constants, the hole format and its compiler (hole.ts), the course (course.ts), the simulation (sim.ts),
               frames and checkpoints (frame.ts), the CPU golfers (ai.ts), the match's arithmetic (match.ts), protocol types
src/worker/    index.ts (routes), room.ts (Durable Object: putts, the tick loop, the scorecard's timer),
               game.ts (the match: holes, the card, away players, results, recovery)
src/client/    main.ts (the shell, the loop, HUD, scorecard and results), predict.ts (the hole on screen, ahead of the room),
               input.ts (the drag), scene.ts (what the renderer is given), render.ts (the 2D canvas), fx.ts (effects),
               sfx.ts (sounds), attract.ts (home-screen demo), dev.ts (the renderer's dev page)
test/          the ball and the rules, the hole format, frames, the course, the CPU golfers, the prediction, the room;
               test/measure/ holds the measurements (`npm run measure`)
```

The room, lobby rules, router, socket, home/lobby/chat shell, base styles and the deterministic sin, cos and atan2 (`@warrick/kit/shared/dmath`) come from `@warrick/kit` (`../../packages/kit`).
