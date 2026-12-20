// The CPU archers, for the room and for the home screen's demo. Each 50 ms tick, `think` looks at
// what a player could see (the archers, the arrows in the air, the crates and the arena) and acts
// through the round's own inputs: `draw`, `loose` and `dodge`. Levels differ in how true they aim,
// how long they wait between shots, how often they see an arrow coming in time, and how often they
// go for crates and heads.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import {
  ARROW_G,
  A_PLAIN,
  BOW_REACH,
  CRATE_FALL,
  DT,
  HEAD,
  HEAD_R,
  HIP,
  NECK,
  POINTS,
  ST_DOWN,
  ST_GONE,
  ST_OUT,
  ST_RISE,
  ST_STAND,
  WORLD_W,
  aimAt,
  arcAt,
  chargeAt,
  speedOf,
  type ArrowKind,
} from "./constants";
import type { Round, Solid } from "./sim";

interface Level {
  /**
   * How far off its aim is (radians, one standard deviation). Part of it is a misjudgement of each
   * mark that it corrects shot by shot (`learn`: the share of it left after a shot), the rest is
   * fresh every shot.
   */
  aimErr: number;
  learn: number;
  /** The spread of a shot's power. */
  powerErr: number;
  /** The power it likes to shoot at (lo–hi). */
  power: readonly [number, number];
  /** Ticks it waits after a shot before it begins the next draw (lo–hi), on top of the nock. */
  wait: readonly [number, number];
  /** The chance it sees an arrow that would hit it in time to dodge. */
  react: number;
  /** The chance it goes for a crate it could reach, when it holds nothing. */
  crate: number;
  /** The chance a shot goes for the head. */
  head: number;
  /** How long it sticks with a target (ticks, lo–hi). */
  focus: readonly [number, number];
}

export const LEVELS: Readonly<Record<CpuLevel, Level>> = {
  easy: {
    aimErr: 0.2,
    learn: 0.9,
    powerErr: 0.08,
    power: [0.55, 0.9],
    wait: [70, 150],
    react: 0.1,
    crate: 0.15,
    head: 0,
    focus: [120, 300],
  },
  normal: {
    aimErr: 0.12,
    learn: 0.7,
    powerErr: 0.04,
    power: [0.7, 1],
    wait: [40, 90],
    react: 0.3,
    crate: 0.5,
    head: 0.1,
    focus: [150, 360],
  },
  hard: {
    aimErr: 0.07,
    learn: 0.45,
    powerErr: 0.02,
    power: [0.85, 1],
    wait: [15, 45],
    react: 0.5,
    crate: 0.8,
    head: 0.3,
    focus: [180, 420],
  },
};

/** What a shot is at: an archer (their head, or their middle) or a crate. */
type Aim = { at: "archer"; slot: number; head: boolean } | { at: "crate"; id: number };

interface Shot {
  aim: Aim;
  power: number;
  /** This shot's own error, fixed for the draw so the bow doesn't wander. */
  errA: number;
  lob: boolean;
}

export interface Brain {
  level: CpuLevel;
  rng: Rng;
  /** Who it's shooting at, until when (the round's tick). */
  target: number;
  targetUntil: number;
  /** The draw in progress. */
  shot: Shot | null;
  /** How far off it judges its target, and which target that is (-1: a crate's, -2: none yet). */
  bias: number;
  biasFor: number;
  /** The tick it may begin its next draw. */
  nextAt: number;
  /** Arrows it has judged: whether it saw each in time to dodge. */
  seen: Map<number, boolean>;
  /** Crates it has judged: whether it goes for each. */
  crates: Map<number, boolean>;
}

export function newBrain(level: CpuLevel, seed: number): Brain {
  const rng = mulberry32(seed);
  // A first shot comes a moment into the round, not on the first tick.
  return {
    level,
    rng,
    target: -1,
    targetUntil: 0,
    bias: 0,
    biasFor: -2,
    shot: null,
    nextAt: 0,
    seen: new Map(),
    crates: new Map(),
  };
}

type Archer = Round["archers"][number];

const between = (rng: Rng, [lo, hi]: readonly [number, number]) => lo + (hi - lo) * rng();
/** A rough normal deviate (sum of three uniforms), standard deviation 1. */
const gauss = (rng: Rng) => (rng() + rng() + rng() - 1.5) * 2;
const alive = (a: Archer | undefined): a is Archer => !!a && a.state !== ST_OUT && a.state !== ST_GONE;

/** One tick of a CPU archer: dodge what's coming, then draw, aim and loose. */
export function think(round: Round, slot: number, brain: Brain): void {
  const me = round.archers[slot];
  if (!alive(me) || !round.open) return;
  if (me.state === ST_DOWN || me.state === ST_RISE) {
    brain.shot = null;
    return;
  }
  dodge(round, slot, me, brain);
  shoot(round, slot, me, brain);
}

// ---------------------------------------------------------------- dodging

/** Hop or duck an arrow that's about to hit, if it saw it in time. */
function dodge(round: Round, slot: number, me: Archer, brain: Brain): void {
  const L = LEVELS[brain.level];
  const live = new Set<number>();
  for (const a of round.arrows) {
    live.add(a.id);
    // Its own arrows, and in teams its team-mates', pass it by (near enough).
    if (a.side === me.side) continue;
    const hit = incoming(round, me, a.x, a.y, a.vx, a.vy);
    if (!hit) continue;
    let saw = brain.seen.get(a.id);
    if (saw === undefined) brain.seen.set(a.id, (saw = brain.rng() < L.react));
    if (!saw || me.state !== ST_STAND || me.cd > 0) continue;
    // At the head: duck it late. Lower: hop it, early enough to be up when it comes.
    if (hit.ticks <= (hit.head ? DODGE.duckAt : DODGE.hopAt)) {
      round.dodge(slot, hit.head ? "duck" : "hop");
      return;
    }
  }
  for (const id of brain.seen.keys()) if (!live.has(id)) brain.seen.delete(id);
}

/** How long before impact a CPU ducks, and hops (ticks). */
export const DODGE = { duckAt: 16, hopAt: 18 };
/** How far ahead it looks for arrows coming at it. */
const LOOK_TICKS = 45;

/** Where and when an arrow flying from (x, y) at (vx, vy) would meet this archer, if it would. */
function incoming(
  round: Round,
  me: Archer,
  x: number,
  y: number,
  vx: number,
  vy: number,
): { ticks: number; head: boolean } | null {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < POINTS; i++) {
    x0 = Math.min(x0, me.px[i]);
    x1 = Math.max(x1, me.px[i]);
    y0 = Math.min(y0, me.py[i]);
    y1 = Math.max(y1, me.py[i]);
  }
  x0 -= 10;
  x1 += 10;
  y0 -= HEAD_R;
  for (let k = 1; k <= LOOK_TICKS; k++) {
    const p = arcAt(x, y, vx, vy, k * DT);
    if (blocked(round.solids, p.x, p.y)) return null;
    if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) {
      return { ticks: k, head: p.y < (me.py[HEAD] + me.py[NECK]) / 2 + 4 };
    }
  }
  return null;
}

/** Whether (x, y) is inside a platform or a block. */
function blocked(solids: readonly Solid[], x: number, y: number, pad = 2): boolean {
  for (const s of solids) {
    if (x > s.x0 - pad && x < s.x1 + pad && y > s.y0 - pad && y < s.y1 + pad) return true;
  }
  return false;
}

// ---------------------------------------------------------------- shooting

function shoot(round: Round, slot: number, me: Archer, brain: Brain): void {
  const L = LEVELS[brain.level];
  const rng = brain.rng;
  const tick = round.tick;
  // A draw that ended without our loose (a knock-down lets it down).
  if (!me.wantDraw) brain.shot = null;

  if (!brain.shot) {
    if (me.nk > 0 || tick < brain.nextAt) return;
    const shot = plan(round, slot, me, brain);
    if (!shot) {
      brain.nextAt = tick + 15;
      return;
    }
    const angle = solve(round, me, shot);
    if (angle === null || !round.draw(slot, angle, shot.power)) {
      brain.nextAt = tick + 15;
      return;
    }
    brain.shot = shot;
    return;
  }

  // Drawing: follow the mark, and loose once the draw holds the power wanted.
  const shot = brain.shot;
  if (!aimValid(round, me, brain, shot.aim)) {
    const next = plan(round, slot, me, brain);
    if (!next) {
      round.cancel(slot);
      brain.shot = null;
      brain.nextAt = tick + 10;
      return;
    }
    brain.shot = next;
  }
  const angle = solve(round, me, brain.shot);
  if (angle === null) {
    round.cancel(slot);
    brain.shot = null;
    brain.nextAt = tick + 10;
    return;
  }
  if (me.drawTicks >= 0 && chargeAt(me.drawTicks) + 1e-6 >= brain.shot.power) {
    round.loose(slot, angle, brain.shot.power);
    // Seeing where that one went, it judges the next better.
    brain.bias *= L.learn;
    brain.shot = null;
    brain.nextAt = tick + Math.round(between(rng, L.wait));
  } else {
    round.draw(slot, angle, brain.shot.power);
  }
}

/** Whether what the draw is aimed at is still there to shoot. */
function aimValid(round: Round, me: Archer, brain: Brain, aim: Aim): boolean {
  if (aim.at === "crate") return me.held === A_PLAIN && round.crates.some((c) => c.id === aim.id);
  const t = round.archers[aim.slot];
  return alive(t) && aim.slot === brain.target;
}

/** Choose the next shot (`choose`), with this level's error in its aim. */
function plan(round: Round, slot: number, me: Archer, brain: Brain): Shot | null {
  const shot = choose(round, slot, me, brain);
  if (!shot) return null;
  const L = LEVELS[brain.level];
  const mark = shot.aim.at === "crate" ? -1 : shot.aim.slot;
  if (mark !== brain.biasFor) {
    // A new mark: a fresh misjudgement of it.
    brain.biasFor = mark;
    brain.bias = gauss(brain.rng) * L.aimErr * 0.8;
  }
  shot.errA = brain.bias + gauss(brain.rng) * L.aimErr * 0.6;
  return shot;
}

/** Choose the next shot: a crate worth having, or the target. Null if nothing can be hit. */
function choose(round: Round, slot: number, me: Archer, brain: Brain): Shot | null {
  const L = LEVELS[brain.level];
  const rng = brain.rng;
  const kind = me.held as ArrowKind;

  if (me.held === A_PLAIN) {
    for (const c of round.crates) {
      let go = brain.crates.get(c.id);
      if (go === undefined) brain.crates.set(c.id, (go = rng() < L.crate));
      if (!go) continue;
      const shot = make(round, me, kind, { at: "crate", id: c.id }, L, rng);
      if (shot) return shot;
    }
  }

  const target = pickTarget(round, slot, me, brain);
  if (target < 0) return null;
  return make(round, me, kind, { at: "archer", slot: target, head: rng() < L.head }, L, rng);
}

/**
 * A shot at `aim` with this level's power and error: the power it likes by the flat arc if that's
 * clear, else whichever clear arc gets there soonest (over a block, say). Null if none is clear.
 */
function make(round: Round, me: Archer, kind: ArrowKind, aim: Aim, L: Level, rng: Rng): Shot | null {
  const want = between(rng, L.power);
  const flight = (power: number, lob: boolean) => {
    const shot: Shot = { aim, power, errA: 0, lob };
    const angle = solve(round, me, shot);
    return angle === null ? null : clear(round, me, shot, angle, kind);
  };
  let power = want;
  let lob = false;
  if (flight(want, false) === null) {
    let soonest = Infinity;
    for (let p = 1; p >= 0.3; p -= 0.05) {
      for (const l of [false, true]) {
        const t = flight(p, l);
        if (t !== null && t < soonest) [soonest, power, lob] = [t, p, l];
      }
    }
    if (soonest === Infinity) return null;
  }
  return {
    aim,
    lob,
    power: Math.min(1, Math.max(0.2, power + gauss(rng) * L.powerErr)),
    errA: 0,
  };
}

/** The point a shot is aimed at now. */
function markOf(round: Round, aim: Aim): { x: number; y: number } | null {
  if (aim.at === "crate") {
    const c = round.crates.find((c) => c.id === aim.id);
    return c ? { x: c.x, y: c.y } : null;
  }
  const t = round.archers[aim.slot];
  if (!t) return null;
  if (aim.head) return { x: t.px[HEAD], y: t.py[HEAD] };
  return { x: (t.px[NECK] + t.px[HIP]) / 2, y: (t.py[NECK] + t.py[HIP]) / 2 };
}

/** Where the arrow leaves the bow, loosed at `angle`. */
function originOf(me: Archer, angle: number): { x: number; y: number } {
  return { x: me.px[NECK] + BOW_REACH * Math.cos(angle), y: me.py[NECK] + BOW_REACH * Math.sin(angle) };
}

/**
 * The round flies an arrow a step at a time, gravity first, so it falls a little more than `arcAt`
 * says: this much more per second of flight (units).
 */
const STEP_DROP = 0.5 * ARROW_G * DT;

/** The angle to loose `shot` at now (its error included), or null if the mark is out of reach. */
function solve(round: Round, me: Archer, shot: Shot): number | null {
  const mark = markOf(round, shot.aim);
  if (!mark) return null;
  const speed = speedOf(shot.power, me.held as ArrowKind);
  const crate = shot.aim.at === "crate" ? round.crates.find((c) => shot.aim.at === "crate" && c.id === shot.aim.id) : undefined;
  let angle = Math.atan2(mark.y - me.py[NECK], mark.x - me.px[NECK]);
  let t = 0;
  for (let i = 0; i < 4; i++) {
    const o = originOf(me, angle);
    let { x, y } = mark;
    if (crate) {
      // Where the crate will be when the arrow gets there: it drifts down and sways.
      x = crate.x0 + Math.sin(crate.phase + 1.5 * t) * 44;
      y = crate.y + CRATE_FALL * t;
    }
    const a = aimAt(x - o.x, y - STEP_DROP * t - o.y, speed, shot.lob);
    if (a === null) return null;
    angle = a;
    t = Math.abs(x - o.x) / Math.max(1, Math.abs(speed * Math.cos(a)));
  }
  return angle + shot.errA;
}

/**
 * How long (seconds) the arc of a shot at `angle` takes to reach its mark, or null if a platform or
 * block stops it first.
 */
function clear(round: Round, me: Archer, shot: Shot, angle: number, kind: ArrowKind): number | null {
  const mark = markOf(round, shot.aim);
  if (!mark) return null;
  const o = originOf(me, angle);
  const speed = speedOf(shot.power, kind);
  const vx = speed * Math.cos(angle);
  const vy = speed * Math.sin(angle);
  const dir = Math.sign(mark.x - o.x) || 1;
  for (let k = 1; k < 4 * 60; k++) {
    const p = arcAt(o.x, o.y, vx, vy, k * DT);
    // Within reach of the mark (the arrow is long, the mark is a body or a crate): it's clear.
    if (Math.hypot(p.x - mark.x, p.y - mark.y) < 24 || (p.x - mark.x) * dir > 0) return k * DT;
    if (p.x < 0 || p.x > WORLD_W || p.y > 2000) return null;
    if (blocked(round.solids, p.x, p.y)) return null;
  }
  return null;
}

/** Who to shoot at: stick with the target a while; else the nearest, weakest standing rival. */
function pickTarget(round: Round, slot: number, me: Archer, brain: Brain): number {
  const tick = round.tick;
  const cur = round.archers[brain.target];
  if (brain.target >= 0 && alive(cur) && tick < brain.targetUntil) return brain.target;
  let best = -1;
  let score = Infinity;
  round.archers.forEach((a, i) => {
    if (i === slot || !alive(a) || a.side === me.side) return;
    const dist = Math.hypot(a.rootX - me.rootX, a.rootY - me.rootY);
    const down = a.state === ST_DOWN || a.state === ST_RISE ? 0.6 : 0;
    const s = dist / 1200 + a.hp / 120 + down + (i === brain.target ? -0.3 : 0) + brain.rng() * 0.3;
    if (s < score) {
      score = s;
      best = i;
    }
  });
  brain.target = best;
  brain.targetUntil = tick + Math.round(between(brain.rng, LEVELS[brain.level].focus));
  return best;
}
