# Chalk Up

Top-down 8-ball pool for two sides: 1v1, or 2v2 with teammates taking turns at the table. The room simulates every shot; every screen replays it with the same sim. It's a Studio-tier game (a smooth, non-pixel look).

Read `README.md` for how it plays, how it's built and how to run it; this file is the rules and design the code keeps to.

## Rules for v1

- **Sides.** `settings.mode` is `1v1` (2 seats) or `2v2` (4 seats). Everyone past the seats watches, as does anyone who arrives mid-rack. A new arrival goes to the side with fewer seated players; in the lobby a player can switch sides if the other has room. Every empty seat is filled with an easy CPU at the start (`FILL_LEVEL`), so one player on their own plays the CPU: that's Solo. Those fill-ins (`fillIns`) give their seats to waiting watchers at the next start and go when the room returns to the lobby; CPUs the host added stay.
- **A match is one rack.** The first break goes to a random side, then the breaks alternate; on a side of two, the teammates take its breaks in turn. Wins are counted per player across the racks in the room.
- **Teammates take turns at the table**, not shots within a run: when a side's turn ends, its other player comes to the table next time.
- **The break.** The cue ball may be put anywhere behind the head string. Any ball may be hit first. Balls potted on the break stay down and the breaker shoots again if one dropped without a foul (the eight counts); the table stays open either way. The eight on the break is never a win or a loss: it goes back on the foot spot (or the nearest free place towards the foot cushion). There is no "four balls to a cushion" rule; `noRail` applies as on any shot.
- **Fouls**, each giving the other side the cue ball in hand anywhere: `scratch` (cue ball potted), `noHit`, `wrongBall` (the first ball hit wasn't legal), `noRail` (after the hit nothing was potted and no ball reached a cushion), `timeout` (the shot clock ran out: not a shot). One foul per shot, in that order. Balls potted on a foul stay down.
- **Open table** (from the break until groups are assigned): any ball but the eight may be hit first. With no foul, the first solid or stripe to drop gives the shooter that group. A foul never assigns groups.
- **Groups assigned:** the first ball hit must be one of the shooter's own, or the eight once their group was cleared before the shot. They shoot again if there was no foul and one of their own dropped. The other side's balls stay down.
- **The eight** (not on the break): potted with the group cleared before the shot and no foul, it wins (`eight`). Potted on a foul shot, it loses (`eightFoul`). Potted when the shooter wasn't on it before the shot (even if their last ball dropped on the same shot), it loses (`eightEarly`, which beats `eightFoul` as the label). A foul while shooting at the eight that doesn't pot it is only a foul. No called pockets.
- **The shot clock** (20, 30, 45 or 60 s) is the kit's turn clock and is shown the whole time. Running out is a `timeout`: the turn passes with ball in hand. It doesn't run while a shot plays out.
- **Leaving mid-rack** (the button): a watcher just goes. A seated player leaves their side's order; a human teammate plays on alone; with no human left on that side it forfeits; with no human left seated at all the room goes back to the lobby. A dropped connection is only "away": a turn that comes to someone away runs out in 5 s, and dropping on your turn leaves 10 s to come back.
- **Every limit shows:** the shot clock, why a shot was a foul, who has ball in hand and where the cue ball may go, whose shot it is, that you're watching.
- **Not in v1:** called pockets, a legal-break rule, matches of several racks, jump and massé shots, 9-ball.

## Design notes

### The contract (`src/shared/types.ts`, `protocol.ts`)

- Ball ids: 0 the cue ball, 1–7 solids, 8 the eight, 9–15 stripes. `Balls` is always 16 `{ x, y, on }`.
- The sim knows nothing of the rules and the rules nothing of the physics. They meet in `ShotOutcome` (final balls, `firstHit`, `potted` in order with `pockets`, `railAfterHit`, `ticks`).
- `Rack` is the rules' state and `Verdict` their judgement of one shot; both are plain data, saved with the room.

### The physics (`src/shared/sim.ts`, `constants.ts`)

- **Deterministic, bit for bit**, in every engine: the room runs a shot to rest and each screen replays it. Only + − × ÷, `Math.sqrt`, `abs`, `min`, `max`, `floor`, `round`, `imul`, and `dsin`/`dcos`/`wrapAngle` from the kit's `dmath`, in `sim.ts` and `constants.ts`. A test reads the source and checks; golden hashes pin a rack, a break, a spun break and a chain of six shots. Changing the physics or its tuning on purpose changes those hashes.
- **The table** is 1000 × 500 units between the cushion noses, balls of radius 13. `POCKETS` (0 top-left, 1 top-middle, 2 top-right, 3 bottom-left, 4 bottom-middle, 5 bottom-right) each have a capture circle, a mouth and an axis; `CUSHIONS` is six polylines `[jaw end, nose, nose, jaw end]`, exactly what the sim collides with and what the screen draws.
- **Motion.** A fixed tick (`TICK_HZ` 120). Within a tick the sim finds the earliest moment any moving ball meets a ball, a nose, a jaw, a pocket point or a capture circle, moves everything to that moment, resolves it, and looks again. So nothing tunnels at any speed and cuts resolve at the true contact point; the tick only sets how finely friction is stepped. Touching balls are zero-time contacts, so a tight rack passes momentum through the chain. A tick stops looking after 256 contacts and pushes overlaps apart (never reached in tests: the worst seen is 67, on a break).
- **Spin.** Each ball has a velocity v and a roll velocity w (the speed its spin would carry it at if rolling). While they differ the ball slides and cloth friction (`slide`) pulls them together, w 5/2 as fast, until it rolls at (5v + 2w) / 7; a rolling ball slows by `roll` plus `rollDrag` × speed and stops below `stopSpeed`. A hit swaps the balls' normal speeds and leaves w alone, which gives stun (a centre-ball shot starts with w = 0, so a cue ball still sliding stops dead), follow and draw (w starts ahead of or against v). Side spin is one more number on the cue ball that only acts at a cushion (a sideways kick, capped, that uses the spin up).
- **Power.** `shotSpeed(power)` runs from 280 to 4000 units/s, finer at the low end. A lone ball rolls about 150 units at power 0 and about 4,800 at power 1; breaks settle in 3–4.5 s; a shot is capped at 20 s.
- **Pockets.** A ball drops when its centre enters a capture circle, which covers the whole throat: a ball that gets between the jaws always drops, one that arrives off line hits a nose or jaw and rattles. Corners take anything up to the 45° limit, including a ball rolling along either rail; sides take up to about 60° from straight in, and a ball rolling along the rail rolls past. About ±18 units of sideways slack: generous, for a phone.
- **Tuning is all in `PHYS`** (and the pocket numbers above it). The rack touches exactly: small gaps made breaks much weaker.
- **Cost:** a typical shot about 0.14 ms, a break about 0.5 ms, in Node on a laptop. That's what lets the CPU plan by trying.
- `traceAim` is the aiming guide, by geometry: where the cue ball first meets a ball, cushion or pocket, the object ball's direction and the cue ball's tangent line. It agrees with the sim's `firstHit` for plain shots (tested over random layouts).
- Known limits: no throw or swerve; a rolling ball's spin is reflected at a cushion with its velocity; a ball can come to rest hanging in a pocket's mouth.

### The rules (`src/shared/rules.ts`)

- Pure functions over a `Rack`. `judge(rack, outcome)` changes nothing (the CPU scores candidate shots with it); `applyShot` judges and updates; `applyTimeout` and `forfeit` are the other two ways a rack moves on.
- After `applyShot`, a rack that isn't over always has the cue ball on the table: after a scratch it's on the head spot (or the nearest free place) with ball in hand.
- `canPlaceCue` / `nearestCuePlace` / `placeCue`: inside the cushions by a ball's radius, at least a ball's width from every other ball's centre, and behind the head string on the break. `nearestCuePlace` always answers with a legal place.
- `legalFirstHits(rack)` is what the shooter may hit first. An open table with no group ball left (they all dropped on the break or on fouls) lets the eight be hit, and potting it cleanly wins.

### The room (`src/worker/game.ts`, `room.ts`)

- **Everything is in the saved state**, nothing in memory: a restart (every deploy) carries on mid-turn, mid-shot or mid-think.
- **A shot:** only `shooterId`, in `playing`, not while `resolving`, with finite numbers; `cue` needs ball in hand and a legal place. The room copies the balls into `last.from`, runs `runShot`, `applyShot`, works out who shoots next, and sends one `{ t: "shot", state, now }`: it stands in for the state message, so it carries the state after all of that. `resolving` is true until `settleAt` (the shot's length plus `SETTLE_PAUSE_MS` 900), when the `settle` timer starts the next turn or ends the rack.
- **A shot clock that runs out** goes out as a plain state whose `last` has `shot: null` and a new `n`, and settles for `TIMEOUT_SETTLE_MS` 1,500. Screens key everything off `last.n`.
- **Timers** (`timer.kind`): `turn` (the shot clock, or the away wait), `cpu` (a CPU's think: 1.2–2.2 s, 0.6 s more with ball in hand; the shot clock runs for show), `settle`. The kit holds the alarm while nobody is connected, so an empty room doesn't play on; the first one back gets a fresh clock if it ran out unseen (`resume`).
- **The log** tells a shot's result when it settles, not when it's struck, so the chat doesn't give it away.
- `shotCount` and `wins` count across the racks in a room, so `last.n` is unique in a room.

### The CPU (`src/shared/ai.ts`)

- `chooseCpuShot(rack, level, rng)` gives the shot for `rack.turn`, and where to put the cue ball with ball in hand. Only `rng` decides anything by chance, so a seed replays a CPU exactly. Only the worker and the home screen's table run it, so it may use any maths; the sim is the truth.
- **It plans by trying.** For each ball it may hit first and each pocket, geometry gives where to send the object ball, the ghost-ball point and how far it may stray and still drop (corners take up to 46° off the pocket's axis with about ±16 of slack, sides up to 60°; both from rolling balls into each pocket at every angle). Paths must be clear for both balls; cuts thinner than 80° are dropped. From the cut, the distances and the level's aim spread it gets a chance of making each pot, and plays the likeliest through the sim. Pace is solved from the sim's own friction model: the speed wanted at the pocket, back through the hit, back to the cue ball.
- **Scoring** runs each simulated shot through `applyShot` on a copy of the rack: a win +1000, a loss (the eight early, too) −1000, a foul −200, keeping the table +200 and 10 a ball plus what its best next pot is worth from where the cue ball stopped, handing the table over −40 less what the opponent's best pot is worth. Normal and hard play their best few pots again a little off line (two just inside the pocket's window, two just outside), which is what keeps them from scratching on the eight.
- **No pot worth taking:** normal and hard play a safety (a soft hit on a legal ball, judged by what it leaves); with nothing legal in sight they sweep angles off the cushions. Easy hits the nearest legal ball. The last resort, always, is the nearest legal ball struck firmly; any exception falls back to it.
- **The break:** a few places behind the head string, nearly full on the head ball, power 0.95–1, a touch of draw; each tried in the sim and scored on how far the pack spreads. Thin hits and heavy draw broke weaker and scratched more.
- **Levels are error and care, not cheating.** It decides on the true table, then its angle, power and spin are off by a random error for its level, and that's the shot it returns. Aim spread (radians, on a soft shot; up to 60% more on a hard one): easy 0.006, normal 0.0036, hard 0.003. Easy tries 4 pots at one pace and never thinks about position or safety, and settles for its second choice 30% of the time; normal tries 6 at two paces; hard 8 at three paces with follow and draw. Hard and normal aim nearly alike: most of hard's edge is care. To weaken hard for people, raise its aim spread.
- **Cost** is capped in sims per decision (40, 80, 150). Measured in Node on a laptop: 0.4, 1.9 and 4.9 ms a decision on average, 20 ms at worst (hard).
- **Strength and balance are measured**, not guessed (`MEASURE=1`, see the README): normal beats easy about 81% of racks, hard beats normal about 71%, and the breaker wins 47–51% at equal levels, so the break is worth nothing to speak of.
- **It doesn't** play bank, combination or kick pots, use side spin on purpose, or hide the cue ball properly on a safety.

### The screen (`src/client/`)

- Canvas, in the Studio theme. `table.ts` draws the table from `CUSHIONS` and `POCKETS` (the fixed parts once, cached), `balls.ts` shades each ball as a sphere with its own orientation, turned by the sim's `rollX`/`rollY`, so numbers and stripes roll. On a phone held upright the table stands on end, and pointers are mapped to match.
- `replay.ts` steps a `ShotSim` from `last.from` to the server's clock (`(serverNow − last.at − STRIKE_LEAD_MS) × TICK_HZ / 1000`), on a timer in a Worker, so it runs with no animation frames; far behind the clock it catches up quietly. When it's done the screen takes the room's positions. `main.ts` holds later states back while a replay plays (`intercept`), and shows each `last.n` once.
- `input.ts`: the aim (pointing with a mouse, a relative swing on touch, nudges), the pull-back meter, the spin pad, ball in hand (snapped with `nearestCuePlace`). The shooter's aim goes to the room a few times a second for everyone else to watch.
- `words.ts` puts every foul, group assignment, timeout and ending into plain words. Everything drawn and heard is the game's own; the sounds are synthesized (`sfx.ts`).
