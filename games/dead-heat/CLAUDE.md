# Dead Heat

A one-button runner race for 2 to 8. Everyone runs the same course at the same time, sees the others as ghosts alongside, and the last runner left wins the round. It is an original game: its own name, runners, look, obstacles and sounds. It takes the genre (a runner that runs by itself, one button to jump) and nothing from any existing game. It is not Dust Up: there you steer a bike to a finish line; here it is one button and the last runner standing.

Read `README.md` for how it plays, how it's built and how to run it; this file is the rules and design the code keeps to.

## Rules for v1

- 2–8 runners: people online, each on their own device, plus CPU runners (easy, normal, hard). **Solo** is you against CPUs: starting alone adds one CPU of each level.
- **One button.** Runners run by themselves. Space (or ↑ or W), a click or a tap anywhere on the course jumps: a tap is a short hop, a hold is a long jump (the jump keeps rising while the button is held, up to its full height). A press just before landing still jumps (a short buffer), and so does one just after running off an edge.
- **The course** is built at random each round from a seed, the same for everyone, and speeds up as it goes. It is about 75 s long and ends at a finish line. Its obstacles test the tap and the hold: pits, low hazards on the ground, hazards hanging overhead (too low to long-jump under), springs that throw you high, and platforms that move over wide pits.
- **Everyone is at the same place at the same time.** How far along the course you are depends only on the round's clock, never on how you ran. Runners don't touch each other.
- **3 lives.** A crash (touching a hazard, or falling into a pit) costs one. You're off the course for a beat, then blink back in at the same place in the pack, and can't be hurt while you blink. The blinking only stops once the road ahead gives you room to react. Out of lives means out of the round. Everyone's lives show the whole time.
- **Pickups.** Now and then a pickup hangs in the air. Whoever jumps into it first drops an extra obstacle ahead of everyone else, a few seconds further on. Everyone it's coming for sees a warning (what, and from whom) before it arrives. Everyone is at the same place, so touches on the same tick are common: then whoever left the ground first (jumped, was sprung, or ran off an edge for that flight) takes it. Runners level on both share it, and it's dropped on the rest. The host can turn pickups off.
- **A round ends** when one runner is left, or when the runners left cross the finish line. The last runner left wins. If several cross the line, the one with the most lives wins, and equal lives share the win: a dead heat. Runners who go out on the same tick as the last ones also share.
- **Scoring:** 1 point for each full second you lasted, and 10 more for winning the round. A match is 5 rounds (the host picks 3, 5 or 7); the highest total wins, then the most round wins.
- **Out of the round, you watch the rest.** When only CPUs are left, the room plays the rest of the round out at once.
- **Joining mid-match:** you get a seat and watch until the next round, which you run with 0 points.
- **Leaving** mid-match takes you out of the standings. **Dropping out** (a closed lid, a lost connection): the room runs your runner on with the button let go; when you're back you pick up where it is.
- **Every limit shows:** the countdown, your lives, that you're blinking, that you're out and watching, who a dropped obstacle is from, and when the next round starts.
- **Not in v1:** power-ups other than the pickup, runners colliding, a course editor, daily seeds, more than one button. Design so they can be added.

## The look

"The Ashworks": a foundry on the night shift. Kit Arcade style (the kit's `style.css`, pixel font, a low-resolution canvas scaled up without smoothing). Everything is drawn in code on the canvas; there are no image files.

- **Runners** are kiln imps: small soot-dark bodies with a glowing ember for a head, in the player's colour, and little boots. Ghosts are the same, see-through, each with a tiny dim tag over it (a 3 × 5 pixel font drawn on the canvas: its name without "CPU ", five letters at most, or initials when more than three are bunched). Tags never overlap each other or your runner; full names live in the roster.
- **Obstacles:** quench pits (a gap with a glow below), slag teeth (jagged, on the ground), anvils (blocks to hop over or onto), ladles on chains (overhead), bellows (springs), ore skips that ride up and down on chains over wide pits (moving platforms), furnace stacks too tall to jump without a bellows, and slag runs (teeth and pits in a row, to hop in a rhythm).
- **The pickup** is a hot rivet turning in the air. What it drops falls from above, with a shadow and a warning mark where it will land.
- **Danger reads by colour:** anything that hurts glows hot (orange to white); anything you can stand on is cool grey-blue metal; springs are brass and leather. Behind the course: far furnaces glowing, girders, hanging chains and drifting sparks, each layer slower; the running line is riveted plate. Speed lines come in as the pack gets fast.
- **Sounds** are synthesized with the kit's audio core.

## Design notes

### Units and the clock

- The sim runs at a fixed **60 ticks a second**. A round's tick 0 is `startAt` on the server's clock.
- `xAt(tick)`: how far the pack has run, a function of the tick alone (the speed curve summed). It is not part of a runner's state.
- Heights are above the running line, up is positive. The course is a list of obstacle instances placed along x.
- **Deterministic, bit for bit**, in every browser and the worker: the sim, the course generator and the solver use only `+ − × ÷`, `Math.floor`, `round`, `abs`, `min`, `max`, `imul`, `sqrt` and the kit's seeded `rng`. Never `sin`, `cos`, `pow`, `exp`, `**`, `Math.random` or the wall clock. A test reads the source and checks.

### The runner (`src/shared/runner.ts`)

- State is a small plain object (JSON-safe): its tick, height and vertical speed, what it stands on, the jump's rise, the button on its last tick, the jump's buffer and coyote counters, lives, its phase (`run`, `down`, `blink`, `out`, and `done` once it crosses the finish), the phase's counter, the tick it went out on and the pickups it has touched. Heights and speeds are multiples of 1/16 px, so it packs into whole numbers for the wire (`packRunner`).
- A tap is a hop (the first `MIN_RISE` ticks of a jump rise whatever the button does); holding on lifts it further, to a long jump. Blinking ends once it has lasted `BLINK_MIN_TICKS` and nothing is within `REACT_TICKS` of running ahead.
- `step(course, runner, held, drops)` advances one tick and says what happened (jumped, landed, sprung, crashed, back, solid again, out, touched pickup `i`, finished). `held` is the button for that tick. `drops` is the set of dropped obstacles that are on this runner's course.
- `hash(runner)` is a 32-bit hash of the whole state, for checking two sims agree.

### Obstacles (`src/shared/obstacles.ts`)

- **A registry.** Each kind is one definition: its id, how the generator may place it (from what difficulty, how often, its params rolled at the speed there, how much clear road it needs before and after in ticks, whether a pickup may drop it), its shape as boxes (solid, hurt, spring, gap), and for a moving one its lift as a pure function of `(params, tick)`. Moving obstacles move by the tick, never by anything a runner did.
- **Adding an obstacle** is one definition in the registry and one drawing function in the client's table of the same ids (`src/client/sprites.ts`). The generator, the solver, the CPUs and the room need no change. The README says how.

### Courses (`src/shared/course.ts`)

- `makeCourse(seed, opts)` lays out obstacles left to right with room between them that depends on the speed there, harder and closer together as the course goes on, with a breather now and then (which is where a blinking runner comes back): never more than `BUSY_MAX` ticks without one. Each piece is checked by the solver from flat road before it to flat road after it, and rolled again if it can't be run, so pieces only meet on flat road.
- A pickup is placed with its **drop slot**: a stretch of clear ground a fixed number of ticks later (`DROP_TICKS`, about 3.5 s) and the obstacle that will land there, both chosen by the seed. So "the drop from pickup 2" means the same thing on every screen and in the room, and only who took it goes over the wire.
- **Every course can be run without a crash**, with any set of its drops landing on you. The generator builds courses so that's true, and `src/shared/solver.ts` proves it for a course by search. Tests run the solver over pinned seeds, and a measuring run over hundreds (README).

### Inputs and replay (`src/shared/track.ts`)

- A runner's input is the button, so a run is a list of the ticks the button changed on. `Track` holds a runner, the button's state and the changes still to come, and replays them: the room replays humans with it, the client replays the other runners with it, and the client's own runner records into the same form. Stepping live with a button and replaying its record give the same hash on every tick.

### The race (`src/shared/race.ts`)

- The rules of one round with no sockets or timers in it: the course, every runner's track, the CPUs' pilots, pickups, who's out, when it ends, who won and how long everyone lasted. The room runs it; so do the tests and CPU measuring runs. (The home screen's demo doesn't: it runs pilots on `Track`s straight, with no pickups to settle.)
- `advance(clockTick)`: CPUs run to the clock. Each human is replayed as far as their inputs reach (`upTo`), never past the clock. A human more than `MAX_LAG_TICKS` (60, a second) behind the clock is run on by the room with the button let go, to `MAX_LAG_TICKS` behind.
- **The frontier** is the earliest tick any runner still in has been run to. A pickup is settled once the frontier reaches its `until` (the last tick it could be touched on): the earliest touch takes it; among touches on the same tick, the runner who left what it stood on first for the flight that touched it (the race tracks the tick each runner last went from standing to in the air; a touch while standing counts its own tick); level on both, they share it. Only the takers go over the wire, so screens don't need the tie-break. `DROP_TICKS` is much longer than `MAX_LAG_TICKS`, so the drop is known, and sent, seconds before anyone reaches the slot. And no runner is ever run to within `REACT_TICKS` + 2 of an unsettled drop's `t0` (runners are stepped in stages, settling between them), so even a big step of the clock can't step anyone near a slot before its drop is known: every runner, here and on every screen, steps the whole slot with the same drops.
- **The end**, decided at the frontier: the first tick (someone going out or leaving, or the finish) by which one runner is left (if the round began with two or more), or nobody is, or the runners left have finished. Winners: the one left; or, at the finish, the most lives at the end (ties share); or, when the last ones went out together, all of them. A round run alone wins only by finishing. A runner who leaves counts as out from the tick it was at, and wins nothing. Lasted: to its last crash if out by the end, else to the end tick.
- **Playing out:** in a round that had people in it, once none is still in, `advance` runs the CPUs on past the clock to the end. A whole round of 7 CPUs costs ~150 ms in Node, so the room spreads it: at most 900 ticks a pass (`maxTicks`), the rest done in about half a second. A race of CPUs only goes by the clock it's given; `runCpuRound(seed, levels, opts?)` runs one to its result at once, for measuring runs.

### Over the network

Your runner is stepped first on your own screen, so the jump answers the button with no delay. The room replays the same runner from the same inputs and decides crashes, lives, pickups and placings.

- **Client to room:** `run` every 100 ms: the button at the tick the last message left off, every change since with its tick, and how far the screen has run (`upTo`). The room takes changes only for ticks it hasn't run yet.
- **The room's loop** runs at 10 Hz while a round is on. Each pass it advances the race to the clock and sends one **frame**: for every runner, its whole state at the tick the room has run it to, and the button changes since the last frame; plus any pickup just settled (which, who took it).
- **Your own runner:** the screen keeps its own states for the last few seconds by tick. If the frame's state for you differs from the one you had at that tick (it shouldn't, unless your inputs came late or you were run on), the screen takes the room's and replays its own inputs since.
- **Other runners** are replayed on your screen from the frames' states and button changes, and drawn a little behind the clock (each its own delay, from `GHOST_DELAY_TICKS` up: see Screen), where the course was at that moment: so they trail you by a few steps, and their jumps line up with the obstacles. One whose frames are late runs on with its button as it was.
- **A drop** reaches every screen in a frame. Everyone it's for adds it to their course and shows the warning; the room adds it to their runners.
- **The screen steps from the clock, not from animation frames**: on each frame, and from a timer when frames stop (a hidden tab). The button is let go when the page is hidden or loses focus.
- **The race lives in memory only** (the kit's `live`). The state keeps the match: the round number, the run (counting every start of a round, so stale inputs can be told apart), the seed, `startAt`, scores and results. A restart (a deploy) starts the round again from the countdown, and each player's score goes back to what it was when the round began. If the loop stopped because everyone went, the first one back gets a countdown and the clock goes on from where it stopped.
- **A snapshot** (in the welcome, and in `race` at every countdown) carries the course's seed and options, `startAt`, the run, every runner's state and button, and the pickups settled so far. It's taken between passes, so each runner's state in it is where the next frame's `from` starts. A frame's `k` is the clock the race was advanced to; while a CPU-only remainder is played out, the runners' states run ahead of it.
- **Solo** CPUs (one of each level, added by starting alone) stay in the lobby afterwards like any CPU.

### CPU runners (`src/shared/ai.ts`)

- The sim is exact for them, so they plan by trying: `planAhead` searches copies of the runner ahead for a plan that doesn't crash. Because it's a search over the sim, a new obstacle needs no new CPU code.
- Then they play the plan like a person. For the plan's next jump a pilot finds its window (the press ticks that still get through, tried over the sim, back from the plan's own press, the latest), aims inside it, and presses off its aim by a slip: a geometric count of ticks, early or late. Now and then it sees the obstacle late (presses later still), or lets go of the jump a few ticks early (harmless on a hop, a fall on a long jump that needed it all). It holds for the longest hold that still gets through from where it really pressed. Slips are ticks, whatever the window, so the narrow windows of the fast late course are where they crash.
- Levels (`LEVELS`) differ in how far ahead they look (easy 30 ticks, normal 90, hard 150: a short look sees an obstacle late, so less of its window is left), where in the window they aim (easy three quarters of the way to the latest, the others the middle), how far off they press (mean 8.5 ticks for easy and normal, 4.7 for hard), how often they see late and let go early (easy a quarter and a third of jumps), whether they go for pickups (normal and hard do when a plan that touches one is safe; easy only by accident, which in practice is never), and how shaken they are for a few seconds after coming back from a crash (bigger slips).
- A pilot writes a script: the button and the expected state for every tick up to the jump's release. It plans again when the script runs out, its runner isn't in the state the script said (a crash, a skipped tick, a state from elsewhere), or its drops change; between obstacles every 10–20 ticks. So it plans about once a jump: 1–7 µs a tick on average. The tries for one script (presses, holds, a pickup) share a budget of 20,000 sim steps (`TRY_BUDGET`; past it the window found so far is the window), which keeps the worst call near 6 ms.
- A slip's dice come from the pilot's seed and the tick of the jump it's for (no running rng), so a match replays the same, and a pilot rebuilt mid-run plays on the same.
- Measured alone (`MEASURE=1 npx vitest run test/ai.test.ts --silent=false`, 300 courses, 3 lives): mean time lasted easy 26 s, normal 42 s, hard 63 s; hard finishes about a third of courses, normal 3%, easy none; crashes a minute rise along the course for every level. With every drop landing on it a little less (24, 39, 61 s). The same run then plays 300 five-round CPU-only matches of each of four line-ups through `runCpuRound` (mixed levels with seats shuffled by the match seed, and all-normal fields for seat balance), and checks every course they used with the solver; the README has the numbers. It takes about 7 minutes.
- Only the room, the home screen's demo and the development autopilot (`__dh.autopilot`) run them.

### Screen (`src/client/`)

- A 480 × 270 canvas, scaled up. Your runner is at a fixed place on screen; the course scrolls under it. `sprites.ts` has one drawing function per obstacle id (a test checks the table against the registry), plus the imp and the rivet.
- **The race on screen** (`race.ts`, no DOM: tested in Node): your own `Track`, stepped to `floor(clock) + 1` on each animation frame and from a 50 ms timer when frames stop (at most 900 ticks a call), and drawn between its last two states; the `run` messages; the frames (check and rewind yours, settle pickups, feed a `Ghost` per other runner); snapshots (one for the run already on screen keeps the runners that still agree).
- **The button** (`input.ts`): each change waits for a tick of its own, so a press and release between two steps is still a hop.
- **Ghosts' delay** adapts, each its own: how late its data has been just before each frame over the last 2 s, plus 1.5 ticks, kept from 6 to 30 ticks; it rises quickly and falls slowly, so ghosts don't lurch. CPUs on a quick connection sit about 8 ticks back; with 150 ms of round trip, about 13; people add their own send delay. Past the data a ghost runs on with `peek`. Ghosts keep every state of the round, since a round played out by CPUs alone sends them far ahead of the clock.
- The HUD: a roster above the course with every runner's lives (ember pips, crossed out when out, flashing while blinking, CPUs tagged), the round, the clock, a speed gauge ("FASTER" as it steps up), the time to the end, the drop warning (what, from whom, how many seconds; a mark on the course where it lands), a big centred banner only for the countdown, GO, and out or watching (at the bottom); while you run, one slim line in the HUD's top band for crashed (lives left, back in), blinking, a rivet taken, FASTER and finished, gone in a second or two. Nothing during play covers the road from the running line up to a full jump ahead of you. The drop warning shows only to runners it can still land on (not out, not finished), counting to the tick the pack reaches the slot. After each round the results (place, lasted, lives, points, total; winners starred; "DEAD HEAT" when shared) with the next round's countdown; after the match the standings.
- **Dev aid** (development only): `__dh.autopilot("hard" | "normal" | "easy" | null)` hands your button to a CPU pilot, and `__dh.state()` gives the race as this screen has it.
- `localStorage` keys start with `dh.`.
