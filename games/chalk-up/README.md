# Chalk Up

A multiplayer, browser-based game of 8-ball pool, seen from above. Two sides: one against one, or two against two with teammates taking turns at the table. Everyone in the room watches every shot play out, extra people watch, and a CPU takes any empty seat, so one player on their own can play the CPU. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

**Status: not deployed yet.** It will be served at https://warrick.games/chalk-up/.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/chalk-up/g/K7Q2M`. Send either one to your friends. **Play the CPU** starts a rack against the CPU straight away.
- The host picks the teams (one against one, or two against two) and the shot clock (20, 30, 45 or 60 seconds), and can add CPU players (easy, normal or hard). Any seat still empty at the start gets an easy CPU. In the lobby you can switch sides if the other has room.
- **Aim** by dragging on the table: with a mouse the cue points at the cursor, on a touch screen a drag swings the aim round the cue ball, and the ⟲ ⟳ buttons (or ← →, with Shift for bigger steps and Alt for smaller) turn it a hair. The guide line shows where the cue ball first meets a ball or cushion, which way that ball will go, and which way the cue ball comes off it. A red ✕ means the first ball you'd hit would be a foul.
- **Shoot** by pulling the power meter down and letting go (let go near the top to cancel), or with ↑ ↓ for power and Space or Enter.
- **Spin:** the cue-ball button opens a pad; drag the dot to hit the cue ball high (it rolls on after a hit), low (it comes back) or to one side (it comes off cushions at a different angle).
- **The rules** are standard 8-ball. After the break the table is open; the first ball potted legally gives you its group, solids (1–7) or stripes (9–15). Pot one of yours and you shoot again. Clear your group, then pot the 8 to win. Pot the 8 early, or on a foul shot (the cue ball going in with it, say), and you lose. The 8 going in on the break just goes back on its spot.
- **Fouls** give the other side the cue ball in hand, to put anywhere: the cue ball going in, hitting no ball, hitting a ball first that isn't yours (or the 8 before your group is gone), or no ball reaching a cushion after the hit unless something was potted. The screen says which it was.
- **The shot clock** is always showing. If it runs out, the turn passes and the other side has ball in hand.
- In two against two, teammates take turns at the table: when your side's turn ends, your teammate takes its next one.
- Reloading the page puts you back in your seat, mid-shot included. If you drop out on your turn you have 10 seconds to come back. Anyone who joins mid-rack watches and plays from the next one. Leaving a rack for good forfeits it, unless a teammate is still playing.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/chalk-up -- --port 5193  # http://localhost:5193/chalk-up/, with the Worker and Durable Object in workerd
npm test -w games/chalk-up                    # the physics, the rules, the CPU, the game flow and the real room (Node)
npm run typecheck -w games/chalk-up
```

To play several players in one browser, give each tab its own name with `?as=`: `http://localhost:5193/chalk-up/?as=ann`. `?practice` opens a table with no room, for trying the controls. In the console, `__cu.shoot(angle, power, spinX, spinY)` takes the shot, `__cu.place(x, y)` holds the cue ball there (with ball in hand), `__cu.angleTo(ballId)` is the angle from the cue ball to a ball, and `__cu.state` is the room's state.

**Determinism.** The room and every browser must run a shot the same, bit for bit (see `CLAUDE.md`). `test/sim.test.ts` checks the sim's source for maths that isn't exact everywhere, and pins a rack, two breaks and a chain of shots by hash. If you change the physics or its tuning on purpose, those hashes change too.

**CPU strength and the break.** The CPU's levels are tuned against self-play, and the tables below come from

```bash
MEASURE=1 npx vitest run test/ai-measure.test.ts --silent=false   # in games/chalk-up; MEASURE=600 for 600 racks a cell
```

Seeds are pinned (pairings use 1000+i with the break alternating; a level against itself uses 5000+i with side 0 breaking), so the numbers reproduce. Over 600 racks a cell:

| Pairing | Stronger side wins |
| --- | --- |
| normal v easy | 81.5% |
| hard v easy | 89.5% |
| hard v normal | 71.2% |

| Level against itself | easy | normal | hard |
| --- | --- | --- | --- |
| Breaking side wins | 49.3% | 47.5% | 51.2% |
| Pots per shot | 52.3% | 66.5% | 77.6% |
| Fouls per rack | 1.77 | 0.88 | 0.48 |
| Shots / turns per rack | 23.6 / 12.4 | 19.1 / 7.5 | 15.7 / 4.6 |
| Ends on a legal 8 | 88.3% | 94.2% | 98.0% |
| Ends on the 8 early / on a foul | 7.7% / 4.0% | 3.2% / 2.7% | 1.3% / 0.7% |
| Breaker pots on the break | 57.3% | 67.0% | 70.8% |
| Run out from the break | 0.2% | 1.0% | 6.2% |
| Average / longest run | 1.67 / 7 | 2.32 / 7 | 3.37 / 7 |
| Time per decision: mean / 95th / worst | 0.42 / 1.67 / 6.4 ms | 1.90 / 4.74 / 7.8 ms | 4.92 / 10.7 / 20 ms |

So the break is worth nothing to speak of (47–51% to the breaker at equal levels), and the room alternates it anyway. No rack reached the 300-shot cap. Times are in Node on a laptop; a Worker's CPU is slower.

## Deploying

`npm run deploy -w games/chalk-up` builds it and deploys it to **https://warrick.games/chalk-up/**. The root README explains how the games share warrick.games. `localStorage` keys start with `cu.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /chalk-up/api/games            → allocate a code, initialize that room
   │   GET  /chalk-up/api/games/:code      → does the game exist?
   └─WS─ /chalk-up/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code** holds the game: the rack, whose shot it is, the last shot, the timers. Nothing lives only in memory, so a restart (every deploy restarts every room) carries on mid-turn or mid-shot.
- **The room is the authority, and screens replay.** A browser sends a shot (angle, power, spin, and where the cue ball goes with ball in hand). The room runs it to rest with the shared sim (`src/shared/sim.ts`), judges it with the rules (`src/shared/rules.ts`), and sends everyone the shot, the balls as they lay, and the state after it. Each screen replays the same sim from the same balls, stepped by the server's clock on a timer (a hidden tab gets no animation frames), and ends on the room's positions whatever its own replay came to. Someone who joins or reloads mid-shot picks the replay up at the right moment.
- **The sim is exact.** Within each tick it finds the earliest contact (ball on ball, cushion, jaw or pocket), moves everything to that moment and resolves it, so nothing tunnels at any speed. It uses only arithmetic that every JavaScript engine does identically.
- **One alarm drives the timers:** the shot clock (the kit's turn clock), a CPU's think, and the pause while a shot plays out. The kit holds it while nobody is connected.
- **CPU players plan by trying.** Geometry proposes pots (each ball they may hit into each pocket), the sim plays the promising ones on the true table and the rules say what each is worth; then the CPU's execution is off by a random error that depends on its level, and that is the shot it takes.

### Layout

```
src/shared/    used by both sides: types.ts and protocol.ts (the contract), constants.ts (the table and the
               physics tuning), sim.ts (the physics), rules.ts (8-ball), ai.ts (the CPU player)
src/worker/    index.ts (routes), room.ts (Durable Object: messages), game.ts (seats, racks, shots, clocks)
src/client/    main.ts (the shell, messages, the loop), table.ts and balls.ts (drawing), replay.ts (a shot
               playing out), input.ts (aim, power, spin, ball in hand), hud.ts and words.ts (panels, what a
               shot did, in words), sfx.ts (sounds), attract.ts (the home screen's table), practice.ts (dev)
test/          Vitest: the physics, the rules, the CPU, the game flow and the real room (the kit's harness)
```

The room, lobby rules, router, socket, home/lobby/chat shell and base styles come from `@warrick/kit` (`../../packages/kit`).
