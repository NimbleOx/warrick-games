# Land Grab

A real-time territory conquest game on one map of land and sea. Every nation starts as a small patch of land; its people grow with its land, and it spends them to push its borders into unclaimed land and into its rivals. It's a Studio game (the kit's Studio theme, smooth art: borders that flow across the map), for 2 to 8 nations, with CPU nations filling the seats players don't.

Read `README.md` for how it plays, how it's built and how to run it; this file is the rules and design the code keeps to, and the API the screen and the CPU nations build on.

It's an original game: its own name, map, art and buildings. It takes its genre's idea (borders that spread as numbers push on them) and nothing from any game's look or content. It's unlike our own games too: Dice Dominion is turn-based dice, Turf War is drawing loops, Base Jump is units moving along roads. Here nothing moves on the land: borders do.

## Rules for v1

- **Nations.** 1–8 players online, each on their own device. A match always has at least two nations: the host's `nations` setting (2–8, default 8) says how many, and CPU nations (named from `NATION_NAMES`, at the `cpu` setting's level) fill the seats players don't. One player on their own plays **solo** against CPU nations (the start button reads "Play solo"). CPU players the host adds in the lobby take seats like anyone, each at its own level.
- **Picking a spot.** A match opens with 15 seconds (`PICK_TICKS`) in which every nation picks a starting spot: any land cell at least `spawnGap` cells from every other spot, on a landmass of at least `minSpawnRegion` cells. You can move your spot until time is up. Everyone sees every spot as it's picked. Once every nation has one, the battle starts 3 seconds later; a nation without one when time is up gets one far from the others. Each nation then gets every land cell within `startRadius` of its spot, and `startPop` people.
- **People.** A nation's people grow every tick: `(growBase + growPerCell × cells) × (1 − people / cap)` a second, so faster the more land it holds, slowing as it fills. Its cap is `capBase + capPerCell × cells` (plus its cities'). People sent out (attacks, boats) no longer count, so a nation that keeps spending keeps growing. Over the cap (after losing land), the excess drains away.
- **Attacks.** Pick a neighbour (unclaimed land, or a rival you share a border with) and send a share of your people at it, 5% to 100%, set by a slider. The attack spreads across the whole shared border, taking cells as long as it can pay for them. An unclaimed cell costs `neutralCost`. A rival's cell costs `enemyBase + defK ×` their people per cell (`enemyBase` is no less than `neutralCost`, so a rival's land is never cheaper than unclaimed land), and they lose their people per cell with it (so their people per cell stays the same as they shrink). Hills cost `hillMult` times more. When the attack can't pay for any cell on its front, or has no front left, what's left of it goes home. Sending more at a target you're already attacking adds to that attack. Two nations attacking each other cancel out, one for one, before either takes land.
- **Buildings**, bought with people and placed on your own land, at least `buildGap` cells from any other building. Each costs more the more of its kind you have.
  - **City:** raises your cap by `city.cap` and grows people like `city.growCells` extra cells.
  - **Fort:** your cells within `fortRadius` of it cost `fortMult` times more to take.
  - **Port:** on a coastal cell. With a port you can send a boat to any coast on the same water: aim it at a cell, and it lands on the nearest reachable coast (within `landReach`) held by whoever holds that cell. On landing it takes that cell if it can pay for it and attacks on from there; if it can't, it's beaten off and lost. At most `maxBoats` at sea per nation.
  - A building goes with its cell: take the cell and it's yours.
- **Truces.** Offer one to another nation; they have 20 seconds to agree (`offerTicks`). An offer that's turned down, taken back or runs out can't be made again for 15 seconds (`reofferTicks`; the list of truces keeps it as a `cool` entry until then, which is not a truce). Under a truce neither can attack the other or land on them, and attacks between them stop (the people go home). Either side can break it: the other is warned, and it's over 10 seconds later (`breakTicks`). Everyone can see who has a truce with whom.
- **Winning.** A match lasts 8 minutes by default (5, 8 or 12). Hold 70% of the land (`WIN_SHARE`) and you win at once. Otherwise whoever holds the most land when the clock runs out wins (then the most people). The last nation standing wins too.
- **Knocked out.** A nation with no land is out: its attacks and boats are gone. A knocked-out player keeps watching, with the whole map in view (everyone always sees the whole map: there's no fog). When no player's nation is left, the match ends there.
- **Leaving and dropping.** A player who leaves mid-match hands their nation to a CPU. One who drops out keeps it: it sits idle (it still grows and defends) until they're back. Anyone who joins mid-match watches, and plays from the next match. If everyone goes, the match waits (time is counted in ticks, and the room only ticks with someone connected).
- **Every limit shows.** Whatever stops an order says why, on the control itself and not only as a toast: no shared border, a truce, too few people, a port that isn't on the coast, too close to another building, three boats out already, nothing reachable by sea.
- **Mouse and touch.** Drag to pan, wheel or pinch to zoom, tap to pick a target.
- **Not in v1:** recalling an attack, alliances and teams, fog of war, more maps, a map editor, trading people. Design so they can be added.

## Design notes

### The map (`src/shared/maps.ts`)

- A grid of cells (Brackwater is 128 × 80): sea, plain or hill. A cell is its row-major index. The two cells along every edge are sea, so a land cell's four neighbours are always on the map.
- A map is written as blobs of land roughened by seeded noise, thin `bridges` laid over them, `sea` cut back out (bays and the straits that make islands), and `hills` in broken ridges (`MapDef`), and built the same way in the browser and the worker (only + − × ÷ and `Math.floor`), so only its id crosses the wire. `GameMap` also has `coast`, `region` (landmasses) and `water` (bodies of water). To add a map, add a `MapDef`; the `map` setting reads the list. After changing a map, run the `spots` measurement (README): where a nation starts must not decide the match. Long ridges of hills against a coast make a trap (hills cost double in the land rush).

### The simulation (`src/shared/sim.ts`, `src/shared/rules.ts`)

- The room's Durable Object runs it and is the authority. 10 ticks a second. Everything a match is lives in a `Match`; `Match.step()` runs one tick and returns the `Frame` of what changed.
- **All numbers are in `TUNE`** (`src/shared/constants.ts`). Change the game there.
- **Work per tick is small and bounded:** people grow (8 nations), then one pass over the grid finds every attack's front (the target's cells that touch the attacker's), then each attack takes some of its front. No pathfinding in the tick; a boat's route is found once when it leaves (one flood over the sea).
- **Randomness:** which front cells an attack takes each tick is random (weighted to cells the attacker already surrounds, which keeps fronts rounded). The match has its own seeded generator, so a test can pin it.
- **`rules.ts`** holds the questions both sides ask, as pure functions of a `World` (what the `Match` and the client's `MatchView` both are): what a nation's cap and growth are, what a cell or a building costs, who borders whom, why an order isn't allowed (`attackError`, `buildError`, `boatLanding`, …: null, or the reason as a sentence for the player). The server refuses with the same sentence the screen shows.

### Over the network

- **Client to room:** `spawn`, `attack`, `boat`, `build`, `truce` (see `ClientMsg`). An order the rules refuse comes back as an `error` with the reason.
- **Room to client:** one `Frame` a tick (10 a second): the cells that changed owner (grouped by new owner), each nation's people, the attacks under way, and, only on the ticks they change, the whole lists of boats, buildings, truces and spots, the stage, and the tick's events. Never the whole grid. A typical frame is a few hundred bytes.
- **Snapshots** (`Snapshot`: the owner grid run-length encoded, and the lists) go in the welcome, at a match's start, and on `resync`. A client asks for one when a frame's tick isn't the next one or a checksum (`h`, every 50 ticks) doesn't match; the room answers each socket once a second at most.
- **The match lives in memory** (the kit's `live`) and the room saves a snapshot of it every 5 seconds of battle (`SAVE_EVERY`), in the same write as the state. A restart (every deploy) brings the match back from that, a few seconds earlier, with fresh CPU minds; with nothing saved (it was still picking spots), the match starts over with the same seats. Either way the match is marked (`Live.back`) and the next hello or tick logs it once and sends everyone a snapshot, so a wake from hibernation recovers too. The save is cleared only when the phase leaves `playing`, never because the match isn't in memory.
- **One ticking instance per room.** The dev server, when worker code is edited, makes a new room instance on the same `ctx` and leaves the old one's timers running. The room keeps the newest instance for each `ctx` on `globalThis` and an older one stops ticking (`wantsLoop`), or two copies of the match would both send frames and save.
- `GameState` (saved, and sent whole when it changes) holds only the lobby, `round`, `seats` (who each nation is) and `results`. Nothing in it changes during a tick: a tick only queues a frame.

### CPU nations (`src/shared/ai.ts`)

- A CPU reads the `Match` and gives the same orders a player can, through the same methods; nothing else. `newBrain(level, seed)` makes its mind and `think(match, slot, brain)` is called for it every tick, just before the match steps; it returns at once except on its own thinking ticks (every 2 s for easy, 1 s for normal, 0.5 s for hard, staggered by its seed). One think is about one pass over the grid.
- They pick a spot with room around it; rush unclaimed land early; then attack the neighbour where their people would take the most; answer an attack by attacking back; build cities when nearly full, forts against a stronger neighbour, a port when there's nowhere left to go by land; offer, take and break truces (rarely: a player mustn't be spammed with offers).
- Every difference between the levels is a number in `STYLES`. A CPU never gives an order the rules refuse (a test counts them: zero over whole matches).
- Tests on CPUs pin the seed or check what holds whoever wins (`test/cpu-match.ts` plays a whole CPU match the way the room does). Strength, starting spots and how matches go are measured over a few hundred CPU-only matches (`MEASURE=300`, `test/measure.test.ts`), never one; run them again after changing `TUNE`, `STYLES` or a map, and update the README's tables.
- What a default match should be like, and what `TUNE` is set for: unclaimed land gone by about minute 2, most matches decided by the clock, the leader then holding 30–55%, nobody winning by 70% before minute 4.

### The screen (`src/client/`)

- The Studio theme (`@warrick/kit/style-studio.css`, Nunito). The map fills the screen under a floating HUD.
- **Borders flow.** The grid is never drawn as squares. Each nation's land is traced into outlines (marching squares between cell centres, `contours.ts`) and drawn as closed smooth curves; so is the land itself and the hills. Only nations whose land changed are traced again.
- Drawing waits on nothing: frames are applied as they arrive, and the HUD is updated then, not on animation frames (a hidden tab has none). The render loop only draws.
- Buttons on the game screen are blurred after a click, so keys go back to the game; a focused button owns Space and Enter.

## API for the screen and the CPU nations

Types are in `src/shared/protocol.ts`. `NONE` (255) is "nobody": an unowned cell, or unclaimed land as a target.

### `World` (both `Match` and `MatchView`)

`map`, `n` (tick), `stage` (`pick` → `battle` → `over`), `pickEnd`, `endTick`, `winner`, `reason`, `owner` (a slot or `NONE` per cell), `nations` (`spawn`, `cells`, `pop`, `alive`, `out`), `buildings`, `attacks`, `boats`, `truces`.

### `rules.ts`: pure functions of a `World`

- `capOf(w, slot)`, `growthOf(w, slot)` (people a second, now), `densityOf(w, slot)` (people per cell).
- `countOf(w, slot, kind)`, `buildCost(w, slot, kind)`.
- `truceOf(w, a, b)` (the entry between two nations, if any: an `offer`, a truce that's `on` or `ending`, or a `cool` one that only stops the asker asking again), `atPeace(w, a, b)` (a truce that's on or ending).
- `borders(w, slot)`: an array of `MAX_NATIONS + 1` counts, how many cell sides `slot` shares with each nation, and at index `MAX_NATIONS` with unclaimed land.
- `fortCover(w)`: a `Uint8Array`, per cell a bit for each nation with a fort in reach. `cellCost(w, cell, cover)`: what taking that cell from whoever holds it costs now.
- Why not (each returns null when it's allowed, or the reason): `spawnError(w, slot, cell)`, `attackError(w, slot, to)`, `buildError(w, slot, kind, cell)`, `truceError(w, slot, to, op)`.
- `boatLanding(w, slot, cell)`: `{ dest, src, dist, ticks }` (where it would land, from which port, how far and how long), or the reason it can't go, as a string. `seaRoute(map, src, dest)`: the cells a boat crosses, for drawing it.

### `Match` (`sim.ts`)

- `new Match(map, nations, ticks, seed)` (`ticks` is how long the battle lasts); `Match.fromSnapshot(snap, seed, ticks)`; `snapshot()`.
- Orders, each returning null or the reason it was refused: `pickSpawn(slot, cell)`, `attack(slot, to, pct)`, `boat(slot, cell, pct)`, `build(slot, kind, cell)`, `truce(slot, to, op)`.
- `step()`: one tick; returns the `Frame`. `abandon()`: end it now (no players left).
- `peaks`: the most cells each nation has held.

### `MatchView` (`view.ts`)

`new MatchView(snap)`, `load(snap)`, and `apply(frame)`, which returns `{ ok, owners, cells, was, events }`: `ok` false means ask for a snapshot (`resync`); `owners` are the nations to trace again; `cells`/`was` the cells that changed and who held them, for the flash where a border moved.

### State (`GameState`)

`phase` (`lobby` → `playing` → `results`), `round`, `seats` (by slot: `pid` or null, `name`, `color`, `cpu`), `results` (`winner`, `winnerId`, `reason`, `standings`, best first). A player's `slot` is their nation in this match, or -1.
