# Bow Out

A ragdoll archery duel: 2 to 4 archers, each a jointed body on their own platform, shooting at each other in real time across a side-on arena. It's a Studio game (smooth art, the kit's Studio theme and Nunito).

Read `README.md` for how it plays, how it's built and how to run it; this file is the rules and design the code keeps to, and the API the room, the screen and the CPU archers share.

Everything in it is the game's own: its name, archers, arenas, arrows, colours and sounds. Take nothing from another archery game's look or content. It is also not Crater Club: real-time, no turns, and nothing in an arena can be destroyed.

## Rules for v1

- **2–4 archers**, free-for-all or two teams (host's setting). Each stands on their own platform. Humans on their own devices; CPU archers (easy, normal, hard) take lobby seats like anyone.
- **Solo:** one person alone in the lobby presses "Play solo" (or comes in by `/bow-out/solo`): the game adds CPU rivals (settings: 1–3 of them, and their level; 1 normal by default), marked `auto`. They stay for "Play again" and go when the room is back in the lobby.
- **Shooting:** drag back anywhere on the arena to draw, release to loose. The drag's direction (reversed) is the aim and its length the power. A draw takes 0.3 s before it can loose at all (at the least power, 20%), and 0.9 s to reach full power: a release asks for a power, and gets at most the draw's charge (`chargeAt`). A release sooner than 0.3 s waits until then. After a shot, the next draw can begin 0.4 s later (nocking). A short arc preview shows the first part of the flight at the power the shot would have now.
- **Arrows** are physical: they fall (`ARROW_G`), stick where they land (in an archer, a platform, a block) and shove what they hit. An arrow can't hit its own archer in its first quarter second. In teams, arrows pass through team-mates.
- **Damage** depends on the part hit (`PART_DAMAGE`: head 38, body 20, arm 10, leg 12) and the speed at impact (`impactScale`, ×0.6–1.25). Health is 100. At 0 the archer is out and their body goes loose.
- **Shove:** a hit pushes a standing archer along their platform; they walk back to its middle when left alone. Pushed past the edge, they fall. A hard hit knocks them down (a loose body for a moment): an Anvil, a head shot at high speed, or any hit while in the air from a hop. A knocked-down archer who comes to rest on a platform gets back up; one who falls below the arena is out.
- **Dodging:** hop (jump: an arrow at the legs or body passes under) or duck (crouch: an arrow at the head passes over). One cooldown for both, 1.4 s from the start of the dodge, shown on the buttons. You can draw and loose while dodging.
- **Crates:** now and then (the first 5–8 s in, then 7–12 s after the last one went) a crate drifts down the middle of the arena. Shoot it to hold a special arrow (the kind is random): **Anvil** (slow and heavy: half as much damage again, a big shove, always a knock-down), **Fork** (splits into three in the air, each 60% of an arrow) or **Skipper** (bounces up to three times off platforms, blocks and the arena's sides). One held at a time (a new one replaces it); the next shot looses it.
- **Rounds:** the last archer or team standing wins the round. A round not settled in time (`roundTicks`: 90 s for two archers, 105 for three, 120 for four) goes to the side with the most health left (a team's is its archers' total); equal, or everyone out at once, is a draw and nobody scores. First to 3 round wins takes the match (host: 2, 3 or 5). 3.5 s between a round's end and the next countdown (3 s).
- **Arenas:** four (Stilts, Top Shelf, The Lintel, Tightrope), each with a layout for 2, 3 and 4 archers. Two face each other. Three stand in a row, and the middle platform has a low guard wall at each end. Four stand at the corners of a rectangle: two high platforms outside, two low ones inside. The host picks one or "Shuffle" (a different one every round). Who gets which platform is shuffled every round, so no seat has the better spot; in teams, each team takes a side, and the sides swap round by round.
- **Every limit shows:** health, the round score, the round clock (red in its last 15 s), the draw's charge, the nock wait, the dodge cooldown, the held arrow, the countdown, who's out and why, and that a watcher plays from the next match.
- **Joining mid-match:** you watch until the next match. **Leaving** takes your archer out of the round and the match. **Dropping out:** your archer stands there (marked away) and can be shot; when you're back, you carry on.
- **Not in v1:** moving left and right, more arrow kinds, wind, more than two teams, a best-score table. Design so they can be added.

## Design notes

### Who does what

- **The room is the authority.** `src/shared/sim.ts` (`Round`) is the whole round: bodies, arrows, crates. The room steps it 60 times a second, three steps per 50 ms tick, and sends a frame after each tick. Clients send only what the player did: `draw`, `loose`, `cancel`, `dodge`. Nothing is predicted on the screen except the player's own bow arm and the arc preview, which follow the pointer at once.
- **The round lives in memory only** (the kit's `live`). The state keeps the match: seats, sides and their round wins, the tally, the round number, the phase and the round's clock. A restart (every deploy) loses the round: the first hello after it plays the round again from its countdown (`recover`), scores kept. If the loop stopped because everyone went, it just carries on when someone is back: every time in a round is counted in its own physics ticks (`goTick`, `capTick`, `nextTick`, against a frame's `k`), never the wall clock, so nothing runs out while nobody is there.
- **A screen that's just arrived** gets a `Snapshot` (in the welcome, and in a `round` message when a round starts): the arena, a frame, and every stuck arrow. After that, frames, each with the events since the last (`ev`). A flying arrow that's no longer in a frame's `fl` has landed (an event says where) or left the arena.
- The sim needn't be bit-for-bit the same across engines (only the room runs it), so it may use `Math.sin` and friends. It takes a seed, and the same seed and inputs give the same round in one engine (tests rely on that).

### The body

- Eleven points (`HEAD` … `FOOT_B`) joined by ten bones (`BONES`), moved by Verlet steps with the bones as distance constraints.
- **Standing** (and hopping, ducking, getting up), the points are pulled each step towards a pose worked out from the feet (the root, a point on the platform), the aim and the draw: an active ragdoll. A hit knocks the points about and the pose pulls them back, so a hit archer wobbles. The root slides along the platform when shoved and walks back to the middle.
- **Knocked down or out**, nothing pulls: gravity, the bones, and the platforms and blocks to land on.

### The arenas' balance

Change a layout only with the measurements beside you (`MEASURE=1`, below): which platform wins is sensitive to a few units.

- **Three in a row:** the archer in the middle is nearest to both others, so they're shot first. Without help the middle platform won about 1 round in 10. Its two guard walls (`GUARD_H` in `arenas.ts`) stop flat shots at the legs and body and stop the feet at the edge (`TUNE.wallGap`), so its archer can't be shoved off. A wall is a block like any other to arrows; nobody can stand on one (a platform must be 60 wide to stand on).
- **Four at the corners:** in a row of four, the two inside platforms won under 1 round in 10 each. At the corners, each high platform stands over the near low one closely enough that its own floor is in the way of a straight shot down at it, so the archers on the low platforms are sheltered from their nearest neighbour, and those on the high ones are in the open but hard to reach from below. Move a high platform 40 units out and down and the shelter is gone (the high ones then win 45% each).
- **Top Shelf for two** has one platform 70 units higher. Higher wins a little more often; at 120 units it won 61%.
- These are balanced for normal CPUs. With four hard CPUs the high platforms win more (about 35% each to 13%), and with four easy ones the low platforms do: high ground rewards a sharp shot. The platforms are shuffled every round, so no seat keeps an edge.

### The CPU archers

`src/shared/ai.ts`. A CPU sees what a player sees (the bodies, the arrows in the air, the crates, the arena) and acts through the same inputs (`draw`, `loose`, `dodge`), once per 50 ms tick (`think`). The room calls it for its CPU seats, and the home screen's demo runs two of them.

- It picks a target (near, weak, down) and sticks with it a while; works out the arc with `aimAt`; holds the draw until it has the power it wants; and looses. Its aim is off by its level's error: part is a misjudgement of that target that shrinks shot by shot (so its first arrows at someone miss more), part is fresh each shot.
- If the flat arc is blocked (a wall, a block, its own platform), it tries other powers and the lob, and takes the quickest clear one.
- It dodges an arrow it "saw" (a chance per arrow, by level) just before it lands: a duck for one at the head, a hop for a lower one.
- It goes for a crate when it holds nothing (a chance per crate, by level).
- `LEVELS` has every number. Easy is meant for someone new: it takes about 40 s to put out an archer who stands still, normal about 20 s, hard about 10 s.

### The tally

The results table's numbers (shots, hits, head shots, outs, damage, crates) are counted from the round's events. A round's own tally is in `live`, and joins the state's when the round ends (`bankTally`), so a round lost to a restart and played again isn't counted twice.

### The screen

- `scene.ts` turns frames into what to draw, about one frame behind, and never waits on an animation frame; `render.ts` draws it on a 2D canvas (everything is drawn in code); `fx.ts` and `sfx.ts` are for show only.
- The HUD must stay clear of the archers: the score cards sit along the top (one row on a short landscape phone), and the chat is closed until asked for, with a dot on its button when somebody says something. The feed (top right) shows the round's events.
- Hotkeys: W / ↑ / Space hop, S / ↓ duck, Escape lets the draw down. Buttons blur after a click, so the keys go back to the game.

### The numbers

All in `src/shared/constants.ts`: the world (1600 × 900, y down), the bow (`speedOf`, `chargeAt`), the arrows (`ARROWS`), the body, damage, dodging, crates. `arcAt` and `aimAt` are the ballistics the arc preview and the CPUs use. `src/shared/arenas.ts` has the arenas.

## API

### `Round` (`src/shared/sim.ts`)

```ts
interface SeatInit { slot: number; plat: number; side: number }   // plat: index into the layout's platforms
new Round({ seed, arena, seats })      // arena: index into ARENAS; the layout is the one for seats.length
round.plats, round.blocks              // the layout
round.tick                             // physics ticks stepped so far
round.open                             // false through the countdown: no drawing, dodging or crates. The room sets it.
round.archers[slot]                    // Archer: state, hp, side, plat, aim, power, drawTicks (-1: not drawing), cd, nk, held, face, px[], py[] (the points), rootX, rootY
round.arrows                           // in the air: { id, kind, owner, x, y, vx, vy, age }
round.crates                           // { id, x, y }
round.draw(slot, angle, power)         // begin a draw or move the aim; false if it can't
round.loose(slot, angle, power)        // loose (or queue the loose until the draw's least time); false if not drawing
round.cancel(slot)
round.dodge(slot, "hop" | "duck")      // false if it can't (cooling down, not standing)
round.remove(slot)                     // the player left: out, and gone
round.step()                           // one physics tick
round.frame()                          // a Frame, with the events since the last frame() call
round.snapshot(run)                    // a Snapshot (no events)
round.standing()                       // slots still in the round
round.sidesStanding()                  // the sides that still have an archer in
round.health(side)                     // a side's total health
```

`newBrain(level, seed)` and `think(round, slot, brain)` (`src/shared/ai.ts`) are a CPU archer; `roundTicks(archers)` (`constants.ts`) is the round's time limit.

Angles are radians in the sim, milliradians on the wire; power is 0–1 in the sim, 0–100 on the wire.

### State and messages (`src/shared/protocol.ts`)

- `phase`: `lobby` → (`countdown` → `playing` → `roundEnd`) per round → `results`. The kit's lobby is open (`betweenRounds`) only in `lobby` and `results`.
- `seats` (by slot: who, their colour, their `side`), `sides` (name, colour, round wins: one per archer in free-for-all, the two teams in teams), `tally` (by slot), `round`, `run`, `arena`, `goTick`, `capTick`, `nextTick`, `last` (the round just finished), `results` (the match).
- Room to screen: `welcome` (with `snap`, or null), `round` (a `Snapshot`), `frame` (`run`, and a `Frame`). Ignore a frame whose `run` isn't the snapshot's.
- Screen to room: `draw` and `loose` (`a` milliradians, `p` 0–100), `cancel`, `dodge` (`k`), and in the lobby `team` (`id`).
