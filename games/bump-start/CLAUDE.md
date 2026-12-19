# Bump Start

Side-on stunt driving: everyone drives the same short stages at once, each on their own screen, with rivals shown as ghosts. It's built the way Flip Side is (each player's car runs on their own screen first and the room re-runs it from their inputs), and it's the first game of the Studio tier (a smooth, non-pixel look).

Read `README.md` for how it plays, how it's built and how to run it; this file is the rules and design the code keeps to, and the API the screen and the CPU drivers build on.

## Rules for v1

- 1–8 players online, each on their own device. On your own, the start button reads "Drive solo", and your best time on each stage is kept in your browser (`personalBest("best.<stage id>", …)`, stored negated: higher is better there).
- **A match** is 3, 5 or 7 stages (host). The pool is in order, gentlest first; a match cuts it into that many bands of (nearly) equal size and drives one stage from each, picked by the match's seed (`pickStages`). So every match rises in difficulty, a 3-stage match is one gentle, one middling and one hard stage, and no stage comes up twice in a match.
- **Each stage:** a 3-second countdown, then everyone drives at once. A car crossing the finish line is home; once the first car is home everyone else has 10 seconds (`FINISH_GRACE`), and a stage never runs past its cap (60–90 s, per stage). Then 6 seconds of the stage's results, and the next stage's countdown.
- **Points** by finishing order: 10, 8, 6, 5, 4, 3, 2, 1; a car that doesn't finish scores nothing; equal times share a place. The match goes to the most points, then the most stages finished, then the least time between them. Wins are counted across matches in the room.
- **Controls:** two, gas and brake. Gas drives; brake brakes, then reverses once stopped. In the air, gas tips the nose up and brake tips it down (and brake doesn't lock the wheels). Keyboard: →/↑/D/W gas, ←/↓/A/S brake. Touch is for the real screen to design.
- **Wrecks:** the roof hitting the ground or a mover (hard, or resting on it for 4 ticks), falling into a pit, or being stuck: lying on its side or back, or beached on its body (on a kicker's lip, wheels hanging), nearly still for 1.5 s. The car goes on tumbling for 1.25 s (`TUNE.wreckTicks`), visibly, then is put back at the last checkpoint, level and still.
- **No contact between cars.** Rivals are ghosts.
- **Every limit shows:** the countdown, the stage time, checkpoints, the wreck wait, the finish countdown (with who's home), the cap's last 15 s, the pause before the next stage, and that you'll drive from the next match.
- **Joining mid-match:** you get a seat and watch until the next match. **Leaving** takes your car out. **Dropping out:** your car rolls on with nothing pressed (so it stops), marked away, and when you're back you pick up where it is. If everyone goes, the stage waits, and goes on after a countdown when someone is back.
- **CPU drivers** (easy, normal, hard) take lobby seats like anyone and score points the same way. A dropped human's car isn't driven for them: it rolls to a stop, as above.
- **Not in v1:** car contact, trouble for rivals, a stage editor, other vehicles, loops and wall-rides. Design so they can be added.

## Design notes

### The car (`src/shared/sim.ts`)

- A fixed 60 Hz tick of 8 substeps (480 Hz). At the 2,000 units/s cap anything moves 4.2 units a substep, under a hull point's radius (6) and a wheel's (17), so nothing passes through the ground.
- The chassis is a rigid body (position, angle, speed, spin; mass 10). Each wheel is a point mass (1) with a radius and its own spin, held under the chassis by a strut: sprung and damped along the chassis' down (rest 22, travel 3–30, bump stops past the ends), held stiffly across it. The engine turns the wheels (62% rear) and pushes back on the chassis (`TUNE.reaction`), which lifts the nose; grip at the ground (friction-limited impulses) turns wheel spin into speed.
- Each substep: forces (gravity, struts, engine, brakes, lean), speeds, positions, then contacts against the ground and the movers where they are at the end of the substep. A contact pushes the body out and takes out its speed into the surface relative to the surface's own speed, so a lift carries the car. The chassis' outline is ten hull points; three on the roof.
- **Lean:** gas and brake tip the car in the air (`airTorque`, up to `airSpin`), building up over the first `airRamp` ticks of air so a hop over a crest barely tips it; a little on the ground (`groundLean`), enough to hold a wheelie.
- **It's deterministic across browsers**, bit for bit: the browser and the worker step the same car from the same inputs. Only + − × ÷, `Math.sqrt`, `abs`, `min`, `max`, `floor`, `round` and `imul` in `sim.ts`, `stages.ts`, `local.ts` and `constants.ts`; sin, cos and angle wrapping come from the kit's `@warrick/kit/shared/dmath` (polynomials). A test reads the source and checks; the golden drive (`test/sim.test.ts`) checks the results.
- Everything in `Car` is state, saved in `carNumbers` and hashed (`carHash32`), except `events` (what happened on the last tick). The module keeps scratch (posed movers, the contact being resolved), rebuilt every substep and never carried between calls.
- **Tuning is all in `TUNE`.** What the stages needed: gravity 1,200 and top speed 1,300, or the car lost too much speed climbing a kicker to clear a gap; brake in the air only leans, or landing on locked wheels killed the run-up for the next jump; air control ramps in, or holding gas over the first gentle crests flipped the car; checkpoints need a long flat run-up after them before a jump.

### Stages (`src/shared/stages.ts`)

- A stage is written as a track, a list of pieces laid left to right: `flat`, `slope`, `hill` (a dip when negative), `bumps`, `kicker`, `gap` (a pit: falling in wrecks), `step`, the movers `lift`, `bridge`, `seesaw` and `gate`, and the `checkpoint` and `finish` lines. `buildStage` turns it into ground segments (walked with the solid on the right; a 128-unit column lookup), movers, checkpoints (the start is checkpoint 0) and the finish, with only deterministic maths.
- **Movers** are kinematic: closed outlines (clockwise) about a pivot, posed by keyframes `[seconds, dx, dy, degrees]` eased with smoothstep, on a loop driven by the stage clock (`moverPose(m, tick)`). Nothing a car does moves them. Thin things need a back: a contact is only found up to 8 units behind a surface.
- **The movers:** a `lift` waits level with the near side, rises to the far ledge, waits and comes back; a `bridge` (a drawbridge hinged on the near side) is up half its loop, drops quickly and comes back up slowly (a quick swing up flung cars 500 units into the sky); a `seesaw` tips between its two ends; a `gate` is a bar hung over flat ground from a pivot 150 up, shut (foot 10 over the ground) for a third of its loop, then swung up and forward out of the way. A mover coming down on a car's roof wrecks it. The screen draws a gate's post or gantry itself (the data has only the bar).
- **Twelve stages**, in order from gentle to hard (`difficulty` 1–3), each about one idea: Rolling Start (hills, bumps, a dip), Washboard (whoops: rows of bumps, then big rollers), Steep Street (climbs that need a run at them), Gap Year (kickers over pits, a seesaw, steps), Teeter Town (seesaws on different beats), Brake Check (ledges down onto shelves, and jumps off them to lower ground: settle the car after each drop), Lift Off (a lift, a drawbridge, a seesaw, two gaps), Drawbridge Row (drawbridges on different beats), Swing Shift (gates, some close together), Elevator Pitch (lifts, one going down), Canyon Hop (long jumps, the last one uphill), Last Orders (a bit of everything). Hard CPUs finish them in 16–25 s; a person takes longer. The README has every stage's times.
- **Rules for stages, all tested:** each piece of ground stays more than 700 over the floor (a run of drops needs climbs between); checkpoints sit on flat ground with a run-up after them before any jump; no leg between checkpoints takes a hard CPU more than 7 s, so a wreck never costs much more than 8 (mover waits count: put a checkpoint next to a mover, after it if it's a wait); a car dropped at rest anywhere along a stage gets on or gets put back (`test/ai.test.ts`). The space under a raised seesaw end is a hazard (the plank comes down on you), so don't lead up to a seesaw at a speed that drives a car under it.
- Stage indexes move as the pool grows: look a stage up by id (`stageById`). Changing Lift Off changes the golden hash in `test/sim.test.ts`.

### The match over the network

Each player's car is stepped first on their own screen (`src/shared/local.ts`), so it answers the keys at once; the room steps the same car from the same inputs and is the judge of times.

- **Client to room:** `drive` every 100 ms: the input in effect at the tick the last one left off, every change since, and how far the screen has driven (`upTo`). The room replaces whatever it had queued from that tick on.
- **The room's tick loop** runs at 20 Hz while a stage is driven: each human's car as far as their inputs reach (never more than 0.25 s past the clock, never past the stage's end), each CPU's to the clock, then one frame with every car (whole units, milliradians, strut lengths, flags, checkpoint, finish) and the latest hash of each human's car, every 60 ticks.
- **Hashes:** if the screen's hash at a tick differs from the room's, it asks for the room's car (`resync`, at most once a second) and gets a `sync`: it takes that car and drives it on to where it was with its own inputs. `LocalCar` also keeps a snapshot every 30 ticks for 8 s, so it can `rewind` to a tick and drive forwards again (unused in v1; trouble between cars would need it).
- A human whose inputs fall more than 1 s behind the clock is marked away and their car is stepped with nothing pressed; they're sent their car as soon as they're heard from again.
- **The stage lives in memory only** (the kit's `live`, a `Race`). The state keeps the match's stages, which one is on, the run, when the clock started, who's driving, the finish countdown and the points. A restart (a deploy) starts the current stage again; the points so far stay. If the loop stopped because everyone went, the first one back gets a countdown and the clock goes on from where it stopped.

## API for the screen and the CPU drivers

### State (`GameState`, in `src/shared/protocol.ts`)

- `phase`: `lobby` → (`countdown` → `racing` → `stageResults`) per stage → `results`.
- `stages` (indexes into `STAGES`), `stageNo` (which is on), `run` (counts every stage start, restarts too: match messages to it).
- `startAt`: the server time of the stage clock's tick 0. The clock is `(shell.serverNow() - startAt) * 60 / 1000` ticks. In `countdown`, `phaseDeadline` is when the cars go.
- `seats`: who's driving this match. `stageEnd`: the tick the stage ends (null: the stage's `capTicks`); `leader`: the first one home and their tick.
- `tally`: points, stages finished and time so far, by player. `stageResult`: the stage just driven (rows: `time` in ticks or -1, `place` 0 for didn't finish, `points`, `wrecks`). `results`: the match (`rows` with `points`, `place`, `finished`, `time`; `solo`). In `stageResults`, `phaseDeadline` is when the next stage's countdown starts.

### Messages

- `welcome` and `race` carry a `RaceSnapshot`: the stage, the seats, each car's `carNumbers` and input. Make a `ClientRace` from it (`src/client/race.ts`): `mine` is your `LocalCar` (or null when watching), `ghosts` the rivals.
- `frame` every 50 ms: `k` (the stage tick) and a `CarFrame` per car. `ClientRace.frame` feeds the ghosts and returns false when your hash is off: send `resync`.
- `sync`: `mine.adopt(car, bits)`.
- Send `drive` (`mine.message()`, then `mine.sent(msg)`) every `SEND_MS`, after `mine.advance(clockTick, readBits, onStep)`. Step on a timer, not only on animation frames (a hidden tab has none).

### Drawing

- `viewOf(car)` and `decodeCar(frame)` give the same `CarView`: chassis position and angle, wheel centres and turn, flags (`F_WRECK`, `F_FINISHED`, `F_AIR`, `F_GAS`, `F_BRAKE`, `F_AWAY`), checkpoint, finish. `lerpView` blends two (it doesn't slide a car that was put back). Your own car: lerp `mine.prev` to `mine.car` by the fraction of a tick; ghosts: `ghost.at(tick)` or `ghost.now()` (12 ticks behind their newest frame).
- The car's shape is `HULL` (outline points, roof flagged), `TUNE.wheelR`, `TUNE.mountX`/`mountY`. The stage is `stage.ground` (polylines), `stage.movers` (shape, pivot, `moverPose`), `stage.checkpoints`, `stage.finish`.
- Sounds and moments come from `car.events` after each tick: `EV_WRECK` (how), `EV_RESPAWN`, `EV_CHECKPOINT`, `EV_FINISH`, `EV_LAND` (ticks in the air), `EV_FLIP` (back or front).

### CPU drivers (`src/shared/pilot.ts`, `src/shared/ai.ts`)

- A `Pilot` has `decide(car, stage)`: the input bits for this tick, asked just before the room steps the car. `makePilot(level, seed, budget?)` makes one (a `CpuPilot`). `Race` gives each CPU seat its pilot, all sharing one `ThinkBudget`, and the room's tick steps CPU cars to the clock. Only the worker and the home screen's demo run pilots, so they may use any maths.
- **They plan by trying.** Every few ticks a CPU copies its car and plays it a short way ahead (`horizon`) under each of a handful of plans, and drives the best. A plan is a small policy, not a list of inputs: what to do on the ground (full gas, cruise at the level's speed, coast, hold still, gas then hold, hold then gas, coast then gas, feather) and the angle to land at in the air (level with the ground it'll land on, nose up or down); the car reads itself every tick to follow it. In the air it tries lean angles first.
- **Scoring a plan:** finishing beats everything; a wreck, or falling into a pit (below its lip), is worst, the later the less bad; otherwise how far it got, plus a little for speed. Still in the air at the end: a ballistic guess at where it comes down (a pit is nearly as bad as a wreck; over a mover's pit, a big risk) and whether the lean can fix the landing angle in time. On the ground: a big lean against the slope costs.
- **Movers:** a plan that ends near a mover must leave the car able to brake and wait there for 2 s without coming to grief (the plank coming down, the bridge dropping away): the `tail` check. It's only run for plans that could still win (it only ever lowers a score).
- **Run-ups:** if every way forward ends in a pit and there's no mover to wait for, it backs up (further each time) and goes for it on full gas; after three goes it goes anyway, since a wreck puts it back at a checkpoint with a run-up. All levels floor it in the last 1,500 before a gap. A CPU that makes no progress for 6 s backs up too.
- **Shared prefixes:** plans often press the same inputs for a while (gas and cruise until cruising speed; every lean until it leaves the ground). The same inputs from the same car give the same car, so each plan picks up from the first tick it differs from one already played, from that one's saved states. It saves about a quarter of the cost and changes nothing.
- **Levels** differ in how far they look (easy 75 ticks, normal 84, hard 90), how often they think (every 18, 15, 15 ticks; twice as long when nothing's near), how many plans they try (4, 7, 9 on the ground; 2, 2, 4 leans), their cruising speed and how much more a faster plan must gain (easy 560, normal 820, hard none), and their error: easy drives the second-best plan on 15% of thinks and leans up to 0.45 rad off on each jump, normal 4% and 0.15, hard never. After a wreck each waits a random moment (up to 1, 0.5, 0.2 s) before going, so none meets a mover the same way every time.
- **Cost:** about 8, 14 and 18 ms of CPU per game-second each (hard up to 30 on the mover stages). A think stops after 700, 1,200 or 1,800 sim ticks (easy, normal, hard), and a room's CPUs share a `ThinkBudget` of 1,200 sim ticks per frame (about 10 ms): a CPU whose turn to think comes when it's spent keeps driving its plan and thinks a tick later, or anyway once it's waited a whole think. Seven hard CPUs stay under about 20 ms a frame (of 50), and about 50–150 ms of CPU a second. The README has the measurements; `MEASURE=1` makes them again.
- Tests on CPUs pin the seed, or check what holds whoever wins.

### Screen (`src/client/`)

- Drawn in 3D with three.js, in the Studio theme (`@warrick/kit/style-studio.css`). The sim stays 2D: its x/y plane is the track, and the screen gives it depth.
- `world.ts` builds a stage from its data alone (extruded ground, movers posed by the stage clock, checkpoint and finish gates, scenery from a seed and a theme picked by the stage's index, `theme.ts`). Nothing knows a stage by name, so a new stage needs no screen change. `car3d.ts` is the car, built in code and tinted in the player's colour; rivals are the same car, see-through. `view.ts` holds the renderer and the camera; `particles.ts` the dust, landings and wrecks.
- `main.ts` is the shell, the loop, the HUD and the results; `controls.ts` the keys and the touch pedals; `sfx.ts` the sounds; `attract.ts` the home screen's demo. Stepping, sending and countdowns run on timers; the render loop only draws. `__bs.hold(["ArrowRight"])` holds keys from the console.
- Everything drawn and heard is the game's own: its car, scenery, colours and sounds.
