# Hot Streak

A multiplayer, browser-based push-your-luck dice game after *Farkle*. Roll six dice, set aside the ones that score, then choose: bank the points, or roll what's left for more. A roll with nothing that scores is a bust, and the whole turn's points are gone. Score with all six dice and they all come back: that's a hot streak. 2 to 8 players, no accounts: one person creates a game and shares the 5-character code or the link.

It runs on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/hot-streak/g/K7Q2M`. Send either one to your friends.
- The host picks the target (5,000 or 10,000), the opening score (off, or 500 to get on the board) and the turn timer (off, 15, 30 or 45 seconds), and can add CPU players (easy, normal or hard).
- On your turn, **Roll**. Tap the dice you want to set aside: at least one, and every die you set aside has to score. The table shows what your selection is worth before you commit. Then **Bank** to add the turn's points to your score, or **Roll** the dice that are left.
- **Scoring**, counted within one roll:

  | Dice | Points |
  | --- | --- |
  | A 1 | 100 |
  | A 5 | 50 |
  | Three of a kind | 100 × the face (three 1s: 1,000) |
  | Four, five, six of a kind | double, double again, and again |
  | Straight, 1 to 6 | 1,500 |
  | Three pairs | 1,500 |

  Four of a kind with a pair counts as three pairs. The **Scoring** button on the table shows this at any time.
- **Bust**: a roll with nothing that scores ends your turn and loses everything you'd set aside in it.
- **Hot streak**: when all six dice have scored, you get all six back and can roll again with the turn's points still riding, or bank.
- With an **opening score** of 500, your first bank has to be a turn worth at least 500. Until then you roll on.
- The first player to bank the target starts the **final round**: everyone else gets one more turn. The highest score wins, and a tie goes to whoever got there first, so you have to beat the leader, not match them.
- Everyone watches every turn live: the roll, the dice being chosen, the points at risk.
- The clock is for each decision. When it runs out, the game banks for you: it takes the most points on the table and banks them (under the opening score it has to roll on). If the player whose turn it is isn't connected, the game does the same after 5 seconds. Reloading the page puts you back in your seat, with the turn as it was and the clock you had. **Leave** mid-game and your score stands but your seat is skipped. Anyone who joins mid-game watches until the next game.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/hot-streak -- --port 5206  # http://localhost:5206/hot-streak/, with the Worker and Durable Object in workerd
npm test -w games/hot-streak                    # rules, CPU, game-flow, room and client tests (Node)
npm run typecheck -w games/hot-streak
```

## Deploying

`npm run deploy -w games/hot-streak` builds it and deploys it to **https://warrick.games/hot-streak/**. The root README explains how the games share warrick.games. `localStorage` keys start with `hs.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /hot-streak/api/games            → allocate a code, initialize that room
   │   GET  /hot-streak/api/games/:code      → does the game exist?
   └─WS─ /hot-streak/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code**, built on the kit's `Room`: the game state, each player's secret token and the chat/event log live in its storage, and it talks to browsers over hibernatable WebSockets, so a game costs nothing between moves. The game is saved after every move, so a deploy mid-turn picks up where it was.
- **A move says which throw it's about.** `roll`, `bank` and `pick` carry the turn and throw their sender was looking at, and the room drops one that arrives after the dice have changed, so a retry or a second tab can't act on the wrong dice.
- **The whole turn is public.** `s.turn` holds the roll, the dice the player has selected (sent on every tap, so the table watches the choice being made), what's set aside, and the points at risk. Every socket gets it, which is what makes other players' turns worth watching, and why a reload needs nothing more than the state.
- **Dice are rolled only on the server**, from a seeded generator whose state stays in the room's memory and is never sent: whoever knew it would know the next roll. After a restart the room seeds a new one.
- **The rules are pure functions** in `src/shared/rules.ts`: what a selection scores, which selections are legal, when a roll is a bust, when a turn may be banked. The server checks a move with the same functions the client uses to label the buttons, so the number on **Bank** is the number that's scored.
- **Nothing waits on an animation.** A throw carries its server time; clients tumble the dice for 0.9 seconds from then on timers, and snap to the result if they're late. The server's pauses after a bust (2.8 s) and a bank (1.8 s) are its own timers.
- **One alarm drives every timer:** the turn clock, the 5-second wait for a missing player, each step of a CPU's turn, and the pauses after a bust or a bank. The turn clock is the kit's (`@warrick/kit/worker/turns`). Timers pause when nobody is connected, and a game with no connections for 12 hours is deleted.
- **The table is DOM, not canvas**: dice, buttons and text, sized to fit a phone.

### CPUs

- The three levels differ in how much risk they take. **Easy** is timid: it banks as soon as a turn is worth 150. **Normal** is bold: it won't bank under 400 however few dice it has left, and busts on about four turns in ten. **Hard** plays the odds: it knows the exact value of every position, so it knows when to bank and when keeping fewer dice is worth more, and near the end it plays for its chance of winning, not for points. On its last turn of the final round, every level rolls on until it's ahead.
- The levels were measured with CPU-only games (`test/sim.ts` plays them with the pure rules), 4,000 games a number:

  | Target / opening | Normal beats easy | Hard beats normal | Hard beats easy | A seat's share at a table of four: easy / normal / hard |
  | --- | --- | --- | --- | --- |
  | 5,000 / off | 59.0% | 59.1% | 69.7% | 13.7% / 25.3% / 35.7% |
  | 5,000 / 500 | 59.3% | 60.4% | 69.5% | 14.9% / 25.4% / 34.3% |
  | 10,000 / off | 63.0% | 64.6% | 77.9% | 9.7% / 24.2% / 41.9% |
  | 10,000 / 500 | 63.0% | 62.6% | 76.5% | 10.3% / 24.2% / 41.3% |

  The table of four is easy, normal, hard, normal, rotated each game. A turn averages about 458 points for easy, 524 for normal and 591 for hard, and a heads-up game to 5,000 takes about 16 to 21 turns between the two seats. Throwing first wins 52–54% of heads-up games between equals; seats are shuffled each game.
- `test/ai.test.ts` pins seeds and checks that easy < normal < hard over 300 games a pairing, with every combination of the options.

### Layout

```
src/shared/    code used by both sides
  rules.ts       scoring, legal selections, busts, banking, the game's own move for an absent player
  ai.ts          CPU players
  constants.ts   the dice count and timings: the tumble, the pauses, CPU steps, the wait for a missing player
  protocol.ts    settings, game state and message types
src/worker/    index.ts (routes), room.ts (Durable Object: messages and the alarm),
               game.ts (turns, throws, banking, the final round, timers)
src/client/    main.ts (the table, the controls and its hooks into the shell), select.ts (tapping dice into legal
               selections), view.ts (what a throw in the air may show), pending.ts (a move waiting for the server),
               text.ts (labels), dice.ts (dice as SVG), audio.ts (sounds), attract.ts (the home screen's dice)
test/          Vitest tests for the rules, the CPUs, the game flow and the client's selection logic, and room.test.ts,
               which runs the real room (reloads, restarts, whole games) through the kit's test harness; sim.ts plays CPU-only games
```

The room, lobby rules, router, socket, home/lobby/chat shell and base styles come from `@warrick/kit` (`../../packages/kit`).
