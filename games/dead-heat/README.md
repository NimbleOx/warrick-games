# Dead Heat

A one-button runner race for 2 to 8, through a foundry on the night shift. Everyone runs the same course at the same time, sees the others as ghosts alongside, and the last runner left wins the round. It's an original game: a runner that runs by itself, one button to jump, three lives, last imp standing. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name. On your own, it's you against three CPUs.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/dead-heat/g/K7Q2M`. Send either one to your friends. **Run solo** (or `/dead-heat/solo`, the hub's Solo button) starts straight away: starting alone adds one CPU of each level (easy, normal, hard).
- The host picks 3, 5 or 7 rounds (5 by default), turns pickups on or off, and can add CPU runners.
- **One button:** Space, ↑ or W, a click, or a tap anywhere on the course. A tap is a short hop; hold it and the jump keeps rising, up to a long jump. A press just before landing still jumps, and so does one just after running off an edge.
- **The course** is new each round, the same for everyone, about 75 s to the finish line, and it speeds up as it goes. Quench pits, slag teeth, anvils to hop over or onto, ladles hanging on chains (stay down), bellows that throw you high, furnace stacks too tall to jump without one, ore skips riding up and down over wide pits, and slag runs to hop in a rhythm. Everyone is at the same place at the same time: how far along you are depends only on the clock.
- **3 lives.** A crash (a hazard, or falling into a pit) costs one. You're off the course for 0.8 s, then blink back in at the same place and can't be hurt for at least a second, until the road ahead gives you room to react. Out of lives, you watch the rest of the round.
- **Pickups.** Now and then a hot rivet hangs in the air. Whoever jumps into it first drops an extra obstacle (slag teeth or an anvil) on everyone else, 3.5 s further on; they see a warning with what it is and who it's from. Everyone is at the same place, so two runners often touch it on the same tick: then whoever left the ground first takes it, and runners level on both share it.
- **A round ends** when one runner is left (they win), or when the runners left cross the finish line: the most lives wins, and equal lives share it, a dead heat. Runners who go out on the same tick as the last ones also share.
- **Scoring:** 1 point for each full second you lasted, and 10 for winning (or sharing) the round. The highest total after the last round wins the match, then the most round wins. When only CPUs are left in a round, the room plays the rest out at once.
- Reloading the page puts you back on your runner. Anyone who joins mid-match gets a seat and watches until the next round, which they run with 0 points. Leaving takes you out of the round and the standings. If your connection drops, the room runs your runner on with the button let go until you're back. If everyone leaves mid-round, the round waits and goes on with a countdown when someone comes back.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/dead-heat -- --port 5194  # http://localhost:5194/dead-heat/, with the Worker and Durable Object in workerd
npm test -w games/dead-heat                    # runner, course, solver, CPU, race, game-rule, room and screen tests (Node)
npm run typecheck -w games/dead-heat
```

In development, `__dh.autopilot("hard")` in the console hands your button to a CPU pilot (`null` gives it back), `__dh.state()` shows the race as your screen has it, and `?lag=150` on the URL adds round-trip delay.

**Determinism.** Every screen and the room step the same runners on the same course, bit for bit (see `CLAUDE.md`). The sim, the course generator, the solver and the CPUs use only `+ − × ÷`, `Math.floor`, `round`, `abs`, `min`, `max`, `imul`, `sqrt` and the kit's seeded rng: never `sin`, `cos`, `pow`, `**`, `Math.random` or the clock. `test/determinism.test.ts` reads the shared sources and checks, and pins a course, a solver run and its hashes.

**Adding an obstacle.** Add one definition to `OBSTACLES` in `src/shared/obstacles.ts` (its id, when the generator may place it, whether a pickup may drop it, how it rolls its params, its shape as boxes, and how it moves if it does; the comment at the top of the file says how), and one drawing function with the same id to `OBSTACLE_SPRITES` in `src/client/sprites.ts`. That's all: the generator places it and has the solver check every placement can be run, and the runner, the solver, the CPUs and the room only ever see boxes. The tests then check the new kind's shapes and that courses with it can be run, and `test/client-race.test.ts` checks the sprite table matches the registry.

**Courses.** `MEASURE=300 npx vitest run test/course.test.ts -t measuring --silent=false` (in this folder) builds 300 courses, solves each with no drops, every drop and two random sets of drops, and prints a table. On an Apple M4 Max (a minute, with the machine busy), seeds `1000003 × n`:

| | 300 courses |
| --- | --- |
| runnable with no drops, all drops and 2 random sets | 300 / 300 |
| obstacles per course (pieces) | 36.1 |
| pickups (drops) per course | 6.3 |
| pits, teeth, anvils, ladles per course (drops too) | 7.48, 12.47, 6.21, 5.28 |
| bellows, stacks, slag runs, skips per course | 2.70, 3.13, 2.59, 2.59 |
| pieces rolled again / given up (whole run) | 0 / 0 |
| generator ms per course | 3.7 |
| solver ms per run (mean / max) | 1.0 / 2 |
| jump window, 0–15 s: min / 5th pct / median (ticks) | 15 / 18 / 23 |
| jump window, 15–30 s | 12 / 16 / 23 |
| jump window, 30–45 s | 9 / 14 / 23 |
| jump window, 45–60 s | 7 / 13 / 22 |
| jump window, 60–75 s | 5 / 11 / 21 |
| longest blink, ticks (all drops, crash anywhere) | 263 |

So every course can be run, with any drops; the windows for a press narrow as the course speeds up, which is where the late course gets hard. A blinking runner is solid again within about 4.4 s anywhere.

**CPU strength.** `MEASURE=300 npx vitest run test/ai.test.ts --silent=false` (in this folder; about 7 minutes, `-t "CPU matches"` for the matches alone, `MATCH_SEED=<k>` for another set of match seeds) runs each CPU alone on 300 courses, then 300 five-round CPU-only matches per line-up through the race's rules, and checks that no round threw, every round ended with a result and the solver can run every course the matches used (1,500 courses, with no drops and with all of them). On an Apple M4 Max:

Each CPU alone (3 lives, 75 s course). "All drops" means every pickup's drop lands on it.

| CPU | mean lasted | median | p10 | p90 | finished | crashes/course | crashes/min at 0–25 s, 25–50 s, 50–75 s | pickups/course |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| easy | 26.0 s | 24.6 s | 13.1 s | 40.8 s | 0% | 3.00 | 6.5, 8.9, 16.6 | 0 |
| normal | 41.9 s | 41.5 s | 23.3 s | 62.3 s | 3% | 2.96 | 3.3, 5.2, 7.2 | 2.9 |
| hard | 62.8 s | 68.9 s | 42.9 s | 75 s | 35% | 2.49 | 1.4, 2.4, 3.9 | 5.0 |
| easy, all drops | 23.8 s | 22.8 s | 13.3 s | 34.9 s | 0% | 3.00 | 7.2, 10.1, 13.1 | 0 |
| normal, all drops | 39.1 s | 37.1 s | 22.2 s | 57.3 s | 1% | 2.99 | 3.6, 5.7, 8.7 | 2.7 |
| hard, all drops | 60.9 s | 65.5 s | 38.8 s | 75 s | 34% | 2.54 | 1.6, 2.7, 3.9 | 4.8 |

Whole matches (seats shuffled by the match seed). Wins are per level, a shared win split; points, lasted and pickups are per runner per round.

| Line-up | Level | Match wins | Round wins | Points/round | Lasted | Pickups/round |
| --- | --- | --- | --- | --- | --- | --- |
| easy, normal, hard (Solo's CPUs) | easy | 0% | 0.7% | 23.3 | 23.7 s | 0 |
| | normal | 1% | 13.5% | 38.7 | 37.8 s | 1.43 |
| | hard | 99% | 85.8% | 47.0 | 38.9 s | 2.08 |
| 3 easy, 3 normal, 2 hard | easy | 0% | 0.3% | 23.4 | 23.9 s | 0 |
| | normal | 2% | 12.0% | 38.5 | 38.5 s | 0.78 |
| | hard | 98% | 87.7% | 58.7 | 54.4 s | 1.60 |

| Line-up | Round length (mean, p10–p90) | Ends at the finish | Dead heats |
| --- | --- | --- | --- |
| easy, normal, hard | 39.0 s (23.9–56.0) | 1.2% | 1.5% |
| 3 easy, 3 normal, 2 hard | 57.6 s (42.3–75) | 12.5% | 9.1% |
| 4 normal | 42.2 s (29.1–56.5) | 0.5% | 4.5% |
| 8 normal | 50.0 s (37.3–63.6) | 1.6% | 6.4% |

So the levels are far apart: hard nearly always beats normal over a match, and easy is there to be beaten. Seats are even: with 4 normal CPUs each seat wins 23.8–26.3% of rounds (fair 25%, 95% band ±2.2), with 8, 10.4–13.4% (fair 12.5%, band ±1.7); one seat of the 12 fell just outside its band, and on a second set of match seeds every seat was inside. 3.4 pickups are taken a round with 3 runners and 5.1 with 8, and 3–8% of them are shared. Drops cause about a tenth of the crashes (0.6 a round against the course's 6.5 with 3 runners, 2.0 against 20.3 with 8). A pilot costs 1–7 µs a tick on average and 6 ms at worst for one call; a whole 8-CPU round takes about 200 ms in Node, and the room spreads a played-out round over a few passes.

## Deploying

`npm run deploy -w games/dead-heat` builds it and deploys it to **https://warrick.games/dead-heat/**. The root README explains how the games share warrick.games. `localStorage` keys start with `dh.`.

It's live. Its hub card is in `hub/public/index.html` with its icon at `hub/public/icons/dead-heat.svg`, and `npm run share-cards -- dead-heat` redraws its sharing card (`public/og.png`) from that card.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /dead-heat/api/games            → allocate a code, initialize that room
   │   GET  /dead-heat/api/games/:code      → does the game exist?
   └─WS─ /dead-heat/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code.** It holds the match state, each player's secret token, and the chat and event log in storage, and talks to browsers over hibernatable WebSockets, so idle games cost nothing.
- **Everyone is at the same x at the same tick.** The pack's position is a function of the round's clock alone (60 ticks a second), so a runner's state is only its height, speed, footing, lives and the like, and runners never touch. Courses are built from a seed, the same on every screen and in the room: only the seed and who took each pickup go over the wire.
- **Your runner runs on your screen first.** Your screen steps your runner from the clock with your button, so a jump answers at once, and sends the ticks your button changed on every 100 ms. The room replays the same runner from them (`src/shared/track.ts`) and is the judge of crashes, lives, pickups and the result. If its state for you ever differs from yours at that tick (your inputs came late, say), your screen takes the room's and replays your own inputs since. Someone more than a second behind is run on by the room with the button let go.
- **The room runs the round.** While a round is on, its loop runs ten times a second: it runs the race (`src/shared/race.ts`) on to the clock, the CPUs to the clock and each person as far as their inputs reach, and sends one frame with every runner's state and its button changes since the last frame, plus any pickup just settled.
- **Pickups are settled at the frontier**, the earliest tick any runner still in has been run to. Once everyone is past the last tick a pickup could be touched on, the earliest touch takes it (then whoever left the ground first; then they share). A pickup's drop lands 3.5 s after it, and the room never runs anyone near a drop that isn't settled, so every screen hears of a drop seconds before anyone reaches it, and every runner steps it with the same drops. The round's end is decided at the frontier too.
- **Other runners are ghosts**, replayed on your screen from the frames' states and button changes, a few ticks behind the clock (each its own delay, from how late its frames come), where the course was at that moment.
- **Snapshots.** Each countdown sends a snapshot of the round (the course seed, the start time, every runner's state and button, the pickups settled so far); a page that says hello mid-round gets one in its welcome and runs on from it.
- **The race lives in memory only**; the match (round, scores, results) is in storage. A deploy restarts every room: a round on then starts again from its countdown, scores back to what they were when it began. If everyone leaves mid-round, the loop stops, and the first one back gets a countdown with the clock going on from where it stopped.
- **When only CPUs are left**, the room plays the rest of the round out at once, spread over a few passes so no pass takes long.
- **One alarm drives the countdown (3 s) and the pause after each round (7 s).** A game with no connections for 12 hours is deleted.
- **CPU runners** (`src/shared/ai.ts`) plan by searching the sim ahead, then press like a person, off by a seeded slip that depends on their level; `CLAUDE.md` has the details. The home screen's demo runs the same pilots.

### Layout

```
src/shared/    constants, the pack's pace, the obstacle registry, courses, the runner, the solver,
               a runner's input record and replay (track.ts), the round's rules (race.ts), CPU
               pilots, protocol types
src/worker/    index.ts (routes), room.ts (Durable Object: run messages, the loop, the timers),
               game.ts (the match: rounds, countdowns, results and points)
src/client/    main.ts (the shell, the loop, HUD and results), race.ts (the round on this screen:
               your runner, ghosts, frames), input.ts (the button), render.ts (canvas),
               sprites.ts (obstacles, imps and rivets), font.ts (the tiny pixel font for ghost tags),
               audio.ts (sounds), attract.ts (home-screen demo), style.css
test/          runner, jump, lives, obstacle, pickup, course, determinism, track, CPU, race,
               game-rule, room and screen tests
```

The room, lobby rules, router, socket, home/lobby/chat shell and base styles come from `@warrick/kit` (`../../packages/kit`).
