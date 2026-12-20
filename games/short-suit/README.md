# Short Suit

A multiplayer, browser-based trick-taking card game after *Hearts*, set in a tailor's workshop. Four at the table, thirteen cards each. Every trick you take may carry points, and points are bad: each heart is 1 and the queen of spades is 13. Duck them, or take all 26 and hand them to everyone else. The lowest score wins. No accounts: one person creates a game and shares the 5-character code or the link, and CPUs take the seats nobody does.

It runs on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/short-suit/g/K7Q2M`. Send either one to your friends. **Play solo** (or `/short-suit/solo`) seats you against three CPUs straight away.
- There are always four seats. The host can add CPU players (easy, normal or hard), and on start the game fills every empty seat with a CPU at the level the host picked. Anyone past four, or who arrives mid-game, watches until the next game.
- The host picks the target (50 or 100 points) and the turn timer (off, 15, 30 or 45 seconds).
- **Passing.** Before each hand everyone picks three cards to hand over: to the left in hand 1, to the right in hand 2, across in hand 3, and nobody passes in hand 4 (a hold hand). Then round again. Tap three cards and press **Pass 3**. A pass is final once sent, and the cards you were passed are marked until your first play.
- **Playing.** Whoever holds the two of clubs leads it. Play goes clockwise, and you must follow the suit led if you can. The highest card of the suit led takes the trick, and its taker leads the next one. Tap a card to lift it and tap it again to play (or use the arrow keys and Enter).
- **Two limits.** You can't lead a heart until one has been played (unless hearts are all you hold), and you can't play a heart or the queen of spades on the first trick (unless point cards are all you hold). Cards you can't play are dimmed; tap one and the line under your hand says why.
- **Scoring.** Each heart you take is 1 point and the queen of spades is 13. Take all 26 in a hand and you've shot the moon: you score nothing and everyone else scores 26.
- The game ends after the hand in which someone reaches the target. The lowest score wins, and equal lowest scores share the win.
- After each hand the score sheet comes up. The next hand starts when everyone here presses **Ready**, or after 12 seconds.
- When your clock runs out, a normal CPU plays a card for you (choosing a pass gets twice the play clock). Reloading the page puts you back in your seat with your cards, and with the clock you had. If the player whose turn it is isn't connected, a CPU plays for them after 5 seconds; while passing, after about 10. **Leave** mid-game and a CPU takes your seat for the rest of the game.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/short-suit -- --port 5205  # http://localhost:5205/short-suit/, with the Worker and Durable Object in workerd
npm test -w games/short-suit                    # rules, CPU, privacy, game-flow, room and client tests (Node)
npm run typecheck -w games/short-suit
```

## Deploying

`npm run deploy -w games/short-suit` builds it and deploys it to **https://warrick.games/short-suit/**. The root README explains how the games share warrick.games. `localStorage` keys start with `sh.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /short-suit/api/games            → allocate a code, initialize that room
   │   GET  /short-suit/api/games/:code      → does the game exist?
   └─WS─ /short-suit/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code**, built on the kit's `Room`: the game state, each player's secret token and the chat/event log live in its storage, and it talks to browsers over hibernatable WebSockets, so a game costs nothing between moves. The game is saved after every move, so a deploy mid-hand picks up where it was, with the same cards.
- **Nobody's cards are in the game state.** Every socket gets the state, so it holds only public facts: card counts, the trick on the table, this hand's finished tricks, points and scores. The hand's cards, the passes being chosen and the cards each player was passed are the room's `live` state, which the kit doesn't save, so `GameRoom` saves them under a key of their own, in the same write as the state. Each player gets their own cards in a `hand` message after the deal, after the pass changes hands, after each card they play and after every hello. `test/privacy.test.ts` runs whole games and checks every message every socket receives: no seat ever hears a card that hasn't been played, except its own.
- **Cards are dealt only on the server**, from a seed drawn from the platform's secure random numbers.
- **A card is one number**, `suit * 13 + rank` (clubs, diamonds, spades, hearts; the two is rank 0), so sorting the numbers sorts a hand.
- **The rules are pure functions** in `src/shared/rules.ts`: the deal, the pass cycle and exchange, `playError` (why a card can't be played, in the words the player sees), who takes a trick, and scoring. The server, the client and the CPUs all call the same ones. The `Game` class in `src/worker/game.ts` is turns, timers, the log and who sees what.
- **A full trick stays on the table for 1.4 seconds** before its winner takes it, with nobody to play. The state then moves on by itself, so the client only animates what the state already says.
- **One alarm drives every timer:** the play clock, the pass clock, the wait for a missing player, CPU thinking time (0.5–1 second a card), the trick on show and the pause between hands. The play clock is the kit's (`@warrick/kit/worker/turns`). Timers pause when nobody is connected, and a game with no connections for 12 hours is deleted.
- **The table is DOM, not canvas**: cards are HTML and inline SVG drawn for this game, sized to fit a phone. A 13-card hand splits into two rows on a narrow screen so every card keeps at least 42 px to tap, and a play takes two taps (lift, then play) so a slip doesn't cost a trick. A card you play leaves your hand at once and comes back if the server refuses it (`pending.ts`).

### CPUs

- A CPU is given only what its seat may know: its own cards, the three cards it passed and was passed, the tricks played so far, and the scores.
- **Easy** is a beginner: it passes its three highest cards, ducks when it can, throws its highest card when it can't follow, remembers nothing, and plays a random legal card one time in five.
- **Normal** remembers every card played and who has shown out of a suit. It scores each legal card by the points it expects to take with it against how much the card is worth getting rid of, and picks its pass by scoring all 286 three-card passes. It also plays for a human whose clock has run out.
- **Hard** adds the cards it passed (it knows who holds them), seat-by-seat odds of who can still beat a card, and moon defence: when one other seat holds every point so far, it weighs taking a point to stop them by how likely the moon is.
- The levels were tuned and measured with CPU-only games (`test/sim.ts` plays them with the pure rules). Over 400 seat-rotated games to 100, a lone Hard wins 35% against three Normals, a lone Normal 52% against three Easy, and a lone Easy 8% against three Normals (a fair share is 25%). `test/ai.test.ts` plays a few hundred games on pinned seeds to keep easy < normal < hard, and checks that no seat is favoured.

### Layout

```
src/shared/    code used by both sides
  rules.ts       cards, the deal, passing, which cards may be played and why not, tricks, scoring
  ai.ts          CPU players
  constants.ts   seats and timings: CPU thinking, the waits for a missing player, the trick on show, the hand-end pause
  protocol.ts    settings, game state and message types
src/worker/    index.ts (routes), room.ts (Durable Object: messages, the alarm, saving the hands, retiring a leaver's token),
               game.ts (hands, passing, tricks, scoring, timers, who sees what)
src/client/    main.ts (the table, the hand, the score sheets and its hooks into the shell), view.ts (what to show, with no DOM:
               seats around you, the turn prompt, playable cards and why not, the score sheet), layout.ts (the hand's rows and
               tap widths), cards.ts (card faces and backs as SVG), pending.ts (a move waiting for the server), audio.ts (sounds),
               attract.ts (the home screen's cutting mat)
test/          Vitest tests for the rules, the CPUs, the game flow and the hidden cards, and room.test.ts, which runs the real
               room (reloads, restarts, the hands' storage) through the kit's test harness; sim.ts plays CPU-only games;
               client/ tests the client's pure parts
```

The room, lobby rules, router, socket, home/lobby/chat shell and base styles come from `@warrick/kit` (`../../packages/kit`).
