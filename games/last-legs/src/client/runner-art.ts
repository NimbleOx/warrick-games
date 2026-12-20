/**
 * The Legs: a round body in the runner's colour, with a face, on two long noodly legs with little
 * shoes. Drawn from a `DrawRunner` alone, plus a little animation state kept per slot (`Anim`):
 * the run cycle's phase (it follows the ground covered), a springy wobble of the body over the
 * hips driven by how the runner's speed changes, squash and stretch on take-off and landing, and
 * blinks.
 *
 * The art is drawn facing right in a frame turned by the runner's lean and mirrored for a runner
 * facing left. The collision circle (radius `R`) is centred on (x, y); the feet stand at y + R and
 * the drawn body rides above them on the legs.
 */

import { shade } from "@warrick/kit/client/color";
import { DIVE, DONE, DOWN, OUT, R, RISE, TUNE, type Runner } from "../shared/sim";
import { STAR, type WorldXf } from "./fx";
import type { DrawRunner } from "./view-api";

const TAU = Math.PI * 2;
/** The drawn body's radius, how far the hips sit under its centre, and a leg at full stretch. */
const BR = 15;
const HIP = 8;
const LEG = 30;
/** The feet's line in the runner's frame. */
const G = R;
/** Half a stride (the run cycle is four of these long), and how high a foot lifts. */
const STRIDE = 14;
const LIFT = 10;
const INK = "#2f2433";
const INK_FAR = "#5b4a5f";

export interface Anim {
  /** The run cycle, radians. */
  phase: number;
  /** The body's sideways wobble over the hips (units) and its speed. */
  wob: number;
  wobV: number;
  /** Squash (+) and stretch (−), and its speed. */
  sq: number;
  sqV: number;
  /** Last frame's velocity, to tell how it changed. */
  pvx: number;
  pvy: number;
  ground: boolean;
  mode: number;
  /** The getting-up clock's start, so its progress is known. */
  riseMax: number;
  /** When the next blink is (performance.now), and a hop's clock once across the line. */
  blinkAt: number;
  seen: boolean;
}

export function newAnim(): Anim {
  return {
    phase: 0,
    wob: 0,
    wobV: 0,
    sq: 0,
    sqV: 0,
    pvx: 0,
    pvy: 0,
    ground: true,
    mode: 0,
    riseMax: 1,
    blinkAt: 0,
    seen: false,
  };
}

export function resetAnim(an: Anim): void {
  an.wob = an.wobV = an.sq = an.sqV = 0;
  an.seen = false;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const onGround = (r: Runner): boolean => r.coy === TUNE.coyote;

/** A jolt to the squash spring: + squashes (a landing), − stretches (a take-off). */
export function kickSquash(an: Anim, amount: number): void {
  an.sqV += amount;
}

/** Moves the runner's animation on by `dt` seconds. */
export function updateAnim(an: Anim, d: DrawRunner, dt: number, now: number): void {
  const r = d.r;
  const ground = onGround(r);
  if (!an.seen) {
    an.seen = true;
    an.pvx = r.vx;
    an.pvy = r.vy;
    an.ground = ground;
    an.mode = r.mode;
    an.blinkAt = now + 800 + Math.random() * 3000;
  }
  if (r.mode !== an.mode) {
    if (r.mode === RISE) an.riseMax = Math.max(1, r.t);
    if (r.mode === DOWN) an.sqV -= 6;
    an.mode = r.mode;
  }
  // Landing squashes by how hard it came down; leaving the ground on the way up stretches.
  if (ground && !an.ground) an.sqV += clamp(an.pvy / 600, 0, 1.4) * 11;
  else if (!ground && an.ground && r.vy < -200) an.sqV -= 5;
  an.ground = ground;

  if (dt > 0) {
    const ax = clamp((r.vx - an.pvx) / dt, -4000, 4000);
    // The body lags what the hips do: it leans back as they speed up and on as they stop.
    const target = r.mode === DOWN || r.mode === OUT ? 0 : clamp(-ax * 0.0024, -9, 9);
    an.wobV += (260 * (target - an.wob) - 13 * an.wobV) * dt;
    an.wob = clamp(an.wob + an.wobV * dt, -11, 11);
    an.sqV += (-420 * an.sq - 15 * an.sqV) * dt;
    an.sq = clamp(an.sq + an.sqV * dt, -0.55, 0.65);
    if (ground && (r.mode === 0 || r.mode === DONE)) {
      const rel = Math.abs(r.vx - r.gvx);
      an.phase = (an.phase + ((rel * dt) / (4 * STRIDE)) * TAU) % TAU;
    }
  }
  an.pvx = r.vx;
  an.pvy = r.vy;
}

// ---------------------------------------------------------------------------------------------
// Colours, worked out once per colour.

interface Look {
  base: string;
  dark: string;
  light: string;
  line: string;
  shoe: string;
}

const looks = new Map<string, Look>();

export function lookOf(color: string): Look {
  let l = looks.get(color);
  if (!l) {
    l = {
      base: color,
      dark: shade(color, -0.2),
      light: shade(color, 0.6),
      line: shade(color, -0.55),
      shoe: shade(color, -0.35),
    };
    looks.set(color, l);
  }
  return l;
}

// ---------------------------------------------------------------------------------------------
// The pose: where the body and feet are, in the runner's own frame (facing right).

const P = {
  bx: 0,
  by: 0,
  rx: BR,
  ry: BR,
  /** Hips, and the far and near feet. */
  hx: 0,
  hy: 0,
  f0x: 0,
  f0y: 0,
  f1x: 0,
  f1y: 0,
  /** Each shoe's tilt. */
  s0: 0,
  s1: 0,
  /** The knees bend forward (+1) or back (−1). */
  knee: 1,
  /** The face's turn about the body's centre, and where the pupils look (−1 up, 1 down). */
  look: 0,
  lookY: 0,
  face: 0,
  /** The whole runner lifted (a hop). */
  lift: 0,
};

const F_NORMAL = 0;
const F_WIDE = 1;
const F_DIVE = 2;
const F_DIZZY = 3;
const F_DAZED = 4;
const F_HAPPY = 5;

function runPose(an: Anim, r: Runner, now: number): void {
  const rel = Math.abs(r.vx - r.gvx);
  const k = clamp(rel / 150, 0, 1);
  const breathe = Math.sin(now * 0.004 + r.slot) * 0.8;
  const u0 = an.phase;
  const u1 = an.phase + Math.PI;
  const sin0 = Math.sin(u0);
  const sin1 = Math.sin(u1);
  // Stance: the foot pushes back along the ground; swing: it lifts and comes forward.
  const r0x = -STRIDE * Math.cos(u0);
  const r0y = G - (sin0 > 0 ? LIFT * sin0 : 0);
  const r1x = -STRIDE * Math.cos(u1);
  const r1y = G - (sin1 > 0 ? LIFT * sin1 : 0);
  P.f0x = -5 + (r0x + 5) * k;
  P.f0y = G + (r0y - G) * k;
  P.f1x = 5 + (r1x - 5) * k;
  P.f1y = G + (r1y - G) * k;
  P.s0 = sin0 > 0 ? -0.35 * sin0 * k : 0;
  P.s1 = sin1 > 0 ? -0.35 * sin1 * k : 0;
  const bob = -Math.abs(Math.cos(an.phase)) * 2.6 * k;
  P.bx = 3 * k;
  P.by = -G - 5 + breathe * (1 - k) + bob;
}

function computePose(an: Anim, d: DrawRunner, now: number): number {
  const r = d.r;
  P.knee = 1;
  P.look = 0;
  P.lookY = 0;
  P.lift = 0;
  P.s0 = P.s1 = 0;
  let face = F_NORMAL;
  const ground = onGround(r);
  if (r.mode === DIVE) {
    // Stretched out along the dive, legs trailing behind (the frame is turned by the lean).
    const fl = Math.sin(now * 0.03 + r.slot) * 3;
    P.bx = 0;
    P.by = -5;
    P.f0x = -3 + fl * 0.4;
    P.f0y = 20 + fl;
    P.f1x = 3 - fl * 0.4;
    P.f1y = 19 - fl;
    P.s0 = 1.2;
    P.s1 = 1.2;
    P.knee = -1;
    P.look = -1.05;
    face = F_DIVE;
  } else if (r.mode === DOWN) {
    // Tumbling: the body rolls (the frame turns with it) and the legs flail.
    P.bx = 0;
    P.by = -2;
    const t = now * 0.026 + r.slot * 1.7;
    const a0 = -0.5 + Math.sin(t) * 1.1;
    const a1 = 0.5 + Math.sin(t * 1.3 + 2) * 1.1;
    P.f0x = Math.sin(a0) * 25;
    P.f0y = P.by + HIP + Math.cos(a0) * 23;
    P.f1x = Math.sin(a1) * 25;
    P.f1y = P.by + HIP + Math.cos(a1) * 23;
    P.s0 = a0;
    P.s1 = a1;
    face = F_DIZZY;
  } else if (r.mode === RISE) {
    // Getting up: pushing up off bent legs.
    const p = clamp(1 - r.t / an.riseMax, 0, 1);
    const e = p * p * (3 - 2 * p);
    P.bx = 0;
    P.by = -2 + (-G - 5 + 2) * e;
    P.f0x = -6;
    P.f0y = G;
    P.f1x = 6;
    P.f1y = G;
    face = p < 0.6 ? F_DAZED : F_NORMAL;
  } else if (!ground && r.mode !== DONE) {
    // In the air: tucked on the way up, reaching for the ground on the way down.
    const t = clamp(r.vy / 450, -1, 1);
    const w = Math.sin(now * 0.02 + r.slot) * 1.5;
    P.bx = 1;
    P.by = -G - 5 - (t < 0 ? 1 : 0);
    if (t < 0) {
      const u = -t;
      P.f0x = -5 - 3 * u + w;
      P.f0y = G - 9 * u;
      P.f1x = 6 + 2 * u;
      P.f1y = G - 12 * u;
      P.s0 = 0.3 * u;
      P.s1 = -0.2 * u;
    } else {
      P.f0x = -4 - 2 * t + w;
      P.f0y = G + 1 * t;
      P.f1x = 6 + 3 * t;
      P.f1y = G - 1 + 2 * t;
      P.s0 = -0.15 * t;
      P.s1 = -0.3 * t;
    }
    P.lookY = t;
    face = F_WIDE;
  } else {
    runPose(an, r, now);
    if (r.mode === DONE) {
      face = F_HAPPY;
      const still = Math.abs(r.vx) < 40;
      if (still) {
        const h = Math.abs(Math.sin(now * 0.0075 + r.slot * 0.9));
        P.lift = h * 11;
        P.f0y -= h * 3;
        P.f1y -= h * 4;
      }
    }
  }
  if (face === F_NORMAL && now > an.blinkAt) {
    if (now > an.blinkAt + 120) an.blinkAt = now + 1800 + Math.random() * 3200;
    else face = -1;
  }
  // The springs: the body sways over the hips, and squashes on them.
  const sq = r.mode === DOWN ? an.sq * 0.6 : an.sq;
  P.bx += an.wob * d.r.face * (r.mode === DIVE ? 0.2 : 1);
  P.rx = BR * (1 + sq * 0.24);
  P.ry = BR * (1 - sq * 0.22);
  if (r.mode === DIVE) {
    P.rx *= 0.9;
    P.ry *= 1.12;
  }
  P.by += sq * 5;
  P.hx = P.bx;
  P.hy = P.by + HIP;
  return face;
}

// ---------------------------------------------------------------------------------------------
// Drawing.

function leg(ctx: CanvasRenderingContext2D, hx: number, hy: number, fx: number, fy: number, knee: number): void {
  const dx = fx - hx;
  const dy = fy - hy;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  // A noodle keeps its length: the shorter the reach, the more it bows.
  const slack = Math.max(0, LEG - len);
  const k = knee * (Math.sqrt(slack * (LEG + len)) * 0.55 + 1.2);
  const cx = (hx + fx) / 2 + (dy / len) * k;
  const cy = (hy + fy) / 2 - (dx / len) * k;
  ctx.moveTo(hx, hy);
  ctx.quadraticCurveTo(cx, cy, fx, fy);
}

function shoe(ctx: CanvasRenderingContext2D, x: number, y: number, tilt: number, fill: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.ellipse(x + 2.4 * Math.cos(tilt), y - 2.4 + 2.4 * Math.sin(tilt), 5.4, 3.3, tilt, 0, TAU);
  ctx.fill();
  ctx.stroke();
}

function eye(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  px: number,
  py: number,
  pr: number,
): void {
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(x + px, y + py, pr, 0, TAU);
  ctx.fill();
}

function drawFace(ctx: CanvasRenderingContext2D, kind: number, bx: number, by: number, lookY: number): void {
  const e1x = bx + 3.5;
  const e2x = bx + 10;
  const ey = by - 3.5;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.1;
  // Cheeks.
  ctx.fillStyle = "rgba(255, 120, 150, 0.42)";
  ctx.beginPath();
  ctx.ellipse(e1x - 2, by + 3, 2.6, 1.6, 0, 0, TAU);
  ctx.ellipse(e2x + 2.5, by + 2.5, 1.8, 1.5, 0, 0, TAU);
  ctx.fill();
  const py = lookY * 1.4;
  switch (kind) {
    case -1: {
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(e1x - 2.8, ey + 0.5);
      ctx.lineTo(e1x + 2.8, ey + 0.5);
      ctx.moveTo(e2x - 2.2, ey + 0.5);
      ctx.lineTo(e2x + 2.2, ey + 0.5);
      ctx.stroke();
      smile(ctx, bx, by);
      break;
    }
    case F_NORMAL:
    case F_DAZED: {
      const dazed = kind === F_DAZED;
      eye(ctx, e1x, ey, 3.3, dazed ? 2.2 : 4.1, 1.1, py + (dazed ? 0.6 : 0), 1.9);
      eye(ctx, e2x, ey - 0.3, 2.6, dazed ? 2 : 3.9, 0.9, py + (dazed ? 0.6 : 0), 1.7);
      if (dazed) {
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(bx + 5, by + 6);
        ctx.quadraticCurveTo(bx + 7.5, by + 4.5, bx + 10.5, by + 6.3);
        ctx.stroke();
      } else smile(ctx, bx, by);
      break;
    }
    case F_WIDE: {
      eye(ctx, e1x, ey - 0.5, 3.6, 4.6, 1, py, 1.5);
      eye(ctx, e2x, ey - 0.8, 2.9, 4.4, 0.8, py, 1.3);
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.ellipse(bx + 8, by + 6.2, 2, 2.6, 0, 0, TAU);
      ctx.fill();
      break;
    }
    case F_DIVE: {
      eye(ctx, e1x, ey, 3.3, 2.6, 1.4, 0, 1.7);
      eye(ctx, e2x, ey - 0.3, 2.6, 2.4, 1.1, 0, 1.5);
      // Brows down, and a big determined grin.
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(e1x - 3, ey - 4.6);
      ctx.lineTo(e1x + 3, ey - 3);
      ctx.moveTo(e2x - 2.4, ey - 3.2);
      ctx.lineTo(e2x + 2.4, ey - 4.4);
      ctx.stroke();
      openMouth(ctx, bx, by, 4.4);
      break;
    }
    case F_DIZZY: {
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let k = 0; k < 2; k++) {
        const x = k ? e2x : e1x;
        ctx.moveTo(x - 2.3, ey - 2.3);
        ctx.lineTo(x + 2.3, ey + 2.3);
        ctx.moveTo(x + 2.3, ey - 2.3);
        ctx.lineTo(x - 2.3, ey + 2.3);
      }
      // A wobbly mouth.
      ctx.moveTo(bx + 4.5, by + 6.5);
      ctx.quadraticCurveTo(bx + 6, by + 4.8, bx + 7.5, by + 6.5);
      ctx.quadraticCurveTo(bx + 9, by + 8.2, bx + 10.5, by + 6.5);
      ctx.stroke();
      break;
    }
    case F_HAPPY: {
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(e1x - 2.8, ey + 1);
      ctx.lineTo(e1x, ey - 2);
      ctx.lineTo(e1x + 2.8, ey + 1);
      ctx.moveTo(e2x - 2.2, ey + 0.8);
      ctx.lineTo(e2x, ey - 2);
      ctx.lineTo(e2x + 2.2, ey + 0.8);
      ctx.stroke();
      openMouth(ctx, bx, by, 4.8);
      break;
    }
  }
}

function smile(ctx: CanvasRenderingContext2D, bx: number, by: number): void {
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(bx + 7.5, by + 3.2, 3.4, 0.2 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();
}

function openMouth(ctx: CanvasRenderingContext2D, bx: number, by: number, w: number): void {
  const cx = bx + 7.5;
  const cy = by + 4;
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.moveTo(cx - w, cy);
  ctx.quadraticCurveTo(cx, cy + w * 1.7, cx + w, cy);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#ff8aa0";
  ctx.beginPath();
  ctx.ellipse(cx + 0.4, cy + w * 0.62, w * 0.5, w * 0.28, 0, 0, TAU);
  ctx.fill();
}

/**
 * Draws one runner under the world transform `w`, at its drawn place and lean, and leaves the
 * transform as `w`. `alpha` fades it (just put back).
 */
export function drawRunner(ctx: CanvasRenderingContext2D, w: WorldXf, d: DrawRunner, an: Anim, now: number, alpha: number): void {
  const r = d.r;
  const look = lookOf(d.color);
  const face = computePose(an, d, now);
  const k = w.k;
  const ground = onGround(r);

  // A soft shadow on whatever it stands on.
  if (ground && r.mode !== DOWN) {
    ctx.setTransform(k, 0, 0, k, w.e, w.f);
    ctx.globalAlpha = 0.2 * alpha;
    ctx.fillStyle = "#3a2433";
    ctx.beginPath();
    ctx.ellipse(d.x + 1, d.y + G + 0.5, 15 - P.lift * 0.5, 3.6, 0, 0, TAU);
    ctx.fill();
  }

  // The runner's own frame: at its centre, turned by its lean, mirrored when facing left.
  const ang = d.a + (r.mode === DIVE ? 0 : an.wob * 0.02 * r.face);
  const c = Math.cos(ang) * k;
  const s = Math.sin(ang) * k;
  const fx = r.face < 0 ? -1 : 1;
  ctx.setTransform(c * fx, s * fx, -s, c, w.e + d.x * k, w.f + d.y * k);
  if (P.lift) ctx.translate(0, -P.lift);
  ctx.globalAlpha = alpha;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // The far leg, then the near one.
  ctx.lineWidth = 3.6;
  ctx.strokeStyle = INK_FAR;
  ctx.beginPath();
  leg(ctx, P.hx - 2.5, P.hy, P.f0x, P.f0y, P.knee);
  ctx.stroke();
  ctx.lineWidth = 1.2;
  shoe(ctx, P.f0x, P.f0y, P.s0, look.dark);
  ctx.lineWidth = 3.8;
  ctx.strokeStyle = INK;
  ctx.beginPath();
  leg(ctx, P.hx + 2.5, P.hy, P.f1x, P.f1y, P.knee);
  ctx.stroke();
  ctx.lineWidth = 1.2;
  shoe(ctx, P.f1x, P.f1y, P.s1, look.shoe);

  // The body: a darker round, the colour over it lit from the top left, a shine and an outline.
  const { bx, by, rx, ry } = P;
  ctx.fillStyle = look.dark;
  ctx.beginPath();
  ctx.ellipse(bx, by, rx, ry, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = look.base;
  ctx.beginPath();
  ctx.ellipse(bx - rx * 0.07, by - ry * 0.09, rx * 0.88, ry * 0.86, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = look.light;
  ctx.globalAlpha = alpha * 0.7;
  ctx.beginPath();
  ctx.ellipse(bx - rx * 0.42, by - ry * 0.46, rx * 0.3, ry * 0.18, -0.6, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = look.line;
  ctx.lineWidth = 1.7;
  ctx.beginPath();
  ctx.ellipse(bx, by, rx, ry, 0, 0, TAU);
  ctx.stroke();

  if (P.look) {
    ctx.translate(bx, by);
    ctx.rotate(P.look);
    ctx.translate(-bx, -by);
  }
  drawFace(ctx, face, bx, by, P.lookY);
  ctx.globalAlpha = 1;
  ctx.setTransform(k, 0, 0, k, w.e, w.f);

  // Dizzy stars over a tumbling or rising runner.
  if (r.mode === DOWN || (r.mode === RISE && r.t > an.riseMax * 0.4)) {
    const fade = r.mode === DOWN ? 1 : clamp((r.t / an.riseMax - 0.4) / 0.3, 0, 1);
    ctx.fillStyle = "#ffd23f";
    ctx.strokeStyle = "#c98a10";
    ctx.lineWidth = 0.35;
    ctx.globalAlpha = fade * alpha;
    const cy = r.mode === DOWN ? d.y - 27 : d.y - 34;
    for (let i = 0; i < 3; i++) {
      const t = now * 0.0065 + (i * TAU) / 3;
      const sx = d.x + Math.cos(t) * 14;
      const sy = cy + Math.sin(t) * 4;
      const sz = 3.4 * (0.8 + 0.25 * Math.sin(t)) * k;
      ctx.setTransform(sz, 0, 0, sz, w.e + sx * k, w.f + sy * k);
      ctx.fill(STAR);
      ctx.stroke(STAR);
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(k, 0, 0, k, w.e, w.f);
  }
}

/** How high over its centre the runner's drawn head reaches (for its name tag). */
export function headTop(d: DrawRunner): number {
  const m = d.r.mode;
  if (m === DOWN || m === DIVE) return d.y - 24;
  return d.y - G - BR - 18;
}
