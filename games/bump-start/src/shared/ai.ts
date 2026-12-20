/**
 * CPU drivers. The sim is exact and cheap to copy, so they plan by trying: every few ticks a CPU
 * plays copies of its car a short way ahead under a handful of plans (hold gas, cruise, coast,
 * hold still, go then stop, wait then go; in the air, lean to land level, nose up or nose down)
 * and drives the one that gets furthest without a wreck, landing on its wheels. A plan is a small
 * policy, not a list of inputs: the car drives it, reading itself every tick, until the next think.
 *
 * Levels differ in how far they look, how many plans they try, how often they think, how fast they
 * like to go, and how much error they add (a lean a little off on a jump, a wrong plan now and
 * then). Only the room and the home screen's demo run them, so they may use any maths.
 */

import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { FRAME_MS, TICK_HZ } from "./constants";
import { Car, EV_WRECK, IN_BRAKE, IN_GAS, TUNE, carFromNumbers, carNumbers, startCar, stepCar } from "./sim";
import type { Stage } from "./stages";

// ---------------------------------------------------------------------------------------------
// Plans.

/** What a plan does on the ground. */
const G_GAS = 0; // full gas (easing off in a big wheelie)
const G_CRUISE = 1; // gas up to the level's cruising speed, then off
const G_COAST = 2; // nothing pressed
const G_HOLD = 3; // brake to a stop and stay there
const G_BACK = 4; // brake, then reverse
const G_GO_HOLD = 5; // gas for `k` ticks, then hold
const G_HOLD_GO = 6; // hold for `k` ticks, then gas
const G_FEATHER = 7; // gas half the time
const G_COAST_GO = 8; // nothing for `k` ticks, then gas

interface Plan {
  ground: number;
  k: number;
  /** In the air: the angle to land at, against the slope where it'll come down (radians). */
  air: number;
}

interface Level {
  /** How far ahead it plays each plan, in ticks. */
  horizon: number;
  /** Ticks between thinks. */
  every: number;
  /** The ground plans it tries. */
  ground: Plan[];
  /** Air angles it tries, on top of landing level, when the best plan leaves the ground. */
  air: number[];
  /** Cruising speed (units/s), and how much a plan above it has to gain to be worth it. */
  cruise: number;
  eager: number;
  /** The most ticks of the sim it plays in one think (a cap on its cost in the room). */
  budget: number;
  /** Ticks it waits after being put back, at most (a random share of it): a person needs a moment. */
  hesitate: number;
  /** Error: share of thinks it drives the second-best plan; how far a jump's lean is off (radians). */
  slip: number;
  lean: number;
}

const P = (ground: number, k = 0, air = 0): Plan => ({ ground, k, air });

const LEVELS: Record<CpuLevel, Level> = {
  easy: {
    horizon: 75,
    every: 18,
    ground: [P(G_CRUISE), P(G_GAS), P(G_HOLD), P(G_FEATHER)],
    air: [0.35, -0.35],
    cruise: 560,
    eager: 700,
    budget: 700,
    hesitate: 60,
    slip: 0.15,
    lean: 0.45,
  },
  normal: {
    horizon: 84,
    every: 15,
    ground: [P(G_CRUISE), P(G_GAS), P(G_COAST), P(G_HOLD), P(G_GO_HOLD, 18), P(G_HOLD_GO, 18), P(G_COAST_GO, 20)],
    air: [0.3, -0.3],
    cruise: 820,
    eager: 250,
    budget: 1200,
    hesitate: 30,
    slip: 0.04,
    lean: 0.15,
  },
  hard: {
    horizon: 90,
    every: 15,
    ground: [
      P(G_GAS),
      P(G_CRUISE),
      P(G_COAST),
      P(G_HOLD),
      P(G_GO_HOLD, 14),
      P(G_GO_HOLD, 32),
      P(G_HOLD_GO, 12),
      P(G_COAST_GO, 12),
      P(G_COAST_GO, 30),
    ],
    air: [0.3, -0.3, 0.6, -0.6],
    cruise: 1000,
    eager: 0,
    budget: 1800,
    hesitate: 12,
    slip: 0,
    lean: 0,
  },
};

// ---------------------------------------------------------------------------------------------
// What the CPU knows about a stage: the ground's height and slope along it, and the pits.

/**
 * A stretch that takes the right speed: a pit with no mover in it, or a tunnel (where a car that
 * takes off hits the roof).
 */
interface Span {
  x0: number;
  x1: number;
  /**
   * The steady speeds that get a car through, coming from up to `HINT_RUN` before it (see
   * `speedHint`): [slowest, fastest], or null if none does. Worked out the first time a CPU comes
   * near (undefined till then), so a room never pays for all of them at once.
   */
  speeds?: [number, number] | null;
}

interface Pit {
  x0: number;
  x1: number;
  /** The lower of its two edges. */
  lip: number;
  /** A mover lives in it (a lift or a bridge): the ballistic guess can't judge it. */
  mover: boolean;
}

interface TrackMap {
  stage: Stage;
  x0: number;
  /** Ground height every STEP units (NaN over a pit). */
  h: Float64Array;
  pits: Pit[];
  /** Where each mover reaches, at rest. */
  movers: { x0: number; x1: number }[];
  spans: Span[];
}

const STEP = 16;
/** The most ticks a plan's car is played on, braking, to see it can still stop before a mover. */
const TAIL = 120;
/** Ticks it reverses for a run-up at a jump it can't make from where it is. */
const RUN_UP = 75;
const maps = new WeakMap<Stage, TrackMap>();

function mapOf(stage: Stage): TrackMap {
  let m = maps.get(stage);
  if (m) return m;
  const pits: Pit[] = [];
  for (const line of stage.ground) {
    for (let i = 2; i + 3 < line.length; i += 2) {
      // A pit: down to the floor, across, and back up.
      if (line[i + 1] < stage.floor && line[i + 3] < stage.floor) {
        const x0 = line[i];
        const x1 = line[i + 2];
        const lip = Math.min(line[i - 1], line[i + 5] ?? line[i - 1]);
        const mover = stage.movers.some((mv) => mv.px > x0 - 20 && mv.px < x1 + 20);
        pits.push({ x0, x1, lip, mover });
      }
    }
  }
  const x0 = stage.minX;
  const n = Math.ceil((stage.maxX - x0) / STEP) + 2;
  const h = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = x0 + i * STEP;
    h[i] = pits.some((p) => x > p.x0 && x < p.x1) ? NaN : topAt(stage, x);
  }
  const reachOf = (mv: Stage["movers"][number]) => {
    const xs = mv.shape.filter((_, i) => i % 2 === 0);
    return { x0: mv.px + Math.min(...xs), x1: mv.px + Math.max(...xs) };
  };
  // A tunnel's roof never moves: nothing to wait for, so not a mover here; it's a span.
  const movers = stage.movers.filter((mv) => mv.kind !== "roof").map(reachOf);
  const spans: Span[] = [
    ...pits.filter((p) => !p.mover).map((p) => ({ x0: p.x0, x1: p.x1 })),
    ...stage.movers.filter((mv) => mv.kind === "roof").map(reachOf),
  ].sort((a, b) => a.x0 - b.x0);
  m = { stage, x0, h, pits, movers, spans };
  maps.set(stage, m);
  return m;
}

/** The highest upward-facing ground at x, above the floor. */
function topAt(stage: Stage, x: number): number {
  let best = -Infinity;
  for (const s of stage.segs) {
    if (s.ny <= 0.2 || s.ay < stage.floor || s.by < stage.floor) continue;
    const lo = Math.min(s.ax, s.bx);
    const hi = Math.max(s.ax, s.bx);
    if (x < lo || x > hi) continue;
    best = Math.max(best, s.ay + ((s.by - s.ay) * (x - s.ax)) / (s.bx - s.ax));
  }
  return best;
}

function heightAt(m: TrackMap, x: number): number {
  const i = Math.max(0, Math.min(m.h.length - 1, Math.round((x - m.x0) / STEP)));
  return m.h[i];
}

/** The ground's slope (radians) around x, or 0 over a pit. */
function slopeAt(m: TrackMap, x: number): number {
  const a = heightAt(m, x - 40);
  const b = heightAt(m, x + 40);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.atan2(b - a, 80);
}

/** How far before a pit `speedHint` starts its runs, at most, and the speeds it tries. */
const HINT_RUN = 1500;
const HINT_SPEEDS = [400, 500, 600, 700, 800, 900, 1000, 1100, 1300];

/**
 * Which steady speeds get a car through a span: it plays a car at each speed (gas below it, brake
 * well above it, level in the air) from up to `HINT_RUN` before it (after the last pit, span or
 * mover before it) until it's on its wheels well past the span or come to grief, and gives the widest
 * run of speeds that made it. A person learns this by trying; the sim is exact, so a CPU can just
 * look. Some jumps need full speed; some (a crest, or a jump before a short shelf) throw a car
 * that's too fast past where it should land; a tunnel's roof catches any car that takes off.
 * A few ms, once per span.
 */
function speedHint(stage: Stage, m: TrackMap, p: Span): [number, number] | null {
  let from = p.x0 - HINT_RUN;
  for (const q of m.pits) if (q.x1 < p.x0) from = Math.max(from, q.x1 + 60);
  for (const q of m.spans) if (q.x1 < p.x0) from = Math.max(from, q.x1 + 60);
  for (const mv of m.movers) if (mv.x1 < p.x0) from = Math.max(from, mv.x1 + 60);
  if (p.x0 - from < 300) return null;
  // Made it: on its wheels a way past (a jump onto a short shelf before another pit isn't made by
  // flying over both), short of the next mover (a steady speed can't wait for one).
  let until = p.x1 + 800;
  for (const mv of m.movers) if (mv.x0 > p.x1) until = Math.min(until, mv.x0 - 100);
  until = Math.max(until, p.x1 + 80);
  const ok = HINT_SPEEDS.map((v) => {
    const c = startCar(stage);
    const dx = from - c.x;
    const dy = topAt(stage, from) - topAt(stage, c.x);
    c.x += dx;
    c.y += dy;
    c.vx = v;
    for (let i = 0; i < 2; i++) {
      c.wx[i] += dx;
      c.wy[i] += dy;
      c.wvx[i] = v;
      c.ws[i] = v / TUNE.wheelR;
    }
    for (let t = 0; t < 900; t++) {
      const air = (c.touch & 3) === 0;
      const bits = air ? (c.a > 0.12 ? IN_BRAKE : c.a < -0.12 ? IN_GAS : 0) : c.vx < v ? IN_GAS : c.vx > v + 60 ? IN_BRAKE : 0;
      stepCar(c, bits, stage);
      if (c.events.some((e) => e.k === EV_WRECK) || fallen(m, c)) return false;
      if ((!air && c.x > until) || c.finish >= 0) return true;
    }
    return false;
  });
  let best: [number, number] | null = null;
  for (let i = 0; i < ok.length; i++) {
    if (!ok[i]) continue;
    let j = i;
    while (j + 1 < ok.length && ok[j + 1]) j++;
    if (!best || j - i > HINT_SPEEDS.indexOf(best[1]) - HINT_SPEEDS.indexOf(best[0])) best = [HINT_SPEEDS[i], HINT_SPEEDS[j]];
    i = j;
  }
  return best;
}

/** The next span with a speed hint within `HINT_RUN` ahead of x, if any. */
function hintAhead(m: TrackMap, x: number): Span | null {
  for (const p of m.spans) {
    if (p.x0 <= x || p.x0 >= x + HINT_RUN) continue;
    if (p.speeds === undefined) p.speeds = speedHint(m.stage, m, p);
    if (p.speeds) return p;
  }
  return null;
}

/**
 * Works out every speed hint on a stage now, rather than the first time a CPU comes up to each one
 * (up to about 20 ms each, in the middle of a frame). The room calls it as a stage with CPUs in it
 * starts, in the countdown. Kept per stage, so it's done once per isolate.
 */
export function prepareStage(stage: Stage): void {
  const m = mapOf(stage);
  for (const p of m.spans) if (p.speeds === undefined) p.speeds = speedHint(stage, m, p);
}

/** The car has fallen into a pit, past saving. */
function fallen(m: TrackMap, c: Car): boolean {
  for (const p of m.pits) if (c.x > p.x0 && c.x < p.x1 && c.y < p.lip - 60) return true;
  return false;
}

function wrap(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

// ---------------------------------------------------------------------------------------------
// The driver.

/**
 * The thinking every CPU in one room shares: at most `perFrame` ticks of the sim played across
 * them in each frame's worth of ticks (`FRAME_TICKS`). A CPU whose turn to think comes when the
 * frame's budget is spent keeps driving its plan and thinks a tick or so later; past a whole
 * think's wait it thinks anyway. So the room's cost per frame has a ceiling, and bursts (every
 * CPU thinking at once, at the start) are spread out.
 */
export class ThinkBudget {
  private frame = -1;
  spent = 0;
  constructor(readonly perFrame: number) {}

  /** Whether there's thinking left in the frame this tick is in. */
  open(tick: number): boolean {
    const f = Math.floor(tick / FRAME_TICKS);
    if (f !== this.frame) {
      this.frame = f;
      this.spent = 0;
    }
    return this.spent < this.perFrame;
  }
}

/** Ticks in one of the room's frames (FRAME_MS). */
const FRAME_TICKS = (FRAME_MS * TICK_HZ) / 1000;
/** A room's budget, in ticks of the sim per frame: about 10 ms of a worker's time. */
export const ROOM_BUDGET = 1200;

/** What a CPU has done, for the measurements. */
export interface PilotStats {
  thinks: number;
  /** Ticks of the sim it played trying plans. */
  steps: number;
  /** Ticks it put off thinking because the room's budget was spent. */
  deferred: number;
}

export class CpuPilot {
  readonly stats: PilotStats = { thinks: 0, steps: 0, deferred: 0 };
  private readonly lv: Level;
  private readonly rng: Rng;
  private plan: Plan = P(G_GAS);
  private planAt = 0;
  private next = 0;
  /** The lean error on this jump. */
  private err = 0;
  private wasAir = false;
  /** Stuck: the furthest it's been, and when; backing out of a spot it can't get out of. */
  private bestX = -Infinity;
  private bestAt = 0;
  private backUntil = -1;
  private waitUntil = -1;
  private runUps = 0;
  private runUpX = -Infinity;
  private readonly sim = new Car();
  private readonly probe = new Car();
  /** The plans played this think. */
  private traces: Trace[] = [];
  private stage: Stage | null = null;

  constructor(
    readonly level: CpuLevel,
    seed: number,
    private readonly shared: ThinkBudget | null = null,
  ) {
    this.lv = LEVELS[level];
    this.rng = mulberry32(seed);
  }

  decide(car: Car, stage: Stage): number {
    if (stage !== this.stage) {
      this.stage = stage;
      // CPUs in one room think on different ticks, not all at once.
      this.next = car.tick + Math.floor(this.rng() * this.lv.every);
      this.bestX = -Infinity;
      this.backUntil = -1;
      this.waitUntil = -1;
    }
    if (car.finish >= 0) return 0;
    const m = mapOf(stage);
    if (car.wreck > 0) {
      // Back on its wheels after a moment: a random one, so it never meets a mover the same way twice.
      this.waitUntil = car.tick + car.wreck + Math.floor(this.rng() * this.lv.hesitate);
      this.next = this.waitUntil;
      this.bestAt = this.waitUntil;
      return 0;
    }
    if (car.tick < this.waitUntil) return 0;
    // Stuck for good somewhere (it shouldn't be): back up a little and try again.
    if (car.x > this.bestX + 150) {
      this.bestX = car.x;
      this.bestAt = car.tick;
    } else if (car.tick - this.bestAt > 6 * 60 && this.backUntil < car.tick) {
      this.backUntil = car.tick + 90;
      this.bestAt = car.tick;
      this.bestX = car.x;
    }
    if (car.tick < this.backUntil) return IN_BRAKE;

    const air = (car.touch & 3) === 0;
    if (air && !this.wasAir) this.err = (this.rng() * 2 - 1) * this.lv.lean;
    this.wasAir = air;
    if (car.tick >= this.next) {
      // The room's thinking for this frame is spent: think a little later, unless it's waited long.
      if (!this.shared || this.shared.open(car.tick) || car.tick >= this.next + this.lv.every) {
        const steps = this.stats.steps;
        this.think(car, stage, m);
        if (this.shared) this.shared.spent += this.stats.steps - steps;
      } else this.stats.deferred++;
    }
    return this.bits(this.plan, car, car.tick - this.planAt, m, this.err);
  }

  /** The input bits a plan gives for the car as it is, `t` ticks into the plan. */
  private bits(plan: Plan, c: Car, t: number, m: TrackMap, err: number): number {
    const air = (c.touch & 3) === 0;
    if (air) {
      // Lean towards the landing angle, plus the plan's angle: the slope where it'll come down, or
      // just past there if that's steeper up (coming down into a dip, a nose matched to the far
      // side of it digs into the near side).
      if (c.airT < 3) return 0;
      const x = landingX(c, m);
      const target = Math.max(slopeAt(m, x), slopeAt(m, x + 80)) + plan.air + err;
      const ahead = wrap(c.a + c.w * 0.12 - target);
      if (ahead > 0.07) return IN_BRAKE;
      if (ahead < -0.07) return IN_GAS;
      return 0;
    }
    const lean = c.a - slopeAt(m, c.x);
    // A big wheelie on the rear wheel: off the gas till it comes down.
    const gas = c.touch === 1 && lean > 0.55 ? 0 : IN_GAS;
    const hold = c.vx > 12 ? IN_BRAKE : c.vx < -12 ? IN_GAS : 0;
    switch (plan.ground) {
      case G_GAS:
        return gas;
      case G_CRUISE: {
        // Its own cruising speed, or, coming up to a jump, a speed that gets over it.
        const p = hintAhead(m, c.x);
        if (!p) return c.vx < this.lv.cruise ? gas : 0;
        const [lo, hi] = p.speeds!;
        // Well inside it: it's the speed on the flat, and a downhill or a crest adds to it.
        const aim = hi >= 1300 ? Math.max(lo + 60, this.lv.cruise) : Math.max(lo + 60, Math.min(hi - 120, this.lv.cruise));
        return c.vx < aim ? gas : c.vx > aim + 100 ? IN_BRAKE : 0;
      }
      case G_FEATHER:
        return (c.tick >> 3) & 1 ? gas : 0;
      case G_COAST:
        return 0;
      case G_HOLD:
        return hold;
      case G_BACK:
        return IN_BRAKE;
      case G_GO_HOLD:
        return t < plan.k ? gas : hold;
      case G_HOLD_GO:
        return t < plan.k ? hold : gas;
      case G_COAST_GO:
        return t < plan.k ? 0 : gas;
    }
    return 0;
  }

  private think(car: Car, stage: Stage, m: TrackMap): void {
    const lv = this.lv;
    this.stats.thinks++;
    this.next = car.tick + lv.every;
    const start = carNumbers(car);
    this.traces = [];
    const budget = this.stats.steps + lv.budget;
    const tried: Tried[] = [];
    const tryPlan = (plan: Plan) => {
      // Out of time to think: go with what it has (the first plan always gets played).
      if (tried.length && this.stats.steps >= budget) return;
      const r = this.rollout(start, plan, stage, m);
      // Going over the cruising speed has to be worth it.
      if (plan.ground === G_GAS && lv.eager) r.score -= lv.eager;
      tried.push(r);
    };
    const nowAir = (car.touch & 3) === 0;
    if (nowAir) {
      // In the air: which way to lean matters most. Gas once down.
      tryPlan(P(G_GAS, 0, 0));
      for (const a of lv.air) tryPlan(P(G_GAS, 0, a));
      const bestAir = best(tried).plan.air;
      tryPlan(P(G_HOLD, 0, bestAir));
      if (lv.ground.some((p) => p.ground === G_CRUISE)) tryPlan(P(G_CRUISE, 0, bestAir));
    } else {
      for (const p of lv.ground) tryPlan(p);
      // The best plan that leaves the ground: try leaning other ways on its jump.
      const jumps = tried.filter((x) => x.air);
      if (jumps.length) {
        const top = best(jumps).plan;
        for (const a of lv.air) tryPlan(P(top.ground, top.k, a));
      }
    }
    // Near a mover, a plan has to leave the car able to stop and wait: only worth checking for
    // the plans that could still come out on top (the check only ever lowers a score).
    tried.sort((a, b) => b.score - a.score);
    const final: Tried[] = [];
    for (const t of tried) {
      if (final.length >= 2 && t.score <= final[1].score) break;
      // Out of time: the best checked so far will do, unless the check sank it below this one (a
      // check only lowers a score, so this one might still come out on top).
      if (final.length && this.stats.steps >= budget && final[0].score >= t.score) break;
      if (t.end) t.score -= this.tail(t.end, t.plan, stage, m);
      final.push(t);
      final.sort((a, b) => b.score - a.score);
    }
    const worst = tried.reduce((w, t) => Math.min(w, t.score), Infinity);
    // Nothing it tried came to grief and there's no pit or mover coming up: think again later.
    const clear = car.x + 400 + Math.abs(car.vx) * 2.5;
    if (
      worst > -1e6 &&
      !m.pits.some((p) => p.x1 > car.x && p.x0 < clear) &&
      !m.movers.some((mv) => mv.x1 > car.x && mv.x0 < clear)
    )
      this.next = car.tick + lv.every * 2;
    let pick = final[0];
    // A mistake: the next best plan, if it's an ordinary one (not one it knows ends in a wreck, a
    // pit, or under a mover: those scores are a million or more down).
    if (lv.slip && final.length > 1 && this.rng() < lv.slip && final[1].score > final[0].score - 1e6) pick = final[1];
    // Every way forward ends in a pit or a wreck, and there's no mover to wait for: it needs a
    // run-up. Back up and try again.
    const x = car.x;
    if (!nowAir && car.vx < 150 && final[0].score < x + 150 && !m.movers.some((mv) => mv.x1 > x - 200 && mv.x0 < x + 900)) {
      // Further each time it has to try again from about the same place, and after a few goes
      // it gives up and goes for it anyway: a wreck puts it back at the checkpoint, which has
      // a run-up.
      this.runUps = car.x > this.runUpX + 300 ? 0 : this.runUps + 1;
      this.runUpX = car.x;
      if (this.runUps >= 3) {
        this.plan = P(G_GAS);
        this.planAt = car.tick;
        this.next = car.tick + 120;
        return;
      }
      // Back up, then go for it on full gas, and think again once it's moving (a jump can want
      // less than full speed, and from a standstill it can't see that far).
      this.backUntil = car.tick + RUN_UP * (1 << this.runUps);
      this.plan = P(G_GAS);
      this.planAt = this.backUntil;
      this.next = this.backUntil + 60;
      return;
    }
    if (pick.plan !== this.plan) {
      this.plan = pick.plan;
      this.planAt = car.tick;
    }
  }

  /**
   * Plays the car `horizon` ticks ahead under a plan, and scores where it ends up. Plans often
   * press the same inputs for a while (gas and cruise until cruising speed, every lean until the
   * car leaves the ground), and the same inputs from the same car give the same car: so it picks
   * up from the tick where this plan first differs from one already played, from that one's states.
   */
  private rollout(start: number[], plan: Plan, stage: Stage, m: TrackMap): Tried {
    const t0 = start[0];
    const horizon = Math.min(this.lv.horizon, stage.capTicks - t0);
    // The longest prefix shared with a plan already played this think.
    let from = 0;
    let ref: Trace | null = null;
    for (const tr of this.traces) {
      let t = 0;
      while (t < tr.n && this.bits(plan, carFromNumbers(tr.states[t], this.probe), t, m, 0) === tr.bits[t]) t++;
      if (t > from || !ref) {
        from = t;
        ref = tr;
      }
      if (t === tr.n) break;
    }
    // The same inputs all the way: the same result.
    if (ref && from === ref.n) return { ...ref.result, plan };
    const c = carFromNumbers(from > 0 ? ref!.states[from] : start, this.sim);
    let air = from > 0 ? ref!.air[from] === 1 : false;
    const tr: Trace = { states: [], bits: [], air: [], n: 0, result: null! };
    for (let t = 0; t < from; t++) {
      tr.states.push(ref!.states[t]);
      tr.bits.push(ref!.bits[t]);
      tr.air.push(ref!.air[t]);
    }
    this.traces.push(tr);
    const done = (score: number, end: number[] | null): Tried => {
      tr.n = tr.bits.length;
      tr.result = { plan, score, air, end };
      return tr.result;
    };
    for (let t = from; t < horizon; t++) {
      const bits = this.bits(plan, c, t, m, 0);
      tr.states.push(carNumbers(c));
      tr.bits.push(bits);
      tr.air.push(air ? 1 : 0);
      stepCar(c, bits, stage);
      this.stats.steps++;
      if (c.finish >= 0) return done(1e7 - c.finish * 100, null);
      // A wreck, or falling where it can't come back from: the later the better, but never good.
      if (c.wreck > 0 || fallen(m, c)) return done(-1e7 + (t + 1) * 100 + c.x * 0.01, null);
      if ((c.touch & 3) === 0 && c.airT > 6) air = true;
    }
    const reach = 200 + (Math.max(0, c.vx) * c.vx) / 900;
    const near = m.movers.some((mv) => mv.x1 > c.x - 60 && mv.x0 < c.x + reach);
    return done(judge(c, m), near ? carNumbers(c) : null);
  }

  /**
   * Where a plan left the car near a mover: brake and wait there a while (in the air, land first,
   * leaning as the plan would). If that ends in a wreck, the car is at the mover's mercy (a plank
   * coming down on it, a bridge swinging away under it): a big penalty, though not a sure wreck.
   */
  private tail(end: number[], plan: Plan, stage: Stage, m: TrackMap): number {
    const c = carFromNumbers(end, this.sim);
    const stop = P(G_HOLD, 0, plan.air);
    for (let i = 0; i < TAIL; i++) {
      stepCar(c, this.bits(stop, c, 0, m, 0), stage);
      this.stats.steps++;
      if (c.wreck > 0 || fallen(m, c)) return 3e6;
    }
    return 0;
  }
}

/** A plan played this think: the car before each tick, the inputs, whether it had been in the air. */
interface Trace {
  states: number[][];
  bits: number[];
  air: number[];
  n: number;
  result: Tried;
}

interface Tried {
  plan: Plan;
  score: number;
  /** It left the ground on the way. */
  air: boolean;
  /** Where it ended, if that's near a mover (for `tail`). */
  end: number[] | null;
}

function best<T extends { score: number }>(xs: T[]): T {
  let b = xs[0];
  for (const x of xs) if (x.score > b.score) b = x;
  return b;
}

/** Where a car in the air comes down: a ballistic guess, in 1/30 s steps for up to 2 s. */
function landingX(c: Car, m: TrackMap): number {
  let x = c.x;
  let y = c.y;
  let vy = c.vy;
  for (let t = 0; t < 2; t += 1 / 30) {
    x += c.vx / 30;
    vy -= 1200 / 30;
    y += vy / 30;
    const h = heightAt(m, x);
    if (!Number.isNaN(h) && y < h + 40) break;
  }
  return x;
}

/** Where a plan left the car: how far along, how fast, and whether it's about to land badly. */
function judge(c: Car, m: TrackMap): number {
  // Down inside a pit, below its edges (against its far wall, say): it's falling, just not yet far.
  for (const p of m.pits) if (c.x > p.x0 + 20 && c.x < p.x1 - 20 && c.y < p.lip + 10) return -5e6 + c.x * 0.01;
  let s = c.x + Math.max(-200, Math.min(400, c.vx * 0.3));
  if ((c.touch & 3) === 0) {
    // Where would it come down? A ballistic guess, in 1/30 s steps for up to 2 s.
    let x = c.x;
    let y = c.y;
    let vy = c.vy;
    let t = 0;
    for (; t < 2; t += 1 / 30) {
      x += c.vx / 30;
      vy -= 1200 / 30;
      y += vy / 30;
      const h = heightAt(m, x);
      if (Number.isNaN(h)) {
        const pit = m.pits.find((p) => x > p.x0 && x < p.x1);
        // The chassis rides about 45 over the ground: this low over a pit, it's hitting the far
        // wall or falling. Over a lift's or a bridge's pit, it may or may not be there by then:
        // a big risk all the same.
        if (pit && y < pit.lip + 20) return (pit.mover ? -2e6 : -5e6) + x * 0.01;
        continue;
      }
      if (y < h + 40) break;
    }
    // Coming down soon at an angle the lean can't fix in time.
    const off = Math.abs(wrap(c.a - slopeAt(m, x)));
    const fix = Math.max(0, off - 0.5 - t * 3);
    s -= fix * 3000;
  } else {
    const lean = Math.abs(wrap(c.a - slopeAt(m, c.x)));
    if (lean > 0.8) s -= (lean - 0.8) * 3000;
  }
  return s;
}
