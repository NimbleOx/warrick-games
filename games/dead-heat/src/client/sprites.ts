/**
 * Everything on the course, drawn in code: one function per obstacle id (`OBSTACLE_SPRITES`, keyed
 * by the registry's ids: adding an obstacle means adding one entry here), the kiln-imp runner and
 * the hot-rivet pickup. All in the logical view's pixels (VIEW_W × VIEW_H), scaled up by the page.
 *
 * The look's rule for danger: anything that hurts glows hot (orange to white); anything you can
 * stand on is cool metal (grey-blue); springs are brass and leather.
 */

import { rgba } from "@warrick/kit/client/color";
import { BODY_H, GROUND_Y, PICKUP_SIZE, RUNNER_H, RUNNER_SCREEN_X, RUNNER_W, VIEW_H } from "../shared/constants";
import type { Obstacle } from "../shared/course";
import { boxTop, type RunnerPhase } from "../shared/runner";

/** Where and when the course is being drawn. */
export interface View {
  ctx: CanvasRenderingContext2D;
  /** The course x drawn at RUNNER_SCREEN_X. */
  camX: number;
  /** The round's clock being drawn (fractional ticks): moving boxes are placed by it. */
  tick: number;
  /** Wall-clock seconds, for flicker and glow. */
  t: number;
}

/** Screen x of a course x, and screen y of a height. */
export const sx = (v: View, x: number): number => Math.round(RUNNER_SCREEN_X + x - v.camX);
export const sy = (h: number): number => Math.round(GROUND_Y - h);

export const PAL = {
  soot: "#1d1615",
  sootEdge: "#080505",
  plate: "#3b3735",
  plateDark: "#2a2625",
  plateEdge: "#77716c",
  rivet: "#8f8780",
  cool: "#6d7886",
  coolHi: "#a9b4c2",
  coolDark: "#3a414b",
  hot: "#ff5a1f",
  hotHi: "#ffc15a",
  hotWhite: "#fff1c9",
  hotDeep: "#8a1c08",
  brass: "#c9a14a",
  brassDark: "#7a5a22",
  leather: "#6b3d24",
  quench: "#2fc4b2",
  brick: "#4a2a22",
  brickHi: "#6a3a2c",
  chain: "#4b4440",
};

/** A pseudo-random number in [0, 1) for an integer (layouts and sparkle; the client may use sin). */
export function noise(i: number): number {
  const s = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

// ---------------------------------------------------------------------------------------------
// Shared pieces.

/** A hole in the running line, from course x0 to x1: dark down to quench liquid glowing below. */
export function drawPit(v: View, x0: number, x1: number): void {
  const { ctx } = v;
  const a = sx(v, x0);
  const b = sx(v, x1);
  if (b < -4 || a > 484) return;
  const top = GROUND_Y;
  ctx.fillStyle = "#060304";
  ctx.fillRect(a, top, b - a, VIEW_H - top);
  // The walls: the plate's cut edge.
  ctx.fillStyle = PAL.plateDark;
  ctx.fillRect(a, top, 2, VIEW_H - top);
  ctx.fillRect(b - 2, top, 2, VIEW_H - top);
  ctx.fillStyle = PAL.plateEdge;
  ctx.fillRect(a - 1, top, 2, 1);
  ctx.fillRect(b - 1, top, 2, 1);
  // The quench below, glowing up the shaft.
  const g = ctx.createLinearGradient(0, VIEW_H - 40, 0, VIEW_H);
  g.addColorStop(0, rgba(PAL.quench, 0));
  g.addColorStop(1, rgba(PAL.quench, 0.45));
  ctx.fillStyle = g;
  ctx.fillRect(a + 2, VIEW_H - 40, b - a - 4, 40);
  ctx.fillStyle = PAL.quench;
  const wob = Math.round(Math.sin(v.t * 3 + x0) * 1);
  ctx.fillRect(a + 2, VIEW_H - 7 + wob, b - a - 4, 1);
  ctx.fillStyle = rgba(PAL.quench, 0.5);
  ctx.fillRect(a + 2, VIEW_H - 6 + wob, b - a - 4, 6);
  // Steam rising.
  for (let i = 0; i < Math.max(1, (b - a) / 14); i++) {
    const n = noise(x0 + i * 7);
    const life = (v.t * 0.6 + n) % 1;
    const px = a + 3 + ((n * 997) % Math.max(1, b - a - 6));
    ctx.fillStyle = rgba("#cfe9e6", 0.25 * (1 - life));
    ctx.fillRect(Math.round(px + Math.sin(life * 6 + i) * 2), Math.round(VIEW_H - 8 - life * 50), 2, 2);
  }
}

/** A hot glow: a soft halo of colour. */
function glow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, a: number): void {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, rgba(color, a));
  g.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

/** One slag tooth filling a hurt box on the ground: jagged, glowing at its tips. */
function drawTooth(v: View, x0: number, x1: number, h: number, seed: number): void {
  const { ctx } = v;
  const a = sx(v, x0);
  const b = sx(v, x1);
  const top = sy(h);
  const mid = Math.round((a + b) / 2 + (noise(seed) - 0.5) * 2);
  const pulse = 0.55 + 0.25 * Math.sin(v.t * 5 + seed);
  glow(ctx, mid, top + h * 0.4, h * 0.9 + 4, PAL.hot, 0.35 * pulse);
  ctx.fillStyle = PAL.hotDeep;
  ctx.beginPath();
  ctx.moveTo(a - 0.5, GROUND_Y);
  ctx.lineTo(a + 1, top + h * 0.45);
  ctx.lineTo(mid, top);
  ctx.lineTo(b - 1, top + h * 0.35);
  ctx.lineTo(b + 0.5, GROUND_Y);
  ctx.closePath();
  ctx.fill();
  // Molten core.
  ctx.fillStyle = PAL.hot;
  ctx.beginPath();
  ctx.moveTo(a + 2, GROUND_Y);
  ctx.lineTo(mid, top + 2);
  ctx.lineTo(b - 2, GROUND_Y);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = PAL.hotHi;
  ctx.fillRect(mid - 1, top + 1, 2, Math.max(2, Math.round(h * 0.35)));
  ctx.fillStyle = PAL.hotWhite;
  ctx.fillRect(mid, top, 1, 2);
}

/** The teeth among an obstacle's boxes (hurt boxes standing on the ground). */
function drawTeeth(v: View, o: Obstacle): void {
  o.boxes.forEach((b, i) => {
    if (b.kind === "hurt" && b.y0 === 0) drawTooth(v, b.x0, b.x1, b.y1, o.id * 13 + i);
  });
}

/** The gaps among an obstacle's boxes. */
function drawGaps(v: View, o: Obstacle): void {
  for (const b of o.boxes) if (b.kind === "gap") drawPit(v, b.x0, b.x1);
}

/** A bellows pad (a spring box), squashed now and then as if it breathes. */
function drawBellows(v: View, x0: number, x1: number, seed: number): void {
  const { ctx } = v;
  const a = sx(v, x0);
  const w = sx(v, x1) - a;
  const breathe = Math.round((Math.sin(v.t * 4 + seed) + 1) * 0.75);
  // Sunk in the plate: the box is from -2 to 0.
  ctx.fillStyle = PAL.leather;
  ctx.fillRect(a, GROUND_Y - 3 - breathe, w, 5 + breathe);
  ctx.fillStyle = "#4a2716";
  for (let i = 0; i < 2 + breathe; i++) ctx.fillRect(a + 1, GROUND_Y - 2 - breathe + i * 2, w - 2, 1);
  ctx.fillStyle = PAL.brass;
  ctx.fillRect(a - 1, GROUND_Y - 5 - breathe, w + 2, 2);
  ctx.fillStyle = "#f0d58a";
  ctx.fillRect(a, GROUND_Y - 5 - breathe, w, 1);
  // An up-arrow chevron: this throws you up.
  const cx = a + Math.round(w / 2);
  const bob = Math.round(((v.t * 2 + seed) % 1) * -4);
  ctx.fillStyle = rgba(PAL.brass, 0.75);
  for (let i = 0; i < 3; i++) {
    ctx.fillRect(cx - 3 + i, GROUND_Y - 12 + bob + i, 1, 1);
    ctx.fillRect(cx + 2 - i, GROUND_Y - 12 + bob + i, 1, 1);
  }
}

/** A plain cool-metal block (something to stand on), with rivets. */
function coolBlock(ctx: CanvasRenderingContext2D, a: number, top: number, w: number, h: number): void {
  ctx.fillStyle = PAL.coolDark;
  ctx.fillRect(a, top, w, h);
  ctx.fillStyle = PAL.cool;
  ctx.fillRect(a + 1, top + 1, w - 2, h - 2);
  ctx.fillStyle = PAL.coolHi;
  ctx.fillRect(a, top, w, 1);
}

/** A hanging chain from the top of the view down to y. */
function chain(ctx: CanvasRenderingContext2D, x: number, y: number, sway = 0): void {
  for (let yy = y - 3; yy > -4; yy -= 3) {
    ctx.fillStyle = (yy / 3) & 1 ? PAL.chain : "#6b625b";
    ctx.fillRect(Math.round(x + sway * (1 - yy / Math.max(1, y))), yy, 1 + ((yy / 3) & 1), 3);
  }
}

// ---------------------------------------------------------------------------------------------
// One function per obstacle id. Each draws its obstacle where it is on the course at `v.tick`.

export type ObstacleSprite = (v: View, o: Obstacle) => void;

export const OBSTACLE_SPRITES: Record<string, ObstacleSprite> = {
  /** Quench pit: a gap with the quench glowing far below. */
  pit: (v, o) => drawGaps(v, o),

  /** Slag teeth: jagged, glowing hot. */
  teeth: (v, o) => drawTeeth(v, o),

  /** Anvil: cool steel, flat-topped, to hop over or onto. */
  anvil: (v, o) => {
    const { ctx } = v;
    const b = o.boxes[0];
    const a = sx(v, b.x0);
    const w = sx(v, b.x1) - a;
    const top = sy(b.y1);
    const h = GROUND_Y - top;
    // Foot, waist and face.
    ctx.fillStyle = PAL.coolDark;
    ctx.fillRect(a, GROUND_Y - 3, w, 3);
    const waist = Math.max(4, Math.round(w * 0.5));
    ctx.fillRect(a + Math.round((w - waist) / 2), top + 4, waist, h - 6);
    ctx.fillStyle = PAL.cool;
    ctx.fillRect(a + Math.round((w - waist) / 2) + 1, top + 4, waist - 2, h - 7);
    ctx.fillRect(a + 1, GROUND_Y - 3, w - 2, 2);
    coolBlock(ctx, a, top, w, 5);
    // A cold glint on the face.
    ctx.fillStyle = "#e4ecf5";
    ctx.fillRect(a + 2 + Math.round(((v.t * 0.5 + o.id * 0.3) % 1) * (w - 5)), top + 1, 2, 1);
  },

  /** Ladle on a chain: a crucible of molten slag hanging low; teeth beneath it sometimes. */
  ladle: (v, o) => {
    const { ctx } = v;
    const hang = o.boxes[0];
    const a = sx(v, hang.x0);
    const b = sx(v, hang.x1);
    const w = b - a;
    const bottom = sy(hang.y0);
    const body = Math.min(22, Math.max(12, Math.round(w * 0.5)));
    const sway = Math.sin(v.t * 1.3 + o.id) * 1.5;
    chain(ctx, a + 3, bottom - body, sway);
    chain(ctx, b - 4, bottom - body, sway);
    // Heat haze under it: the danger is the underside.
    glow(ctx, (a + b) / 2, bottom + 2, w * 0.6 + 6, PAL.hot, 0.35);
    ctx.fillStyle = "#2c1712";
    ctx.fillRect(a, bottom - body, w, body);
    ctx.fillStyle = PAL.hotDeep;
    ctx.fillRect(a + 1, bottom - 6, w - 2, 5);
    ctx.fillStyle = PAL.hot;
    ctx.fillRect(a + 1, bottom - 2, w - 2, 2);
    ctx.fillStyle = PAL.hotHi;
    ctx.fillRect(a + 2, bottom - 1, w - 4, 1);
    // The rim, brimming.
    ctx.fillStyle = PAL.hotWhite;
    ctx.fillRect(a + 2, bottom - body, w - 4, 1);
    ctx.fillStyle = PAL.hot;
    ctx.fillRect(a + 1, bottom - body + 1, w - 2, 2);
    // Drips.
    const drip = (v.t * 1.5 + o.id * 0.37) % 1;
    ctx.fillStyle = rgba(PAL.hotHi, 1 - drip);
    ctx.fillRect(Math.round(a + w * 0.3), bottom + Math.round(drip * 10), 1, 2);
    drawTeeth(v, o);
  },

  /** Bellows: a brass-and-leather pad that throws you high, maybe over a wide pit. */
  bellows: (v, o) => {
    drawGaps(v, o);
    for (const b of o.boxes) if (b.kind === "spring") drawBellows(v, b.x0, b.x1, o.id);
  },

  /** Furnace stack: brick, far too tall to jump, a fire roaring at its mouth. A bellows before it. */
  stack: (v, o) => {
    const { ctx } = v;
    for (const b of o.boxes) {
      if (b.kind === "spring") {
        drawBellows(v, b.x0, b.x1, o.id);
        continue;
      }
      const a = sx(v, b.x0);
      const w = sx(v, b.x1) - a;
      const top = sy(b.y1);
      ctx.fillStyle = PAL.brick;
      ctx.fillRect(a, top, w, GROUND_Y - top);
      ctx.fillStyle = PAL.brickHi;
      for (let y = top + 3, r = 0; y < GROUND_Y; y += 4, r++) {
        for (let x = a + (r & 1 ? 0 : 3); x < a + w - 1; x += 6) ctx.fillRect(x, y, 4, 2);
      }
      // A cool iron cap you can stand on, and the fire's glow above it.
      coolBlock(ctx, a - 1, top, w + 2, 3);
      const flick = 0.6 + 0.3 * Math.sin(v.t * 9 + o.id);
      glow(ctx, a + w / 2, top - 4, 14, PAL.hot, 0.45 * flick);
      ctx.fillStyle = rgba(PAL.hotHi, flick);
      ctx.fillRect(a + 4, top - 3 - Math.round(flick * 3), w - 8, 2);
      // Smoke drifting off.
      for (let i = 0; i < 4; i++) {
        const life = (v.t * 0.4 + i / 4) % 1;
        ctx.fillStyle = rgba("#2a2422", 0.6 * (1 - life));
        const s = 3 + Math.round(life * 6);
        ctx.fillRect(Math.round(a + w / 2 - life * 20 - s / 2), Math.round(top - 8 - life * 40), s, s);
      }
    }
  },

  /** Slag run: teeth and pits in a row, to hop in a rhythm. */
  gauntlet: (v, o) => {
    drawGaps(v, o);
    drawTeeth(v, o);
  },

  /** Ore skip: an iron bin riding up and down on its chains over a wide pit. */
  skip: (v, o) => {
    const { ctx } = v;
    drawGaps(v, o);
    o.boxes.forEach((b) => {
      if (b.kind !== "solid") return;
      // Between two ticks, so it glides.
      const t0 = Math.floor(v.tick);
      const f = v.tick - t0;
      const top = boxTop(o, b, t0) * (1 - f) + boxTop(o, b, t0 + 1) * f;
      const a = sx(v, b.x0);
      const w = sx(v, b.x1) - a;
      const y = sy(top);
      chain(ctx, a + 1, y, 0);
      chain(ctx, a + w - 2, y, 0);
      // The bin hangs under its rim; ore heaped inside, below the rim.
      ctx.fillStyle = "#33302e";
      ctx.beginPath();
      ctx.moveTo(a, y);
      ctx.lineTo(a + w, y);
      ctx.lineTo(a + w - 3, y + 10);
      ctx.lineTo(a + 3, y + 10);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#4e4844";
      for (let x = a + 3; x < a + w - 3; x += 5) ctx.fillRect(x, y + 3, 1, 6);
      coolBlock(ctx, a, y, w, 2);
    });
  },
};

/** Draws an obstacle with its sprite (or its boxes plainly, for an id with no sprite yet). */
export function drawObstacle(v: View, o: Obstacle): void {
  const sprite = OBSTACLE_SPRITES[o.kind];
  if (sprite) return sprite(v, o);
  const { ctx } = v;
  for (const b of o.boxes) {
    if (b.kind === "gap") drawPit(v, b.x0, b.x1);
    else {
      ctx.fillStyle = b.kind === "hurt" ? PAL.hot : b.kind === "spring" ? PAL.brass : PAL.cool;
      const top = boxTop(o, b, Math.floor(v.tick));
      ctx.fillRect(sx(v, b.x0), sy(top), sx(v, b.x1) - sx(v, b.x0), Math.max(1, Math.min(VIEW_H, b.y1 - b.y0)));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The pickup: a hot rivet turning in the air.

export function drawPickup(v: View, x: number, y: number, alpha = 1): void {
  const { ctx } = v;
  const cx = sx(v, x + PICKUP_SIZE / 2);
  const cy = sy(y + PICKUP_SIZE / 2) + Math.round(Math.sin(v.t * 3) * 1.5);
  ctx.globalAlpha = alpha;
  glow(ctx, cx, cy, 12, PAL.hot, 0.5);
  // Turning: its width follows the cosine of its spin.
  const turn = Math.cos(v.t * 5);
  const hw = Math.max(1, Math.round(Math.abs(turn) * 4));
  ctx.fillStyle = PAL.hotDeep;
  ctx.fillRect(cx - hw, cy - 4, hw * 2, 8);
  ctx.fillStyle = PAL.hot;
  ctx.fillRect(cx - hw, cy - 4, hw * 2, 3);
  ctx.fillStyle = turn > 0 ? PAL.hotHi : PAL.hot;
  ctx.fillRect(cx - hw + (hw > 1 ? 1 : 0), cy - 4, Math.max(1, hw * 2 - 2), 1);
  // The shank under the head.
  ctx.fillStyle = PAL.hot;
  ctx.fillRect(cx - Math.max(1, Math.round(hw / 2)), cy - 1, Math.max(1, hw), 5);
  ctx.fillStyle = PAL.hotWhite;
  ctx.fillRect(cx, cy - 3, 1, 1);
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------------------------------------
// The runner: a kiln imp. Soot-dark body, an ember for a head in its colour, little boots.

export interface DrawRunner {
  /** Screen x of its box's left edge. */
  x: number;
  /** Its feet's height above the running line. */
  y: number;
  color: string;
  phase: RunnerPhase;
  /** Ticks in its phase (down, blink), and since it went out. */
  pt: number;
  /** Standing on something. */
  grounded: boolean;
  vy: number;
  /** How far along the course (for the running cycle). */
  dist: number;
  /** 0 to 1: just landed (squashed). */
  squash: number;
  /** Ghosts are see-through, with their name over them. */
  ghost: boolean;
  /** A ghost's tag over it (short, in the tiny font: see `render.ts`), and its initials for a crowd. */
  name?: string;
  initials?: string;
  /** Ticks since it went out (for the puff of smoke), or -1. */
  outFor: number;
}

export function drawRunner(v: View, d: DrawRunner): void {
  const { ctx } = v;
  if (d.phase === "out") {
    if (d.outFor >= 0 && d.outFor < 50) drawPuff(v, d);
    return;
  }
  let alpha = d.ghost ? 0.42 : 1;
  if (d.phase === "blink") alpha *= Math.floor(d.pt / 4) % 2 ? 0.25 : 0.85;
  const feetX = d.x + RUNNER_W / 2;
  let feetY = sy(d.y);
  let angle = 0;
  if (d.phase === "down") {
    // A tumble: spun back, falling away, fading.
    angle = -d.pt * 0.32;
    feetY += Math.round(d.pt * d.pt * 0.03);
    alpha *= Math.max(0, 1 - d.pt / 48);
  }
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(Math.round(feetX), feetY);
  if (angle) {
    ctx.translate(-d.pt * 0.6, -RUNNER_H / 2);
    ctx.rotate(angle);
    ctx.translate(0, RUNNER_H / 2);
  }
  if (d.squash > 0) ctx.scale(1 + 0.25 * d.squash, 1 - 0.28 * d.squash);
  imp(ctx, d, v.t);
  ctx.restore();

  if (d.phase === "down" && d.pt < 18) {
    // Sparks thrown off the crash.
    for (let i = 0; i < 6; i++) {
      const n = noise(i * 3 + d.color.length);
      ctx.fillStyle = rgba(i & 1 ? PAL.hotHi : d.color, (1 - d.pt / 18) * (d.ghost ? 0.5 : 1));
      ctx.fillRect(Math.round(feetX + (n - 0.5) * d.pt * 3), Math.round(feetY - 8 - d.pt * (1.2 + n) + d.pt * d.pt * 0.05), 1, 1);
    }
  }
}

/** The imp, its feet at (0, 0), facing right. */
function imp(ctx: CanvasRenderingContext2D, d: DrawRunner, t: number): void {
  const air = !d.grounded && d.phase !== "down";
  const frame = Math.floor(d.dist / 7) % 4;
  // Legs and boots: a four-frame run, tucked in the air.
  const legs: number[][] = air
    ? [
        [-2, -2],
        [1, -3],
      ]
    : [
        [
          [-3, 0],
          [2, -1],
        ],
        [
          [-1, -1],
          [0, 0],
        ],
        [
          [2, -1],
          [-3, 0],
        ],
        [
          [0, 0],
          [-1, -1],
        ],
      ][frame];
  ctx.fillStyle = PAL.sootEdge;
  for (const [lx, ly] of legs) {
    ctx.fillRect(lx, ly - 4, 1, 3);
    ctx.fillRect(lx - 1, ly - 1, 3, 1);
  }
  ctx.fillStyle = "#3a2a24";
  for (const [lx, ly] of legs) ctx.fillRect(lx - 1, ly - 2, 3, 1);
  // Body: a soot lump, an ember-lit belly.
  const bob = air || frame % 2 ? 0 : 1;
  const by = -4 - 6 + bob;
  ctx.fillStyle = PAL.sootEdge;
  ctx.fillRect(-3, by, 7, 6);
  ctx.fillRect(-2, by - 1, 5, 8);
  ctx.fillStyle = PAL.soot;
  ctx.fillRect(-2, by, 5, 6);
  ctx.fillStyle = rgba(d.color, 0.35);
  ctx.fillRect(-1, by + 2, 3, 2);
  // Arms: back on the ground, up in a rising jump.
  ctx.fillStyle = PAL.sootEdge;
  if (air && d.vy > 0) {
    ctx.fillRect(-4, by - 2, 1, 3);
    ctx.fillRect(4, by - 2, 1, 3);
  } else {
    const swing = frame < 2 ? 1 : -1;
    ctx.fillRect(-4, by + 1 + swing, 1, 3);
    ctx.fillRect(4, by + 1 - swing, 1, 3);
  }
  // Head: an ember in the runner's colour, flickering.
  const hy = by - 3;
  const flick = 0.75 + 0.25 * Math.sin(t * 11 + d.dist * 0.1);
  if (!d.ghost) glow(ctx, 0.5, hy, 8, d.color, 0.45 * flick);
  ctx.fillStyle = d.color;
  ctx.fillRect(-2, hy - 3, 5, 6);
  ctx.fillRect(-3, hy - 2, 7, 4);
  ctx.fillStyle = rgba("#ffffff", 0.55 * flick);
  ctx.fillRect(-1, hy - 2, 2, 2);
  // Flame licking off the top, streaming back.
  ctx.fillStyle = rgba(d.color, 0.8);
  ctx.fillRect(-2 - Math.round(flick), hy - 5, 2, 2);
  ctx.fillRect(0, hy - 4 - Math.round(flick * 2), 1, 1);
  // Eyes, dark slits looking ahead.
  ctx.fillStyle = PAL.sootEdge;
  ctx.fillRect(1, hy - 1, 1, 2);
  ctx.fillRect(3, hy - 1, 1, 2);
}

/** A runner gone out: a puff of soot and a last ember. */
function drawPuff(v: View, d: DrawRunner): void {
  const { ctx } = v;
  const k = d.outFor / 50;
  const cx = d.x + RUNNER_W / 2;
  const cy = sy(Math.max(0, d.y)) - BODY_H / 2;
  for (let i = 0; i < 5; i++) {
    const n = noise(i + 17);
    ctx.fillStyle = rgba("#3a3230", (1 - k) * (d.ghost ? 0.4 : 0.8));
    const s = 2 + Math.round(k * 6 * n + 1);
    ctx.fillRect(Math.round(cx + (n - 0.5) * 18 * k - s / 2), Math.round(cy - k * 16 * (0.5 + n) - s / 2), s, s);
  }
  ctx.fillStyle = rgba(d.color, 1 - k);
  ctx.fillRect(Math.round(cx), Math.round(cy - k * 30), 1, 1);
}
