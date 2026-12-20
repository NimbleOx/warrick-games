// CPU players. A brain looks at the world and gives what a human's controls give: where the paddle
// should go, and whether catch is held. It plays by the same rules, through the same paddle speed.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import type { Rng } from "@warrick/kit/shared/rng";
import { COS, SIN, angleOf, turnTo, wrap } from "./angles";
import { ARENA, BALL_R, CELL, ENGLISH, HALF_TURN, PADDLE_CONE, PADDLE_R, QUARTER, SEATS, SPEED_UNIT } from "./constants";
import { cornerHeading, cornerX, cornerY, countBricks, paddleHalf, type Ball, type World } from "./sim";

export type { CpuLevel };

interface Skill {
  /** Ticks between looks at the board. */
  every: number;
  /** How far off its read of a ball can be, in steps either way (the paddle is 110 either side). */
  err: number;
  /** How many ticks ahead it follows a ball. */
  horizon: number;
  /** The share of balls it tries to catch. */
  catches: number;
  /** Whether it angles its returns at a rival's keep. */
  aims: boolean;
}

const SKILL: Record<CpuLevel, Skill> = {
  easy: { every: 6, err: 210, horizon: 70, catches: 0, aims: false },
  normal: { every: 3, err: 165, horizon: 120, catches: 0.4, aims: false },
  hard: { every: 1, err: 135, horizon: 240, catches: 1, aims: true },
};

export interface Arrival {
  /** Ticks until the ball reaches the paddle's arc. */
  t: number;
  /** Where on the arc, as the paddle's angle. */
  phi: number;
  /** The ball's heading as it arrives, in the seat's corner units. */
  h: number;
}

/**
 * When and where a ball next crosses a seat's arc on its way in, following it off the walls for up to
 * `maxTicks`. Null if it doesn't, or if it runs into another keep first (nobody can say where it goes
 * from there).
 */
export function arrival(world: World, ball: Ball, seat: number, maxTicks: number): Arrival | null {
  if (ball.held >= 0) return null;
  const v = ball.s / SPEED_UNIT;
  const r2 = (PADDLE_R + BALL_R) * (PADDLE_R + BALL_R);
  let x = ball.x;
  let y = ball.y;
  let h = ball.h;
  const inside: boolean[] = [];
  for (let o = 0; o < SEATS; o++) {
    const lx = cornerX(o, x);
    const ly = cornerY(o, y);
    inside[o] = lx * lx + ly * ly <= r2;
  }
  for (let t = ball.wait + 1; t <= maxTicks; t++) {
    const px = x;
    const py = y;
    x += v * COS[h];
    y += v * SIN[h];
    if (x < BALL_R) {
      x = 2 * BALL_R - x;
      h = wrap(HALF_TURN - h);
    } else if (x > ARENA - BALL_R) {
      x = 2 * (ARENA - BALL_R) - x;
      h = wrap(HALF_TURN - h);
    }
    if (y < BALL_R) {
      y = 2 * BALL_R - y;
      h = wrap(-h);
    } else if (y > ARENA - BALL_R) {
      y = 2 * (ARENA - BALL_R) - y;
      h = wrap(-h);
    }
    for (let o = 0; o < SEATS; o++) {
      if (!world.seats[o].alive) continue;
      const lx = cornerX(o, x);
      const ly = cornerY(o, y);
      const now = lx * lx + ly * ly <= r2;
      if (now && !inside[o]) {
        if (o !== seat) return null;
        // Halfway along the hop that crossed the arc is close enough to where it crossed.
        return { t, phi: angleOf((ly + cornerY(o, py)) / 2, (lx + cornerX(o, px)) / 2), h: cornerHeading(seat, h) };
      }
      inside[o] = now;
    }
  }
  return null;
}

/** The rival to go for: the standing keep with the fewest bricks left, and of equals the next one round from `seat`. */
function rival(world: World, seat: number): number {
  let best = -1;
  let fewest = Infinity;
  for (let k = 1; k < SEATS; k++) {
    const o = (seat + k) % SEATS;
    const s = world.seats[o];
    if (!s.alive) continue;
    const n = countBricks(s.bricks);
    if (n < fewest) {
      fewest = n;
      best = o;
    }
  }
  return best;
}

/** The middle of a seat's core, in another seat's corner units. */
function coreFrom(seat: number, of: number): { x: number; y: number } {
  return { x: cornerX(seat, cornerX(of, CELL)), y: cornerY(seat, cornerY(of, CELL)) };
}

export class CpuBrain {
  private tgt = QUARTER / 2;
  private hold = false;
  private wait: number;
  /** The ball (and its heading) the current misread is for: a new one is rolled when either changes. */
  private readKey = "";
  private misread = 0;
  private wantsCatch = false;
  private reads = new Map<number, { key: string; at: number | null; phi: number; h: number; until: number }>();

  constructor(
    readonly level: CpuLevel,
    private rng: Rng,
  ) {
    this.wait = Math.floor(rng() * SKILL[level].every);
  }

  /**
   * `arrival`, remembered: a ball's path is the same until it bounces, so it's followed once per
   * heading. "Not coming" is looked at again after a third of a second, since a ball can come out of
   * another keep on the heading it went in with.
   */
  private read(world: World, b: Ball, seat: number, horizon: number): Arrival | null {
    const key = `${b.h}:${b.s}:${b.held}`;
    let r = this.reads.get(b.id);
    const stale = !r || r.key !== key || (r.at === null ? world.tick >= r.until : world.tick >= r.at);
    if (stale) {
      const a = arrival(world, b, seat, horizon);
      r = { key, at: a ? world.tick + a.t : null, phi: a?.phi ?? 0, h: a?.h ?? 0, until: world.tick + 10 };
      this.reads.set(b.id, r);
    }
    return r!.at === null ? null : { t: r!.at - world.tick, phi: r!.phi, h: r!.h };
  }

  think(world: World, seat: number): { tgt: number; catch: boolean } {
    const k = SKILL[this.level];
    const me = world.seats[seat];
    if (!me.alive) return { tgt: this.tgt, catch: false };
    if (this.wait-- > 0) return { tgt: this.tgt, catch: this.hold };
    this.wait = k.every - 1;

    let first: Arrival | null = null;
    let ball: Ball | null = null;
    for (const b of world.balls) {
      const a = this.read(world, b, seat, k.horizon);
      if (a && (!first || a.t < first.t)) {
        first = a;
        ball = b;
      }
    }

    const half = paddleHalf(world.tick);
    const foe = rival(world, seat);

    if (world.heldBy(seat)) {
      if (first && first.t < 16) {
        // Another ball is nearly here: let this one go and get across.
        this.hold = false;
        this.tgt = first.phi;
      } else if (foe >= 0) {
        // Swing round to point at the rival, then let go.
        const c = coreFrom(seat, foe);
        const aim = Math.max(half, Math.min(QUARTER - half, angleOf(c.y, c.x)));
        this.tgt = aim;
        this.hold = Math.abs(me.a - aim) > 12;
      } else {
        this.hold = false;
      }
      return { tgt: this.tgt, catch: this.hold };
    }

    if (!first || !ball) {
      // Nothing coming: drift back to the middle of the arc.
      this.tgt = QUARTER / 2;
      this.hold = false;
      return { tgt: this.tgt, catch: false };
    }

    const key = `${ball.id}:${ball.h}`;
    if (key !== this.readKey) {
      this.readKey = key;
      this.misread = (this.rng() * 2 - 1) * k.err;
      this.wantsCatch = this.rng() < k.catches;
    }
    let tgt = first.phi + this.misread;
    const catching = this.wantsCatch && me.cool === 0;
    if (k.aims && !catching && foe >= 0 && half > 0) {
      // Meet the ball off-centre, so the paddle's english turns it towards the rival's core.
      const reach = PADDLE_R + BALL_R;
      const c = coreFrom(seat, foe);
      const want = angleOf(c.y - reach * SIN[first.phi], c.x - reach * COS[first.phi]);
      const wantRel = Math.max(-PADDLE_CONE, Math.min(PADDLE_CONE, turnTo(first.phi, want)));
      const mirror = turnTo(first.phi, 2 * first.phi + HALF_TURN - first.h);
      const off = Math.max(-0.7 * half, Math.min(0.7 * half, ((wantRel - mirror) * half) / ENGLISH));
      tgt -= off;
    }
    this.tgt = Math.round(Math.max(0, Math.min(QUARTER, tgt)));
    this.hold = catching && first.t <= 3;
    return { tgt: this.tgt, catch: this.hold };
  }
}
