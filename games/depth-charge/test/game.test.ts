// The Game class on its own, with a fake clock and fake connections: seating, placing, firing,
// both host options, the clocks, leaving and the CPU.
import { describe, expect, it } from "vitest";
import { AWAY_MS, CPU_MS, PLACE_AWAY_MS, PLACE_MS, seated, type Fleets, type GameState } from "../src/shared/protocol";
import { CELLS, HIT, MISS, SHIPS, UNKNOWN, fleetError, newBoard, shipCells, type Fleet } from "../src/shared/rules";
import { Game, newGameState } from "../src/worker/game";

/** Ships along the left of the grid, one a row: Kraken A1–E1, Narwhal A2–D2, Barracuda A3–C3, Stingray A4–C4, Minnow A5–B5. */
const WEST: Fleet = [0, 1, 2, 3, 4].map((y) => ({ x: 0, y, v: false }));
/** The same, from column F. */
const EAST: Fleet = [0, 1, 2, 3, 4].map((y) => ({ x: 5, y, v: false }));

function cellsOf(fleet: Fleet): number[] {
  return fleet.flatMap((p, i) => shipCells(i, p));
}

/** A square nothing in either test fleet covers. */
const WATER = 99;

function setup() {
  let now = 1_000_000;
  const connected = new Set<string>();
  const s: GameState = newGameState("ABCDE", now);
  const io = { now: () => now, isConnected: (id: string) => connected.has(id) };
  let live: Fleets | null = null;
  let last: Game | null = null;
  /** A new Game for each action, as the room makes one, carrying `live` over from the last. */
  const game = () => {
    if (last) live = last.live;
    last = new Game(s, io, live);
    return last;
  };
  return {
    s,
    game,
    connected,
    get now() {
      return now;
    },
    live: () => (last ? last.live : live),
    human(name: string) {
      const p = game().addHuman(name);
      connected.add(p.id);
      return p;
    },
    advance(ms: number) {
      now += ms;
    },
    /** Move the clock to the pending timer and fire it. */
    tick() {
      now = Math.max(now, s.timer!.at);
      return (game().onTimer!(), last!);
    },
    holder() {
      return s.players.find((p) => p.id === s.turnPlayerId)!;
    },
    byId(id: string) {
      return s.players.find((p) => p.id === id)!;
    },
    drop(id: string) {
      connected.delete(id);
      const g = game();
      g.setConnected(id, false);
      return g;
    },
    back(id: string) {
      connected.add(id);
      const g = game();
      g.setConnected(id, true);
      return g;
    },
  };
}

type T = ReturnType<typeof setup>;

function texts(g: Game): string[] {
  return g.logs.map((e) => e.text);
}

/** Two humans placing, with these settings. Returns them by seat too. */
function twoPlacing(settings: Record<string, unknown> = {}) {
  const t = setup();
  const ann = t.human("Ann");
  const bo = t.human("Bo");
  t.game().updateSettings(ann.id, settings);
  const g = t.game();
  g.start(ann.id);
  const [first, second] = seated(t.s);
  return { t, ann, bo, first, second, startGame: g };
}

/** Two humans in battle: the first seat's fleet is WEST, the second's EAST. */
function twoPlaying(settings: Record<string, unknown> = {}) {
  const r = twoPlacing(settings);
  const { t, first, second } = r;
  t.game().place(first.id, WEST);
  t.game().place(second.id, EAST);
  t.game().setReady(first.id, true);
  t.game().setReady(second.id, true);
  expect(t.s.phase).toBe("playing");
  return r;
}

function fireAt(t: T, cell: number) {
  const g = t.game();
  g.fire(t.holder().id, cell);
  return g;
}

describe("starting", () => {
  it("seats two players, deals each a legal fleet in private and starts the placing clock", () => {
    const { t, ann, bo, startGame } = twoPlacing();
    expect(t.s).toMatchObject({ phase: "placing", game: 1, turnPlayerId: null, reveal: null, last: null });
    expect(t.s.seats.sort()).toEqual([ann.id, bo.id].sort());
    expect(t.s.boards).toEqual([newBoard(), newBoard()]);
    expect(t.s.placeDeadline).toBe(t.now + PLACE_MS);
    expect(t.s.timer).toEqual({ kind: "place", at: t.now + PLACE_MS });
    for (const p of seated(t.s)) expect(p).toMatchObject({ ready: false, out: null, placeAwayAt: null });
    // Each player is sent their own fleet, and only theirs.
    const live = t.live()!;
    expect(live.game).toBe(1);
    expect(startGame.direct.map((d) => d.pid).sort()).toEqual([ann.id, bo.id].sort());
    for (const d of startGame.direct) {
      expect(d.msg).toEqual({ t: "fleet", game: 1, fleet: live.fleets[d.pid] });
      expect(fleetError(live.fleets[d.pid])).toBeNull();
    }
    expect(startGame.outbox).toEqual([]);
    expect(JSON.stringify(t.s)).not.toContain('"v":');
  });

  it("starts against a normal CPU on your own, which is ready at once, with no placing clock", () => {
    const t = setup();
    const ann = t.human("Ann");
    const g = t.game();
    g.start(ann.id);
    const cpu = t.s.players.find((p) => p.cpu)!;
    expect(cpu).toMatchObject({ name: "CPU Fathom", cpu: "normal", ready: true });
    expect(t.s.seats).toContain(cpu.id);
    expect(t.s).toMatchObject({ phase: "placing", placeDeadline: null, timer: null });
    expect(g.direct.map((d) => d.pid)).toEqual([ann.id]);
    expect(fleetError(t.live()!.fleets[cpu.id])).toBeNull();
  });

  it("makes a third player watch", () => {
    const { t } = twoPlacing();
    const cat = t.human("Cat");
    expect(cat.spectator).toBe(true);
    expect(cat.seat).toBe(-1);
    expect(() => t.game().place(cat.id, WEST)).toThrow("You're watching this game");
  });
});

describe("placing", () => {
  it("takes a legal fleet and sends it back to its owner only", () => {
    const { t, first } = twoPlacing();
    const g = t.game();
    g.place(first.id, WEST);
    expect(t.live()!.fleets[first.id]).toEqual(WEST);
    expect(g.direct).toEqual([{ pid: first.id, msg: { t: "fleet", game: 1, fleet: WEST } }]);
    expect(g.outbox).toEqual([]);
    expect(g.dirty).toBe(false);
  });

  it("refuses an illegal fleet with the sentence that says why, and keeps the one it had", () => {
    const { t, first } = twoPlacing();
    const had = t.live()!.fleets[first.id];
    const overlap = WEST.map((p, i) => (i === 1 ? { x: 2, y: 0, v: true } : p));
    expect(() => t.game().place(first.id, overlap)).toThrow("The Kraken overlaps the Narwhal");
    const off = WEST.map((p, i) => (i === 4 ? { x: 9, y: 9, v: false } : p));
    expect(() => t.game().place(first.id, off)).toThrow("The Minnow hangs off the grid");
    expect(() => t.game().place(first.id, WEST.slice(0, 4))).toThrow("That isn't a fleet");
    expect(() => t.game().place(first.id, [...WEST.slice(0, 4), { x: "1", y: 0, v: false }])).toThrow("That isn't a fleet");
    expect(() => t.game().place(first.id, "nonsense")).toThrow("That isn't a fleet");
    expect(t.live()!.fleets[first.id]).toEqual(had);
  });

  it("locks a ready fleet, takes Ready back, and starts the battle when both are ready", () => {
    const { t, first, second } = twoPlacing();
    t.game().setReady(first.id, true);
    expect(t.byId(first.id).ready).toBe(true);
    expect(() => t.game().place(first.id, WEST)).toThrow("Your fleet is locked in: take Ready back to move it");
    expect(() => t.game().setReady(first.id, "yes")).toThrow("Ready or not?");
    t.game().setReady(first.id, false);
    t.game().place(first.id, WEST);
    t.game().setReady(first.id, true);
    expect(() => t.game().fire(first.id, 0)).toThrow("Both fleets have to be placed first");
    const g = t.game();
    g.setReady(second.id, true);
    expect(t.s).toMatchObject({ phase: "playing", turnPlayerId: first.id, turnShots: 1, shotsLeft: 1, placeDeadline: null });
    expect(texts(g)).toContain(`Both fleets are in. ${first.name} fires first.`);
    expect(() => t.game().setReady(first.id, false)).toThrow("The fleets are in: the battle has started");
    expect(() => t.game().place(second.id, EAST)).toThrow("The fleets are in: the battle has started");
  });
});

describe("firing", () => {
  it("checks the turn and the square, and records hits, misses and sinkings on the right board", () => {
    const { t, first, second } = twoPlaying({ turnSeconds: 0 });
    expect(() => t.game().fire(second.id, 0)).toThrow("It's not your turn");
    expect(() => t.game().fire(first.id, 100)).toThrow("That isn't a square on the grid");
    expect(() => t.game().fire(first.id, "5")).toThrow("That isn't a square on the grid");

    // A miss on the second seat's grid passes the turn.
    let g = fireAt(t, WATER);
    expect(t.s.boards[1].shots[WATER]).toBe(MISS);
    expect(t.s.boards[0].shots.every((c) => c === UNKNOWN)).toBe(true);
    expect(t.s.last).toEqual({ n: 1, seat: 0, cell: WATER, hit: false, sunk: null, auto: false });
    expect(texts(g)).toEqual([`${first.name} fires at J10: a miss`]);
    expect(t.s.turnPlayerId).toBe(second.id);

    // A hit on the first seat's grid (WEST's Minnow at A5).
    g = fireAt(t, 40);
    expect(t.s.boards[0].shots[40]).toBe(HIT);
    expect(texts(g)).toEqual([`${second.name} fires at A5: a hit!`]);
    expect(t.s.turnPlayerId).toBe(first.id);
    expect(() => fireAt(t, WATER)).toThrow("You've already fired at J10");
    fireAt(t, 98);

    // Sinking the Minnow says which ship, and shows its squares.
    g = fireAt(t, 41);
    expect(texts(g)).toEqual([`${second.name} fires at B5: a hit, and the Minnow goes down!`]);
    expect(t.s.boards[0].sunk).toEqual([{ ship: 4, cells: [40, 41] }]);
    expect(t.s.last).toMatchObject({ n: 4, seat: 1, cell: 41, hit: true, sunk: 4 });
  });

  it("ends the game when the last ship goes down, and shows both fleets", () => {
    const { t, first, second } = twoPlaying({ turnSeconds: 0 });
    const targets = cellsOf(EAST);
    const misses = Array.from({ length: CELLS }, (_, c) => c).filter((c) => !cellsOf(WEST).includes(c));
    let g = t.game();
    for (const [i, cell] of targets.entries()) {
      g = fireAt(t, cell);
      if (i < targets.length - 1) fireAt(t, misses[i]);
    }
    expect(t.s).toMatchObject({ phase: "gameover", ending: "sunk", winners: [first.id], turnPlayerId: null, timer: null });
    expect(t.s.reveal).toEqual([WEST, EAST]);
    expect(t.s.boards[1].sunk.map((x) => x.ship).sort()).toEqual([0, 1, 2, 3, 4]);
    expect(texts(g).at(-1)).toBe(`🏆 ${first.name} sinks ${second.name}'s whole fleet and wins!`);
    expect(() => t.game().fire(first.id, misses[50])).toThrow("The game isn't on");
  });
});

describe("Hit again", () => {
  it("keeps the turn after a hit and passes it after a miss", () => {
    const { t, first, second } = twoPlaying({ hitAgain: true, turnSeconds: 0 });
    fireAt(t, 5);
    expect(t.s).toMatchObject({ turnPlayerId: first.id, shotsLeft: 1 });
    fireAt(t, 6);
    expect(t.s.turnPlayerId).toBe(first.id);
    fireAt(t, WATER);
    expect(t.s.turnPlayerId).toBe(second.id);
  });

  it("is off by default: a hit passes the turn", () => {
    const { t, second } = twoPlaying({ turnSeconds: 0 });
    fireAt(t, 5);
    expect(t.s.turnPlayerId).toBe(second.id);
  });
});

describe("Salvo", () => {
  it("gives one shot per ship afloat, counted when the turn starts, and ignores Hit again", () => {
    const { t, first, second } = twoPlaying({ salvo: true, hitAgain: true, turnSeconds: 0 });
    expect(t.s).toMatchObject({ turnShots: 5, shotsLeft: 5 });
    // A hit doesn't add a shot.
    fireAt(t, 5);
    expect(t.s).toMatchObject({ turnPlayerId: first.id, shotsLeft: 4 });
    for (const c of [90, 91, 92, 93]) fireAt(t, c);
    expect(t.s).toMatchObject({ turnPlayerId: second.id, turnShots: 5, shotsLeft: 5 });
    // The second seat sinks the first's Minnow with its first two, then fires on: its count
    // was fixed when the turn started.
    fireAt(t, 40);
    fireAt(t, 41);
    expect(t.s.boards[0].sunk).toHaveLength(1);
    expect(t.s).toMatchObject({ turnPlayerId: second.id, shotsLeft: 3 });
    for (const c of [90, 91, 92]) fireAt(t, c);
    // Four ships afloat: four shots.
    expect(t.s).toMatchObject({ turnPlayerId: first.id, turnShots: 4, shotsLeft: 4 });
  });
});

describe("the shot clock", () => {
  it("fires for a player who runs out of time, flagged, and the next shot gets its own clock", () => {
    const { t, first, second } = twoPlaying({ turnSeconds: 15, salvo: true });
    expect(t.s.turnDeadline).toBe(t.now + 15_000);
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now + 15_000 });
    // Not yet: nothing happens.
    t.advance(5_000);
    t.game().onTimer!();
    expect(t.s.shotsLeft).toBe(5);
    const g = t.tick();
    expect(t.s.last).toMatchObject({ n: 1, seat: 0, auto: true });
    expect(texts(g)[0]).toMatch(new RegExp(`^⏱ ${first.name} ran out of time, so the game fires at [A-J]\\d+ for them: `));
    expect(t.s.boards[1].shots.filter((c) => c !== UNKNOWN)).toHaveLength(1);
    expect(t.s).toMatchObject({ turnPlayerId: first.id, shotsLeft: 4 });
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now + 15_000 });
    // The player fires the rest themselves; the clock restarts after each shot. The game's shot
    // was at a square of its own choosing, so they fire at four it didn't take.
    const open = [90, 91, 92, 93, 94].filter((c) => t.s.boards[1].shots[c] === UNKNOWN);
    t.advance(3_000);
    fireAt(t, open[0]);
    expect(t.s.turnDeadline).toBe(t.now + 15_000);
    expect(t.s.last).toMatchObject({ n: 2, auto: false });
    for (const c of open.slice(1, 4)) fireAt(t, c);
    expect(t.s.turnPlayerId).toBe(second.id);
  });

  it("fires for a player who is away after AWAY_MS, shot by shot, and gives back the clock they had", () => {
    const { t, first } = twoPlaying({ turnSeconds: 30, salvo: true });
    const clock = t.now + 30_000;
    t.advance(2_000);
    t.drop(first.id);
    expect(t.s.turnDeadline).toBe(t.now + AWAY_MS);
    const g = t.tick();
    expect(texts(g)[0]).toMatch(new RegExp(`^⏱ ${first.name} is away, so the game fires at`));
    expect(t.s.last).toMatchObject({ auto: true });
    // Still away: the next shot is short too.
    expect(t.s).toMatchObject({ turnPlayerId: first.id, shotsLeft: 4, turnDeadline: t.now + AWAY_MS });
    t.tick();
    expect(t.s.shotsLeft).toBe(3);
    // Back in time: the clock this shot started with, not a new one.
    const started = t.now;
    t.advance(1_000);
    t.back(first.id);
    expect(t.s.turnDeadline).toBe(started + 30_000);
    expect(t.s.timer).toEqual({ kind: "turn", at: started + 30_000 });
    expect(clock).toBeLessThan(started + 30_000);
  });

  it("has no clock with the timer off, but still fires for someone away", () => {
    const { t, first } = twoPlaying({ turnSeconds: 0 });
    expect(t.s).toMatchObject({ turnDeadline: null, timer: null });
    t.drop(first.id);
    expect(t.s.timer).toEqual({ kind: "turn", at: t.now + AWAY_MS });
    t.tick();
    expect(t.s.last).toMatchObject({ seat: 0, auto: true });
  });
});

describe("the placing clock", () => {
  it("puts everyone who isn't ready in as they are when it runs out", () => {
    const { t, first, second } = twoPlacing({ turnSeconds: 30 });
    t.game().place(second.id, EAST);
    t.game().setReady(first.id, true);
    t.advance(PLACE_MS - 1000);
    t.game().onTimer!();
    expect(t.s.phase).toBe("placing");
    const g = t.tick();
    expect(texts(g)).toContain(`⏱ Time's up: ${second.name}'s fleet goes in as it is`);
    expect(t.s.phase).toBe("playing");
    expect(t.live()!.fleets[second.id]).toEqual(EAST);
  });

  it("has no limit with the timer off", () => {
    const { t } = twoPlacing({ turnSeconds: 0 });
    expect(t.s).toMatchObject({ placeDeadline: null, timer: null });
  });

  it("puts a player who's away in as they are after PLACE_AWAY_MS, and coming back cancels that", () => {
    const { t, first, second } = twoPlacing({ turnSeconds: 0 });
    t.drop(first.id);
    expect(t.byId(first.id).placeAwayAt).toBe(t.now + PLACE_AWAY_MS);
    expect(t.s.timer).toEqual({ kind: "place", at: t.now + PLACE_AWAY_MS });
    t.advance(10_000);
    t.back(first.id);
    expect(t.byId(first.id).placeAwayAt).toBeNull();
    expect(t.s.timer).toBeNull();
    t.drop(first.id);
    const g = t.tick();
    expect(texts(g)).toContain(`${first.name} is away, so their fleet goes in as it is`);
    expect(t.byId(first.id).ready).toBe(true);
    expect(t.s.phase).toBe("placing");
    // Someone ready who goes isn't hurried.
    t.game().setReady(second.id, true);
    expect(t.s.phase).toBe("playing");
  });

  it("leaves a ready player who goes alone, and keeps the earlier of the two clocks", () => {
    const { t, first, second } = twoPlacing({ turnSeconds: 15 });
    t.game().setReady(second.id, true);
    t.drop(second.id);
    expect(t.byId(second.id).placeAwayAt).toBeNull();
    t.advance(PLACE_MS - 5_000);
    t.drop(first.id);
    expect(t.s.timer).toEqual({ kind: "place", at: t.s.placeDeadline });
  });
});

describe("against a CPU", () => {
  it("has no clock of any kind, waits for its player, and the CPU fires on its timer", () => {
    const t = setup();
    const ann = t.human("Ann");
    t.game().start(ann.id);
    t.drop(ann.id);
    expect(t.byId(ann.id).placeAwayAt).toBeNull();
    expect(t.s.timer).toBeNull();
    t.back(ann.id);
    t.game().setReady(ann.id, true);
    expect(t.s.phase).toBe("playing");
    if (t.holder().cpu) {
      expect(t.s.timer).toEqual({ kind: "cpu", at: t.now + CPU_MS });
      t.tick();
      expect(t.s.last).toMatchObject({ n: 1, auto: false });
    }
    expect(t.holder().id).toBe(ann.id);
    expect(t.s).toMatchObject({ turnDeadline: null, timer: null });
    t.drop(ann.id);
    t.advance(3_600_000);
    expect(t.s.timer).toBeNull();
  });

  it("plays to the end: the CPU fires only at squares nobody has fired at", () => {
    const t = setup();
    const ann = t.human("Ann");
    t.game().addCpu(ann.id, "hard");
    t.game().start(ann.id);
    t.game().setReady(ann.id, true);
    let next = 0;
    for (let i = 0; i < 400 && t.s.phase === "playing"; i++) {
      if (t.holder().cpu) {
        const before = t.s.boards[t.holder().seat === 0 ? 1 : 0].shots.filter((c) => c !== UNKNOWN).length;
        const seat = t.holder().seat;
        t.tick();
        expect(t.s.boards[1 - seat].shots.filter((c) => c !== UNKNOWN).length).toBe(before + 1);
      } else fireAt(t, next++);
    }
    expect(t.s.phase).toBe("gameover");
    expect(t.s.ending).toBe("sunk");
    const live = t.live()!;
    expect(t.s.reveal).toEqual(t.s.seats.map((id) => live.fleets[id]));
  });
});

describe("leaving", () => {
  it("in the lobby, just goes", () => {
    const t = setup();
    const ann = t.human("Ann");
    const bo = t.human("Bo");
    t.game().leave(bo.id);
    expect(t.s.players.map((p) => p.id)).toEqual([ann.id]);
  });

  it("while placing, loses the game and shows both fleets", () => {
    const { t, first, second } = twoPlacing();
    const live = t.live()!;
    const g = t.game();
    g.leave(first.id);
    expect(t.s).toMatchObject({ phase: "gameover", ending: "left", winners: [second.id], timer: null });
    expect(t.byId(first.id).out).toBe("left");
    expect(t.s.reveal).toEqual([live.fleets[first.id], live.fleets[second.id]]);
    expect(texts(g)).toContain(`${first.name} left the game. ${second.name} wins!`);
  });

  it("mid-battle, loses it", () => {
    const { t, first, second } = twoPlaying();
    t.game().leave(second.id);
    expect(t.s).toMatchObject({ phase: "gameover", ending: "left", winners: [first.id], reveal: [WEST, EAST] });
  });

  it("as a watcher, just goes", () => {
    const { t } = twoPlaying();
    const cat = t.human("Cat");
    t.game().leave(cat.id);
    expect(t.s.phase).toBe("playing");
  });
});

describe("the next game", () => {
  it("swaps who fires first, and clears the last game", () => {
    const { t, ann, first, second } = twoPlaying();
    // The first seat sinks the EAST fleet; the second misses in the bottom half, where WEST has nothing.
    const targets = cellsOf(EAST);
    for (const [i, cell] of targets.entries()) {
      fireAt(t, cell);
      if (i < targets.length - 1) fireAt(t, 50 + i);
    }
    expect(t.s.phase).toBe("gameover");
    t.game().backToLobby(ann.id);
    expect(t.s).toMatchObject({ phase: "lobby", seats: [], boards: [], reveal: null, timer: null });
    expect(t.live()).toBeNull();
    t.game().start(ann.id);
    expect(t.s.seats).toEqual([second.id, first.id]);
    expect(t.s).toMatchObject({ phase: "placing", game: 2, last: null, winners: [], ending: null });
    expect(t.s.boards).toEqual([newBoard(), newBoard()]);
    expect(t.live()!.game).toBe(2);
  });
});

describe("lost fleets", () => {
  it("while placing, deals everyone again and says so", () => {
    const { t, first, second } = twoPlacing();
    t.game().setReady(first.id, true);
    const g = new Game(t.s, { now: () => t.now, isConnected: (id) => t.connected.has(id) }, null);
    g.setConnected(second.id, true);
    expect(texts(g)).toContain("The server lost the fleets, so everyone has been dealt a new one");
    expect(g.live?.game).toBe(1);
    expect(t.byId(first.id).ready).toBe(false);
    expect(g.direct.map((d) => d.pid).sort()).toEqual([first.id, second.id].sort());
  });

  it("mid-battle, calls the game off", () => {
    const { t, first } = twoPlaying();
    const g = new Game(t.s, { now: () => t.now, isConnected: (id) => t.connected.has(id) }, { game: 0, fleets: {} });
    g.fire(first.id, 0);
    expect(texts(g)).toContain("The server lost the fleets, so this game is off. Back to the lobby.");
    expect(t.s).toMatchObject({ phase: "lobby", seats: [], boards: [] });
    expect(g.live).toBeNull();
  });
});

it("names the ships the same as the rules", () => {
  expect(SHIPS.map((s) => s.name)).toEqual(["Kraken", "Narwhal", "Barracuda", "Stingray", "Minnow"]);
});
