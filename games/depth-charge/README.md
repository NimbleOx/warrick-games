# Depth Charge

A multiplayer, browser-based hidden-fleet guessing game after *Battleships*. Each player secretly lays five ships on their own 10 by 10 grid, then they take turns firing at one square of the other's grid and are told hit, miss or sunk. Sink the whole fleet first to win. Two players, or you against a CPU, no accounts: one person creates a game and shares the 5-character code or the link.

It runs on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/depth-charge/g/K7Q2M`. Send either one to a friend. On your own, **Play the CPU** (or the hub's Solo button) starts a game against a normal CPU straight away; add an easy or a hard CPU in the lobby instead for a different one.
- The host picks **Hit again** (a hit earns another shot), **Salvo** (each turn is one shot per ship you still have afloat) and the shot timer (off, 15, 30 or 60 seconds). Anyone past the two seats watches, and sees only the shots and the ships sunk.
- The fleet is the Kraken (5 squares), the Narwhal (4), the Barracuda (3), the Stingray (3) and the Minnow (2). Ships lie straight, across or down, and don't overlap. They may touch.
- **Placing.** Both players place at the same time, starting from a random fleet. Drag a ship to move it, tap it to turn it, **Shuffle** for a new random fleet, **Ready** to lock it in. When a ship is somewhere it can't be, it's marked and the reason shows under the grid ("The Narwhal overlaps the Kraken"), and Ready is off until it's fixed. Ready can be taken back until the other player is ready too.
- **Firing.** Who fires first goes to a coin toss, then swaps game by game. On your turn, tap a square of their waters you haven't fired at. Everyone sees hit or miss, and when a ship goes down, which ship and where it lay. On a phone one grid fills the screen and a switch flips between their waters and your fleet; it follows the turn.
- With the shot timer on, the clock is per shot. When it runs out the game fires that shot for you, aiming as a normal CPU would. If the player whose turn it is isn't connected, the game fires for them after 8 seconds, shot by shot, until they're back. Placing has 90 seconds when the timer is on, and a player who is away for 20 seconds while placing goes in with the fleet they have. Against a CPU there's no clock at all, and the game waits for you however long you're gone.
- Reloading the page puts you back in your seat with your fleet and the shots so far, and the clock you had (reloading can't buy time). **Leave** mid-game gives the game to the other player.
- When the game ends, both fleets are shown. The host's **Play again** starts the next one straight away, with the other player firing first.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/depth-charge -- --port 5207  # http://localhost:5207/depth-charge/, with the Worker and Durable Object in workerd
npm test -w games/depth-charge                    # rules, CPU, game-flow, room and privacy tests (Node)
npm run typecheck -w games/depth-charge
npm run sim -w games/depth-charge                 # CPU against CPU, to measure the levels (SIM_GAMES=1000 for more games)
```

## Deploying

`npm run deploy -w games/depth-charge` builds it and deploys it to **https://warrick.games/depth-charge/**. The root README explains how the games share warrick.games. `localStorage` keys start with `dc.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /depth-charge/api/games            → allocate a code, initialize that room
   │   GET  /depth-charge/api/games/:code      → does the game exist?
   └─WS─ /depth-charge/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code**, built on the kit's `Room`: the game state, each player's secret token and the chat/event log live in its storage, and it talks to browsers over hibernatable WebSockets, so a game costs nothing between shots.
- **Nobody's fleet is in the game state.** The state goes to every socket, players and watchers alike, so it holds only what's public: for each seat the shots fired at its grid and the ships sunk on it, whose turn it is, who is ready. The fleets live in the room's memory and under their own storage key, written in the same write as the state, so a deploy mid-game resumes with the same fleets. Each player is sent their own fleet in a message of their own: when it's dealt, when they move a ship, and after every reconnect. Both fleets go into the state only when the game is over. `test/privacy.test.ts` plays whole games through the real room and checks every message every socket receives.
- **The rules are pure functions** in `src/shared/rules.ts`: whether a fleet is legal and the sentence that says why not (`placementError`), what a shot does (`fire`), and the two host options (`turnShots`, `shotsAfter`). The server checks everything with the same functions the client uses for its placement hints.
- **One alarm drives every timer:** the placing clock, the shot clock and the wait for a missing player (the kit's `@warrick/kit/worker/turns`), and a CPU's thinking time (0.9 seconds a shot). Timers pause when nobody is connected, and a game with no connections for 12 hours is deleted.
- **CPU players** run on the server and are given only the public record of the grid they fire at. Easy fires at random and follows up a hit only about a third of the time. Normal hunts on a checkerboard (a wider lattice once the Minnow is down), open water first, and works along a line of hits until the ship sinks. Hard counts, for every square, the ways the ships still afloat could lie over it, and fires at the likeliest; with a hit on the board it counts only the ways through that hit. All of them lay a random fleet. A shot takes well under a millisecond. Over 300 games a pairing (`npm run sim`), in the classic game Normal beat Easy 274–26, Hard beat Normal 189–111 and Hard beat Easy 288–12, and the order holds with Hit again and with Salvo. Firing first is worth a little in the classic game and a lot in Salvo (the first seat won 65% of evenly matched games), which is why it swaps every game.
- **The client is DOM, not canvas**: two grids of buttons, built once and updated in place, so every square is a tap target. Animations are CSS and timers; the boards in the state are always the latest, so a background tab just shows them.

### Layout

```
src/shared/    code used by both sides
  rules.ts       the grid, the fleet, placement (and why one isn't allowed), shots, the turn options
  ai.ts          CPU players
  protocol.ts    settings, game state and message types
src/worker/    index.ts (routes), room.ts (Durable Object: messages, the alarm, saving the fleets), game.ts (seats, placing, turns, timers, endings)
src/client/    main.ts (the game screen and its hooks into the shell), grid.ts (the two grids), placing.ts (moving and turning ships),
               audio.ts (sounds), attract.ts (the home screen's sonar)
test/          Vitest tests for the rules, the CPUs, the game flow and the placing moves; room.test.ts and privacy.test.ts run the real room
               (reloads, deploys, watchers, the CPU) through the kit's test harness; sim.ts and strength.sim.ts play CPU-only games
```

The room, lobby rules, router, socket, home/lobby/chat shell and base styles come from `@warrick/kit` (`../../packages/kit`).
