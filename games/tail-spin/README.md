# Tail Spin

A multiplayer snake arena for the browser. Up to 8 snakes share one walled vegetable plot, eating berries to grow. Crash and your body turns to food for everyone else, and you're back a few seconds later, short. When the clock runs out, the longest snake wins the round. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/tail-spin/g/K7Q2M`. Send either one to your friends.
- The host picks the rounds (1, 3 or 5), the round length (1, 2 or 3 minutes), the speed, whether pickups are on, and how many snakes CPUs fill the plot up to (and how good they are). The lobby's Add CPU buttons add a CPU of a chosen level as well.
- **Solo:** start on your own and you play against CPU snakes, at least three of them. `/tail-spin/solo` starts one straight away.
- Steer with the arrow keys or WASD. On a phone, swipe on the plot or use the on-screen pad. You can steer during the countdown. Two quick turns in a row both count, so a hairpin works.
- **Eat** berries to grow. **Crash** into the wall, a hedge, another snake or yourself and your body turns to food where it lay. You come back 3 seconds later, 3 long, and safe for 2 seconds (you blink, and pass through other snakes). Two heads that meet both crash.
- **Sprint:** hold Space or Shift (or the Sprint button) to go twice as fast. It costs a segment every few moments, left behind as food, and you need to be at least 5 long. The button says when you're too short.
- **Pickups** appear one at a time and work the moment you take them: the **Ghost Pepper** (pass through bodies for 5 seconds), the **Snow Cone** (everyone else at half speed for 4 seconds) and the **Shears** (cut the next rival you cross; the cut-off tail turns to food).
- **Scoring:** the longest snake at the buzzer wins the round, and everyone scores by place: among four snakes, 4, 2, 1 and 0. Most points after the last round wins the match.
- Reloading the page puts you back on your snake. If you drop out, your snake leaves the plot and comes back when you do. Someone who joins mid-match takes over a CPU's snake if one was filling a seat; otherwise they watch until the next match. If everyone leaves mid-round, the round waits and picks up with a countdown when someone comes back.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/tail-spin -- --port 5197  # http://localhost:5197/tail-spin/, with the Worker and Durable Object in workerd
npm test -w games/tail-spin                    # rules, layouts, scoring, CPU, game-flow and room tests (Node)
npm run typecheck -w games/tail-spin
```

## Deploying

`npm run deploy -w games/tail-spin` builds it and deploys it to **https://warrick.games/tail-spin/**. The root README explains how the games share warrick.games. `localStorage` keys start with `ts.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /tail-spin/api/games            → allocate a code, initialize that room
   │   GET  /tail-spin/api/games/:code      → does the game exist?
   └─WS─ /tail-spin/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code.** It holds the match (scores, round, settings), each player's secret token, and the chat/event log in storage. It talks to browsers over hibernatable WebSockets, so idle games cost nothing.
- **The server runs the round.** While a round is live, the room runs the kit's tick loop at 6, 8 or 10 ticks a second (the speed setting). Each tick it steers the CPUs, steps the arena (`src/shared/sim.ts`) and broadcasts a `Frame`: the list of things that changed (moves, eats, crashes, pickups).
- **One function changes the arena, on both sides.** The server's `step()` makes every change by running an op through `exec()`, and a client's `apply()` runs the same ops through the same `exec()`. So every screen has the same arena as the room, and a new rule is written once.
- **Input is turns and a sprint flag.** Clients send `turn` on every steering press and `sprint` when the button goes down or up. The server queues up to two turns per snake and makes one per move, so a quick double turn works, and ignores a turn straight back. There's no prediction: a turn shows when its frame comes back, and your snake's eyes turn the moment you press.
- **A reconnect gets the whole arena.** The welcome message carries a snapshot, and so does the start of every round, so a page that reloads or reconnects is right at once.
- **The round lives in memory only**, since it changes every tick. If the room restarts mid-round (every deploy restarts every room), the round starts over; points are only given when a round ends, so none are lost or counted twice. The round's clock is its tick count, so it doesn't run while the room is paused.
- **The tick loop only runs when it has to.** It stops when the round ends or nobody is connected, so the object can hibernate between rounds. One alarm drives the countdown, the pause after each round, and cleanup.
- **CPU snakes** (`src/shared/ai.ts`) come in three levels; see below. The home screen's demo plays the same CPUs on the same sim.
- **The canvas** (`src/client/render.ts`) draws the floor and hedges once per arena, and glides only what moves in a snake game: each head and each tail.

### CPU snakes

Each tick, a CPU scores going straight, left and right. No level drives into something while a safe move exists.

- **Easy** heads for food it can see nearby, looks only a little way ahead for room, and now and then turns late or wanders. It never sprints. It coils itself into corners.
- **Normal** takes the real shortest path to food or the pickup, checks with a flood fill that a move leaves room for its whole body, and stays out of cells a rival's head could enter next.
- **Hard** looks twice as far, keeps clear of floor a rival can reach first, leaves food it would lose the race for, goes after pickups and the heaps a crash leaves, sprints only to win a race, aims its Shears at long rivals, and plays safe in the last 10 seconds.

Eight Hard CPUs on the largest arena cost about 0.3 ms a tick between them.

### Measurements

`npm run measure -w games/tail-spin` plays CPU-only matches the way the room does and prints the tables (`ONLY=cost|strength|balance|feel` for one of them, `MATCHES=n` for more or fewer than 300). These are from 300 matches a field: 3 rounds of 2 minutes at Classic speed, the layout moving on and the seats reshuffled each round.

**Strength.** Hard beats Normal, and Normal beats Easy, clearly:

| Field | Level | Match wins a snake | Points a match | Length at the buzzer |
| --- | --- | --- | --- | --- |
| Hard v Normal | Hard | 71.0% | 3.87 | 68.9 |
| | Normal | 29.0% | 2.13 | 43.1 |
| Normal v Easy | Normal | 96.3% | 5.12 | 73.4 |
| | Easy | 3.7% | 0.88 | 15.6 |
| Hard v Easy | Hard | 95.3% | 5.33 | 88.3 |
| | Easy | 4.7% | 0.67 | 15.0 |
| 2 Hard v 2 Normal (a fair share is 25%) | Hard | 41.7% | 6.61 | 54.2 |
| | Normal | 8.3% | 3.90 | 31.3 |
| 2 Normal v 2 Easy | Normal | 46.8% | 7.34 | 50.5 |
| | Easy | 3.2% | 3.16 | 14.1 |
| 2 of each (a fair share is 16.7%) | Hard | 42.7% | 11.74 | 58.7 |
| | Normal | 7.3% | 8.18 | 32.7 |
| | Easy | 0.0% | 4.09 | 11.3 |

**Starting spots.** Fields of Normal CPUs, 900 rounds each, round wins by start index (the order round the starting ring):

| Snakes | A fair share | Round wins by start index |
| --- | --- | --- |
| 2 | 50% ± 3.3% | 49.7, 50.3 |
| 4 | 25% ± 2.8% | 25.1, 22.1, 25.7, 27.1 |
| 8 | 12.5% ± 2.2% | 13.9, 12.6, 11.4, 12.2, 11.4, 12.2, 14.4, 11.9 |

No start index is out of line beyond noise (the ± is two standard errors; the widest miss, 22.1% of 25%, is two). That's what the layout predicts: the whole field is turned round the ring at random and every arena is the same turned half way round. No layout is out of line either: split by layout, the cells furthest from fair are at the edge of their wider intervals, and they aren't the same cells from one run to the next. Crossroads has a few more crashes than the others (2.74 a snake a round with four snakes, against 2.41 to 2.63).

**How rounds go** (Normal CPUs, a snake a round):

| Snakes | Length at the buzzer | Its longest in the round | Crashes (wall, self, body, head-on) | Down at the buzzer | Pickups out a round | Cuts a round |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | 50.7 | 72.2 | 1.45 (0.16, 0.73, 0.34, 0.22) | 5.8% | 6.4 | 0.66 |
| 4 | 36.7 | 70.3 | 2.54 (0.20, 0.98, 0.84, 0.52) | 9.3% | 6.7 | 1.11 |
| 6 | 30.2 | 67.7 | 2.92 (0.16, 1.02, 1.07, 0.68) | 12.2% | 6.9 | 1.30 |
| 8 | 24.3 | 63.7 | 3.95 (0.20, 1.20, 1.58, 0.97) | 14.0% | 7.1 | 1.49 |

What the first measurements changed: food came every 3 ticks whatever the field, which gave two snakes far more than they could carry (the longest reached about 100 on the smallest arena, and Hard beat Normal only 65% of the time because both kept boxing themselves in), so a small field's food now comes slower (`foodEvery`); sprinting cost a segment every 3 ticks and a CPU never found it worth it, so it's every 4; and 8 to 12 pickups a round was too many for each to matter, so they're further apart. Still true: a CPU's own body is what crashes it most, and Hard sprints on only 3 to 7 ticks in a hundred.

A field of Hard CPUs crashes far less (0.42 times a snake a round with two snakes, 1.10 with eight, nearly all into themselves), ends longer (59.7 with two, 32.2 with eight), takes 96 to 98% of the pickups and makes about 2 cuts a round.

### Layout

```
src/shared/    code used by both sides: constants, the arena simulation (sim.ts), the arenas (layouts.ts),
               CPU steering (ai.ts), protocol types and scoring (protocol.ts)
src/worker/    index.ts (routes), room.ts (Durable Object: input messages, the tick loop, the phase timers),
               game.ts (the match: filling the field, rounds, placing and scoring)
src/client/    main.ts (the game screen and its hooks into the shell), input.ts (keys, swipes, the pad),
               render.ts (canvas), sprites.ts (pixel art and palette), audio.ts (sounds),
               attract.ts (home-screen demo)
test/          Vitest tests for the rules, the layouts, scoring, the CPUs, the match flow and the room,
               and measure.test.ts (CPU-only matches, run on request)
```

The room, lobby rules, router, socket, home/lobby/chat shell and base styles come from `@warrick/kit` (`../../packages/kit`).
