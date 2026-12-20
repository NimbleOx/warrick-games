# Leg Up

A co-op physics platformer for the browser. Two to four friends each run a small acorn-capped character through the same side-on level, and nobody gets to the exit without the others: someone holds the door, someone gets stood on, two carry the plank, one gets thrown across the gap. It's the first game on the site where everyone is on the same side. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name.

It's a Studio game (smooth art, the kit's Studio theme), and it runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/leg-up/g/K7Q2M`. Send either one to your friends. Up to four play; anyone else watches, and takes a seat when one comes free.
- **Move:** ← → or A D to run, Space (or W, ↑) to jump. Hold jump to go higher. On a phone, held sideways, there's a pad on the left and Jump and Grab on the right.
- **Grab** is one button you hold (Shift, E or K). What it does depends on what's in front of you:
  - a **crate** or a **friend** is lifted over your head and carried;
  - a **plank** or a **heavy block** is gripped where your hands are, to push or drag (two of you can carry a plank by its ends);
  - in the air, a **ledge** or a **friend** is caught, and you hang there: jump climbs up, down drops.
- **Let go** to toss what you're carrying. Hold ↓ as you let go to put it down gently, or ↑ to throw it high.
- **Lend a hand:** stand still at the top of a wall with Grab held and your hands empty, and you reach a hand down. A friend who jumps and grabs it can climb up over you. That's a leg up.
- **Plates** go down while someone (or a crate) stands on them, and work the door, lift or bridge wearing the same coloured badge. **Seesaws** tip under weight. On some levels you're **tied together** with a rope: you can dangle from each other, swing, and haul each other up.
- **A level is done when everyone is inside the exit at once.** You can't lose: fall out of the level and you're back at the last checkpoint you touched a second later.
- **Twelve levels**, each adding one idea (below). Every level has its own layout for two, for three and for four players.
- **If someone joins or leaves, the level starts again** for the new number, and the screen says why. A player who drops out has 15 seconds to come back before it starts again without them.
- **The clock** starts when you can move. A quick time earns up to three stars, and the game keeps its best time on each level for each number of players.
- **Levels** (top bar) lists every level; the host can replay any one the game has reached. Anyone can restart the level (tap Restart twice).
- **Here!** (F) marks your character on everyone's screen, with an arrow at the edge if you're out of sight.
- **On your own?** Start the game alone and you play two characters: Q or Tab swaps between them, and T moves both together. The one you leave keeps hold of whatever it was holding.
- Reloading the page puts you back in your seat, in the same level.

### The levels

| #   | Level              | The idea                                                                                   |
| --- | ------------------ | ------------------------------------------------------------------------------------------ |
| 1   | First Steps        | Run, jump, and catch a ledge to climb it. Everyone has to reach the exit.                  |
| 2   | Hold the Door      | Stand on a plate to hold a door for your friends, then they hold it for you.               |
| 3   | Leg Up             | A wall too high for one: stand on a friend, then lend them a hand from the top.            |
| 4   | Crate Expectations | Crates are steps, hold plates down, and fly when tossed.                                   |
| 5   | Heave Ho           | Pick a friend up and throw them across a gap, or high onto a cliff.                        |
| 6   | Walk the Plank     | Push a long plank out over a gap to make a bridge.                                         |
| 7   | Tipping Point      | Seesaws: weigh one end down and the other goes up.                                         |
| 8   | Going Up           | Plates work lifts, and somebody has to send the lift back.                                 |
| 9   | Roped In           | Tied together: pull each other up, lower each other down.                                  |
| 10  | Hang Time          | Swing across on the rope, then haul each other up.                                         |
| 11  | Moving Day         | A lift, a crate, a door and a plank, all in one machine.                                   |
| 12  | The Long Way Up    | One last climb: a hand up a wall, throws over a pit, a lift, and a crate for the last step. |

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/leg-up -- --port 5202   # http://localhost:5202/leg-up/, with the Worker and Durable Object in workerd
npm test -w games/leg-up                     # the physics, the mechanics, the room, the prediction, and every level's recorded solution (Node)
npm run typecheck -w games/leg-up
npm run record -w games/leg-up               # play every level's script and write its recordings again (or: -- <level-id>)
```

Two pages exist only in dev:

- `/leg-up/gallery.html?list=1` lists every level and player count. Each link plays that level's recorded solution (`&replay=1`: Space pauses, 1 2 4 8 set the speed). Without `&replay=1` you play the level yourself with the keys, on one screen, with no room.
- `/leg-up/ui.html#scene=<name>` shows the game screen's HUD over made-up states (the cleared card, the results, a restart banner), for working on the page without playing to it.

`?lag=150` on the game's own page adds a round trip, to feel what a far-off player feels.

### Adding a level

Levels are data. `CLAUDE.md` ("Writing a level") has the steps in full; in short:

1. Write `src/shared/levels/NN-<id>.ts`, a `LevelDef`: a size, a spawn, and a list of parts (solids, boxes, seesaws, plates, movers, checkpoints, the exit, hazards, ropes, signs). A part with `counts: [3, 4]` is there only for three and four players. Add it to `LEVELS` in `levels/index.ts`.
2. Write `test/solve/<id>.ts`, a script that plays it for 2, 3, 4 and solo, and list it in `test/solve/index.ts`.
3. `npm run record -w games/leg-up -- <id>` writes the recordings and prints each time against the stars.
4. `npm test -w games/leg-up` then replays every recording, and fails if a level can no longer be finished.

`CLAUDE.md` also has the reach table: how high and how far a character can get alone, on a friend's head, from an offered hand, or thrown. Design gaps and walls from it.

## Deploying

`npm run deploy -w games/leg-up` builds it and deploys it to **https://warrick.games/leg-up/**. The root README explains how the games share warrick.games. `localStorage` keys start with `lu.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /leg-up/api/games            → allocate a code, initialize that room
   │   GET  /leg-up/api/games/:code      → does the game exist?
   └─WS─ /leg-up/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code** (the kit's `Room`). It keeps in storage what must outlive a restart: who's seated, the level, how far the game has got, and its best times. The level being played (every body, 60 times a second) lives in memory only.
- **The world is plain data, and a step is a pure function.** `src/shared/sim.ts` advances a `World` by one 60 Hz tick from each character's input bits, on a small rigid-body engine of its own (`src/shared/physics.ts`: boxes, friction, stacking, pins, soft holds and ropes). The same inputs always give the same level, on any machine, which is what lets a recorded solution prove a level can still be finished.
- **The room is the authority.** While a level is on and a player is connected, it steps the world three times every 50 ms and sends everyone a frame: the whole world, packed, with what each character is holding down and what happened since the last frame.
- **Every screen predicts the whole world.** A screen runs its own copy of the level a little ahead of the room, so your character answers the moment you press, and a friend you're standing on is drawn where you'll both be. When a frame disagrees with what the screen predicted (a friend pressed something it didn't know about), it steps forward again from the frame, and what's drawn eases onto the new answer instead of jumping.
- **A restart** (every deploy restarts every room) loses the level in memory. The first player back starts that level again and the screen says the game was updated; the level reached and the best times are kept. A page that connects mid-level gets a snapshot in its welcome.
- **No rounds to lose, so no timers to run out:** the level's clock counts the world's own ticks, and the world doesn't step while no player is connected.

### Layout

```
src/shared/    constants.ts, types.ts (levels, bodies, the world), physics.ts (the engine), sim.ts (what characters,
               plates, movers, seesaws and ropes do), level.ts (a LevelDef into a Level), levels/ (the twelve),
               solo.ts (one player, two characters), protocol.ts (the state and the messages)
src/worker/    index.ts (routes), room.ts (the Durable Object: the tick loop, the alarm), game.ts (runs, seats, stars, best times)
src/client/    main.ts (the page and the loop), predict.ts (the predicted world), view.ts and draw/ (the canvas),
               controls.ts (keys and touch), hud.ts, sfx.ts, attract.ts (the home screen's demo),
               gallery.ts, replay.ts, ui-dev.ts (the dev pages)
test/          physics, sim (the mechanics and the reach table), game and room (rules, sockets, restarts), predict,
               solo, solutions (every level × 2, 3, 4 and solo), solve/ (the scripts), solutions/ (the recordings)
```

`CLAUDE.md` has the rules and the design the code keeps to.
