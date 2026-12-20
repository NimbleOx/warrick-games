# Depth Charge

A two-player hidden-fleet guessing game after *Battleships*. Each player secretly lays five ships on their own 10 by 10 grid, then they take turns firing at one square of the other's grid and are told hit, miss or sunk. Sink the whole fleet first to win.

Read `README.md` for how it plays, how it's built and how to run it; this file is the rules and design the code keeps to.

## Rules for v1

- 2 players online, each on their own device, or one player against a CPU. The lobby holds 2; anyone else watches, and so does anyone who arrives mid-game. Watchers see only what's public: the shots and the ships sunk.
- **Against the CPU.** On your own in the lobby, the start button says **Play the CPU**, and starting adds a normal CPU to play. To play an easy or a hard one, add it with Add CPU first. With only one person playing there's no clock of any kind, and the game waits for them however long they're gone: nobody is kept waiting.
- The grid is 10 by 10: columns A–J, rows 1–10, A1 top left. The fleet is five ships, the same for both players: the Kraken (5 squares), the Narwhal (4), the Barracuda (3), the Stingray (3) and the Minnow (2). Ships lie straight, across or down, wholly on the grid, and don't overlap. They may touch.
- **Placing.** A game starts in the placing phase, both players at once. Each is dealt a random legal fleet, so nobody starts from an empty grid. Drag a ship to move it, tap it to turn it, **Shuffle** deals a new random fleet, **Ready** locks it in. The server always holds a legal fleet for each player: the client only sends a layout that's legal, and while a ship is somewhere it can't be, the UI says why ("The Narwhal overlaps the Kraken", "The Minnow hangs off the grid") and Ready is off. Ready can be taken back until the other player is ready too. When both are ready the battle starts. CPUs are ready at once.
- Who fires first is a coin toss for a new pair; after that it swaps every game.
- **Firing.** On your turn you fire at one square of the other grid you haven't fired at. Everyone is told hit or miss, and when a hit sinks a ship, which ship: a sunk ship's squares are shown to everyone from then on. Sink all five and you win at once.
- Host options:
  - **Hit again** (off by default): a hit earns another shot, and the turn goes on until a miss.
  - **Salvo** (off by default): each turn is one shot per ship you still have afloat when the turn starts (5 at first). Shots are fired and answered one at a time. With Salvo on, Hit again doesn't apply (the lobby hides it).
  - **Shot timer**: off, 15, 30 or 60 seconds (default 30). The clock is per shot and starts again after each one.
- When the clock runs out, the game fires that shot for the player, aiming as a normal CPU would with what that seat knows, and the turn carries on by the rules. If the player whose turn it is isn't connected, the game fires for them after 8 seconds, shot by shot, until they're back or the game ends. Back in time, they get the clock they had, not a new one (the kit's turn clock). A game can't stall: a player gone for good is played out for them.
- Placing has a clock too when the shot timer is on: 90 seconds, then whoever isn't ready goes in with the fleet they have. Timer on or off, a player who isn't connected and isn't ready goes in as they are after 20 seconds away.
- Leaving with the Leave button mid-game (placing or firing) loses the game straight away.
- When the game ends, both fleets are shown to everyone.
- Reloading puts you back in your seat with your fleet (and your Ready), and the shots so far.
- After a game the host can start the next one at once (**Play again**) or go back to the lobby.
- CPU players (easy, normal, hard), about 0.9 seconds a shot so everyone can follow. A CPU is given only the public record of the grid it fires at. All of them lay a uniform random fleet, which gives an opponent nothing to learn.
  - **Easy** fires at a random square. With an unsunk hit on the board, about a third of the time (35%) it fires next to a hit instead.
  - **Normal** hunts on a lattice spaced by the shortest ship still afloat (a checkerboard while the Minnow is up), taking the squares with the most open water across and down first. Once it has a hit it tries the neighbours, and with two hits in a line it fires just past either end until the ship sinks.
  - **Hard** counts, for each ship still afloat, every placement that fits (on the grid, over no miss and no sunk ship's square), and fires at the square the most placements cover. While there are unsunk hits only placements through a hit count, and each further hit a placement covers multiplies its weight by 50, so it follows a line.
- Not in v1: classic Salvo's "call all your shots, then hear the answers", ships that may not touch, other fleets or grid sizes, special weapons, more than two fleets, handing a missing player's seat to a CPU for good. Design so they can be added.

## Design notes

- **Hidden information is the core of this game.** Nobody's fleet is in the game state. `s` is broadcast to every socket (and sent whole in the welcome), so it holds only public facts: per seat a `Board` (the shots fired at that grid and the ships sunk on it, with their squares), whose turn it is, who is ready. The fleets live in the room's `live` slot (`Fleets`, by player id), which `GameRoom` also saves under its own storage key in the same write as the state (the kit's `changedKeys`), so a deploy mid-game resumes with the same fleets. Each player gets their own fleet in a direct `fleet` message when it's dealt, after every hello, and as an echo of each layout the server accepts (a `place` tells nobody else anything: no state goes out). The game being over copies both fleets into `s.reveal`, public from then on.
- If a game is on and its fleets are missing or belong to another game (it shouldn't happen: they're saved in the same write as the state), the server doesn't guess. While placing, everyone is dealt again, Ready is taken back, and the log says so. Mid-battle the game is called off and everyone goes back to the lobby.
- Nothing that depends on an unsunk ship's position may reach another socket: not the state, the log, an error message, or the timing of a reply. A Vitest test (`test/privacy.test.ts`) runs a whole room with fake sockets (two players, a watcher, CPUs, reconnects, both options) and checks every message each socket receives.
- Rules are pure functions in `src/shared/rules.ts`: `placementError` and `fleetError` (the one place that decides whether a fleet is legal, and the sentence that says why not), `fire` (the one place that decides what a shot does), `turnShots` and `shotsAfter` (the two options). The server checks everything with them; the client uses them for the placement hints; the CPUs and simulations play with them.
- A fleet is five `Placement`s (`{ x, y, v }`: first square, running right, or down when `v`) in the order of `SHIPS`, so a ship is its index everywhere.
- Measure CPU changes with `npm run sim` (CPU against CPU, 300 games a pairing in each mode, seats taking turns to fire first), never with one game. December 2026, wins out of 300:

  | Mode | Easy v Normal | Normal v Hard | Easy v Hard | First seat, Hard v Hard |
  | --- | --- | --- | --- | --- |
  | Classic | 26–274 | 111–189 | 12–288 | 57% |
  | Hit again | 19–281 | 106–194 | 10–290 | 54% |
  | Salvo | 5–295 | 109–191 | 2–298 | 65% |

  Sinking a random fleet with nobody firing back takes Easy 71 shots on average, Normal 49.5 and Hard 44. The slowest shot was 0.34 ms. Hard is a count per ship, not a sample of whole fleets: sampling could save a shot or two and would cost far more time.
- **Salvo favours whoever fires first** (65% between equal CPUs, against 51–57% otherwise): losing a ship also costs shots, so a lead grows. Who fires first swaps every game, which evens it out over a session. Watch it in playtests.
- Normal is also what fires for a player whose clock ran out or who is away, so it must always return a legal square. `chooseShot` returns −1 only when no square is unknown, which a real game never reaches (the last ship sinks first).
- The `Game` class in `src/worker/game.ts` is glue: seats, placing, turns, timers, the log and who is sent what. One alarm drives every timer (`s.timer`): the placing clock, the shot clock and the away grace (the kit's `turns`), and CPU thinking time.
- The placing away rule has to survive a restart, so it's in the state: `placeAwayAt` on a player is when their fleet goes in as it is (null when they're here, ready, or playing a CPU). The "place" timer is the earlier of that and `placeDeadline`. A placing deadline that passed while the room was empty gets no grace: it fires when someone is back.
- If `chooseShot` ever returns a square that can't be fired at, the server fires at the first open square instead, so a game can't stall on a CPU.
- The client counts the layouts it has sent that haven't been echoed, and ignores an echo while a newer layout is on its way, so a quick second move isn't put back for a moment.
- The state keeps the last shot (`s.last`, with a counter) so the client can animate it. The client never waits on an animation: the boards in the state are already the new ones, so a background tab just shows them.
- **The UI** is DOM, not canvas: two 10 by 10 grids of buttons, so every square is a real tap target and screen readers can name it. On a wide screen the grids sit side by side (their waters, where you fire, and your own fleet). On a phone one grid fills the width and a switch above it flips between the two; it follows the turn (their waters on your turn) unless the player has flipped it themselves this turn.
- The look is its own: a sonar room. Deep navy water, phosphor-green sweep lines, amber for hits, a ring ripple for a miss. The ships are sea creatures' names, drawn as plain hulls.
