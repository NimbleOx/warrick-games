# Land Grab

A multiplayer, browser-based territory conquest game in real time, for up to 8 nations on one map of land and sea. Everyone starts as a small patch of land. Your people grow with your land, and you spend them to push your borders into unclaimed land and into your rivals, build cities, forts and ports, and make and break truces. There are no accounts: one person creates a game, shares the 5-character code (or the link), and everyone else joins with just a name. CPU nations fill the seats players don't, and on your own it's you against them.

It runs entirely on Cloudflare: a Worker serves the client and the API, and each game is one Durable Object that runs the match in real time.

**Status: not deployed yet.** It will be at https://warrick.games/land-grab/. Its hub card and sharing picture (`public/og.png`) come after its first deploy.

## Playing

- **Create game** gives you a code like `K7Q2M` and a link like `https://warrick.games/land-grab/g/K7Q2M`. Send either one to your friends. **Play solo** starts a match on your own against CPU nations.
- The host picks how long the battle lasts (5, 8 or 12 minutes), how many nations are on the map (2 to 8: CPU nations fill the seats players don't) and how good those CPU nations are (easy, normal or hard). The host can also add CPU players in the lobby, each at its own level.
- **Pick a spot.** A match opens with 15 seconds to tap where you start: any land at least 12 cells from everyone else's spot. You can move it until time is up; if you don't pick, you get a spot far from the others.
- **People.** Your people grow all the time, faster the more land you hold, and slower as you fill up towards your cap, which your land sets too. People you've sent out don't count, so spending them keeps you growing.
- **Attack.** Tap unclaimed land or a rival you share a border with, set the slider to the share of your people to send (5% to 100%), and attack. The attack spreads along the whole border and takes land for as long as it can pay for it: an unclaimed cell costs one person; a rival's cell costs more the more people they have for each cell they hold, and hills cost double. What's left goes home. If two nations attack each other, the attacks cancel out first.
- **Build**, on your own land, for people: a **city** (a higher cap and faster growth), a **fort** (your land around it costs 2.5 times as much to take), a **port** (on the coast: tap any shore across the water to send a boat there, which lands and attacks on from the beach; three boats at sea at most). Each one costs more the more of its kind you have. Take the land a building stands on and it's yours.
- **Truces.** Tap a rival and offer one. Under a truce neither side can attack the other. Either can break it: the other is warned, and it ends 10 seconds later.
- **Winning.** Hold 70% of the land and you win at once. Otherwise the most land when the clock runs out wins. The board shows every nation's share and people the whole time.
- **Knocked out?** You keep watching, with the whole map in view. When no player's nation is left, the match ends there.
- **Controls.** Drag to move the map, scroll or pinch to zoom (or the + and − buttons), tap to pick a target; tap it again (or Space or Enter) to attack. Keys 1 to 9 set the share to send to 10–90%, and 0 to 100%. Arrow keys or WASD move the map, `C`, `F` and `P` build on your selected land, Escape clears the selection.
- Reloading the page puts you back in your nation. If you drop out, your nation sits idle (it still grows and defends) until you're back. If you leave, a CPU takes it over. Anyone who joins mid-match watches and plays from the next one.

## Development

From the repo root, after `npm install` there:

```bash
npm run dev -w games/land-grab -- --port 5195  # http://localhost:5195/land-grab/, with the Worker and Durable Object in workerd
npm test -w games/land-grab                    # the map, rules, simulation, client sync, outlines, CPUs, and room tests (Node)
npm run typecheck -w games/land-grab
```

To try a two-player match in one browser, open the second player at `http://p2.localhost:5195/land-grab/` (another origin, so another player). Editing worker code restarts the Durable Object, which also shows what a deploy does to a match in progress: it comes back from the room's last save, a few seconds earlier.

In the console, `__lg.demo(nations, minutes)` plays a real match in the tab with no room: you're the first nation, an away player sits still in the second, and real CPU minds play the rest (`__lg.match` is the match, to give orders by hand); `__lg.stop()` ends it. `__lg.drop(count)` throws away the room's next frames, to watch the screen notice and resync. `__lg.frame(f)` applies a frame by hand, `__lg.tap(x, y)` taps a cell, and `__lg.view`, `__lg.app`, `__lg.shell`, `__lg.camera`, `__lg.renderer` and `__lg.attract` are the pieces of the screen.

**Tuning.** Every number of the rules is in `TUNE` (`src/shared/constants.ts`); the CPU nations' are in `STYLES` (`src/shared/ai.ts`). After changing either, run the measurements below again.

**CPU strength, starting spots and how matches go.** The tables below come from

```bash
MEASURE=300 npx vitest run test/measure.test.ts --silent=false -t strength   # in games/land-grab
```

with `-t` set to `strength`, `duels`, `spots`, `"flow normal"` or `"flow hard"` (no `-t` runs all five). `MEASURE` is the number of matches. Each takes 3 to 7 minutes on a laptop; they can run side by side.

Strength, over 300 matches of 3 easy, 3 normal and 2 hard CPU nations, seats shuffled:

| Level | Wins per nation | Mean final share | Knocked out |
| --- | --- | --- | --- |
| easy | 0% | 0.5% | 69% |
| normal | 16% | 18.1% | 20% |
| hard | 25% | 22.0% | 16% |

Duels on the full map, 200 each, seats swapped every other match:

| Duel | Stronger side wins | Median length |
| --- | --- | --- |
| hard vs normal | 98% | 4.8 min |
| normal vs easy | 100% | 3.4 min |
| hard vs easy | 100% | 3.0 min |

Easy is for learning against: among normal and hard nations it's swallowed. In a duel, where you start decides most of the land rush (an attack on unclaimed land spreads along the whole border and can't be aimed), and choosing the spot well is most of why hard beats normal.

How matches go, over 300 matches of eight CPU nations of one level, 8 minutes:

| | Eight normal | Eight hard |
| --- | --- | --- |
| Ended by | the clock 91%, holding 70% of the land 9% | the clock 79%, holding 70% 21% |
| Earliest wins by holding 70% (10th percentile) | minute 7.1 | minute 6.6 |
| Won by holding 70% before minute 4 | never | never |
| The leader's share at the end (median) | 42% | 52% |
| Leader at 30–55% when the clock decides | 77% | 63% |
| Unclaimed land gone (under 5% left) after | 1.9 min | 1.7 min |
| Nations left at 2 / 4 / 6 / 8 min | 8.0 / 8.0 / 7.3 / 6.5 | 8.0 / 7.8 / 6.8 / 5.7 |

Starting spots, over 300 matches of eight normal CPU nations. The seat itself is fair: every slot wins 10–15% of its matches and ends with 11.3–14.3% of the land (12.5% is even). By where a nation started (areas with at least 50 starts):

| Where it started | Starts | Wins | Mean final share | Against an even 12.5% | Knocked out |
| --- | --- | --- | --- | --- | --- |
| mainland, far west, north | 57 | 12% | 13.3% | 1.06× | 14% |
| mainland, far west, middle | 165 | 10% | 10.7% | 0.86× | 19% |
| mainland, west, north | 162 | 15% | 13.2% | 1.05× | 20% |
| mainland, west, middle | 414 | 16% | 12.0% | 0.96× | 21% |
| mainland, west, south | 143 | 18% | 13.8% | 1.10× | 18% |
| mainland, east, middle (by the neck) | 298 | 9% | 9.7% | 0.78× | 17% |
| mainland, far east, middle | 242 | 11% | 11.4% | 0.92× | 17% |
| north island | 299 | 11% | 12.3% | 0.99× | 12% |
| north-east island | 281 | 11% | 13.9% | 1.11× | 15% |
| south-east island | 305 | 11% | 14.9% | 1.19× | 14% |

Nowhere is a trap or a throne: every area is within about a fifth of even, and the weakest is the east end of the neck, with neighbours on both sides. An island start is a little safer and a little richer, and can't win without a port. The far south-west did best (1.55×) but on only 31 starts. The map's first version had a long ridge of hills down the west coast where a nation ended with half an even share and was knocked out 31% of the time; hills cost double in the land rush, so a ridge against a coast boxes a nation in. The hills were moved until the table read like this, which is the check to run after changing a map.

**Cost.** One tick of the match takes about 0.1 ms; seven CPU nations add about 0.12 ms to the average tick (one think is about 0.15 ms, and each thinks once or twice a second), so a room with seven normal CPU nations averages about 0.23 ms a tick, with the slowest battle tick under 3 ms. A tick has 100 ms. `MEASURE=1 npx vitest run test/game.test.ts -t speed --silent=false` times a room.

## Deploying

`npm run deploy -w games/land-grab` builds it and deploys it to **https://warrick.games/land-grab/**. The root README explains how the games share warrick.games. `localStorage` keys start with `lg.`.

## How it works

```
browser ──HTTP──▶ Worker ──▶ static assets (client)
   │                │
   │   POST /land-grab/api/games            → allocate a code, initialize that room
   │   GET  /land-grab/api/games/:code      → does the game exist?
   └─WS─ /land-grab/api/games/:code/ws ──▶ GameRoom Durable Object (one per code)
```

- **One Durable Object per game code.** It holds the lobby, who each nation is and the results, each player's secret token, and the chat/event log in storage, and talks to browsers over hibernatable WebSockets.
- **No logins.** Each browser keeps a random token in `localStorage`. The room maps tokens to players, which is how a reload or reconnect gets you your nation back.
- **The server runs the match.** While a match is on and someone is connected, the room steps it every 100 ms: the CPU nations think, then people grow, boats land and attacks take land. The loop stops when the match ends or everyone leaves, so idle games can hibernate. Match time is counted in ticks, so it pauses too.
- **The map is a grid** (Brackwater is 128 × 80 cells: sea, plain or hill), and each land cell has an owner. A tick's work is small: one pass over the grid finds every attack's front (the target's cells that touch the attacker's), and each attack takes some of its front, at random, weighted to cells it already surrounds. There's no pathfinding in the tick; a boat's route is found once, when it leaves.
- **Clients send orders** (`spawn`, `attack`, `boat`, `build`, `truce`). The rules' questions (what something costs, why an order isn't allowed) are pure functions shared by both sides (`rules.ts`), so the screen shows the same reason the server would refuse with.
- **Every tick the server sends one frame:** the cells that changed owner, each nation's people, the attacks under way, and, only when they change, the lists of boats, buildings, truces and starting spots. Never the whole grid. Every 50 ticks a frame carries a checksum of the grid; a mismatch, or a gap in tick numbers, makes the client ask for a fresh snapshot, which the room sends each connection once a second at most.
- **Snapshots** (the grid run-length encoded, and the lists) go out at a match's start, in the welcome when someone joins or reconnects, and on request.
- **A deploy doesn't lose the match.** The match lives in memory, and every 5 seconds of battle the room saves a snapshot of it, in the same write as its state. A deploy restarts every Durable Object; the first event after it brings the match back from that save, a few seconds earlier, with fresh CPU minds, and the log says so. A match that was still picking spots starts over.
- **The map is built, not sent.** A map is a few blobs of land, a neck, some cut-out bays and straits, and hill ridges, roughened with seeded noise and built the same way in the browser and the worker, so only its id crosses the wire. To add a map, add a `MapDef` to `MAP_DEFS`.
- **Borders flow.** The screen never draws the grid as squares. Each nation's land is traced into outlines (marching squares between cell centres), rounded, and drawn as closed curves, so two nations that share a border share one curve. Only nations whose land changed are traced again.
- **CPU nations** give the same orders a player can, through the same methods. Each thinks every 2 seconds (easy), 1 second (normal) or half a second (hard): it answers truce offers, attacks back whoever attacks it, offers or breaks a truce, builds one thing, sends a boat, keeps people going at unclaimed land, then attacks the neighbour where its people would take the most. It builds a port when there's no unclaimed land left to reach by land, a fort facing a stronger neighbour, and a city when nearly full. Easy builds no forts, never offers or breaks truces, and sails only to unclaimed land.

### Layout

```
src/shared/    code used by both sides
  maps.ts        map definitions and the builder (terrain, coasts, landmasses, waters)
  rules.ts       the rules' questions: caps, growth, costs, borders, why an order isn't allowed, where a boat lands
  sim.ts         Match: orders and one tick (growth, truces, boats, attacks, knockouts, the end), snapshots
  view.ts        MatchView: the client's copy of a match, from a snapshot and frames
  ai.ts          CPU nations, with each level's style in one table
  codec.ts       run-length encoding and the checksum
  constants.ts   tick rates and TUNE, every number of the rules
  protocol.ts    settings, game state, frames, snapshots and message types
src/worker/    index.ts (routes), room.ts (Durable Object: orders, resyncs, the tick loop, saving the match),
               game.ts (seats, the tick, leaving, restarts, results)
src/client/    main.ts (the game screen and its hooks into the shell), render.ts (the map), contours.ts (outlines),
               camera.ts (pan, zoom, taps), sfx.ts (sounds), attract.ts (home-screen CPU match), demo.ts (the dev aid's match)
test/          Vitest tests: the map, rules, simulation, client sync, outlines, CPUs, the game and the room;
               measure.test.ts for the tables above
```

The room, lobby rules, router, socket, home/lobby/chat shell, the Studio theme and build config come from `@warrick/kit` (`../../packages/kit`).
