# Bow Out

A ragdoll archery duel for the browser. Two to four archers stand on their own platforms across a side-on arena and shoot at each other in real time; every archer is a jointed body, so a hit wobbles them, a hard one floors them, and a shove at the wrong moment sends them off the edge. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name.

It's a Studio game (smooth art, the kit's Studio theme), and it runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/bow-out/g/K7Q2M`. Send either one to your friends. Up to four archers; anyone else watches.
- **Arenas:** Stilts, Top Shelf, The Lintel and Tightrope. Two archers face each other; three stand in a row, with guard walls on the middle platform; four stand at the corners, two high and two low. Who gets which platform changes every round.
- The host picks free-for-all or two teams, how many round wins take the match (2, 3 or 5), the arena (or a different one every round), and can add CPU archers (easy, normal or hard). In teams, tap a player's team tag in the lobby to move them.
- **On your own?** "Play solo" (or the link `/bow-out/solo`) starts a match against CPU rivals: one normal rival unless you change the two solo settings.
- **Shoot:** press anywhere on the arena, drag back and let go. The drag's direction (reversed) is your aim and its length your power; a short dotted arc shows the start of the flight. The bow takes a moment to draw: you can't loose at all for the first 0.3 s, and it's 0.9 s to full power. After a shot there's 0.4 s of nocking before the next draw begins. Escape lets the draw down.
- **Arrows fall**, stick where they land and shove what they hit. A head shot is worth most (about half your health at full power), then the body, legs and arms. A faster arrow hurts more.
- **Dodge:** Hop (W, ↑ or Space) lets a low arrow pass under you; Duck (S or ↓) lets a high one pass over. They share a 1.4 s cooldown, shown on the buttons. Get hit in the air and you're knocked flat.
- **Stay on your platform.** Every hit pushes you back; you walk back to the middle when left alone. A hard hit knocks you down for a moment. Go over the edge and you're out.
- **Crates** drift down the middle now and then. Shoot one to hold a special arrow for your next shot: the **Anvil** (slow, heavy, always a knock-down), the **Fork** (splits into three) or the **Skipper** (bounces up to three times).
- **Rounds:** the last archer or team standing wins the round; first to 3 wins the match. A round that isn't settled in time (90 seconds for two archers, 105 for three, 120 for four) goes to whoever has the most health left.
- Reloading the page puts you back at your bow. Anyone who joins mid-match watches until the next one. If you drop out, your archer stands there (and can be shot) until you're back.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/bow-out -- --port 5193   # http://localhost:5193/bow-out/, with the Worker and Durable Object in workerd
npm test -w games/bow-out                     # the simulation, the rules, the room and the CPU archers (Node)
npm run typecheck -w games/bow-out
MEASURE=1 npm test -w games/bow-out -- ai     # CPU strength and seat balance over a few hundred matches
```

## Deploying

`npm run deploy -w games/bow-out` builds it and deploys it to **https://warrick.games/bow-out/**. The root README explains how the games share warrick.games. `localStorage` keys start with `bo.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /bow-out/api/games            → allocate a code, initialize that room
   │   GET  /bow-out/api/games/:code      → does the game exist?
   └─WS─ /bow-out/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code** (the kit's `Room`). It holds the match in storage: seats, sides and their round wins, the tally, the phase. The round itself (bodies, arrows, crates) changes 60 times a second, so it lives in memory only.
- **The room runs the round.** `src/shared/sim.ts` is the whole of it. While a round is on and someone is connected, a drift-corrected loop ticks every 50 ms: the CPU archers think, the round takes three physics steps (60 a second), and everyone gets a frame: every body's eleven points, the arrows in the air, the crates, and what happened since the last frame. Clients send only what the player did (`draw`, `loose`, `cancel`, `dodge`), and the room acts on each as it arrives.
- **The screen draws frames.** Bodies are drawn between the last two frames, about 50 ms behind; arrows are carried along their arcs between frames. Only your own bow arm and the arc preview follow your pointer directly, so aiming feels immediate while the room still decides where the arrow goes.
- **Bodies** are eleven points joined by ten bones, moved by Verlet steps. Standing, each point is pulled towards a pose worked out from the feet, the aim and the draw, so a hit knocks the body about and it recovers; knocked down or out, nothing pulls, and it falls on whatever is under it.
- **Arrows** are swept along each step's flight against the bodies (a circle for the head, a capsule for every other bone), the platforms and blocks, and the crates, so a fast arrow can't pass through anything.
- **A round's clock is its own physics ticks**, not the wall clock: the countdown, the round's time limit and the pause after a round are all counted in ticks. So when everyone leaves, the loop stops and nothing runs out; it carries on when someone comes back.
- **A restart** (every deploy restarts every room) loses the round in memory. The first player back gets the same round again from its countdown, with the match's score kept. A page that connects mid-round gets a snapshot (the arena, a frame, every stuck arrow) in its welcome.
- **CPU archers** (`src/shared/ai.ts`) see what a player sees. They pick a target, work out the arc with the same ballistics the arc preview uses, hold the draw, and loose with an error that depends on their level; they dodge arrows they see coming and go for crates.

### CPU strength and balance, measured

CPU-only matches played straight through the room's `Game` (first to 3, no sockets), 200 matches per row (19 December 2026). Run them again with `MEASURE=1` after changing a layout, the bow or a CPU level.

**The levels, one against one** (arenas shuffled; A takes each seat in turn):

| A vs B           | Matches to A | Rounds to A | Average round |
| ---------------- | ------------ | ----------- | ------------- |
| hard vs normal   | 100%         | 91%         | 15.5 s        |
| normal vs easy   | 98%          | 91%         | 23.0 s        |
| hard vs easy     | 100%         | 100%        | 12.6 s        |
| hard vs hard     | 49%          | 51%         | 16.2 s        |
| normal vs normal | 49%          | 50%         | 22.6 s        |

Against an archer who stands still, an easy CPU lands about 1 arrow in 3 and takes about 42 s to put them out; normal lands nearly half and takes about 20 s; hard lands just over half and takes about 11 s.

**Seats.** In every table below, each seat (the order players joined in) won 22–27% of rounds with four archers, 31–36% with three and 47–53% with two: platforms are shuffled every round, so no seat is better.

**Platforms**, share of rounds won, left to right (normal CPUs unless it says otherwise):

| Arena      | Two       | Three           | Four                  | Four, easy            | Four, hard            |
| ---------- | --------- | --------------- | --------------------- | --------------------- | --------------------- |
| Stilts     | 51% · 48% | 33% · 29% · 37% | 24% · 24% · 26% · 25% | 18% · 30% · 32% · 19% | 34% · 15% · 13% · 38% |
| Top Shelf  | 48% · 52% | 40% · 27% · 33% | 24% · 27% · 27% · 22% | 18% · 32% · 34% · 15% | 38% · 14% · 13% · 34% |
| The Lintel | 50% · 50% | 37% · 29% · 34% | 21% · 27% · 29% · 22% | 16% · 37% · 33% · 14% | 38% · 12% · 14% · 35% |
| Tightrope  | 51% · 48% | 36% · 32% · 32% | 20% · 29% · 32% · 19% | 14% · 35% · 36% · 15% | 31% · 17% · 21% · 31% |

With four, the two high outside platforms and the two low inside ones are even for normal CPUs; sharper shots do better from the high ones and wilder shots from the low ones. (Top Shelf's row for three is 300 matches, measured after its last change.)

**Two against two** (normal CPUs): Team Sun won 49–53% of rounds on every arena, and the team on the left 49–51%.

**How long rounds last** (average): two normal CPUs 18–28 s by arena, three 28–31 s, four 40–47 s; four easy CPUs 65–74 s, four hard ones 27–32 s. At most 2% of rounds went to the clock in any table, and under 1% were draws.

### Layout

```
src/shared/    constants.ts (every number, and the ballistics), arenas.ts, sim.ts (the round), ai.ts (CPU archers),
               protocol.ts (the state and the messages)
src/worker/    index.ts (routes), room.ts (the Durable Object: inputs, the tick loop),
               game.ts (matches, rounds, scoring)
src/client/    main.ts (the page: lobby, HUD, results), scene.ts (frames into what to draw), render.ts (the canvas),
               input.ts (the drag), fx.ts (particles and pop-up words), sfx.ts (sounds), attract.ts (the home screen's demo)
test/          sim (physics and arrows), game (rules), room (sockets, restarts), ai (CPU archers, measurements)
```

`CLAUDE.md` has the rules and the design the code keeps to.
