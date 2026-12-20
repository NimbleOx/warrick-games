import type { CpuLevel } from "@warrick/kit/shared/protocol";
import type { Rng } from "@warrick/kit/shared/rng";
import { SPRINT_MIN_LEN } from "./constants";
import { DX, DY, lengthOf, opposite, type Dir, type Sim } from "./sim";

// The CPU snakes. Lives in shared/ so the home screen's demo plays the same snakes the room does.
// It only reads the sim, and its only dice are the `rng` it's handed, so a seeded game repeats.
//
// Every level looks at the three ways it can go (straight, left, right) and never takes one that
// crashes it on this move while another doesn't. Above that:
// - easy sees food within a few cells as the crow flies and walks at it, looks only a few cells
//   ahead for room (so it can coil itself into a corner), notices a rival head beside it only
//   half the time, turns late or wanders now and then, and never sprints;
// - normal walks the shortest path to the nearest food or pickup it can see, checks the move
//   leaves room for its whole body (a flood fill that knows tails move on, and that food eaten on
//   the way holds its own tail back), keeps out of cells a rival head could enter next tick, and
//   drifts now and then;
// - hard looks further, and its room check also keeps clear of floor a rival head gets to first
//   (a rival can close a gap). It leaves food a rival will reach first, goes for heaps of it (a
//   crash's remains) and the pickups, sprints when that wins a race, aims the shears at long rival
//   bodies, likes moves that leave a nearby rival no room, and in the last seconds takes no chances.

/** What a CPU snake does this tick: a turn to queue (null: carry on), and whether it holds sprint. */
export interface Move {
  dir: Dir | null;
  sprint: boolean;
}

interface Brain {
  /** Room it wants behind a move, beyond its own length. */
  margin: number;
  /** How far the room check looks (times its length, plus a few cells). */
  lookLen: number;
  lookPlus: number;
  /** How far (in steps) it searches for food. */
  reach: number;
  /** Cost of a cell a rival head could enter next tick (a head-on kills both). */
  headOn: number;
  /** How much a pickup is worth, against a piece of food's 1. */
  pickup: number;
  /** Leaves food a rival gets to first, and goes for heaps of it. */
  race: boolean;
  /** Sprints to win a race for food, and hunts with the shears. */
  sprint: boolean;
  /** How many ticks ahead its room check keeps clear of where rival heads can get to. */
  wary: number;
  /** Ticks longer its room check allows for a rival's tail to move on (the rival may eat). */
  slack: number;
  /** How much it likes a move that leaves a rival head nearby no room to live in. */
  hunt: number;
  /** Seconds before the buzzer it stops taking chances. */
  endgame: number;
  /** Chance a tick of drifting to a nearly-as-good way. */
  wobble: number;
}

const BRAINS: Record<"normal" | "hard", Brain> = {
  normal: {
    margin: 2,
    lookLen: 1,
    lookPlus: 6,
    reach: 25,
    headOn: 3000,
    pickup: 0.6,
    race: false,
    sprint: false,
    wary: 0,
    slack: 2,
    hunt: 0,
    endgame: 6,
    wobble: 0.08,
  },
  hard: {
    margin: 4,
    lookLen: 2,
    lookPlus: 30,
    reach: 50,
    headOn: 4000,
    pickup: 1.3,
    race: true,
    sprint: true,
    wary: 10,
    slack: 3,
    hunt: 30,
    endgame: 10,
    wobble: 0,
  },
};

/** Losing every bit of room behind a move: worse than any risk of a head-on. */
const TRAPPED = 10000;

/**
 * Steer CPU snake `i` for the coming tick. Called once per tick per CPU, before `sim.step()`.
 */
export function steer(sim: Sim, i: number, level: CpuLevel, rng: Rng): Move {
  const s = sim.snakes[i];
  if (!s?.alive || s.cells.length < 2) return IDLE;
  const n = sim.tick + 1;
  // A turn is already waiting (a frozen snake that hasn't moved yet): it stands.
  if (sim.plannedDir(i) !== s.dir) return IDLE;
  // Frozen, and this isn't a tick it moves on: decide next tick, with the board as it is then.
  if (n < s.slow && n % 2 !== 0) return IDLE;
  return level === "easy" ? easy(sim, i, rng) : think(sim, i, BRAINS[level], rng);
}

const IDLE: Move = { dir: null, sprint: false };

function options(d: Dir): Dir[] {
  return [d, ((d + 3) % 4) as Dir, ((d + 1) % 4) as Dir];
}

// ---------------------------------------------------------------- scratch (no allocation per tick)

let size = 0;
/** Whose body is on a cell (-1: nobody). */
let owner = new Int8Array(0);
/** Ticks from now until a body cell is clear (its tail has passed it). */
let freeAt = new Int32Array(0);
/** Ticks from now its owner stays shielded (others pass through it while it is). */
let passUntil = new Int32Array(0);
/** For a rival's body cell behind its head: how many cells a cut there takes off. */
let cutVal = new Int16Array(0);
let seen = new Uint32Array(0);
let rseen = new Uint32Array(0);
let danger = new Uint32Array(0);
let dist = new Int16Array(0);
/** Food eaten on the way to a cell. */
let ate = new Int16Array(0);
let rdist = new Int16Array(0);
let first = new Int8Array(0);
let queue = new Int32Array(0);
let stamp = 0;
/** How many ticks ahead `room` keeps clear of where rival heads can get to. */
let wary = 0;
/** How many ticks longer `room` allows for a rival's tail to move on (it may eat on the way). */
let slack = 0;
/** The snake being steered. */
let self = -1;

function scratch(cells: number): void {
  if (size !== cells) {
    size = cells;
    owner = new Int8Array(cells);
    freeAt = new Int32Array(cells);
    passUntil = new Int32Array(cells);
    cutVal = new Int16Array(cells);
    seen = new Uint32Array(cells);
    rseen = new Uint32Array(cells);
    danger = new Uint32Array(cells);
    dist = new Int16Array(cells);
    ate = new Int16Array(cells);
    rdist = new Int16Array(cells);
    first = new Int8Array(cells);
    queue = new Int32Array(cells * 2);
    stamp = 0;
  }
}

function nextStamp(): number {
  if (++stamp >= 0xfffffff0) {
    seen.fill(0);
    rseen.fill(0);
    danger.fill(0);
    stamp = 1;
  }
  return stamp;
}

/** Each cell's four neighbours (-1: off the grid or a hedge), for the arena `nbrFor` was built from. */
let nbr = new Int32Array(0);
let nbrFor: Uint8Array | null = null;

function neighbours(sim: Sim): void {
  if (nbrFor === sim.wall) return;
  const { w, h } = sim.cfg;
  nbrFor = sim.wall;
  nbr = new Int32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let d = 0; d < 4; d++) {
        const xx = x + DX[d];
        const yy = y + DY[d];
        const at = yy * w + xx;
        nbr[(y * w + x) * 4 + d] = xx < 0 || yy < 0 || xx >= w || yy >= h || sim.wall[at] ? -1 : at;
      }
    }
  }
}

/** The cell one step from `c` in direction `d`, or -1 off the grid or into a hedge. */
function stepCell(c: number, d: number): number {
  return nbr[c * 4 + d];
}

/** Whether snake `j` moves at all on the coming tick. */
function movesNext(sim: Sim, j: number): boolean {
  const o = sim.snakes[j];
  const n = sim.tick + 1;
  return o.alive && (n >= o.slow || n % 2 === 0 || o.sprint);
}

/** Fill `owner`, `freeAt`, `passUntil` and `cutVal` from the bodies on the floor. */
function readBodies(sim: Sim, me: number): void {
  self = me;
  owner.fill(-1);
  const { w } = sim.cfg;
  const n = sim.tick + 1;
  sim.snakes.forEach((o, j) => {
    if (!o.alive) return;
    const len = o.cells.length >> 1;
    const frozen = n < o.slow;
    const shield = n < o.shield ? o.shield - sim.tick : 0;
    for (let k = 0; k < len; k++) {
      const c = o.cells[2 * k + 1] * w + o.cells[2 * k];
      // (A sprinter's tail moves faster, but it can let go of sprint any time: don't count on it.)
      let t = len - k + o.grow;
      if (frozen) t = t * 2 - (n % 2 === 0 ? 1 : 0);
      if (owner[c] < 0) {
        owner[c] = j;
        freeAt[c] = t;
        passUntil[c] = shield;
        cutVal[c] = j !== me && k > 0 ? len - k : 0;
      } else {
        freeAt[c] = Math.max(freeAt[c], t);
        passUntil[c] = Math.min(passUntil[c], shield);
        cutVal[c] = 0;
      }
    }
  });
}

/** Whether the snake can be on cell `c` `t` ticks from now, as far as bodies go. `myPass`: its own ghost or shield, in ticks left. */
function open(c: number, t: number, myPass: number, late = 0): boolean {
  return owner[c] < 0 || t >= freeAt[c] + late || t < passUntil[c] || t < myPass;
}

/** Mark the cells a rival head could move into next tick (a head-on there crashes this snake). */
function markDanger(sim: Sim, me: number): number {
  const mark = nextStamp();
  const { w } = sim.cfg;
  const n = sim.tick + 1;
  sim.snakes.forEach((o, j) => {
    if (j === me || !o.alive || n < o.shield || !movesNext(sim, j)) return;
    const head = o.cells[1] * w + o.cells[0];
    const back = opposite(o.dir);
    for (let d = 0; d < 4; d++) {
      if (d === back) continue;
      const c = stepCell(head, d);
      if (c >= 0) danger[c] = mark;
    }
  });
  return mark;
}

/**
 * How many cells the snake can reach from `start` (entered `t0` ticks from now), knowing bodies
 * move on and keeping clear of cells a rival head gets to first (within `wary` ticks), counting
 * up to `cap`.
 */
function room(sim: Sim, start: number, t0: number, cap: number, myPass: number): number {
  const mark = nextStamp();
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  dist[start] = t0;
  ate[start] = sim.foodAt[start];
  seen[start] = mark;
  while (head < tail && tail < cap) {
    const c = queue[head++];
    const t = dist[c] + 1;
    for (let d = 0; d < 4; d++) {
      const nb = stepCell(c, d);
      if (nb < 0 || seen[nb] === mark) continue;
      // Food eaten on the way keeps its own tail where it is that much longer, and a rival may eat too.
      if (!open(nb, t, myPass, owner[nb] === self ? ate[c] : slack)) continue;
      // A rival head could be there first and close the way.
      if (wary > 0 && rseen[nb] === raceMark && rdist[nb] <= wary && rdist[nb] <= t) continue;
      seen[nb] = mark;
      dist[nb] = t;
      ate[nb] = ate[c] + sim.foodAt[nb];
      queue[tail++] = nb;
    }
  }
  return tail;
}

// ---------------------------------------------------------------- normal and hard

function think(sim: Sim, i: number, brain: Brain, rng: Rng): Move {
  const s = sim.snakes[i];
  const { w, h } = sim.cfg;
  scratch(w * h);
  neighbours(sim);
  readBodies(sim, i);
  const n = sim.tick + 1;
  const len = lengthOf(s);
  const head = s.cells[1] * w + s.cells[0];
  const myPass = Math.max(n < s.ghost ? s.ghost - sim.tick : 0, n < s.shield ? s.shield - sim.tick : 0);
  const shearsLeft = n < s.shears ? s.shears - sim.tick : 0;
  const left = sim.cfg.roundTicks - sim.tick;
  const endgame = left < sim.cfg.tps * brain.endgame;
  const dangerMark = markDanger(sim, i);
  const opts = options(s.dir);

  // The first step each way: can it be taken at all, and does it cut a rival with the shears?
  const cell: number[] = [];
  const safe: boolean[] = [];
  for (let k = 0; k < 3; k++) {
    const c = stepCell(head, opts[k]);
    cell[k] = c;
    safe[k] = c >= 0 && (open(c, 1, myPass) || (shearsLeft > 1 && cutVal[c] > 0));
  }
  if (!safe[0] && !safe[1] && !safe[2]) return IDLE;

  // Where rival heads can get to, and how soon (for races).
  rivalReach(sim, i, brain.race ? RACE_REACH : brain.wary);
  wary = brain.wary;
  slack = brain.slack;

  // Search out from the head for things worth having; for each first step, the best of them.
  const want = [0, 0, 0];
  const goal = [-1, -1, -1];
  const goalDist = [0, 0, 0];
  const mark = nextStamp();
  let qh = 0;
  let qt = 0;
  for (let k = 0; k < 3; k++) {
    const c = cell[k];
    if (!safe[k] || seen[c] === mark) continue;
    seen[c] = mark;
    dist[c] = 1;
    first[c] = k;
    queue[qt++] = c;
  }
  const pickupAt = sim.pickup && brain.pickup > 0 ? sim.pickup.y * w + sim.pickup.x : -1;
  const value = (c: number, t: number): number => {
    let v = 0;
    if (sim.foodAt[c]) {
      v = 1;
      if (brain.race) {
        // A heap (a crash's remains) is worth more than a lone piece.
        const x = c % w;
        const y = (c / w) | 0;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if ((dx || dy) && xx >= 0 && yy >= 0 && xx < w && yy < h && sim.foodAt[yy * w + xx]) v += 0.25;
          }
        }
      }
    } else if (c === pickupAt && t < sim.pickup!.until - sim.tick) {
      v = brain.pickup;
    } else return 0;
    if (brain.race && rseen[c] === raceMark) {
      if (rdist[c] < t) v *= 0.2;
      else if (rdist[c] === t) v *= endgame ? 0.1 : 0.5;
    }
    return v;
  };
  while (qh < qt) {
    const c = queue[qh++];
    const t = dist[c];
    const k = first[c];
    const v = value(c, t);
    if (v > 0) {
      const score = v / (t + 2);
      if (score > want[k]) {
        want[k] = score;
        goal[k] = c;
        goalDist[k] = t;
      }
    }
    if (t >= brain.reach) continue;
    for (let d = 0; d < 4; d++) {
      const nb = stepCell(c, d);
      if (nb < 0 || seen[nb] === mark) continue;
      if (!open(nb, t + 1, myPass)) {
        // With the shears, a rival body is something to aim for: cut it and its tail is food.
        if (brain.sprint && shearsLeft > t + 1 && cutVal[nb] - t - 1 > 2 && !endgame) {
          const score = (0.5 * (cutVal[nb] - t - 1)) / (t + 3);
          if (score > want[k]) {
            want[k] = score;
            goal[k] = nb;
            goalDist[k] = t + 1;
          }
        }
        continue;
      }
      seen[nb] = mark;
      dist[nb] = t + 1;
      first[nb] = k;
      queue[qt++] = nb;
    }
  }

  // Score each way.
  const need = len + brain.margin + (endgame ? 4 : 0);
  const cap = len * brain.lookLen + brain.lookPlus + (endgame ? 8 : 0);
  const scores = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < 3; k++) {
    if (!safe[k]) continue;
    const c = cell[k];
    let sc = 0;
    const space = room(sim, c, 1, cap, myPass);
    if (space < need) sc -= (TRAPPED * (need - space)) / need;
    else sc += (3 * space) / cap;
    if (danger[c] === dangerMark && myPass <= 1) sc -= brain.headOn * (endgame ? 4 : 1);
    sc += 100 * want[k];
    if (brain.hunt > 0 && space >= need && !endgame) sc += brain.hunt * squeeze(sim, i, c, len);
    if (k === 0) sc += 1;
    scores[k] = sc + rng() * 0.2;
  }
  let best = 0;
  for (let k = 1; k < 3; k++) if (scores[k] > scores[best]) best = k;
  if (brain.wobble > 0 && rng() < brain.wobble) {
    const near = [0, 1, 2].filter((k) => k !== best && scores[k] > scores[best] - 15 && scores[best] > -TRAPPED / 2);
    if (near.length) best = near[Math.floor(rng() * near.length)];
  }
  const dir = opts[best];

  let sprint = false;
  if (brain.sprint && !endgame && len >= SPRINT_MIN_LEN + 1 && sim.canSprint(i) && goal[best] >= 0) {
    sprint = sprintPays(sim, i, head, dir, cell[best], goal[best], goalDist[best], myPass, dangerMark);
  }
  return { dir: dir === s.dir ? null : dir, sprint };
}

/**
 * How badly moving its head to `c` boxes in the rivals whose heads are close by: for each, 0 if it
 * still has room for its body whichever way it goes, up to 1 if it has none (it will crash, and
 * its body turns to food here).
 */
function squeeze(sim: Sim, me: number, c: number, len: number): number {
  const { w } = sim.cfg;
  const n = sim.tick + 1;
  const cx = c % w;
  const cy = (c / w) | 0;
  const saved = [owner[c], freeAt[c], passUntil[c], wary, slack];
  owner[c] = me;
  freeAt[c] = len + 1;
  passUntil[c] = 0;
  wary = 0;
  slack = 0;
  let total = 0;
  sim.snakes.forEach((o, j) => {
    if (j === me || !o.alive || n < o.shield || n < o.ghost) return;
    if (Math.abs(o.cells[0] - cx) + Math.abs(o.cells[1] - cy) > 4) return;
    const head = o.cells[1] * w + o.cells[0];
    const rlen = lengthOf(o);
    const need = rlen + 2;
    self = j;
    let most = 0;
    for (let d = 0; d < 4 && most < need; d++) {
      if (d === opposite(o.dir)) continue;
      const nb = stepCell(head, d);
      if (nb < 0 || nb === c || !open(nb, 1, 0)) continue;
      most = Math.max(most, room(sim, nb, 1, need, 0));
    }
    if (most < need) total += 1 - most / need;
  });
  self = me;
  [owner[c], freeAt[c], passUntil[c], wary, slack] = saved;
  return total;
}

let raceMark = 0;
/** How far ahead races are judged. */
const RACE_REACH = 50;

/** Fill `rdist`: how many ticks the nearest rival head needs to reach each cell. */
function rivalReach(sim: Sim, me: number, reach: number): void {
  const { w } = sim.cfg;
  raceMark = nextStamp();
  let qh = 0;
  let qt = 0;
  sim.snakes.forEach((o, j) => {
    if (j === me || !o.alive) return;
    const c = o.cells[1] * w + o.cells[0];
    if (rseen[c] === raceMark) return;
    rseen[c] = raceMark;
    rdist[c] = 0;
    queue[qt++] = c;
  });
  while (qh < qt) {
    const c = queue[qh++];
    const t = rdist[c] + 1;
    if (t > reach) continue;
    for (let d = 0; d < 4; d++) {
      const nb = stepCell(c, d);
      if (nb < 0 || rseen[nb] === raceMark) continue;
      if (owner[nb] >= 0 && t < freeAt[nb] && t >= passUntil[nb]) continue;
      rseen[nb] = raceMark;
      rdist[nb] = t;
      queue[qt++] = nb;
    }
  }
}

/**
 * Sprint when it wins a race: the goal is straight on down a clear run, a rival could get there
 * as soon as this snake can at a walk, and two cells a tick gets there first.
 */
function sprintPays(
  sim: Sim,
  i: number,
  head: number,
  dir: Dir,
  c1: number,
  goal: number,
  steps: number,
  myPass: number,
  dangerMark: number,
): boolean {
  const { w } = sim.cfg;
  if (steps < 3) return false;
  const c2 = stepCell(c1, dir);
  if (c2 < 0) return false;
  // Moving two cells keeps heading at the goal.
  const md = (a: number, b: number) => Math.abs((a % w) - (b % w)) + Math.abs(((a / w) | 0) - ((b / w) | 0));
  if (md(head, goal) !== steps || md(c2, goal) !== steps - 2) return false;
  // The second cell: clear after one move of everyone, and not where a rival's head just went.
  const passing = myPass > 1;
  if (!passing) {
    if (danger[c2] === dangerMark || (rseen[c2] === raceMark && rdist[c2] <= 2)) return false;
    if (owner[c2] >= 0 && freeAt[c2] > 1 && !(freeAt[c2] <= 2 && owner[c2] === i) && passUntil[c2] <= 1) return false;
  }
  if (sim.foodAt[c1]) return false; // eating on the way: the tail stays put, keep it simple
  const contested = rseen[goal] === raceMark && rdist[goal] <= steps + 1 && rdist[goal] > Math.ceil(steps / 2);
  if (!contested) return false;
  const len = lengthOf(sim.snakes[i]);
  // Its own head will be on the first cell by then.
  const [o, f, p] = [owner[c1], freeAt[c1], passUntil[c1]];
  owner[c1] = i;
  freeAt[c1] = len + 1;
  passUntil[c1] = 0;
  const ok = room(sim, c2, 2, len + 20, myPass) >= len + 4;
  owner[c1] = o;
  freeAt[c1] = f;
  passUntil[c1] = p;
  return ok;
}

// ---------------------------------------------------------------- easy

/** How far easy can see food, as the crow flies. */
const EASY_SIGHT = 10;
/** How far ahead easy looks for room. */
const EASY_LOOK = 10;

/**
 * A child's snake: heads for food it can see, looks only a few cells ahead, often misses a rival
 * head coming, sometimes gets distracted or turns late, and never sprints.
 */
function easy(sim: Sim, i: number, rng: Rng): Move {
  const s = sim.snakes[i];
  const { w, h } = sim.cfg;
  scratch(w * h);
  neighbours(sim);
  readBodies(sim, i);
  wary = 0;
  slack = 0;
  const n = sim.tick + 1;
  const myPass = Math.max(n < s.ghost ? s.ghost - sim.tick : 0, n < s.shield ? s.shield - sim.tick : 0);
  const hx = s.cells[0];
  const hy = s.cells[1];
  const head = hy * w + hx;
  const opts = options(s.dir);

  // The nearest food it can see.
  let fx = -1;
  let fy = -1;
  let best = EASY_SIGHT + 1;
  for (let y = Math.max(0, hy - EASY_SIGHT); y <= Math.min(h - 1, hy + EASY_SIGHT); y++) {
    for (let x = Math.max(0, hx - EASY_SIGHT); x <= Math.min(w - 1, hx + EASY_SIGHT); x++) {
      if (!sim.foodAt[y * w + x]) continue;
      const d = Math.abs(x - hx) + Math.abs(y - hy);
      if (d < best) {
        best = d;
        fx = x;
        fy = y;
      }
    }
  }

  const careless = rng() < 0.2;
  // It notices a rival head next to it only some of the time.
  const watchful = rng() < 0.5;
  const dangerMark = watchful ? markDanger(sim, i) : -1;
  const scores = opts.map((d, k) => {
    const c = stepCell(head, d);
    if (c < 0 || !open(c, 1, myPass)) return -Infinity;
    let sc = 0;
    if (!careless && room(sim, c, 1, EASY_LOOK, myPass) < EASY_LOOK) sc -= 100;
    if (danger[c] === dangerMark && myPass <= 1) sc -= 60;
    if (fx >= 0) {
      const x = c % w;
      const y = (c / w) | 0;
      sc += 10 * (best - (Math.abs(x - fx) + Math.abs(y - fy)));
    }
    if (k === 0) sc += 3;
    return sc + rng() * 4;
  });
  let pick = 0;
  for (let k = 1; k < 3; k++) if (scores[k] > scores[pick]) pick = k;
  if (scores[pick] === -Infinity) return IDLE;
  // Turns late now and then, or wanders off.
  if (pick !== 0 && scores[0] > -Infinity && rng() < 0.25) pick = 0;
  else if (rng() < 0.08) {
    const ok = [0, 1, 2].filter((k) => scores[k] > -50);
    if (ok.length) pick = ok[Math.floor(rng() * ok.length)];
  }
  const dir = opts[pick];
  return { dir: dir === s.dir ? null : dir, sprint: false };
}
