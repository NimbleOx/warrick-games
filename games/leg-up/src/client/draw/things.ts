// The level's moving parts: loose boxes (crates, planks, blocks) and seesaws, doors, lifts and
// bridges, the pads of plates, checkpoint flags, the exit's lamps and glow, water, and ropes.
// Boxes and movers are painted once into small cached sprites and drawn turned and moved each
// frame; the rest are cheap enough to draw fresh.
import type { BoxDef, Cond, Level, MoverDef } from "../../shared/types";
import { badgeRow, markColor } from "./marks";
import { type Ctx, disc, ellipse, fillRR, hash2, offscreen, rrect, tint } from "./util";

// ---------------------------------------------------------------------------------------------
// Sprites.

/** Room around a sprite for its outline and shadow, in world units. */
const PAD = 4;

interface Sprite {
  c: HTMLCanvasElement;
  w: number;
  h: number;
}

/** Sprites painted once at a resolution (device pixels per world unit), kept by a key. */
export class Sprites {
  private map = new Map<string, Sprite>();
  private res = 0;

  /** Forgets everything when the resolution changes. */
  setRes(res: number): void {
    if (Math.abs(res - this.res) > 0.01) {
      this.map.clear();
      this.res = res;
    }
  }

  clear(): void {
    this.map.clear();
  }

  get(key: string, w: number, h: number, paint: (g: Ctx) => void): Sprite {
    let s = this.map.get(key);
    if (!s) {
      const res = this.res || 1;
      const { c, g } = offscreen((w + PAD * 2) * res, (h + PAD * 2) * res);
      g.scale(res, res);
      g.translate(PAD, PAD);
      paint(g);
      s = { c, w, h };
      this.map.set(key, s);
    }
    return s;
  }
}

/** Draws a sprite centred on `x`, `y`, turned by `a`. */
export function drawSprite(g: Ctx, s: Sprite, x: number, y: number, a: number): void {
  if (a) {
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.drawImage(s.c, -s.w / 2 - PAD, -s.h / 2 - PAD, s.w + PAD * 2, s.h + PAD * 2);
    g.restore();
  } else g.drawImage(s.c, x - s.w / 2 - PAD, y - s.h / 2 - PAD, s.w + PAD * 2, s.h + PAD * 2);
}

// ---------------------------------------------------------------------------------------------
// Boxes.

export function boxKey(b: BoxDef): string {
  return `box:${b.look}:${b.w}x${b.h}:${b.carry ? 1 : 0}:${b.pivot ? 1 : 0}`;
}

export function paintBox(g: Ctx, b: BoxDef): void {
  if (b.pivot) plank(g, b.w, b.h, false, true);
  else if (b.look === "plank") plank(g, b.w, b.h, !b.carry, false);
  else if (b.look === "block") block(g, b.w, b.h, b.carry);
  else if (b.carry) crate(g, b.w, b.h);
  else heavyCrate(g, b.w, b.h);
}

/** A light crate: slats, a hand-hold cut in the top, and a stamp. It reads as "pick me up". */
function crate(g: Ctx, w: number, h: number): void {
  fillRR(g, 0, 0, w, h, 4, "#cf9a60", "#6d4426", 2);
  const inset = Math.min(5, w * 0.14);
  fillRR(g, inset, inset, w - inset * 2, h - inset * 2, 2, "#bb844d");
  const n = Math.max(2, Math.round((h - inset * 2) / 10));
  for (let k = 1; k < n; k++) {
    const y = inset + ((h - inset * 2) * k) / n;
    g.fillStyle = "rgba(90, 50, 22, 0.35)";
    g.fillRect(inset, y - 0.6, w - inset * 2, 1.2);
  }
  // The frame's highlight and nails.
  g.strokeStyle = "rgba(255, 230, 190, 0.45)";
  g.lineWidth = 1.2;
  g.beginPath();
  rrect(g, 1.5, 1.5, w - 3, h - 3, 3);
  g.stroke();
  for (const [nx, ny] of [
    [inset / 2 + 0.5, inset / 2 + 0.5],
    [w - inset / 2 - 0.5, inset / 2 + 0.5],
    [inset / 2 + 0.5, h - inset / 2 - 0.5],
    [w - inset / 2 - 0.5, h - inset / 2 - 0.5],
  ])
    disc(g, nx, ny, 1.2, "#4f3a2a");
  // A hand-hold.
  fillRR(g, w / 2 - Math.min(8, w * 0.2), inset + 2, Math.min(16, w * 0.4), 4.5, 2.2, "#3e2617");
  // The stamp: a ring with two arrows up.
  const sx = w / 2;
  const sy = h / 2 + 3;
  const r = Math.min(w, h) * 0.2;
  g.strokeStyle = "rgba(160, 52, 36, 0.6)";
  g.lineWidth = 1.5;
  g.beginPath();
  g.arc(sx, sy, r, 0, Math.PI * 2);
  g.stroke();
  g.lineCap = "round";
  for (const dx of [-r * 0.35, r * 0.35]) {
    g.beginPath();
    g.moveTo(sx + dx, sy + r * 0.55);
    g.lineTo(sx + dx, sy - r * 0.45);
    g.moveTo(sx + dx - r * 0.28, sy - r * 0.15);
    g.lineTo(sx + dx, sy - r * 0.5);
    g.lineTo(sx + dx + r * 0.28, sy - r * 0.15);
    g.stroke();
  }
}

/** A crate too heavy for one: dark wood, an X brace and iron corners. */
function heavyCrate(g: Ctx, w: number, h: number): void {
  fillRR(g, 0, 0, w, h, 4, "#96643c", "#4c2f1b", 2.2);
  const inset = Math.min(7, w * 0.12);
  fillRR(g, inset, inset, w - inset * 2, h - inset * 2, 2, "#7f5231");
  g.save();
  g.beginPath();
  g.rect(inset, inset, w - inset * 2, h - inset * 2);
  g.clip();
  g.strokeStyle = "#a6714a";
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(inset, inset);
  g.lineTo(w - inset, h - inset);
  g.moveTo(w - inset, inset);
  g.lineTo(inset, h - inset);
  g.stroke();
  g.strokeStyle = "rgba(60, 34, 18, 0.6)";
  g.lineWidth = 1;
  g.stroke();
  g.restore();
  const c = Math.min(12, w * 0.25, h * 0.25);
  for (const [cx, cy, sx, sy] of [
    [0, 0, 1, 1],
    [w, 0, -1, 1],
    [0, h, 1, -1],
    [w, h, -1, -1],
  ]) {
    g.beginPath();
    g.moveTo(cx, cy + sy * c);
    g.lineTo(cx, cy);
    g.lineTo(cx + sx * c, cy);
    g.lineTo(cx + sx * c, cy + sy * 3);
    g.lineTo(cx + sx * 3, cy + sy * 3);
    g.lineTo(cx + sx * 3, cy + sy * c);
    g.closePath();
    g.fillStyle = "#5c6470";
    g.fill();
    disc(g, cx + sx * 5, cy + sy * 5, 1.5, "#c9d0d8");
  }
  // Weight's pull: darker at the foot.
  const foot = g.createLinearGradient(0, h * 0.5, 0, h);
  foot.addColorStop(0, "rgba(40, 22, 10, 0)");
  foot.addColorStop(1, "rgba(40, 22, 10, 0.3)");
  g.fillStyle = foot;
  g.beginPath();
  rrect(g, 0, 0, w, h, 4);
  g.fill();
}

/** A long timber plank. `grips`: rope wraps at both ends, where it's held. `pin`: a seesaw's bolt. */
function plank(g: Ctx, w: number, h: number, grips: boolean, pin: boolean): void {
  const base = pin ? "#c79157" : "#d1a066";
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, tint(base, 0.12));
  grad.addColorStop(1, tint(base, -0.12));
  fillRR(g, 0, 0, w, h, Math.min(5, h / 2), grad, "#6d4426", 2);
  g.strokeStyle = "rgba(110, 62, 28, 0.28)";
  g.lineWidth = 1;
  for (let q = 1; q <= 3; q++) {
    g.beginPath();
    for (let x = 3; x <= w - 3; x += 12) g.lineTo(x, (q / 4) * h + Math.sin(x * 0.04 + q * 2) * 1.4);
    g.stroke();
  }
  for (let x = 40; x < w - 30; x += 80) {
    if (hash2(x, w) < 0.5) ellipse(g, x, h * 0.5, 5, Math.min(2.5, h * 0.18), "rgba(110, 62, 28, 0.35)");
  }
  g.fillStyle = "rgba(255, 232, 190, 0.4)";
  g.fillRect(4, 1.6, w - 8, 1.3);
  for (const x of [5, w - 5]) {
    disc(g, x, h * 0.3, 1.4, "#4f3a2a");
    disc(g, x, h * 0.7, 1.4, "#4f3a2a");
  }
  if (grips) {
    for (const x0 of [9, w - 23]) {
      fillRR(g, x0, -1, 14, h + 2, 2, "#e1c98f", "#8f7642", 1.2);
      g.strokeStyle = "rgba(120, 96, 50, 0.6)";
      g.lineWidth = 1;
      for (let k = 0; k < 4; k++) {
        g.beginPath();
        g.moveTo(x0 + k * 3.5, -1);
        g.lineTo(x0 + k * 3.5 + 3, h + 1);
        g.stroke();
      }
    }
  }
  if (pin) {
    // A painted stripe at each end, and the brass bolt it turns on.
    for (const x0 of [3, w - 15]) {
      g.fillStyle = "rgba(255, 244, 220, 0.5)";
      g.fillRect(x0, 2, 12, h - 4);
    }
    disc(g, w / 2, h / 2, Math.min(7, h * 0.45), "#8a6a34");
    disc(g, w / 2, h / 2, Math.min(5.2, h * 0.34), "#e0b866");
    disc(g, w / 2 - 1.3, h / 2 - 1.3, Math.min(1.8, h * 0.12), "#fff4d0");
  }
}

/** A pale stone block: a bevelled face, chisel marks, and a weight carved into it. */
function block(g: Ctx, w: number, h: number, light: boolean): void {
  fillRR(g, 0, 0, w, h, 6, "#bfb3a0", "#6e6252", 2);
  const b = Math.min(5, w * 0.12, h * 0.12);
  const face = g.createLinearGradient(0, 0, 0, h);
  face.addColorStop(0, "#ece5d8");
  face.addColorStop(1, "#d3c9b7");
  fillRR(g, b, b, w - b * 2, h - b * 2, 4, face);
  for (let k = 0; k < 6; k++) {
    const x = b + 4 + hash2(k, w) * (w - b * 2 - 8);
    const y = b + 4 + hash2(k + 9, h) * (h - b * 2 - 8);
    g.fillStyle = "rgba(120, 104, 86, 0.3)";
    g.fillRect(x, y, 3, 1);
  }
  if (!light) {
    const cx = w / 2;
    const cy = h / 2 + 2;
    const s = Math.min(w, h) * 0.24;
    g.beginPath();
    g.moveTo(cx - s * 0.6, cy - s * 0.5);
    g.lineTo(cx + s * 0.6, cy - s * 0.5);
    g.lineTo(cx + s, cy + s * 0.6);
    g.lineTo(cx - s, cy + s * 0.6);
    g.closePath();
    g.fillStyle = "rgba(110, 96, 80, 0.32)";
    g.fill();
    g.beginPath();
    g.arc(cx, cy - s * 0.72, s * 0.28, 0, Math.PI * 2);
    g.strokeStyle = "rgba(110, 96, 80, 0.4)";
    g.lineWidth = 1.6;
    g.stroke();
  }
  const foot = g.createLinearGradient(0, h * 0.55, 0, h);
  foot.addColorStop(0, "rgba(60, 50, 40, 0)");
  foot.addColorStop(1, "rgba(60, 50, 40, 0.28)");
  g.fillStyle = foot;
  g.beginPath();
  rrect(g, 0, 0, w, h, 6);
  g.fill();
}

// ---------------------------------------------------------------------------------------------
// Movers.

export function moverKey(level: Level, i: number): string {
  const m = level.movers[i];
  return `mover:${level.id}:${level.count}:${i}:${m.w}x${m.h}:${m.look}`;
}

export function paintMover(g: Ctx, level: Level, m: MoverDef): void {
  const { w, h } = m;
  if (m.look === "lift") lift(g, w, h);
  else if (m.look === "bridge") bridge(g, w, h);
  else door(g, w, h);
  const r = Math.max(4, Math.min(9, Math.min(w, h) * 0.36));
  badgeRow(g, level, m.when, w / 2, h / 2, r);
}

function door(g: Ctx, w: number, h: number): void {
  const tall = h >= w;
  const grad = g.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, "#a8703f");
  grad.addColorStop(1, "#8f5b32");
  fillRR(g, 0, 0, w, h, 4, grad, "#4f2f18", 2.2);
  const n = Math.max(1, Math.round((tall ? w : h) / 12));
  const p = (tall ? w : h) / n;
  g.fillStyle = "rgba(60, 32, 14, 0.45)";
  for (let k = 1; k < n; k++) {
    if (tall) g.fillRect(k * p - 0.6, 2, 1.2, h - 4);
    else g.fillRect(2, k * p - 0.6, w - 4, 1.2);
  }
  // Iron bands with rivets.
  for (const at of [0.16, 0.84]) {
    if (tall) {
      const y = h * at - 3.5;
      fillRR(g, -1, y, w + 2, 7, 2, "#4d535d");
      for (let x = 4; x < w - 2; x += 8) disc(g, x, y + 3.5, 1.2, "#b9c0ca");
    } else {
      const x = w * at - 3.5;
      fillRR(g, x, -1, 7, h + 2, 2, "#4d535d");
      for (let y = 4; y < h - 2; y += 8) disc(g, x + 3.5, y, 1.2, "#b9c0ca");
    }
  }
}

function lift(g: Ctx, w: number, h: number): void {
  // Brass rails at the ends, and a deck of boards.
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, "#d6a56b");
  grad.addColorStop(1, "#a9733f");
  fillRR(g, 0, 0, w, h, 4, grad, "#5f3c22", 2);
  g.fillStyle = "rgba(255, 236, 200, 0.5)";
  g.fillRect(3, 1.8, w - 6, 1.6);
  g.fillStyle = "rgba(80, 44, 20, 0.4)";
  for (let x = 16; x < w - 8; x += 16) g.fillRect(x, 3, 1.2, h * 0.45);
  fillRR(g, 2, h - Math.min(7, h * 0.35), w - 4, Math.min(5, h * 0.25), 2, "#c9a35a", "#8a6a34", 1);
  for (const x of [7, w - 7]) {
    disc(g, x, h / 2 + 1, Math.min(5, h * 0.28), "#5c6470");
    disc(g, x, h / 2 + 1, Math.min(2, h * 0.1), "#c9d0d8");
  }
}

function bridge(g: Ctx, w: number, h: number): void {
  const n = Math.max(2, Math.round(w / 15));
  const p = w / n;
  for (let k = 0; k < n; k++) {
    const tone = hash2(k, w) < 0.5 ? "#c99459" : "#b98349";
    fillRR(g, k * p + 0.8, 1, p - 1.6, h - 1, 2.5, tone, "#5f3c22", 1.4);
    g.fillStyle = "rgba(255, 236, 200, 0.35)";
    g.fillRect(k * p + 2.5, 2.4, p - 5, 1.1);
  }
  // Rope binding along the top edge.
  g.strokeStyle = "#e1c98f";
  g.lineWidth = 2.4;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(1, 3);
  for (let k = 1; k <= n; k++) g.quadraticCurveTo((k - 0.5) * p, 5.5, k * p - 1, 3);
  g.stroke();
  g.strokeStyle = "rgba(120, 96, 50, 0.6)";
  g.lineWidth = 0.8;
  g.stroke();
}

// ---------------------------------------------------------------------------------------------
// Plates.

/**
 * A plate's pad: raised when up, sunk into its slot when down (`down` eases between 0 and 1),
 * glowing in its colour when down, and with pips when it needs more than one.
 */
export function platePad(
  g: Ctx,
  x: number,
  y: number,
  w: number,
  i: number,
  down: number,
  need: number,
  load: number,
  latch: boolean,
  now: number,
): void {
  const color = markColor(i);
  const top = y - 6 + down * 4.5;
  if (down > 0.5) {
    const glow = g.createRadialGradient(x + w / 2, y, 0, x + w / 2, y, w * 0.8);
    glow.addColorStop(0, `rgba(255, 236, 170, ${0.45 * down})`);
    glow.addColorStop(1, "rgba(255, 236, 170, 0)");
    g.fillStyle = glow;
    g.fillRect(x - w * 0.3, y - w * 0.8, w * 1.6, w * 0.9);
  }
  const grad = g.createLinearGradient(0, top, 0, top + 7);
  grad.addColorStop(0, tint(color, 0.35 + down * 0.2));
  grad.addColorStop(1, tint(color, -0.15));
  fillRR(g, x, top, w, 7, 3, grad, tint(color, -0.45), 1.5);
  g.fillStyle = "rgba(255, 255, 255, 0.5)";
  g.fillRect(x + 4, top + 1.3, w - 8, 1.2);
  if (latch) {
    // A latch: a little pin that drops into place once it's down.
    const lx = x + w + 4;
    fillRR(g, lx - 2, y - 12 + down * 6, 4, 10, 1.5, "#cfa65c", "#8a6a34", 1);
  }
  if (need > 1) {
    const r = 4;
    const gap = 11;
    const x0 = x + w / 2 - ((need - 1) * gap) / 2;
    const py = y - 18 + Math.sin(now / 400 + i) * 0.8;
    fillRR(g, x0 - 8, py - 7, (need - 1) * gap + 16, 14, 7, "rgba(50, 32, 24, 0.55)");
    for (let k = 0; k < need; k++) {
      const on = k < load;
      disc(g, x0 + k * gap, py, r, on ? "#fff7e6" : "rgba(255, 247, 230, 0.25)");
      disc(g, x0 + k * gap, py, r - 1.4, on ? color : "rgba(50, 32, 24, 0.6)");
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Checkpoints, the exit, water, ropes.

/**
 * A checkpoint's flag on its pole: low and plain until a character touches it, then run up the
 * pole with a dot in the colour of each character that has.
 */
export function flag(g: Ctx, x: number, y: number, raise: number, touched: string[], now: number, seed: number): void {
  const poleH = 78;
  fillRR(g, x - 2.2, y - poleH, 4.4, poleH + 2, 2, "#8a5d3a", "#5a3a22", 1);
  disc(g, x, y - poleH - 2, 3.6, "#e0b866");
  fillRR(g, x - 7, y - 4, 14, 5, 2, "#a89a86", "#6f6252", 1);
  const fy = y - poleH + 4 + (1 - raise) * 34;
  const t = now / 1000;
  const fw = 34;
  const fh = 22;
  g.beginPath();
  g.moveTo(x + 2, fy);
  for (let k = 1; k <= 6; k++) {
    const u = k / 6;
    g.lineTo(x + 2 + u * fw, fy + Math.sin(t * 5 - u * 4 + seed) * 2.2 * u + u * 3);
  }
  g.lineTo(x + 2 + fw * 0.82, fy + fh * 0.5 + Math.sin(t * 5 - 3 + seed) * 2);
  for (let k = 6; k >= 0; k--) {
    const u = k / 6;
    g.lineTo(x + 2 + u * fw, fy + fh + Math.sin(t * 5 - u * 4 + seed) * 2.2 * u - u * 1);
  }
  g.closePath();
  g.fillStyle = touched.length ? "#ffd56a" : "#f3e6cc";
  g.fill();
  g.strokeStyle = touched.length ? "#b9852a" : "#a8977a";
  g.lineWidth = 1.4;
  g.stroke();
  touched.forEach((c, k) => {
    const u = 0.2 + k * 0.17;
    const px = x + 2 + u * fw;
    const py = fy + fh / 2 + Math.sin(t * 5 - u * 4 + seed) * 2.2 * u + u;
    disc(g, px, py, 3.6, "#fffaf0");
    disc(g, px, py, 2.7, c);
  });
}

/** The exit's lamps (one per character, lit in their colour once they're inside) and its glow. */
export function exitFront(g: Ctx, level: Level, home: (string | null)[], fill: number, done: number, now: number): void {
  const e = level.exit;
  if (e.w <= 0) return;
  const t = now / 1000;
  // Warm light spilling from the doorway, stronger as it fills.
  const glow = Math.min(1, fill * 0.7 + done);
  if (glow > 0.01) {
    g.save();
    g.globalCompositeOperation = "lighter";
    const inside = g.createLinearGradient(0, e.y, 0, e.y + e.h);
    inside.addColorStop(0, `rgba(255, 170, 70, ${0.35 * glow})`);
    inside.addColorStop(1, `rgba(255, 210, 120, ${0.6 * glow})`);
    g.fillStyle = inside;
    g.beginPath();
    doorway(g, e.x, e.y, e.w, e.h);
    g.fill();
    g.restore();
  }
  if (done > 0) {
    const cx = e.x + e.w / 2;
    const cy = e.y + e.h * 0.5;
    const R = Math.max(e.w, e.h) * (1.2 + done * 0.6);
    // The light shines up and out, never into the ground under the doorway.
    g.save();
    g.beginPath();
    g.rect(cx - R * 1.5, cy - R * 1.5, R * 3, e.y + e.h - (cy - R * 1.5));
    g.clip();
    g.save();
    g.translate(cx, cy);
    g.rotate(t * 0.25);
    g.globalAlpha = 0.28 * done;
    g.fillStyle = "#fff0b8";
    for (let k = 0; k < 12; k++) {
      g.rotate((Math.PI * 2) / 12);
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(R, -R * 0.09);
      g.lineTo(R, R * 0.09);
      g.closePath();
      g.fill();
    }
    g.restore();
    const halo = g.createRadialGradient(cx, cy, 0, cx, cy, R);
    halo.addColorStop(0, `rgba(255, 236, 170, ${0.5 * done})`);
    halo.addColorStop(1, "rgba(255, 236, 170, 0)");
    g.fillStyle = halo;
    g.fillRect(cx - R, cy - R, R * 2, R * 2);
    g.restore();
  }
  // The lamps along the lintel.
  const n = home.length;
  const gap = Math.min(18, (e.w + 20) / Math.max(1, n));
  const x0 = e.x + e.w / 2 - ((n - 1) * gap) / 2;
  const ly = e.y - 14;
  home.forEach((c, k) => {
    const lx = x0 + k * gap;
    if (c) {
      const pulse = 1 + Math.sin(t * 4 + k) * 0.08;
      const halo = g.createRadialGradient(lx, ly, 0, lx, ly, 14 * pulse);
      halo.addColorStop(0, "rgba(255, 240, 200, 0.85)");
      halo.addColorStop(1, "rgba(255, 240, 200, 0)");
      g.fillStyle = halo;
      g.fillRect(lx - 16, ly - 16, 32, 32);
      disc(g, lx, ly, 5.6, "#fffaf0");
      disc(g, lx, ly, 4.4, c);
    } else {
      disc(g, lx, ly, 5.6, "#5f3c22");
      disc(g, lx, ly, 4.2, "#3a2419");
    }
  });
}

/** The doorway's outline: square at the foot, rounded at the top corners. */
export function doorway(g: Ctx, x: number, y: number, w: number, h: number): void {
  const arch = Math.min(26, w * 0.2, h * 0.35);
  g.moveTo(x, y + h);
  g.lineTo(x, y + arch);
  g.quadraticCurveTo(x, y, x + arch, y);
  g.lineTo(x + w - arch, y);
  g.quadraticCurveTo(x + w, y, x + w, y + arch);
  g.lineTo(x + w, y + h);
  g.closePath();
}

/** Water: a cool translucent pool with a moving surface and glints. Drawn over what's in it. */
export function water(g: Ctx, x: number, y: number, w: number, h: number, now: number): void {
  const t = now / 1000;
  const wave = (px: number) => Math.sin(px * 0.05 + t * 2.2) * 1.8 + Math.sin(px * 0.11 - t * 1.6) * 1.1;
  g.beginPath();
  g.moveTo(x, y + h);
  for (let px = x; px <= x + w; px += 8) g.lineTo(px, y + 3 + wave(px));
  g.lineTo(x + w, y + 3 + wave(x + w));
  g.lineTo(x + w, y + h);
  g.closePath();
  const grad = g.createLinearGradient(0, y, 0, y + h);
  grad.addColorStop(0, "rgba(98, 186, 196, 0.82)");
  grad.addColorStop(1, "rgba(34, 92, 122, 0.92)");
  g.fillStyle = grad;
  g.fill();
  g.strokeStyle = "rgba(220, 250, 246, 0.85)";
  g.lineWidth = 2;
  g.beginPath();
  for (let px = x; px <= x + w; px += 8) g.lineTo(px, y + 3 + wave(px));
  g.stroke();
  for (let k = 0; k < w / 40; k++) {
    const gx = x + ((k * 53 + t * 18) % w);
    const gy = y + 10 + ((k * 29) % Math.max(1, h - 16));
    g.fillStyle = `rgba(230, 255, 250, ${0.25 + 0.2 * Math.sin(t * 2 + k)})`;
    g.fillRect(gx, gy, 8, 1.4);
  }
}

/**
 * A rope between two points, `len` long: a sagging curve when slack, straight when pulled tight.
 * Twisted fibre: a dark core and a light dashed twist over it.
 */
export function rope(g: Ctx, ax: number, ay: number, bx: number, by: number, len: number): void {
  const d = Math.hypot(bx - ax, by - ay);
  const slack = Math.max(0, len - d);
  const sag = Math.min(len * 0.5, Math.sqrt(slack * len) * 0.55);
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2 + sag * 2;
  const taut = slack < 2;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(ax, ay);
  if (taut) g.lineTo(bx, by);
  else g.quadraticCurveTo(mx, my, bx, by);
  g.strokeStyle = "#7d5a36";
  g.lineWidth = taut ? 3.4 : 4;
  g.stroke();
  g.setLineDash([3, 4]);
  g.strokeStyle = taut ? "#f2dca6" : "#dcc08a";
  g.lineWidth = taut ? 1.8 : 2.2;
  g.stroke();
  g.setLineDash([]);
}

export type { Cond };
