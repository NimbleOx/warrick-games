import { rngStep } from "@warrick/kit/shared/rng";
import {
  FREEZE_SECONDS,
  GHOST_SECONDS,
  MAX_QUEUED_TURNS,
  PICKUP_FIRST_SECONDS,
  PICKUP_GAP_SECONDS,
  PICKUP_LIFE_SECONDS,
  RESPAWN_LEN,
  RESPAWN_SECONDS,
  SHEARS_SECONDS,
  SHED_EVERY,
  SHIELD_SECONDS,
  SPRINT_MIN_LEN,
  START_LEN,
  foodEvery,
  foodTarget,
} from "./constants";

/** 0 up, 1 right, 2 down, 3 left (y points down). */
export type Dir = 0 | 1 | 2 | 3;
export const DX = [0, 1, 0, -1] as const;
export const DY = [-1, 0, 1, 0] as const;

export function isDir(v: unknown): v is Dir {
  return v === 0 || v === 1 || v === 2 || v === 3;
}

export function opposite(d: Dir): Dir {
  return ((d + 2) % 4) as Dir;
}

/**
 * The pickups. Each is used the moment a snake takes it:
 * - ghost (the Ghost Pepper): the snake passes through every snake's body, its own included;
 * - freeze (the Snow Cone): every other snake moves at half speed;
 * - shears (the Shears): the next rival body the snake crosses is cut there, and the cut-off tail turns to food.
 */
export type PickupKind = "ghost" | "freeze" | "shears";
export const PICKUP_KINDS: readonly PickupKind[] = ["ghost", "freeze", "shears"];

export interface Pickup {
  x: number;
  y: number;
  kind: PickupKind;
  /** The tick it goes away on if nobody takes it. */
  until: number;
}

export interface SimConfig {
  w: number;
  h: number;
  /** The hedge cells inside the arena, flat ([x0, y0, x1, y1, …]). The edge of the grid is a wall too. */
  walls: number[];
  /** Which of `LAYOUTS` the hedges are (for its name). */
  layout: number;
  /** Ticks per second. */
  tps: number;
  /** The round is over once this many ticks have been played. */
  roundTicks: number;
  pickups: boolean;
}

export interface Snake {
  id: string;
  /** Its body, head first, flat ([x0, y0, x1, y1, …]). Empty while it's down. */
  cells: number[];
  dir: Dir;
  /** False while it's down: crashed and waiting to come back, or away. */
  alive: boolean;
  /** Its player has gone: it's off the floor and doesn't come back until they do. */
  away: boolean;
  /** The tick a downed snake comes back on (0: it's alive, or away). */
  backAt: number;
  /** Segments still to come: the tail stays where it is for this many moves. */
  grow: number;
  sprint: boolean;
  // Effects. Each holds while `tick` is less than it (0: off).
  /** Just back: nothing can hurt it, and other snakes pass through it. */
  shield: number;
  ghost: number;
  shears: number;
  /** Frozen by someone's Snow Cone: it moves every other tick. */
  slow: number;
  /** The longest it has been this round. */
  best: number;
  /** Rivals that crashed into its body this round. */
  kos: number;
  /** Times it has crashed this round. */
  crashes: number;
}

export interface Snapshot extends SimConfig {
  tick: number;
  snakes: Snake[];
  /** The food on the floor, flat ([x0, y0, …]). */
  food: number[];
  pickup: Pickup | null;
}

/** Why a snake went down. `away`: its player left, so it was taken off the floor. */
export type CrashWhy = "wall" | "self" | "body" | "head" | "away";

/**
 * One change to the arena. A tick is a list of these, in order: the server makes them in
 * `step()`, and a client replays them with `apply()`. Both go through the same `exec()`, and
 * nothing else changes what a snapshot holds, so every screen ends up with the same arena.
 */
export type Op =
  /** Snake `i`'s head enters (x, y), now heading `d`. Its tail follows unless it's growing. */
  | { k: "move"; i: number; x: number; y: number; d: Dir }
  /** Snake `i` eats the food at (x, y), and will grow by one. */
  | { k: "eat"; i: number; x: number; y: number }
  /** Sprinting costs snake `i` a segment off its tail, left behind as food if `food`. */
  | { k: "shed"; i: number; food: boolean }
  /**
   * Snake `i` goes down and its body turns to food where it lay. `by`: whose body it hit, the
   * other snake in a head-on, or -1. `back`: the tick it comes back on (0 if it's away).
   */
  | { k: "crash"; i: number; by: number; why: CrashWhy; back: number }
  /** Snake `i` comes back at (x, y), short, heading `d`, safe until tick `shield`. */
  | { k: "spawn"; i: number; x: number; y: number; d: Dir; shield: number }
  | { k: "food"; x: number; y: number }
  | { k: "pickup"; x: number; y: number; kind: PickupKind; until: number }
  /** Snake `i` takes the pickup on the floor. Its effect lasts until tick `until`. */
  | { k: "take"; i: number; kind: PickupKind; until: number }
  /** Nobody took the pickup in time. */
  | { k: "gone" }
  /** Snake `i`'s shears cut snake `j` at (x, y): `j` keeps what's ahead of that cell, and the rest turns to food. */
  | { k: "cut"; i: number; j: number; x: number; y: number }
  | { k: "sprint"; i: number; on: boolean }
  /** Snake `i`'s player went (`on`) or came back; `back` is when it returns to the floor. */
  | { k: "away"; i: number; on: boolean; back: number };

/** Everything that happened in one tick. */
export interface Frame {
  n: number;
  e: Op[];
}

/** How long a snake is, counting the segments it has eaten but not grown yet. A downed snake is 0. */
export function lengthOf(s: Snake): number {
  return s.alive ? s.cells.length / 2 + s.grow : 0;
}

/**
 * The arena: the walls, the snakes, the food and the pickup. The server calls `step()` once a
 * tick and sends the resulting Frame; clients feed it to `apply()`.
 *
 * What a snapshot holds is the replicated state, and it changes only through `exec()`. The rest
 * (the turns waiting, who's holding sprint, the random numbers, when the next food is due) is the
 * server's alone and a client's copy never needs it.
 */
export class Sim {
  readonly cfg: SimConfig;
  tick: number;
  snakes: Snake[];
  pickup: Pickup | null;
  /** 1 where there's a hedge. */
  readonly wall: Uint8Array;
  /** 1 where there's food. */
  readonly foodAt: Uint8Array;
  /** How many body cells of live snakes are on each cell (more than one only under a ghost or a shield). */
  readonly occ: Uint8Array;
  foodCount = 0;

  // ---- the server's own
  private queues: Dir[][];
  private wantSprint: boolean[];
  /** Ticks each snake has sprinted since it last shed. */
  private sprinted: number[];
  /** Players who went or came back since the last tick. */
  private awayAsk: (boolean | null)[];
  private rngState: number;
  private nextFoodAt = 0;
  private nextPickupAt: number;

  constructor(snap: Snapshot, seed = 1) {
    const { tick, snakes, food, pickup, ...cfg } = snap;
    this.cfg = { ...cfg, walls: [...cfg.walls] };
    this.tick = tick;
    this.snakes = snakes.map(copySnake);
    this.pickup = pickup ? { ...pickup } : null;
    const size = cfg.w * cfg.h;
    this.wall = new Uint8Array(size);
    this.foodAt = new Uint8Array(size);
    this.occ = new Uint8Array(size);
    for (let k = 0; k + 1 < cfg.walls.length; k += 2) this.wall[cfg.walls[k + 1] * cfg.w + cfg.walls[k]] = 1;
    for (let k = 0; k + 1 < food.length; k += 2) this.putFood(food[k], food[k + 1]);
    for (const s of this.snakes) for (let k = 0; k < s.cells.length; k += 2) this.occ[s.cells[k + 1] * cfg.w + s.cells[k]]++;
    this.queues = this.snakes.map(() => []);
    this.wantSprint = this.snakes.map(() => false);
    this.sprinted = this.snakes.map(() => 0);
    this.awayAsk = this.snakes.map(() => null);
    this.rngState = seed >>> 0;
    this.nextPickupAt = tick + this.between(PICKUP_FIRST_SECONDS);
  }

  /** A new round: each snake laid out behind its head, and the floor's first food. */
  static create(cfg: SimConfig, starts: { id: string; x: number; y: number; dir: Dir }[], seed: number): Sim {
    const blocked = new Set<number>();
    for (let k = 0; k + 1 < cfg.walls.length; k += 2) blocked.add(cfg.walls[k + 1] * cfg.w + cfg.walls[k]);
    const snakes: Snake[] = starts.map((st) => {
      const cells = [st.x, st.y];
      const back = opposite(st.dir);
      for (let k = 1; k < START_LEN; k++) {
        const x = st.x + DX[back] * k;
        const y = st.y + DY[back] * k;
        if (x < 0 || y < 0 || x >= cfg.w || y >= cfg.h || blocked.has(y * cfg.w + x)) break;
        cells.push(x, y);
      }
      return {
        id: st.id,
        cells,
        dir: st.dir,
        alive: true,
        away: false,
        backAt: 0,
        grow: START_LEN - cells.length / 2,
        sprint: false,
        shield: 0,
        ghost: 0,
        shears: 0,
        slow: 0,
        best: START_LEN,
        kos: 0,
        crashes: 0,
      };
    });
    const sim = new Sim({ ...cfg, tick: 0, snakes, food: [], pickup: null }, seed);
    for (let k = foodTarget(snakes.length); k > 0; k--) {
      const cell = sim.freeCell();
      if (cell) sim.putFood(cell[0], cell[1]);
    }
    return sim;
  }

  snapshot(): Snapshot {
    const food: number[] = [];
    const { w, h } = this.cfg;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (this.foodAt[y * w + x]) food.push(x, y);
    return {
      ...this.cfg,
      walls: [...this.cfg.walls],
      tick: this.tick,
      snakes: this.snakes.map(copySnake),
      food,
      pickup: this.pickup ? { ...this.pickup } : null,
    };
  }

  // ---------------------------------------------------------------- reading it

  index(id: string): number {
    return this.snakes.findIndex((s) => s.id === id);
  }

  /** The round's time is up. */
  get over(): boolean {
    return this.tick >= this.cfg.roundTicks;
  }

  inside(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.cfg.w && y < this.cfg.h;
  }

  /** A wall: a hedge, or off the edge of the grid. */
  wallAt(x: number, y: number): boolean {
    return !this.inside(x, y) || this.wall[y * this.cfg.w + x] === 1;
  }

  /** A wall or any snake's body. */
  blocked(x: number, y: number): boolean {
    return this.wallAt(x, y) || this.occ[y * this.cfg.w + x] > 0;
  }

  /** Whether an effect that runs until tick `until` is still on. */
  on(until: number): boolean {
    return this.tick < until;
  }

  /** Could snake `i` sprint now? (It's alive and long enough.) */
  canSprint(i: number): boolean {
    const s = this.snakes[i];
    return !!s?.alive && lengthOf(s) >= SPRINT_MIN_LEN;
  }

  /** The heading snake `i` will have once its waiting turns are made. */
  plannedDir(i: number): Dir {
    const q = this.queues[i];
    return q?.length ? q[q.length - 1] : this.snakes[i].dir;
  }

  // ---------------------------------------------------------------- input (the server's)

  /**
   * Queue a turn. One is made each time the snake moves, in order, and up to two can wait. A turn
   * the way it's already going, or straight back into itself, is ignored.
   */
  queueTurn(i: number, dir: Dir): boolean {
    const s = this.snakes[i];
    if (!s?.alive || !isDir(dir)) return false;
    const last = this.plannedDir(i);
    const q = this.queues[i];
    if (dir === last || dir === opposite(last) || q.length >= MAX_QUEUED_TURNS) return false;
    q.push(dir);
    return true;
  }

  /** Hold or let go of sprint. It only does anything while the snake is long enough. */
  setSprint(i: number, on: boolean): void {
    if (this.snakes[i]) this.wantSprint[i] = !!on;
  }

  /** The snake's player went or came back. It takes effect on the next tick. */
  setAway(i: number, away: boolean): void {
    if (this.snakes[i]) this.awayAsk[i] = away;
  }

  /** Hand snake `i` to another player (someone taking over a CPU's seat). Send a fresh snapshot after. */
  rename(i: number, id: string): void {
    if (this.snakes[i]) this.snakes[i].id = id;
  }

  // ---------------------------------------------------------------- a tick

  /** Advance one tick (the server, tests and the home screen's demo). */
  step(): Frame {
    const n = ++this.tick;
    const e: Op[] = [];
    const run = (op: Op): void => {
      this.exec(op);
      e.push(op);
    };
    const snakes = this.snakes;

    // Players who went or came back.
    snakes.forEach((s, i) => {
      const ask = this.awayAsk[i];
      this.awayAsk[i] = null;
      if (ask === null || ask === s.away) return;
      if (ask) {
        if (s.alive) run({ k: "crash", i, by: -1, why: "away", back: 0 });
        run({ k: "away", i, on: true, back: 0 });
      } else {
        run({ k: "away", i, on: false, back: n + this.ticks(RESPAWN_SECONDS) });
      }
    });

    // Downed snakes whose time has come. With no room, they wait a tick.
    snakes.forEach((s, i) => {
      if (s.alive || s.away || s.backAt <= 0 || s.backAt > n) return;
      const spot = this.spawnSpot();
      if (!spot) return;
      // Turns left waiting from before it went down are stale.
      this.queues[i] = [];
      run({ k: "spawn", i, ...spot, shield: n + this.ticks(SHIELD_SECONDS) });
    });

    // Who's sprinting this tick.
    snakes.forEach((s, i) => {
      if (!s.alive) return;
      const sprint = this.wantSprint[i] && lengthOf(s) >= SPRINT_MIN_LEN;
      if (sprint !== s.sprint) run({ k: "sprint", i, on: sprint });
      if (!sprint) this.sprinted[i] = 0;
    });

    // Everyone moves one cell at the same time; then the sprinters move one more.
    for (let sub = 0; sub < 2; sub++) this.moveAll(n, sub, run);

    // Sprinting sheds length.
    snakes.forEach((s, i) => {
      if (!s.alive || !s.sprint) return;
      if (++this.sprinted[i] < SHED_EVERY) return;
      this.sprinted[i] = 0;
      let food = false;
      if (s.grow === 0 && s.cells.length > 2) {
        const tx = s.cells[s.cells.length - 2];
        const ty = s.cells[s.cells.length - 1];
        const at = ty * this.cfg.w + tx;
        food = this.occ[at] === 1 && !this.foodAt[at] && !this.pickupOn(tx, ty);
      }
      run({ k: "shed", i, food });
    });

    // The floor's food, topped up a piece at a time.
    if (this.foodCount < foodTarget(snakes.length) && n >= this.nextFoodAt) {
      const cell = this.freeCell();
      if (cell) run({ k: "food", x: cell[0], y: cell[1] });
      this.nextFoodAt = n + foodEvery(snakes.length);
    }

    // The pickup: one at a time.
    if (this.cfg.pickups) {
      if (this.pickup && n >= this.pickup.until) {
        run({ k: "gone" });
        this.nextPickupAt = n + this.between(PICKUP_GAP_SECONDS);
      } else if (!this.pickup && n >= this.nextPickupAt) {
        const cell = this.freeCell();
        const kind = PICKUP_KINDS[Math.floor(this.random() * PICKUP_KINDS.length)];
        if (cell) run({ k: "pickup", x: cell[0], y: cell[1], kind, until: n + this.ticks(PICKUP_LIFE_SECONDS) });
      }
    }
    return { n, e };
  }

  /** Replay a tick the server computed. */
  apply(f: Frame): void {
    this.tick = f.n;
    for (const op of f.e) this.exec(op);
  }

  /**
   * One round of moves. In the first, every live snake moves (a frozen one only on even ticks,
   * unless it's sprinting); in the second, the sprinters that aren't frozen move again. Everything
   * is decided from where things were before anyone moved, then done: cuts, moves, crashes.
   */
  private moveAll(n: number, sub: number, run: (op: Op) => void): void {
    const snakes = this.snakes;
    const { w } = this.cfg;
    const movers: number[] = [];
    snakes.forEach((s, i) => {
      if (!s.alive) return;
      const slow = n < s.slow;
      if (sub === 0 ? !slow || n % 2 === 0 || s.sprint : s.sprint && !slow) movers.push(i);
    });
    if (!movers.length) return;

    // Each mover makes its next waiting turn and picks its cell.
    const dir: Dir[] = [];
    const tx: number[] = [];
    const ty: number[] = [];
    for (const i of movers) {
      const s = snakes[i];
      const turn = this.queues[i].shift();
      const d = turn !== undefined && turn !== opposite(s.dir) ? turn : s.dir;
      dir[i] = d;
      tx[i] = s.cells[0] + DX[d];
      ty[i] = s.cells[1] + DY[d];
    }
    const moving = (j: number): boolean => dir[j] !== undefined;
    /** Nothing hurts it: a ghost passes through bodies, and so does a snake that's just back. */
    const passes = (j: number): boolean => n < snakes[j].ghost || n < snakes[j].shield;
    /** Others pass through a snake that's just back. */
    const solid = (j: number): boolean => n >= snakes[j].shield;

    const crashes: Extract<Op, { k: "crash" }>[] = [];
    const cuts: Extract<Op, { k: "cut" }>[] = [];
    const back = n + this.ticks(RESPAWN_SECONDS);
    for (const i of movers) {
      const s = snakes[i];
      const x = tx[i];
      const y = ty[i];
      if (this.wallAt(x, y)) {
        crashes.push({ k: "crash", i, by: -1, why: "wall", back });
        continue;
      }
      if (passes(i)) continue;
      // Head-on: two heads into one cell, or two heads swapping cells.
      const meets = movers.find(
        (j) =>
          j !== i &&
          solid(j) &&
          ((tx[j] === x && ty[j] === y) ||
            (snakes[j].cells[0] === x && snakes[j].cells[1] === y && tx[j] === s.cells[0] && ty[j] === s.cells[1])),
      );
      if (meets !== undefined) {
        crashes.push({ k: "crash", i, by: meets, why: "head", back });
        continue;
      }
      if (!this.occ[y * w + x]) continue;
      // A body. Whose? A tail that moves on this turn is out of the way in time.
      for (let j = 0; j < snakes.length; j++) {
        const o = snakes[j];
        if (!o.alive || !solid(j)) continue;
        const last = o.cells.length - 2;
        let at = -1;
        for (let k = 0; k <= last; k += 2) {
          if (o.cells[k] !== x || o.cells[k + 1] !== y) continue;
          if (k === last && moving(j) && o.grow === 0) continue;
          at = k;
          break;
        }
        if (at < 0) continue;
        if (j !== i && at > 0 && n < s.shears) cuts.push({ k: "cut", i, j, x, y });
        else crashes.push({ k: "crash", i, by: j, why: j === i ? "self" : "body", back });
        break;
      }
    }

    const down = new Set(crashes.map((c) => c.i));
    // Two snakes can cut the same rival on one tick. The cut furthest back goes first, so the
    // other's cell is still there to cut, and neither cut cell turns to food.
    cuts.sort((a, b) => cellIndex(snakes[b.j], b.x, b.y) - cellIndex(snakes[a.j], a.x, a.y));
    for (const cut of cuts) {
      if (cellIndex(snakes[cut.j], cut.x, cut.y) > 0) run(cut);
    }
    for (const i of movers) {
      if (down.has(i)) continue;
      const x = tx[i];
      const y = ty[i];
      run({ k: "move", i, x, y, d: dir[i] });
      if (this.foodAt[y * w + x]) run({ k: "eat", i, x, y });
      if (this.pickupOn(x, y)) {
        const kind = this.pickup!.kind;
        const seconds = kind === "ghost" ? GHOST_SECONDS : kind === "freeze" ? FREEZE_SECONDS : SHEARS_SECONDS;
        run({ k: "take", i, kind, until: n + this.ticks(seconds) });
        this.nextPickupAt = n + this.between(PICKUP_GAP_SECONDS);
      }
    }
    for (const c of crashes) run(c);
  }

  // ---------------------------------------------------------------- the one place the arena changes

  private exec(op: Op): void {
    const { w } = this.cfg;
    switch (op.k) {
      case "move": {
        const s = this.snakes[op.i];
        s.dir = op.d;
        s.cells.unshift(op.x, op.y);
        this.occ[op.y * w + op.x]++;
        if (s.grow > 0) s.grow--;
        else this.dropTail(s);
        break;
      }
      case "eat": {
        const s = this.snakes[op.i];
        this.takeFood(op.x, op.y);
        s.grow++;
        s.best = Math.max(s.best, lengthOf(s));
        break;
      }
      case "shed": {
        const s = this.snakes[op.i];
        if (s.grow > 0) s.grow--;
        else if (s.cells.length > 2) {
          const [x, y] = this.dropTail(s);
          if (op.food) this.putFood(x, y);
        }
        break;
      }
      case "crash": {
        const s = this.snakes[op.i];
        const cells = s.cells;
        for (let k = 0; k < cells.length; k += 2) this.occ[cells[k + 1] * w + cells[k]]--;
        for (let k = 0; k < cells.length; k += 2) this.scrap(cells[k], cells[k + 1]);
        s.cells = [];
        s.alive = false;
        s.grow = 0;
        s.sprint = false;
        s.shield = s.ghost = s.shears = s.slow = 0;
        s.backAt = op.back;
        if (op.why !== "away") s.crashes++;
        if (op.why === "body" && this.snakes[op.by]) this.snakes[op.by].kos++;
        break;
      }
      case "spawn": {
        const s = this.snakes[op.i];
        s.cells = [op.x, op.y];
        this.occ[op.y * w + op.x]++;
        s.dir = op.d;
        s.alive = true;
        s.backAt = 0;
        s.grow = RESPAWN_LEN - 1;
        s.shield = op.shield;
        break;
      }
      case "food":
        this.putFood(op.x, op.y);
        break;
      case "pickup":
        this.pickup = { x: op.x, y: op.y, kind: op.kind, until: op.until };
        break;
      case "take": {
        this.pickup = null;
        const s = this.snakes[op.i];
        if (op.kind === "ghost") s.ghost = op.until;
        else if (op.kind === "shears") s.shears = op.until;
        else this.snakes.forEach((o, j) => (o.slow = j !== op.i && o.alive ? op.until : o.slow));
        break;
      }
      case "gone":
        this.pickup = null;
        break;
      case "cut": {
        const o = this.snakes[op.j];
        const at = cellIndex(o, op.x, op.y);
        if (at <= 0) break;
        const off = o.cells.splice(at);
        for (let k = 0; k < off.length; k += 2) this.occ[off[k + 1] * w + off[k]]--;
        // The cell that was cut is where the cutter's head goes; the rest is food.
        for (let k = 2; k < off.length; k += 2) this.scrap(off[k], off[k + 1]);
        o.grow = 0;
        this.snakes[op.i].shears = 0;
        break;
      }
      case "sprint":
        this.snakes[op.i].sprint = op.on;
        break;
      case "away": {
        const s = this.snakes[op.i];
        s.away = op.on;
        s.backAt = op.back;
        break;
      }
    }
  }

  private dropTail(s: Snake): [number, number] {
    const y = s.cells.pop()!;
    const x = s.cells.pop()!;
    this.occ[y * this.cfg.w + x]--;
    return [x, y];
  }

  private putFood(x: number, y: number): void {
    const at = y * this.cfg.w + x;
    if (this.foodAt[at]) return;
    this.foodAt[at] = 1;
    this.foodCount++;
  }

  private takeFood(x: number, y: number): void {
    const at = y * this.cfg.w + x;
    if (!this.foodAt[at]) return;
    this.foodAt[at] = 0;
    this.foodCount--;
  }

  /** A piece of a body turns to food, unless something is there already (the pickup, or another snake lying across it). */
  private scrap(x: number, y: number): void {
    if (!this.occ[y * this.cfg.w + x] && !this.pickupOn(x, y)) this.putFood(x, y);
  }

  private pickupOn(x: number, y: number): boolean {
    return !!this.pickup && this.pickup.x === x && this.pickup.y === y;
  }

  // ---------------------------------------------------------------- the server's dice

  private random(): number {
    const r = rngStep(this.rngState);
    this.rngState = r.state;
    return r.value;
  }

  private ticks(seconds: number): number {
    return Math.max(1, Math.round(seconds * this.cfg.tps));
  }

  /** A number of ticks between two numbers of seconds. */
  private between(range: readonly [number, number]): number {
    return this.ticks(range[0] + this.random() * (range[1] - range[0]));
  }

  private free(x: number, y: number): boolean {
    const at = y * this.cfg.w + x;
    return !this.wall[at] && !this.occ[at] && !this.foodAt[at] && !this.pickupOn(x, y);
  }

  /** An empty cell (no hedge, body, food or pickup), picked at random; null if the floor is full. */
  private freeCell(): [number, number] | null {
    const { w, h } = this.cfg;
    for (let tries = 0; tries < 40; tries++) {
      const x = Math.floor(this.random() * w);
      const y = Math.floor(this.random() * h);
      if (this.free(x, y)) return [x, y];
    }
    const start = Math.floor(this.random() * w * h);
    for (let k = 0; k < w * h; k++) {
      const at = (start + k) % (w * h);
      if (this.free(at % w, Math.floor(at / w))) return [at % w, Math.floor(at / w)];
    }
    return null;
  }

  /**
   * Where a snake comes back: of a handful of empty cells, the one furthest from every head, facing
   * its longest clear run. Null if nowhere has room to get going.
   */
  private spawnSpot(): { x: number; y: number; d: Dir } | null {
    let best: { x: number; y: number; d: Dir } | null = null;
    let bestScore = -1;
    for (let tries = 0; tries < 24; tries++) {
      const cell = this.freeCell();
      if (!cell) break;
      const [x, y] = cell;
      let d: Dir = 0;
      let run = -1;
      for (const dd of [0, 1, 2, 3] as const) {
        let r = 0;
        while (r < 12 && !this.blocked(x + DX[dd] * (r + 1), y + DY[dd] * (r + 1))) r++;
        if (r > run) {
          run = r;
          d = dd;
        }
      }
      if (run < 4) continue;
      let near = Infinity;
      for (const s of this.snakes) {
        if (s.alive) near = Math.min(near, Math.abs(s.cells[0] - x) + Math.abs(s.cells[1] - y));
      }
      // A long run counts as much as distance: a player just back needs a moment to find their snake.
      const score = Math.min(near, 12) * 2 + run * 2;
      if (score > bestScore) {
        bestScore = score;
        best = { x, y, d };
      }
    }
    return best;
  }
}

/** Where (x, y) is in a snake's body, as an index into `cells` (0: its head); -1 if it isn't. */
function cellIndex(s: Snake, x: number, y: number): number {
  for (let k = 0; k < s.cells.length; k += 2) if (s.cells[k] === x && s.cells[k + 1] === y) return k;
  return -1;
}

function copySnake(s: Snake): Snake {
  return { ...s, cells: [...s.cells] };
}
