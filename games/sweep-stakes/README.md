# Sweep Stakes

A multiplayer, browser-based minesweeper race for up to 8 players. Everyone clears their own copy of the same minefield at the same time, every field can be solved by logic alone, and clearing cells charges up trouble to send at the others. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object that holds the mines and decides every dig.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/sweep-stakes/g/K7Q2M`. Send either one to your friends.
- The host picks how thick the mines are (light, normal or heavy: 12%, 15.5% or 19% of the cells) and who trouble goes to (anyone still digging, at random, or the leader: whoever has cleared the most, ties at random). The host can also add CPU players (easy, normal or hard).
- **Same field, same start.** Each round everyone gets the same minefield with the same opening already uncovered, and races to open every safe cell. The opening shows during the 3-second countdown; the boards unlock on GO.
- The usual rules: a number says how many mines touch that cell. Digging a cell with no mine beside it opens the cells around it, and so on. Flag the cells you know are mines. Click an open number whose flags add up to it to open the rest around it (a chord).
- **No guessing, ever.** Every field is checked before the round starts: from the opening, each safe cell can be proved safe from what's showing (with the mine count). If you're stuck, there's a deduction you haven't seen yet.
- **Mines freeze you.** Hitting a mine doesn't knock you out. Your board freezes for 3 seconds the first time, then 5, 7, 9 and 11 (and 11 after that), and the mine stays marked: it counts as a flag from then on. A chord that digs several mines at once is one hit.
- **The meter.** Every cell you open for the first time charges your trouble meter. It fills after 18% of the board's safe cells (on normal mines: 17, 26 and 36 cells in rounds 1, 2 and 3). When it's full it sends trouble to a rival by itself, and keeps what's left over. The opening doesn't count, and nor does digging rubble again. With nobody left to send to, it waits full. Once you've cleared the board, your meter stops.
- **Trouble** comes in three kinds, picked at random among those that apply (fog and cave-ins twice as often as the magpie):
  - **Fog** rolls over a patch of your board, about half its width and height (5 × 7 cells in round 1, 6 × 8 in round 2, 7 × 10 in round 3), for 7 seconds. You can't read the cells under it, but you can still dig and flag there.
  - **Cave-in**: the open cells in a 3 × 3 square, centred on one of your open numbers, turn to rubble. Rubble is known to be safe and can't be flagged, but it counts as uncleared until you dig it again (a click, or a chord), and digging it doesn't charge the meter. It needs you to have at least 6 open numbers.
  - **Magpie** takes up to 4 of your flags (marked mines stay). It needs you to have at least 2 flags down.
  - When trouble lands on you, a banner says what it was and who sent it. Everyone else sees a flash on your small board and a line in the feed.
- **Rivals' boards are progress only.** Beside your board, each rival's board shows small, filling in with their colour as they clear it, with their meter, their freeze and their place. It doesn't show their real cells: everyone has the same field, so anyone's opened cells would be the answers to yours. The small board fills in a fixed scrambled order that has nothing to do with where they've dug.
- **The 15-second countdown.** The first player to clear the board starts a 15-second countdown for everyone else; the round ends when it runs out, or sooner if everyone still playing has finished. A round nobody finishes ends by itself after 3 minutes in round 1, 4½ in round 2 and 6 in round 3.
- **Points.** Each round you score the share of the safe cells open on your board at the end (the opening included), out of 100, plus a bonus for finishing: 100 for 1st, 60 for 2nd, 40 for 3rd and 25 for anyone after that. Finishers rank in the order they finished; everyone else after them, by cells cleared, then fewer mines hit.
- **Three rounds on growing boards**, highest total wins (a tie at the top wins nobody). Between rounds the standings show for 9 seconds, then the next round starts by itself.

  | Round | Board | Light | Normal | Heavy | Ends by itself after |
  | --- | --- | --- | --- | --- | --- |
  | 1 | 9 × 12 | 13 mines | 17 mines | 21 mines | 3 minutes |
  | 2 | 11 × 15 | 20 mines | 26 mines | 31 mines | 4½ minutes |
  | 3 | 13 × 18 | 28 mines | 36 mines | 44 mines | 6 minutes |

- When the round ends your board shows where the mines were (and crosses out wrong flags) for a moment before the standings cover it: place, time or share cleared, mines hit, trouble sent and points. **See the board** (or Esc) puts the standings away; **Standings** brings them back. After round 3 the host can **Play again** with the same players or go **Back to lobby**.
- **Solo.** On your own in the lobby, the start button says **Play solo**: you race an easy, a normal and a hard CPU over the usual three rounds, and trouble goes both ways. Play again keeps the same rivals; back in the lobby they're gone. Add a CPU or invite a friend and it's a match again.
- **Controls.**
  - Mouse: left click digs (on release, so you can drag off a cell to change your mind), right click puts a flag on or takes it off, and a left (or middle) click on an open number chords.
  - Phone: tap digs, a long press flags (or unflags), and a tap on a number chords.
  - **Flag mode** (the button under your board, or `F` on a keyboard) swaps them: a tap or left click flags, and a long press or right click digs. The board's frame turns your colour, with little pennants in the corners, while it's on.
  - A move while you're frozen or before GO doesn't go through: the freeze or the countdown pulses to say why.
- The HUD shows the round, the mines left (mines less your flags and marked mines: it goes below zero if you over-flag), the clock, your points, the share you've cleared and your meter.
- Reloading the page puts you back on your own board. If you lose your connection your board just waits for you. **Leave** takes you out of the match for good. If everyone but the CPUs leaves, the match is called off. Players who arrive mid-match watch until the next one.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/sweep-stakes -- --port 5196  # http://localhost:5196/sweep-stakes/, with the Worker and Durable Object in workerd
npm test -w games/sweep-stakes                    # board, solver, generator, round, game-flow, room, model and sync tests (Node)
npm run typecheck -w games/sweep-stakes
npm run sim -w games/sweep-stakes                 # CPU-only matches, to measure the levels (SIM_MATCHES=100 for fewer)
```

While the dev server is running, saving a file under `src/worker` or `src/shared` reloads the Worker, and a round already under way can go on ticking in the old copy beside the new one: the log doubles up and boards get messages from both. It only happens in dev. Start a new room after such a save.

## Deploying

It isn't deployed yet. `npm run deploy -w games/sweep-stakes` builds it and deploys it to **https://warrick.games/sweep-stakes/** (the route `warrick.games/sweep-stakes*`, through `cf deploy`). The root README explains how the games share warrick.games. `localStorage` keys start with `ss.`.

After its first deploy, as the root README's steps 6 and 7 say: give it a live card in `hub/public/index.html` (with the Solo button, since it has solo play) and an icon in `hub/public/icons/`, and deploy the hub; then draw its sharing card with `npm run share-cards`, which writes `public/og.png`. Its `index.html` already has the `og:` and `twitter:card` tags that point at it.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /sweep-stakes/api/games            → allocate a code, initialize that room
   │   GET  /sweep-stakes/api/games/:code      → does the game exist?
   └─WS─ /sweep-stakes/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **The Durable Object is the authority.** It holds the lobby, tokens and chat in storage, and the round in memory: the field and every player's board. Every dig, chord and flag goes to it, and it decides what opens, runs the freezes, the meters and the trouble, moves the CPUs and keeps the round's clocks. While a match is on and someone is connected, a 100 ms loop drives the CPUs, the clocks and the gap between rounds; it stops between matches so the object can hibernate.
- **The mines never reach a browser before the round is over.** Everyone has the same field, so one player's opened cells are everyone's answers. So:
  - The game state (`GameState`) is saved and sent to everyone whole, so it carries no cells, no mines and no field seeds: only players, scores and the standings.
  - What everyone gets about the round carries counts, never cells. The round's snapshot (`RoundSnap`) has the board's size, the mine count, the meter, the clocks, each board's progress (cells cleared, flags, hits, meter, freeze, place) and the opening, which is the same for everyone and so public. The ops in each frame say that a board made progress, hit a mine, sent trouble to whom, finished, or left. The round's last op, "over", carries the mines.
  - Cell positions go only to the board's own player, as direct messages: `board` (their whole board and any fog on it), `d` (what one of their digs opened, with the numbers, and any mine it hit) and `hit` (trouble that landed on them, and where).
  - That's also why rivals' small boards fill in a scrambled order of their own, and why a cave-in's flash on a rival's board is drawn in its middle, not where it fell.
- **A click feels instant though the server decides.** The browser can't work out what a dig opens: it doesn't know the numbers. So it shows the cell (or the cells around a chord) as being dug at once, with the dig sound, and sends the move. The server answers every dig and chord with exactly one `d`, even when nothing came of it, so nothing stays pending; a refused one shakes the board. Flags go on and off at once, and the server only answers a flag it refuses, with the player's whole board. A test plays whole rounds and checks the browser's model of the board against the server's after every message.
- **Fields are solvable by logic alone.** `generate` in `src/shared/gen.ts` picks a start near the middle, lays the mines at random off it and its neighbours (the best of 6 layouts for an opening of about 15% of the safe cells), then has the solver (`src/shared/solver.ts`) play it. The solver plays as a person would: it knows the size, the mine count and the numbers it has opened, and only asks for a cell's number once it has proved the cell safe. It deduces in layers, cheapest first: one number on its own, two overlapping numbers, then every placement of mines on each connected part of the edge, put together with the total mine count. Where it gets stuck, the generator moves a mine from the stuck edge to covered ground nobody can see yet and plays it again from the start; after 60 repairs it starts over on a fresh layout. A field whose opening has grown past 30% is laid again. A field is only returned once the solver has cleared it, and the order it opened the cells in becomes the field's `order`. There's no fallback: after 500 layouts it throws (the most any measured field took was 15).
- **How that's proved.** `test/gen.test.ts` doesn't trust the solver: for every board and density it replays fields down their `order` using the grid code alone, and checks each cell with its own brute-force search that no placement of the mines fits what's showing with a mine on that cell. `test/solver.test.ts` checks each layer of deduction on hand-made positions, that it refuses a 50/50, and that it never opens a mine on random layouts.
- **What it costs.** A field is made when its round starts, on the Durable Object. Measured on Node on a laptop, 300 pinned seeds per board and density, with no failures (ms per field):

  | Board | Mines | Mean | p95 | Worst |
  | --- | --- | --- | --- | --- |
  | 9 × 12 | light | 0.37 | 1.0 | 5.7 |
  | 9 × 12 | normal | 0.46 | 2.9 | 9.1 |
  | 9 × 12 | heavy | 0.80 | 4.3 | 10.6 |
  | 11 × 15 | light | 0.39 | 0.6 | 8.7 |
  | 11 × 15 | normal | 0.86 | 6.0 | 13.0 |
  | 11 × 15 | heavy | 1.38 | 8.0 | 23.0 |
  | 13 × 18 | light | 0.63 | 1.0 | 16.5 |
  | 13 × 18 | normal | 1.26 | 10.7 | 21.5 |
  | 13 × 18 | heavy | 2.49 | 14.5 | 50.1 |

- **CPU players** never guess and never flag. Each move opens one cell a logical player could: rubble first, then the nearest cell that a single number on their board gives away, and failing that the next cell of the field's `order`, which counts as a move that took thought. What sets the levels apart is time and mistakes: a pace, more time for a far cell, a bigger board, a move that took thought or a cell under fog, the odd pause, a form for the round, and how often a move slips onto a mine beside the cell they meant, as a misclick would. Those numbers are one table, `CPU_STYLES` in `src/shared/ai.ts`. The same freezes, meter and trouble apply to them as to anyone; a frozen CPU waits out its freeze before it counts to its next move, and which CPU moves first rotates each tick so no seat wins the ties.
- **How strong the CPUs are.** `npm run sim` plays CPU-only matches with the real generator, rounds and scoring on a fake clock, 300 to a line-up (`SIM_MATCHES`): each level alone, the solo line-up, four of a level for seat balance, mixes, eight at once, the leader aim, and light and heavy mines (`SIM_ONLY` picks line-ups by name, `SIM_MINES` the density, `SIM_STYLES` tries other numbers). The same settings always print the same numbers. Measured at 300 matches a line-up, normal mines:

  | Level | Clears round 1 / 2 / 3 alone (median) | Solo line-up: wins the match | Mean points | Mines hit a round |
  | --- | --- | --- | --- | --- |
  | Easy | 77 s / 124 s / 176 s | 0% | 192 | 1.2 |
  | Normal | 47 s / 72 s / 101 s | 13% | 360 | 0.8 |
  | Hard | 35 s / 53 s / 73 s | 87% | 539 | 0.5 |

  Four of a level win 22% to 28% each by seat at 300 matches (25% each over 2,000, measured when the first mover was made to rotate). Hard wins the solo line-up 87% on light mines and 88% on heavy. A player is sent about 3 lots of trouble a round, and a cave-in costs about 6 cells. With eight players rounds last a median 44, 58 and 76 seconds, and no round in any line-up reached its cap.
- **Reconnects and restarts.** A player who reconnects gets the round's snapshot in the welcome, then their own board as a direct message. A deploy restarts every Durable Object and the round in memory is lost: the first player to reconnect (or the next tick) starts that round over on a new field, with an 8-second countdown so everyone has time to get back, and the log says so. Points from earlier rounds are in the saved state and stand. Between rounds the next round's start time is saved, so the match carries on.

### Layout

```
src/shared/    code used by both sides
  constants.ts   every number: boards, densities, timings, freezes, the meter, trouble, points
  protocol.ts    settings, game state, the round's snapshot, ops and every message
  grid.ts        the Field type, neighbours, numbers, the spread from a cell, the opening
  solver.ts      the logic-only solver
  gen.ts         the field generator
  board.ts       one player's board over a field (server only: it holds the mines)
  scoring.ts     a round's places and points
  ai.ts          the CPUs: which cell, how long each move takes and how often it slips, by level
src/worker/    index.ts (routes), room.ts (Durable Object: messages, the tick loop, the welcome),
               game.ts (the match: rounds, standings, players leaving, restarts),
               round.ts (one round: digs, freezes, the meter and trouble, CPUs, the clocks),
               api.ts (what a round gives the game)
src/client/    main.ts (the game screen, HUD, rivals, results and its hooks into the shell),
               model.ts (the round as this browser knows it, and the messages applied to it),
               render.ts (canvas: our board, rivals' small boards), input.ts (mouse and touch),
               audio.ts (sounds), attract.ts (home-screen demo: little boards solving real fields)
test/          Vitest tests (Node):
  board.test.ts    digs, spread, flags, chords, rubble and clearing, on hand-drawn fields
  solver.test.ts   each layer of deduction, refusing guesses, soundness on random layouts
  gen.test.ts      field shape, the brute-force proof that no field needs a guess, cost
  round.test.ts    one answer per dig, progress, freezes, the meter and trouble, finishing and
                   ending, the rate limit, CPUs, CPU-only rounds and replaying a seed exactly
  game.test.ts     the match with a fake round: starting, solo, standings, ties, leaving,
                   restarts, and the mines never in the state
  room.test.ts     the real room through the kit's harness: what each socket sees, reconnects,
                   restarts, solo
  model.test.ts    the browser's model and each message applied to it
  ai.test.ts       the CPUs' times and slips in order by level, and the cell they pick is never a mine
  sync.test.ts     a scripted player against CPUs: the browser's board matches the server's throughout
  fields.ts        hand-drawn and seeded fields for the tests
  sim.ts, cpu.sim.ts   CPU-only matches for `npm run sim`
```

The room, lobby rules, router, socket, home/lobby/chat shell and base styles come from `@warrick/kit` (`../../packages/kit`).
