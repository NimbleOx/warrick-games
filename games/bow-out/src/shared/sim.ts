// A round of Bow Out: the archers' bodies, the arrows in the air and the crates. The room steps it
// (it's the authority); the home screen's demo steps one of its own. Nothing here knows about
// players, scores or sockets: slots and sides only.
//
// The same seed and the same calls give the same round in one engine. It isn't bit-for-bit the same
// across engines (it uses Math.sin and friends), and needn't be: only the room's copy counts.
import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { PLAT_H, layoutFor, type Block, type Plat } from "./arenas";
import {
  ARROWS,
  ARROW_G,
  A_BOUNCE,
  A_HEAVY,
  A_PLAIN,
  A_SPLIT,
  BODY_G,
  BONES,
  BOUNCES,
  BOUNCE_KEEP,
  BOW_REACH,
  CRATE_FALL,
  CRATE_FIRST,
  CRATE_GAP,
  CRATE_R,
  DODGE_TICKS,
  DRAW_FULL_TICKS,
  DRAW_MIN_TICKS,
  DT,
  DUCK_TICKS,
  ELBOW_B,
  ELBOW_F,
  FOOT_B,
  FOOT_F,
  HAND_B,
  HAND_F,
  HEAD,
  HEAD_R,
  HIP,
  HOP_V,
  KILL_Y,
  KNEE_B,
  KNEE_F,
  MAX_HEALTH,
  MIN_POWER,
  NECK,
  NOCK_TICKS,
  PART_DAMAGE,
  PART_HEAD,
  POINTS,
  SPECIAL_KINDS,
  SPLIT_SPREAD,
  SPLIT_TICKS,
  ST_DOWN,
  ST_DUCK,
  ST_GONE,
  ST_HOP,
  ST_OUT,
  ST_RISE,
  ST_STAND,
  WORLD_H,
  WORLD_W,
  chargeAt,
  impactScale,
  speedOf,
  type ArrowKind,
  type Dodge,
} from "./constants";
import type { ArcherFrame, Frame, SimEvent, Snapshot } from "./protocol";

/** How the bodies behave. Tests and the README's measurements were made with these. */
export const TUNE = {
  /** A hit shoves a standing archer along the platform at this share of the arrow's speed. */
  knock: 0.24,
  /** The most one hit can shove (units a second). */
  knockMax: 540,
  /** The platform slows a shoved archer by this (units/s²). */
  rootFriction: 900,
  /** Left alone this long (ticks), an archer walks back to the middle of the platform at `walk`. */
  calmTicks: 36,
  walk: 50,
  /** Feet this far past a platform's edge have left it. */
  edge: 3,
  /** Feet stop this far short of a guard wall. */
  wallGap: 9,
  /** A head shot at least this fast knocks its target down. */
  headKnockdown: 1150,
  /** A knocked-down body is thrown at this share of the shove, with this much lift (units a second). */
  throwShare: 0.3,
  throwLift: 80,
  /** Hit in the air (hopping), the throw is this share instead: a mistimed hop floors you, it doesn't finish you. */
  throwShareAir: 0.1,
  /** A hit jolts the points of the bone it hit by this share of the shove, and the rest of the body by this. */
  jolt: 1.1,
  joltRest: 0.12,
  /** How much of its speed along a surface a loose body's point keeps, each time it's pushed out of it. */
  rub: 0.45,
  /** Down for at least this long (ticks); then up once at rest on something, or anyway after `downMax` if on something. */
  downMin: 66,
  downMax: 210,
  riseTicks: 27,
  /** An arrow can't hit its own archer for this long after it leaves the bow. */
  selfGrace: 15,
  /** An archer keeps the bow up this long after a shot. */
  aimHold: 14,
  /** The most arrows kept stuck in the arena, and in one body. */
  stuckMax: 40,
  bodyStuckMax: 8,
  /** Who put an archer out by a fall: whoever hit them within this long (ticks). */
  creditTicks: 6 * 60,
} as const;

/** How hard the standing pose pulls each point (a share of the way there each tick). */
const POSE_PULL = [0.2, 0.26, 0.3, 0.24, 0.3, 0.24, 0.3, 0.36, 0.5, 0.36, 0.5];
/** The radius each point of a loose body has against platforms and blocks. */
const POINT_R = [HEAD_R - 1, 6, 7, 4, 4, 4, 4, 5, 5, 5, 5];
/** Pairs of points a loose body keeps at least this far apart, so it doesn't fold flat. */
const KEEP_APART: readonly (readonly [number, number, number])[] = [
  [HEAD, HIP, 44],
  [NECK, KNEE_F, 40],
  [NECK, KNEE_B, 40],
  [HIP, FOOT_F, 30],
  [HIP, FOOT_B, 30],
  [NECK, HAND_F, 14],
  [NECK, HAND_B, 14],
  [KNEE_F, KNEE_B, 6],
];

const HIP_H = 52;
const TORSO = 40;
const NECK_TO_HEAD = 19;

export interface SeatInit {
  slot: number;
  /** Index into the layout's platforms: the archer's own. */
  plat: number;
  side: number;
}

/** Something solid: a platform's slab or a block. Platforms come first, in the layout's order. */
export interface Solid {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Archer {
  slot: number;
  side: number;
  /** The archer's own platform, and the solid stood on now (-1 in the air or loose). */
  home: number;
  plat: number;
  state: number;
  hp: number;
  /** The aim (radians, y down) and the power asked for (0–1). */
  aim: number;
  power: number;
  /** Ticks the draw has been held; -1 when not drawing (or still nocking). */
  drawTicks: number;
  /** A draw is wanted (it begins once the nock is done), and a loose is waiting for the draw's least time. */
  wantDraw: boolean;
  loosing: boolean;
  /** Ticks until the next dodge, and until the next draw can begin. */
  cd: number;
  nk: number;
  /** The special arrow held (A_PLAIN for none). */
  held: ArrowKind;
  /** 1 facing right, -1 left. */
  face: number;
  /** The feet: where the pose stands, while it stands. */
  rootX: number;
  rootY: number;
  rootVx: number;
  rootVy: number;
  /** Ticks left of a duck, since the last hit, in the current down or rise, and of holding the bow up after a shot. */
  duck: number;
  calm: number;
  timer: number;
  aimHold: number;
  /** The points, and where they were a tick ago (Verlet). */
  px: number[];
  py: number[];
  ox: number[];
  oy: number[];
  /** Arrows stuck in the body, four numbers each: bone, u (percent), angle from the bone (milliradians), kind. */
  stuck: number[];
  /** Who last hit them, and when. */
  lastBy: number;
  lastByTick: number;
}

export interface Arrow {
  id: number;
  kind: ArrowKind;
  owner: number;
  side: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Ticks in the air. */
  age: number;
  bounces: number;
  /** One of a Fork's three: it doesn't split again. */
  child: boolean;
}

export interface Crate {
  id: number;
  x: number;
  y: number;
  /** Where it sways about, and where in the sway it is. */
  x0: number;
  phase: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class Round {
  readonly arena: number;
  readonly plats: Plat[];
  readonly blocks: Block[];
  readonly solids: Solid[];
  /** By slot. A slot with nobody in it this round is an archer in ST_GONE. */
  readonly archers: Archer[] = [];
  readonly arrows: Arrow[] = [];
  readonly crates: Crate[] = [];
  /** Arrows stuck in the arena, four numbers each: x, y, angle (milliradians), kind. */
  readonly stuck: number[] = [];
  /** Physics ticks stepped. */
  tick = 0;
  /** False through the countdown: nobody can draw or dodge and no crate comes. */
  open = false;
  private rng: Rng;
  private events: SimEvent[] = [];
  private nextId = 1;
  private nextCrate = -1;

  constructor(o: { seed: number; arena: number; seats: SeatInit[] }) {
    this.rng = mulberry32(o.seed);
    this.arena = o.arena;
    const layout = layoutFor(o.arena, o.seats.length);
    this.plats = layout.plats.map((p) => ({ ...p }));
    this.blocks = layout.blocks.map((b) => ({ ...b }));
    this.solids = [
      ...this.plats.map((p) => ({ x0: p.x - p.w / 2, y0: p.y, x1: p.x + p.w / 2, y1: p.y + PLAT_H })),
      ...this.blocks.map((b) => ({ x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h })),
    ];
    const slots = Math.max(0, ...o.seats.map((s) => s.slot + 1));
    for (let slot = 0; slot < slots; slot++) {
      const seat = o.seats.find((s) => s.slot === slot);
      this.archers.push(this.newArcher(slot, seat));
    }
  }

  // ---------------------------------------------------------------- what players do

  /** Begin a draw, or move the aim of the one in progress. False if the archer can't draw now. */
  draw(slot: number, angle: number, power: number): boolean {
    const a = this.archers[slot];
    // An archer getting up can ask: the draw begins once they're standing.
    if (!a || !this.open || !(canAct(a) || a.state === ST_RISE) || !Number.isFinite(angle) || !Number.isFinite(power))
      return false;
    a.wantDraw = true;
    a.aim = wrap(angle);
    a.power = clamp(power, MIN_POWER, 1);
    return true;
  }

  /**
   * Loose the arrow. It leaves once the draw has been held its least time, with the power asked
   * for or the draw's charge, whichever is less. False if the archer isn't drawing.
   */
  loose(slot: number, angle: number, power: number): boolean {
    const a = this.archers[slot];
    if (!a || !a.wantDraw || !this.draw(slot, angle, power)) return false;
    a.loosing = true;
    return true;
  }

  /** Let the draw down. */
  cancel(slot: number): void {
    const a = this.archers[slot];
    if (a) letDown(a);
  }

  /** Hop or duck. False if the archer can't now (not standing, or the cooldown). */
  dodge(slot: number, kind: Dodge): boolean {
    const a = this.archers[slot];
    if (!a || !this.open || a.state !== ST_STAND || a.cd > 0) return false;
    if (kind === "hop") {
      a.state = ST_HOP;
      a.rootVy = -HOP_V;
      a.plat = -1;
    } else if (kind === "duck") {
      a.state = ST_DUCK;
      a.duck = DUCK_TICKS;
    } else {
      return false;
    }
    a.cd = DODGE_TICKS;
    this.events.push({ e: "dodge", on: slot, k: kind });
    return true;
  }

  /** The archer's player left: out of the round, and gone from the arena. */
  remove(slot: number): void {
    const a = this.archers[slot];
    if (!a || a.state === ST_GONE) return;
    const wasIn = isIn(a);
    a.state = ST_GONE;
    a.hp = 0;
    letDown(a);
    if (wasIn) this.events.push({ e: "out", on: slot, by: -1, how: "left" });
  }

  // ---------------------------------------------------------------- what the room asks

  /** The slots still in the round. */
  standing(): number[] {
    return this.archers.filter(isIn).map((a) => a.slot);
  }

  /** The sides that still have an archer in the round. */
  sidesStanding(): number[] {
    return [...new Set(this.archers.filter(isIn).map((a) => a.side))];
  }

  /** The health a side has left between its archers. */
  health(side: number): number {
    return this.archers.reduce((sum, a) => sum + (isIn(a) && a.side === side ? a.hp : 0), 0);
  }

  /** The round as it is now, with what happened since the last call. */
  frame(): Frame {
    const f = this.buildFrame();
    if (this.events.length) {
      f.ev = this.events;
      this.events = [];
    }
    return f;
  }

  /** The whole round, for a screen that's just arrived. It leaves the events for the next frame. */
  snapshot(run: number): Snapshot {
    return {
      run,
      arena: this.arena,
      plats: this.plats.map((p) => ({ ...p })),
      blocks: this.blocks.map((b) => ({ ...b })),
      on: this.archers.map((a) => a.home),
      f: this.buildFrame(),
      stuck: [...this.stuck],
      body: this.archers.map((a) => [...a.stuck]),
    };
  }

  // ---------------------------------------------------------------- stepping

  /** One physics tick. */
  step(): void {
    this.tick++;
    for (const a of this.archers) this.stepArcher(a);
    this.stepCrates();
    for (let i = this.arrows.length - 1; i >= 0; i--) {
      if (!this.stepArrow(this.arrows[i])) this.arrows.splice(i, 1);
    }
  }

  private stepArcher(a: Archer): void {
    if (a.state === ST_GONE) return;
    if (a.cd > 0) a.cd--;
    if (a.nk > 0) a.nk--;
    if (a.aimHold > 0) a.aimHold--;
    a.calm++;

    if (a.state === ST_DOWN || a.state === ST_OUT) {
      this.stepLoose(a);
      return;
    }

    // The bow.
    if (a.wantDraw && canAct(a)) {
      if (a.drawTicks < 0) {
        if (a.nk === 0) a.drawTicks = 0;
      } else {
        a.drawTicks++;
      }
      if (a.loosing && a.drawTicks >= DRAW_MIN_TICKS) this.fire(a);
    }
    if (a.wantDraw || a.aimHold > 0) a.face = Math.cos(a.aim) >= 0 ? 1 : -1;

    // The feet.
    const fromX = a.rootX;
    const fromY = a.rootY;
    if (a.state === ST_HOP) {
      a.rootVy += BODY_G * DT;
      a.rootX += a.rootVx * DT;
      a.rootY += a.rootVy * DT;
      if (a.rootVy > 0) {
        const on = this.solids.findIndex(
          (s) => s.x1 - s.x0 >= 60 && a.rootX >= s.x0 && a.rootX <= s.x1 && fromY <= s.y0 + 1 && a.rootY >= s.y0,
        );
        if (on >= 0) {
          a.rootY = this.solids[on].y0;
          a.rootVy = 0;
          a.plat = on;
          a.state = ST_STAND;
        } else if (this.floorUnder(a.rootX, fromY) >= KILL_Y) {
          // Coming down with nothing underneath.
          this.shift(a, a.rootX - fromX, a.rootY - fromY);
          this.knockDown(a, this.creditFor(a), a.rootVx, a.rootVy);
          return;
        }
      }
    } else {
      const s = this.solids[a.plat];
      const drag = TUNE.rootFriction * DT;
      a.rootVx = Math.abs(a.rootVx) <= drag ? 0 : a.rootVx - Math.sign(a.rootVx) * drag;
      a.rootX += a.rootVx * DT;
      if (a.rootVx === 0 && a.calm > TUNE.calmTicks && a.state !== ST_RISE) {
        const mid = (s.x0 + s.x1) / 2;
        const stepX = TUNE.walk * DT;
        a.rootX = Math.abs(mid - a.rootX) <= stepX ? mid : a.rootX + Math.sign(mid - a.rootX) * stepX;
      }
      // A guard wall on the platform stops the feet.
      for (const wall of this.solids) {
        if (wall === s || wall.y0 >= a.rootY - 2 || wall.y1 <= a.rootY - 30) continue;
        if (a.rootX <= wall.x0 - TUNE.wallGap || a.rootX >= wall.x1 + TUNE.wallGap) continue;
        a.rootX = fromX < (wall.x0 + wall.x1) / 2 ? wall.x0 - TUNE.wallGap : wall.x1 + TUNE.wallGap;
        a.rootVx = 0;
      }
      if (a.rootX < s.x0 - TUNE.edge || a.rootX > s.x1 + TUNE.edge) {
        // Off the edge: over they go, the head leading.
        this.shift(a, a.rootX - fromX, 0);
        const out = a.rootX < s.x0 ? -1 : 1;
        this.knockDown(a, this.creditFor(a), a.rootVx + out * 60, 0, out * 0.9);
        return;
      }
      if (a.state === ST_DUCK && --a.duck <= 0) a.state = ST_STAND;
      if (a.state === ST_RISE && --a.timer <= 0) a.state = ST_STAND;
    }
    this.shift(a, a.rootX - fromX, a.rootY - fromY);

    // The body: Verlet, pulled to the pose.
    const { tx, ty } = this.pose(a);
    const pull = a.state === ST_RISE ? 0.35 + 0.65 * (1 - a.timer / TUNE.riseTicks) : 1;
    for (let i = 0; i < POINTS; i++) {
      const vx = (a.px[i] - a.ox[i]) * 0.84;
      const vy = (a.py[i] - a.oy[i]) * 0.84;
      a.ox[i] = a.px[i];
      a.oy[i] = a.py[i];
      const k = POSE_PULL[i] * pull;
      a.px[i] += vx + (tx[i] - a.px[i]) * k;
      a.py[i] += vy + (ty[i] - a.py[i]) * k;
    }
    this.bones(a, 1);
  }

  /** A loose body: gravity, the bones, and whatever it lands on. */
  private stepLoose(a: Archer): void {
    const g = BODY_G * DT * DT;
    for (let i = 0; i < POINTS; i++) {
      const vx = (a.px[i] - a.ox[i]) * 0.995;
      const vy = (a.py[i] - a.oy[i]) * 0.995;
      a.ox[i] = a.px[i];
      a.oy[i] = a.py[i];
      a.px[i] += vx;
      a.py[i] += vy + g;
    }
    for (let pass = 0; pass < 4; pass++) {
      this.bones(a, 1);
      for (const [i, j, min] of KEEP_APART) {
        const dx = a.px[j] - a.px[i];
        const dy = a.py[j] - a.py[i];
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d >= min || d < 1e-6) continue;
        const push = (min - d) / d / 2;
        a.px[i] -= dx * push;
        a.py[i] -= dy * push;
        a.px[j] += dx * push;
        a.py[j] += dy * push;
      }
      for (let i = 0; i < POINTS; i++) this.collide(a, i);
    }

    if (a.py[HIP] > KILL_Y) {
      const wasIn = a.state === ST_DOWN;
      a.state = ST_GONE;
      if (wasIn) {
        a.hp = 0;
        this.events.push({ e: "out", on: a.slot, by: this.creditFor(a), how: "fall" });
      }
      return;
    }
    if (a.state !== ST_DOWN) return;

    // Back up, once at rest on something.
    a.timer++;
    if (a.timer < TUNE.downMin) return;
    const hx = a.px[HIP];
    const hy = a.py[HIP];
    const speed = Math.abs(hx - a.ox[HIP]) + Math.abs(hy - a.oy[HIP]);
    const late = a.timer >= TUNE.downMax;
    const reach = late ? 34 : 0;
    // Somewhere wide enough to stand (not the top of a guard wall).
    const on = this.solids.findIndex(
      (s) => s.x1 - s.x0 >= 60 && hx >= s.x0 - reach && hx <= s.x1 + reach && hy >= s.y0 - 46 && hy <= s.y0 + (late ? 40 : 4),
    );
    if (on < 0 || (!late && speed > 1.2)) return;
    const s = this.solids[on];
    const inset = Math.min(14, (s.x1 - s.x0) / 2);
    a.state = ST_RISE;
    a.timer = TUNE.riseTicks;
    a.plat = on;
    a.rootX = clamp(hx, s.x0 + inset, s.x1 - inset);
    a.rootY = s.y0;
    a.rootVx = a.rootVy = 0;
    a.calm = 0;
    this.events.push({ e: "up", on: a.slot });
  }

  /** Keep one point of a loose body out of the platforms and blocks. */
  private collide(a: Archer, i: number): void {
    const r = POINT_R[i];
    for (const s of this.solids) {
      const x = a.px[i];
      const y = a.py[i];
      if (x <= s.x0 - r || x >= s.x1 + r || y <= s.y0 - r || y >= s.y1 + r) continue;
      // Out by the side it came in from, or failing that the nearest.
      const up = y - (s.y0 - r);
      const down = s.y1 + r - y;
      const left = x - (s.x0 - r);
      const right = s.x1 + r - x;
      let side: "up" | "down" | "left" | "right";
      if (a.oy[i] <= s.y0 - r + 0.5) side = "up";
      else if (a.oy[i] >= s.y1 + r - 0.5) side = "down";
      else if (a.ox[i] <= s.x0 - r + 0.5) side = "left";
      else if (a.ox[i] >= s.x1 + r - 0.5) side = "right";
      else {
        const least = Math.min(up, down, left, right);
        side = least === up ? "up" : least === down ? "down" : least === left ? "left" : "right";
      }
      if (side === "up" || side === "down") {
        a.py[i] = side === "up" ? s.y0 - r : s.y1 + r;
        a.oy[i] = a.py[i];
        // The surface rubs.
        a.ox[i] = a.px[i] - (a.px[i] - a.ox[i]) * TUNE.rub;
      } else {
        a.px[i] = side === "left" ? s.x0 - r : s.x1 + r;
        a.ox[i] = a.px[i];
        a.oy[i] = a.py[i] - (a.py[i] - a.oy[i]) * 0.9;
      }
    }
  }

  /** Pull the bones back to their lengths. */
  private bones(a: Archer, passes: number): void {
    for (let pass = 0; pass < passes; pass++) {
      for (const b of BONES) {
        const dx = a.px[b.b] - a.px[b.a];
        const dy = a.py[b.b] - a.py[b.a];
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < 1e-6) continue;
        const push = (d - b.len) / d / 2;
        a.px[b.a] += dx * push;
        a.py[b.a] += dy * push;
        a.px[b.b] -= dx * push;
        a.py[b.b] -= dy * push;
      }
    }
  }

  /** Move every point (and where it was) by the feet's move, so the body goes with them. */
  private shift(a: Archer, dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    for (let i = 0; i < POINTS; i++) {
      a.px[i] += dx;
      a.ox[i] += dx;
      a.py[i] += dy;
      a.oy[i] += dy;
    }
  }

  /** Where a standing archer's points belong: from the feet, the duck, the aim and the draw. */
  private pose(a: Archer): { tx: number[]; ty: number[] } {
    const tx = scratchX;
    const ty = scratchY;
    const f = a.face;
    const x = a.rootX;
    const y = a.rootY;
    const c = a.state === ST_DUCK ? 1 : 0;
    const tuck = a.state === ST_HOP ? 12 : 0;
    const hipY = y - (HIP_H - 24 * c) + tuck * 0.3;
    const hipX = x - f * 4 * c;
    tx[HIP] = hipX;
    ty[HIP] = hipY;
    tx[NECK] = hipX + f * 14 * c;
    ty[NECK] = hipY - (TORSO - 6 * c);
    tx[HEAD] = tx[NECK] + f * (2 + 8 * c);
    ty[HEAD] = ty[NECK] - (NECK_TO_HEAD - 12 * c);
    tx[FOOT_F] = x + f * 9;
    ty[FOOT_F] = y - tuck;
    tx[FOOT_B] = x - f * 9;
    ty[FOOT_B] = y - tuck * 0.6;
    bend(tx, ty, HIP, FOOT_F, KNEE_F, 26, f);
    bend(tx, ty, HIP, FOOT_B, KNEE_B, 26, f);

    const sx = tx[NECK];
    const sy = ty[NECK];
    if (a.wantDraw || a.aimHold > 0) {
      const dx = Math.cos(a.aim);
      const dy = Math.sin(a.aim);
      const q = a.drawTicks < 0 ? 0 : Math.min(1, a.drawTicks / DRAW_FULL_TICKS);
      tx[HAND_F] = sx + dx * BOW_REACH;
      ty[HAND_F] = sy + dy * BOW_REACH;
      const back = BOW_REACH - 8 - 24 * q;
      tx[HAND_B] = sx + dx * back;
      ty[HAND_B] = sy + dy * back;
    } else {
      tx[HAND_F] = sx + f * 17;
      ty[HAND_F] = sy + 29;
      tx[HAND_B] = sx - f * 7;
      ty[HAND_B] = sy + 33;
    }
    // Elbows bend down and back.
    bend(tx, ty, NECK, HAND_F, ELBOW_F, 19, -f);
    bend(tx, ty, NECK, HAND_B, ELBOW_B, 19, -f);
    return { tx, ty };
  }

  // ---------------------------------------------------------------- arrows

  private fire(a: Archer): void {
    const power = clamp(Math.min(a.power, chargeAt(a.drawTicks)), MIN_POWER, 1);
    const kind = a.held;
    const speed = speedOf(power, kind);
    const dx = Math.cos(a.aim);
    const dy = Math.sin(a.aim);
    const id = this.nextId++;
    this.arrows.push({
      id,
      kind,
      owner: a.slot,
      side: a.side,
      x: a.px[NECK] + dx * BOW_REACH,
      y: a.py[NECK] + dy * BOW_REACH,
      vx: dx * speed,
      vy: dy * speed,
      age: 0,
      bounces: kind === A_BOUNCE ? BOUNCES : 0,
      child: false,
    });
    a.held = A_PLAIN;
    a.nk = NOCK_TICKS;
    a.aimHold = TUNE.aimHold;
    a.drawTicks = -1;
    a.wantDraw = a.loosing = false;
    this.events.push({ e: "shot", by: a.slot, id, kind, pw: Math.round(power * 100) });
  }

  /** Fly an arrow one tick. False once it's landed or left the arena. */
  private stepArrow(w: Arrow): boolean {
    w.age++;
    if (w.kind === A_SPLIT && !w.child && w.age === SPLIT_TICKS) {
      const speed = Math.hypot(w.vx, w.vy);
      const at = Math.atan2(w.vy, w.vx);
      for (const off of [-SPLIT_SPREAD, 0, SPLIT_SPREAD]) {
        this.arrows.push({
          ...w,
          id: this.nextId++,
          vx: Math.cos(at + off) * speed,
          vy: Math.sin(at + off) * speed,
          child: true,
        });
      }
      this.events.push({ e: "split", id: w.id, x: Math.round(w.x), y: Math.round(w.y) });
      return false;
    }

    w.vy += ARROW_G * DT;
    const x0 = w.x;
    const y0 = w.y;
    const x1 = x0 + w.vx * DT;
    const y1 = y0 + w.vy * DT;

    // The first thing along this tick's flight.
    let best = 2;
    let what: "archer" | "solid" | "crate" | "wall" | null = null;
    let whom: Archer | null = null;
    let bone = 0;
    let boneU = 0;
    let nx = 0;
    let ny = 0;
    let crate: Crate | null = null;

    for (const a of this.archers) {
      if (a.state === ST_GONE) continue;
      if (a.slot === w.owner ? w.age < TUNE.selfGrace : a.side === w.side) continue;
      for (let b = 0; b < BONES.length; b++) {
        const B = BONES[b];
        let t: number;
        let u = 0;
        if (b === 0) {
          t = segCircle(x0, y0, x1, y1, a.px[HEAD], a.py[HEAD], HEAD_R);
        } else {
          const hit = segCapsule(x0, y0, x1, y1, a.px[B.a], a.py[B.a], a.px[B.b], a.py[B.b], B.r);
          t = hit.t;
          u = hit.u;
        }
        if (t < best) {
          best = t;
          what = "archer";
          whom = a;
          bone = b;
          boneU = u;
        }
      }
    }
    for (const s of this.solids) {
      const hit = segRect(x0, y0, x1, y1, s);
      if (hit && hit.t < best) {
        best = hit.t;
        what = "solid";
        nx = hit.nx;
        ny = hit.ny;
      }
    }
    for (const c of this.crates) {
      const t = segCircle(x0, y0, x1, y1, c.x, c.y, CRATE_R);
      if (t < best) {
        best = t;
        what = "crate";
        crate = c;
      }
    }
    if (w.bounces > 0 && (x1 < 0 || x1 > WORLD_W)) {
      const t = x1 < 0 ? (0 - x0) / (x1 - x0) : (WORLD_W - x0) / (x1 - x0);
      if (t >= 0 && t < best) {
        best = t;
        what = "wall";
        nx = x1 < 0 ? 1 : -1;
        ny = 0;
      }
    }

    if (!what) {
      w.x = x1;
      w.y = y1;
      return !(w.x < -80 || w.x > WORLD_W + 80 || w.y > WORLD_H + 120);
    }

    const hx = x0 + (x1 - x0) * best;
    const hy = y0 + (y1 - y0) * best;
    const ang = Math.atan2(w.vy, w.vx);

    if (what === "archer" && whom) {
      this.hitArcher(w, whom, bone, boneU, hx, hy);
      return false;
    }
    if (what === "crate" && crate) {
      const kind = SPECIAL_KINDS[Math.floor(this.rng() * SPECIAL_KINDS.length)];
      const by = this.archers[w.owner];
      if (by && isIn(by)) by.held = kind;
      this.crates.splice(this.crates.indexOf(crate), 1);
      this.nextCrate = this.tick + this.between(CRATE_GAP);
      this.events.push({ e: "claim", id: crate.id, by: w.owner, kind, x: Math.round(crate.x), y: Math.round(crate.y) });
      return false;
    }
    if (w.bounces > 0) {
      // Off it goes again, a little slower.
      w.bounces--;
      const dot = w.vx * nx + w.vy * ny;
      w.vx = (w.vx - 2 * dot * nx) * BOUNCE_KEEP;
      w.vy = (w.vy - 2 * dot * ny) * BOUNCE_KEEP;
      w.x = hx + nx * 1.5;
      w.y = hy + ny * 1.5;
      this.events.push({ e: "bounce", id: w.id, x: Math.round(hx), y: Math.round(hy) });
      return true;
    }
    this.stuck.push(Math.round(hx), Math.round(hy), Math.round(ang * 1000), w.kind);
    if (this.stuck.length > TUNE.stuckMax * 4) this.stuck.splice(0, 4);
    this.events.push({ e: "stick", id: w.id, kind: w.kind, x: Math.round(hx), y: Math.round(hy), ang: Math.round(ang * 1000) });
    return false;
  }

  private hitArcher(w: Arrow, a: Archer, bone: number, u: number, hx: number, hy: number): void {
    const B = BONES[bone];
    const spec = ARROWS[w.kind];
    const speed = Math.hypot(w.vx, w.vy);
    const dx = w.vx / speed;
    const dy = w.vy / speed;
    const wasIn = isIn(a);
    const dmg = wasIn ? Math.max(1, Math.round(PART_DAMAGE[B.part] * impactScale(speed) * spec.damage)) : 0;
    const knock = Math.min(TUNE.knockMax, speed * TUNE.knock * spec.knock);

    // It sticks where it landed.
    const boneAng = Math.atan2(a.py[B.b] - a.py[B.a], a.px[B.b] - a.px[B.a]);
    const stuckAng = Math.round(wrap(Math.atan2(dy, dx) - boneAng) * 1000);
    const stuckU = Math.round(clamp(bone === 0 ? 0 : u, 0, 1) * 100);
    a.stuck.push(bone, stuckU, stuckAng, w.kind);
    if (a.stuck.length > TUNE.bodyStuckMax * 4) a.stuck.splice(0, 4);

    if (wasIn) {
      a.hp = Math.max(0, a.hp - dmg);
      a.calm = 0;
      if (w.owner !== a.slot) {
        a.lastBy = w.owner;
        a.lastByTick = this.tick;
      }
    }
    const out = wasIn && a.hp <= 0;
    const posed = a.state === ST_STAND || a.state === ST_DUCK || a.state === ST_RISE || a.state === ST_HOP;
    const hard = w.kind === A_HEAVY || a.state === ST_HOP || (B.part === PART_HEAD && speed >= TUNE.headKnockdown);
    const down = posed && (out || hard);

    // The points it hit jump; the rest feel it.
    const jolt = knock * DT;
    for (let i = 0; i < POINTS; i++) {
      const share = i === B.a || i === B.b ? TUNE.jolt : TUNE.joltRest;
      a.ox[i] -= dx * jolt * share;
      a.oy[i] -= dy * jolt * share;
    }
    if (down) {
      const share = a.state === ST_HOP ? TUNE.throwShareAir : TUNE.throwShare;
      this.knockDown(a, w.owner, a.rootVx + dx * knock * share, a.rootVy + dy * knock * share - TUNE.throwLift, 0, out);
    } else if (posed) {
      a.rootVx = clamp(a.rootVx + dx * knock, -TUNE.knockMax, TUNE.knockMax);
    }
    if (out) {
      a.state = ST_OUT;
      letDown(a);
    }

    this.events.push({
      e: "hit",
      id: w.id,
      by: w.owner,
      on: a.slot,
      kind: w.kind,
      bone,
      part: B.part,
      u: stuckU,
      ang: stuckAng,
      x: Math.round(hx),
      y: Math.round(hy),
      dmg,
      hp: a.hp,
      down: down && !out,
      out,
    });
    if (out) this.events.push({ e: "out", on: a.slot, by: w.owner === a.slot ? -1 : w.owner, how: "hit" });
  }

  /**
   * A posed archer goes loose, thrown at (vx, vy) units a second. `tip` leans the throw: the head
   * gets that much more of it than the feet (to go over an edge head first).
   */
  private knockDown(a: Archer, by: number, vx: number, vy: number, tip = 0, quiet = false): void {
    for (let i = 0; i < POINTS; i++) {
      const height = clamp((a.rootY - a.py[i]) / 110, 0, 1);
      const lean = 1 + Math.abs(tip) * height;
      a.ox[i] -= vx * DT * lean;
      a.oy[i] -= vy * DT;
    }
    a.state = ST_DOWN;
    a.timer = 0;
    a.plat = -1;
    a.rootVx = a.rootVy = 0;
    a.duck = 0;
    letDown(a);
    if (!quiet) this.events.push({ e: "down", on: a.slot, by });
  }

  /** Who gets the credit if this archer goes out now without being hit: whoever hit them lately. */
  private creditFor(a: Archer): number {
    return a.lastBy >= 0 && this.tick - a.lastByTick <= TUNE.creditTicks ? a.lastBy : -1;
  }

  /** The top of whatever is under x at or below y (the bottom of the world if nothing is). */
  private floorUnder(x: number, y: number): number {
    let top = KILL_Y;
    for (const s of this.solids) if (x >= s.x0 && x <= s.x1 && s.y0 >= y - 1 && s.y0 < top) top = s.y0;
    return top;
  }

  // ---------------------------------------------------------------- crates

  private stepCrates(): void {
    if (!this.open) return;
    if (this.nextCrate < 0) this.nextCrate = this.tick + this.between(CRATE_FIRST);
    if (!this.crates.length && this.tick >= this.nextCrate) {
      const x0 = 540 + this.rng() * 520;
      const c: Crate = { id: this.nextId++, x: x0, y: -CRATE_R, x0, phase: this.rng() * 6.283 };
      this.crates.push(c);
      this.events.push({ e: "crate", id: c.id, x: Math.round(x0) });
    }
    for (let i = this.crates.length - 1; i >= 0; i--) {
      const c = this.crates[i];
      c.y += CRATE_FALL * DT;
      c.phase += 1.5 * DT;
      c.x = c.x0 + Math.sin(c.phase) * 44;
      if (c.y > WORLD_H + CRATE_R) {
        this.crates.splice(i, 1);
        this.nextCrate = this.tick + this.between(CRATE_GAP);
        this.events.push({ e: "lost", id: c.id });
      }
    }
  }

  private between([lo, hi]: readonly [number, number]): number {
    return lo + Math.floor(this.rng() * (hi - lo + 1));
  }

  // ---------------------------------------------------------------- building

  private newArcher(slot: number, seat: SeatInit | undefined): Archer {
    const a: Archer = {
      slot,
      side: seat?.side ?? -1,
      home: seat?.plat ?? -1,
      plat: seat?.plat ?? -1,
      state: seat ? ST_STAND : ST_GONE,
      hp: seat ? MAX_HEALTH : 0,
      aim: 0,
      power: MIN_POWER,
      drawTicks: -1,
      wantDraw: false,
      loosing: false,
      cd: 0,
      nk: 0,
      held: A_PLAIN,
      face: 1,
      rootX: 0,
      rootY: 0,
      rootVx: 0,
      rootVy: 0,
      duck: 0,
      calm: 0,
      timer: 0,
      aimHold: 0,
      px: new Array<number>(POINTS).fill(0),
      py: new Array<number>(POINTS).fill(0),
      ox: new Array<number>(POINTS).fill(0),
      oy: new Array<number>(POINTS).fill(0),
      stuck: [],
      lastBy: -1,
      lastByTick: 0,
    };
    if (!seat) return a;
    const p = this.plats[seat.plat];
    a.rootX = p.x;
    a.rootY = p.y;
    // Facing the middle of the arena.
    a.face = p.x <= WORLD_W / 2 ? 1 : -1;
    a.aim = a.face > 0 ? -0.3 : Math.PI + 0.3;
    const { tx, ty } = this.pose(a);
    for (let i = 0; i < POINTS; i++) {
      a.px[i] = a.ox[i] = tx[i];
      a.py[i] = a.oy[i] = ty[i];
    }
    return a;
  }

  private buildFrame(): Frame {
    const a: ArcherFrame[] = this.archers.map((r) => {
      const p: number[] = [];
      for (let i = 0; i < POINTS; i++) p.push(Math.round(r.px[i]), Math.round(r.py[i]));
      return {
        s: r.state,
        hp: r.hp,
        an: Math.round(r.aim * 1000),
        dr: r.drawTicks < 0 ? 0 : clamp(Math.round((100 * r.drawTicks) / DRAW_FULL_TICKS), 1, 100),
        cd: r.cd,
        nk: r.nk,
        h: r.held,
        f: r.face,
        p,
      };
    });
    const fl: number[] = [];
    for (const w of this.arrows)
      fl.push(w.id, w.kind, w.owner, Math.round(w.x), Math.round(w.y), Math.round(w.vx), Math.round(w.vy));
    const cr: number[] = [];
    for (const c of this.crates) cr.push(c.id, Math.round(c.x), Math.round(c.y));
    return { k: this.tick, a, fl, cr };
  }
}

// ---------------------------------------------------------------- helpers

const scratchX = new Array<number>(POINTS).fill(0);
const scratchY = new Array<number>(POINTS).fill(0);

/** Still in the round. */
export function isIn(a: Archer): boolean {
  return a.state !== ST_OUT && a.state !== ST_GONE;
}

/** Able to draw and loose: standing, hopping or ducking. */
function canAct(a: Archer): boolean {
  return a.state === ST_STAND || a.state === ST_HOP || a.state === ST_DUCK;
}

function letDown(a: Archer): void {
  a.wantDraw = a.loosing = false;
  a.drawTicks = -1;
}

function wrap(a: number): number {
  const r = a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
  return r <= -Math.PI ? r + 2 * Math.PI : r;
}

/**
 * Put the joint between two points of a two-bone limb (each bone `len` long), bent to the side
 * `dir` (±1, along x where the limb is upright).
 */
function bend(tx: number[], ty: number[], from: number, to: number, joint: number, len: number, dir: number): void {
  let dx = tx[to] - tx[from];
  let dy = ty[to] - ty[from];
  let d = Math.sqrt(dx * dx + dy * dy);
  if (d > len * 2 - 0.01) {
    // Out of reach: bring the end in.
    const k = (len * 2 - 0.01) / d;
    tx[to] = tx[from] + dx * k;
    ty[to] = ty[from] + dy * k;
    dx *= k;
    dy *= k;
    d = len * 2 - 0.01;
  }
  if (d < 1e-6) {
    tx[joint] = tx[from] + dir * len;
    ty[joint] = ty[from];
    return;
  }
  const off = Math.sqrt(Math.max(0, len * len - (d / 2) * (d / 2)));
  // The normal to the limb, on the side `dir` asks for.
  let nx = dy / d;
  let ny = -dx / d;
  if (nx * dir < 0 || (nx === 0 && ny > 0)) {
    nx = -nx;
    ny = -ny;
  }
  tx[joint] = tx[from] + dx / 2 + nx * off;
  ty[joint] = ty[from] + dy / 2 + ny * off;
}

/** How far along the segment (0–1) it first enters the circle; 2 if it doesn't. A start inside counts as 0. */
function segCircle(x0: number, y0: number, x1: number, y1: number, cx: number, cy: number, r: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const fx = x0 - cx;
  const fy = y0 - cy;
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return 0;
  const a = dx * dx + dy * dy;
  if (a < 1e-12) return 2;
  const b = 2 * (fx * dx + fy * dy);
  const disc = b * b - 4 * a * c;
  if (disc < 0) return 2;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t >= 0 && t <= 1 ? t : 2;
}

/**
 * Whether the segment comes within `r` of the bone (ax, ay)–(bx, by): how far along the segment
 * (`t`, 2 for a miss) and how far along the bone (`u`).
 */
function segCapsule(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: number,
): { t: number; u: number } {
  // The closest points of two segments (Ericson, Real-Time Collision Detection 5.1.9).
  const d1x = x1 - x0;
  const d1y = y1 - y0;
  const d2x = bx - ax;
  const d2y = by - ay;
  const rx = x0 - ax;
  const ry = y0 - ay;
  const a = d1x * d1x + d1y * d1y;
  const e = d2x * d2x + d2y * d2y;
  const f = d2x * rx + d2y * ry;
  let s: number;
  let u: number;
  if (a < 1e-12 && e < 1e-12) {
    s = u = 0;
  } else if (a < 1e-12) {
    s = 0;
    u = clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry;
    if (e < 1e-12) {
      u = 0;
      s = clamp(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y;
      const denom = a * e - b * b;
      s = denom > 1e-12 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      u = (b * s + f) / e;
      if (u < 0) {
        u = 0;
        s = clamp(-c / a, 0, 1);
      } else if (u > 1) {
        u = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  const cx = x0 + d1x * s - (ax + d2x * u);
  const cy = y0 + d1y * s - (ay + d2y * u);
  if (cx * cx + cy * cy > r * r) return { t: 2, u };
  // It went in a little before its closest point: back off by about the radius.
  const len = Math.sqrt(a);
  return { t: len > 1e-6 ? Math.max(0, s - r / len) : 0, u };
}

/** Where the segment first enters the rectangle, and the side's normal. Null for a miss or a start inside. */
function segRect(x0: number, y0: number, x1: number, y1: number, s: Solid): { t: number; nx: number; ny: number } | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let tIn = 0;
  let tOut = 1;
  let nx = 0;
  let ny = 0;
  if (Math.abs(dx) < 1e-12) {
    if (x0 < s.x0 || x0 > s.x1) return null;
  } else {
    let t0 = (s.x0 - x0) / dx;
    let t1 = (s.x1 - x0) / dx;
    let n = -1;
    if (t0 > t1) {
      [t0, t1] = [t1, t0];
      n = 1;
    }
    if (t0 > tIn) {
      tIn = t0;
      nx = n;
      ny = 0;
    }
    tOut = Math.min(tOut, t1);
    if (tIn > tOut) return null;
  }
  if (Math.abs(dy) < 1e-12) {
    if (y0 < s.y0 || y0 > s.y1) return null;
  } else {
    let t0 = (s.y0 - y0) / dy;
    let t1 = (s.y1 - y0) / dy;
    let n = -1;
    if (t0 > t1) {
      [t0, t1] = [t1, t0];
      n = 1;
    }
    if (t0 > tIn) {
      tIn = t0;
      nx = 0;
      ny = n;
    }
    tOut = Math.min(tOut, t1);
    if (tIn > tOut) return null;
  }
  // A start inside has no side to stick in.
  if (nx === 0 && ny === 0) return null;
  return { t: tIn, nx, ny };
}
