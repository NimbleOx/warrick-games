// The round itself: four corners, their bricks and paddles, and the balls. The server steps it and is
// the only one whose result counts; browsers step the same code a few ticks ahead of the last frame
// they were sent, to draw the present. It uses only + − × ÷, Math.round and the sine table, so both
// get the same answer from the same state.
import type { Rng } from "@warrick/kit/shared/rng";
import { COS, SIN, angleOf, awayFromAxes, turnTo, wrap } from "./angles";
import {
  ALL_BRICKS,
  ARENA,
  BALL_BUMP,
  BALL_EVERY,
  BALL_HOT,
  BALL_MAX,
  BALL_R,
  BALL_START,
  BRICKS,
  CATCH_COOL,
  CELL,
  CORE,
  ENGLISH,
  FIRST_BALL_WAIT,
  HALF_TURN,
  HOLD_MAX,
  HOT_BONUS,
  KEEP,
  NEW_BALL_WAIT,
  PADDLE_CONE,
  PADDLE_HALF,
  PADDLE_PAD,
  PADDLE_R,
  PADDLE_SPEED,
  QUARTER,
  RAMP_TICKS,
  SEATS,
  SHRINK_END,
  SHRINK_START,
  SPEED_UNIT,
} from "./constants";

export interface Seat {
  /** The keep stands. False for a corner nobody took, and once its core is hit. */
  alive: boolean;
  /** Where the paddle's centre is on its arc: 0 along the corner's x wall, QUARTER along its y wall. */
  a: number;
  /** Where the player wants it. The paddle moves there at PADDLE_SPEED. */
  tgt: number;
  /** The player is holding catch. */
  catch: boolean;
  /** Ticks until the paddle can catch again. */
  cool: number;
  /** The bricks still standing, one bit each (see BRICKS). */
  bricks: number;
}

export interface Ball {
  id: number;
  x: number;
  y: number;
  /** Heading, in steps. */
  h: number;
  /** Speed, in eighths of a unit per tick. */
  s: number;
  /** Ticks it still sits where it appeared. */
  wait: number;
  /** The seat holding it on their paddle, or −1. */
  held: number;
  /** Ticks it has been held. */
  hold: number;
  /** The seat whose paddle touched it last, or −1: who gets the credit for what it breaks. */
  o: number;
  /** Launched from a catch: the next brick it hits takes its neighbours with it. Then it's an ordinary ball again. */
  hot: boolean;
}

export interface WorldSnapshot {
  tick: number;
  nextId: number;
  /** Keeps that have fallen this round. Each one puts another ball in play. */
  falls: number;
  seats: Seat[];
  balls: Ball[];
}

export type SimEvent =
  | { k: "wall"; b: number }
  | { k: "paddle"; b: number; seat: number }
  | { k: "catch"; b: number; seat: number }
  | { k: "launch"; b: number; seat: number }
  /** Brick `i` of `seat` broke, to a ball last touched by `by`. */
  | { k: "brick"; b: number; seat: number; i: number; by: number }
  /** The core of `seat` was hit: the keep is gone. */
  | { k: "fall"; b: number; seat: number; by: number };

// ---------------------------------------------------------------- corners

const flipX = (seat: number) => seat === 1 || seat === 2;
const flipY = (seat: number) => seat >= 2;

/** A point's x in a seat's own corner units (and back: it's its own inverse). */
export const cornerX = (seat: number, x: number) => (flipX(seat) ? ARENA - x : x);
export const cornerY = (seat: number, y: number) => (flipY(seat) ? ARENA - y : y);

/** A heading in a seat's own corner units (and back). */
export function cornerHeading(seat: number, h: number): number {
  let r = h;
  if (flipX(seat)) r = HALF_TURN - r;
  if (flipY(seat)) r = -r;
  return wrap(r);
}

/** Where on the arena a paddle at angle `a` sits (its centre), `r` from the corner. */
export function paddlePoint(seat: number, a: number, r = PADDLE_R): { x: number; y: number } {
  return { x: cornerX(seat, r * COS[a]), y: cornerY(seat, r * SIN[a]) };
}

// ---------------------------------------------------------------- the rules that change with time

/** Half a paddle's width this far into the round: full for a minute, then shrinking to nothing. */
export function paddleHalf(tick: number): number {
  if (tick <= SHRINK_START) return PADDLE_HALF;
  if (tick >= SHRINK_END) return 0;
  return Math.round((PADDLE_HALF * (SHRINK_END - tick)) / (SHRINK_END - SHRINK_START));
}

/** The slowest a ball may go this far into the round. */
export function speedFloor(tick: number): number {
  return Math.min(BALL_MAX, BALL_START + Math.floor(tick / RAMP_TICKS));
}

/** One tick of a paddle moving to its target, kept on its arc. */
export function movePaddle(p: { a: number; tgt: number }, half: number): void {
  const want = Math.max(half, Math.min(QUARTER - half, p.tgt));
  p.a += Math.max(-PADDLE_SPEED, Math.min(PADDLE_SPEED, want - p.a));
}

export function countBricks(mask: number): number {
  let n = 0;
  for (let m = mask; m; m &= m - 1) n++;
  return n;
}

// ---------------------------------------------------------------- the world

/** A round's starting position: a keep in each taken corner, paddles in the middle of their arcs, no balls yet. */
export function startWorld(taken: boolean[]): WorldSnapshot {
  return {
    tick: 0,
    nextId: 1,
    falls: 0,
    seats: Array.from({ length: SEATS }, (_, i) => ({
      alive: !!taken[i],
      a: QUARTER / 2,
      tgt: QUARTER / 2,
      catch: false,
      cool: 0,
      bricks: taken[i] ? ALL_BRICKS : 0,
    })),
    balls: [],
  };
}

export class World {
  tick: number;
  nextId: number;
  falls: number;
  seats: Seat[];
  balls: Ball[];

  constructor(snap: WorldSnapshot) {
    this.tick = snap.tick;
    this.nextId = snap.nextId;
    this.falls = snap.falls;
    this.seats = snap.seats.map((s) => ({ ...s }));
    this.balls = snap.balls.map((b) => ({ ...b }));
  }

  snapshot(): WorldSnapshot {
    return {
      tick: this.tick,
      nextId: this.nextId,
      falls: this.falls,
      seats: this.seats.map((s) => ({ ...s })),
      balls: this.balls.map((b) => ({ ...b })),
    };
  }

  get aliveCount(): number {
    let n = 0;
    for (const s of this.seats) if (s.alive) n++;
    return n;
  }

  /** What a player wants: where their paddle should go, and whether they're holding catch. */
  setInput(seat: number, tgt: number, hold: boolean): void {
    const s = this.seats[seat];
    if (!s?.alive) return;
    s.tgt = Math.max(0, Math.min(QUARTER, Math.round(tgt) || 0));
    s.catch = hold;
  }

  /** A new ball in the middle of the arena, which sets off along `h` after `wait` ticks. */
  spawnBall(h: number, wait: number): Ball {
    const b: Ball = {
      id: this.nextId++,
      x: ARENA / 2,
      y: ARENA / 2,
      h: awayFromAxes(wrap(h)),
      s: speedFloor(this.tick),
      wait,
      held: -1,
      hold: 0,
      o: -1,
      hot: false,
    };
    this.balls.push(b);
    return b;
  }

  /** The ball a seat is holding, if any. */
  heldBy(seat: number): Ball | undefined {
    return this.balls.find((b) => b.held === seat);
  }

  /** A keep goes: its paddle and bricks with it. (Its core was hit, or its player left.) */
  fell(seat: number): void {
    const s = this.seats[seat];
    if (!s.alive) return;
    // A ball on its paddle drops off where it is, and carries on outwards.
    const held = this.heldBy(seat);
    if (held) {
      held.held = -1;
      held.hold = 0;
      held.h = cornerHeading(seat, awayFromAxes(s.a));
    }
    s.alive = false;
    s.bricks = 0;
    s.catch = false;
    s.cool = 0;
    s.a = s.tgt = QUARTER / 2;
    this.falls++;
  }

  /** Advance one tick: paddles move, then each ball. */
  step(): SimEvent[] {
    const events: SimEvent[] = [];
    this.tick++;
    const half = paddleHalf(this.tick);
    for (const s of this.seats) {
      if (!s.alive) continue;
      movePaddle(s, half);
      if (s.cool > 0) s.cool--;
    }
    for (const b of this.balls) {
      if (b.held >= 0) this.carry(b, events);
      else if (b.wait > 0) b.wait--;
      else this.fly(b, half, events);
    }
    return events;
  }

  /** A held ball rides its paddle, and leaves when the player lets go (or has held it long enough). */
  private carry(b: Ball, events: SimEvent[]): void {
    const seat = b.held;
    const s = this.seats[seat];
    b.hold++;
    const r = PADDLE_R + BALL_R + 2;
    b.x = quantize(cornerX(seat, r * COS[s.a]));
    b.y = quantize(cornerY(seat, r * SIN[s.a]));
    if (s.alive && s.catch && b.hold < HOLD_MAX) return;
    b.held = -1;
    b.hold = 0;
    // Straight out from the corner through the paddle's centre.
    b.h = cornerHeading(seat, awayFromAxes(s.a));
    b.s = Math.min(BALL_MAX, Math.max(b.s + HOT_BONUS, BALL_HOT));
    b.hot = true;
    s.cool = CATCH_COOL;
    events.push({ k: "launch", b: b.id, seat });
  }

  private fly(b: Ball, half: number, events: SimEvent[]): void {
    // Short hops, so a fast ball can't skip over the thin end of a brick.
    const hops = Math.ceil(b.s / SPEED_UNIT / 6);
    const v = b.s / SPEED_UNIT / hops;
    for (let k = 0; k < hops; k++) {
      const px = b.x;
      const py = b.y;
      b.x += v * COS[b.h];
      b.y += v * SIN[b.h];
      let wall = false;
      if (b.x < BALL_R) {
        b.x = 2 * BALL_R - b.x;
        b.h = wrap(HALF_TURN - b.h);
        wall = true;
      } else if (b.x > ARENA - BALL_R) {
        b.x = 2 * (ARENA - BALL_R) - b.x;
        b.h = wrap(HALF_TURN - b.h);
        wall = true;
      }
      if (b.y < BALL_R) {
        b.y = 2 * BALL_R - b.y;
        b.h = wrap(-b.h);
        wall = true;
      } else if (b.y > ARENA - BALL_R) {
        b.y = 2 * (ARENA - BALL_R) - b.y;
        b.h = wrap(-b.h);
        wall = true;
      }
      if (wall) {
        b.s = Math.max(b.s, speedFloor(this.tick));
        events.push({ k: "wall", b: b.id });
      }
      for (let seat = 0; seat < SEATS; seat++) {
        if (this.seats[seat].alive && this.hitKeep(b, seat, px, py, half, events)) break;
      }
      if (b.held >= 0) break;
    }
    b.x = quantize(b.x);
    b.y = quantize(b.y);
  }

  /** The ball against one keep: its paddle, then its bricks, then its core. True if it touched any. */
  private hitKeep(b: Ball, seat: number, px: number, py: number, half: number, events: SimEvent[]): boolean {
    const s = this.seats[seat];
    const reach = PADDLE_R + BALL_R;
    let lx = cornerX(seat, b.x);
    let ly = cornerY(seat, b.y);
    if (lx > reach || ly > reach) return false;
    const plx = cornerX(seat, px);
    const ply = cornerY(seat, py);

    // The paddle only stops a ball on its way in: one that's behind it flies out freely.
    if (half > 0 && plx * plx + ply * ply > reach * reach && lx * lx + ly * ly <= reach * reach) {
      const phi = angleOf(ly, lx);
      const off = turnTo(s.a, phi);
      if (Math.abs(off) <= half + PADDLE_PAD) {
        b.o = seat;
        b.hot = false;
        if (s.catch && s.cool === 0 && !this.heldBy(seat)) {
          b.held = seat;
          b.hold = 0;
          events.push({ k: "catch", b: b.id, seat });
          return true;
        }
        // Mirror it about the line out from the corner, then add the paddle's english.
        const lh = cornerHeading(seat, b.h);
        let rel = turnTo(phi, 2 * phi + HALF_TURN - lh) + Math.round((off * ENGLISH) / half);
        rel = Math.max(-PADDLE_CONE, Math.min(PADDLE_CONE, rel));
        b.h = cornerHeading(seat, awayFromAxes(wrap(phi + rel)));
        b.x = cornerX(seat, reach * COS[phi]);
        b.y = cornerY(seat, reach * SIN[phi]);
        b.s = Math.min(BALL_MAX, Math.max(b.s + BALL_BUMP, speedFloor(this.tick)));
        events.push({ k: "paddle", b: b.id, seat });
        return true;
      }
    }

    const lim = KEEP + BALL_R;
    if (lx >= lim || ly >= lim) return false;

    // The brick it's in whose centre was nearest where the ball came from.
    let hit = -1;
    let best = Infinity;
    if (s.bricks) {
      for (let i = 0; i < BRICKS.length; i++) {
        if (!(s.bricks & (1 << i))) continue;
        const br = BRICKS[i];
        if (lx <= br.x - BALL_R || lx >= br.x + CELL + BALL_R || ly <= br.y - BALL_R || ly >= br.y + CELL + BALL_R) continue;
        const dx = br.x + CELL / 2 - plx;
        const dy = br.y + CELL / 2 - ply;
        const d = dx * dx + dy * dy;
        if (d < best) {
          best = d;
          hit = i;
        }
      }
    }
    const core = hit < 0 && lx < CORE + BALL_R && ly < CORE + BALL_R;
    if (hit < 0 && !core) return false;

    const x0 = (core ? 0 : BRICKS[hit].x) - BALL_R;
    const y0 = (core ? 0 : BRICKS[hit].y) - BALL_R;
    const x1 = x0 + (core ? CORE : CELL) + 2 * BALL_R;
    const y1 = y0 + (core ? CORE : CELL) + 2 * BALL_R;
    const outX = plx <= x0 || plx >= x1;
    const outY = ply <= y0 || ply >= y1;
    let bounceX = outX;
    let bounceY = outY;
    if (outX === outY) {
      // Through a corner (or already inside): turn it back along the shallower way in.
      const inX = Math.min(lx - x0, x1 - lx);
      const inY = Math.min(ly - y0, y1 - ly);
      bounceX = inX <= inY;
      bounceY = inY <= inX;
    }
    let lh = cornerHeading(seat, b.h);
    if (bounceX) {
      lx = COS[lh] > 0 ? 2 * x0 - lx : 2 * x1 - lx;
      lh = wrap(HALF_TURN - lh);
    }
    if (bounceY) {
      ly = SIN[lh] > 0 ? 2 * y0 - ly : 2 * y1 - ly;
      lh = wrap(-lh);
    }
    b.x = cornerX(seat, lx);
    b.y = cornerY(seat, ly);
    b.h = cornerHeading(seat, awayFromAxes(lh));
    b.s = Math.max(b.s, speedFloor(this.tick));
    if (core) {
      this.fell(seat);
      events.push({ k: "fall", b: b.id, seat, by: b.o });
    } else {
      // A hot ball takes the bricks either side with it.
      const broken = b.hot ? [hit, ...NEIGHBOURS[hit].filter((i) => s.bricks & (1 << i))] : [hit];
      for (const i of broken) {
        s.bricks &= ~(1 << i);
        events.push({ k: "brick", b: b.id, seat, i, by: b.o });
      }
    }
    b.hot = false;
    return true;
  }
}

/** The bricks that share an edge with each brick: what a hot ball takes down with it. */
const NEIGHBOURS: readonly number[][] = BRICKS.map((a, i) =>
  BRICKS.flatMap((b, j) => (i !== j && Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === CELL ? [j] : [])),
);

/** Ball positions live on a 1/16 grid, so they cross the wire as integers, exactly. */
export const POS_SCALE = 16;
const quantize = (v: number) => Math.round(v * POS_SCALE) / POS_SCALE;

// ---------------------------------------------------------------- new balls

/** A heading from the middle of the arena into a seat's corner, off the diagonal by up to 25°. */
export function headingAt(seat: number, rng: Rng): number {
  return cornerHeading(seat, HALF_TURN + 200 + Math.floor(rng() * 501));
}

/**
 * Put the balls a round is due into the middle: the first as it starts, then one more every BALL_EVERY
 * ticks, up to `maxBalls`, and one more for each keep that has fallen. Each heads for a keep that's
 * still standing. Whoever owns the round (the
 * room, or an offline match) calls this before each step; browsers predicting ahead never do.
 */
export function addDueBalls(world: World, rng: Rng, maxBalls: number): Ball | null {
  const due = Math.min(maxBalls, 1 + Math.floor(world.tick / BALL_EVERY)) + world.falls;
  if (world.balls.length >= due) return null;
  const alive = world.seats.map((s, i) => (s.alive ? i : -1)).filter((i) => i >= 0);
  if (!alive.length) return null;
  const seat = alive[Math.floor(rng() * alive.length)];
  return world.spawnBall(headingAt(seat, rng), world.tick === 0 ? FIRST_BALL_WAIT : NEW_BALL_WAIT);
}
