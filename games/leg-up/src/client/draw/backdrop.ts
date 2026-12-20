// The backdrop behind every level: a golden-hour sky, a low sun, two bands of far hills, the great
// tree the treehouses hang in, near bushes, big quiet leaves and lanterns swaying on their strings,
// and motes of dust drifting in the light. Each band scrolls slower than the level (parallax), so
// it is drawn fresh each frame from a few cheap paths, in CSS pixels of the canvas.
import { rgba } from "@warrick/kit/client/color";
import { type Ctx, clamp, disc, ellipse, hash } from "./util";

/** Where the camera is: its centre in world units, its scale, and the canvas in CSS pixels. */
export interface Cam {
  cx: number;
  cy: number;
  s: number;
  cw: number;
  ch: number;
}

const SKY: [number, string][] = [
  [0, "#9db8d8"],
  [0.38, "#e9c4b0"],
  [0.7, "#ffd9a3"],
  [1, "#ffe9be"],
];

/** A band's screen x for a point `lx` in its own space, scrolling at `f` of the camera. */
const bx = (cam: Cam, lx: number, f: number) => cam.cw / 2 + (lx - cam.cx * f) * cam.s;
/** A band's screen y: `Y` is world units below the screen's middle when the camera is mid-level. */
const by = (cam: Cam, Y: number, fy: number, levelH: number) => cam.ch / 2 + (Y - (cam.cy - levelH / 2) * fy) * cam.s;

/** A wavy ridge filled down to the bottom of the screen; returns its height function (screen y). */
function ridge(
  g: Ctx,
  cam: Cam,
  f: number,
  fy: number,
  levelH: number,
  Y: number,
  waves: [number, number, number][],
  fill: string | CanvasGradient,
): (sx: number) => number {
  const lxOf = (sx: number) => (sx - cam.cw / 2) / cam.s + cam.cx * f;
  const base = by(cam, Y, fy, levelH);
  const yOf = (sx: number) => {
    const lx = lxOf(sx);
    let y = 0;
    for (const [fr, ph, a] of waves) y += Math.sin(lx * fr + ph) * a;
    return base + y * cam.s;
  };
  g.beginPath();
  g.moveTo(-20, cam.ch + 20);
  const step = Math.max(8, cam.cw / 90);
  for (let sx = -20; sx <= cam.cw + 20 + step; sx += step) g.lineTo(sx, yOf(sx));
  g.lineTo(cam.cw + 20 + step, cam.ch + 20);
  g.closePath();
  g.fillStyle = fill;
  g.fill();
  return yOf;
}

/** Draws the whole backdrop. `g` is set to CSS pixels. */
export function drawBackdrop(g: Ctx, cam: Cam, levelH: number, now: number): void {
  const { cw, ch, s } = cam;
  const t = now / 1000;

  // The sky, fixed to the screen.
  const sky = g.createLinearGradient(0, 0, 0, ch);
  for (const [at, c] of SKY) sky.addColorStop(at, c);
  g.fillStyle = sky;
  g.fillRect(0, 0, cw, ch);

  // The low sun, barely moving.
  const sunX = bx(cam, 520, 0.03);
  const sunY = by(cam, -10, 0.05, levelH);
  const sunR = Math.max(cw, ch) * 0.55;
  const glow = g.createRadialGradient(sunX, sunY, 0, sunX, sunY, sunR);
  glow.addColorStop(0, "rgba(255, 244, 214, 0.95)");
  glow.addColorStop(0.12, "rgba(255, 226, 168, 0.6)");
  glow.addColorStop(0.45, "rgba(255, 196, 140, 0.18)");
  glow.addColorStop(1, "rgba(255, 196, 140, 0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, cw, ch);
  disc(g, sunX, sunY, 46 * s, "rgba(255, 249, 232, 0.9)");

  // Soft long clouds catching the light.
  for (let i = -2; i < 6; i++) {
    const cx = bx(cam, i * 700 + hash(i + 40) * 300, 0.06);
    if (cx < -400 || cx > cw + 400) continue;
    const cy = by(cam, -230 - hash(i + 41) * 120, 0.06, levelH);
    const w = (160 + hash(i + 42) * 160) * s;
    g.fillStyle = "rgba(255, 238, 222, 0.55)";
    g.beginPath();
    g.ellipse(cx, cy, w, 14 * s, 0, 0, Math.PI * 2);
    g.ellipse(cx + w * 0.3, cy - 10 * s, w * 0.45, 14 * s, 0, 0, Math.PI * 2);
    g.fill();
  }

  // Far hills: hazy, warm and pale.
  const far = g.createLinearGradient(0, by(cam, 0, 0.1, levelH) - 60 * s, 0, ch);
  far.addColorStop(0, "#d9b2a6");
  far.addColorStop(1, "#e8c9ad");
  ridge(
    g,
    cam,
    0.1,
    0.1,
    levelH,
    40,
    [
      [0.0031, 0.4, 46],
      [0.0077, 1.9, 20],
      [0.019, 0.2, 6],
    ],
    far,
  );

  // Middle hills, with little round trees along their tops.
  const midFill = g.createLinearGradient(0, by(cam, 100, 0.2, levelH) - 40 * s, 0, ch);
  midFill.addColorStop(0, "#c2b585");
  midFill.addColorStop(1, "#b0a676");
  const mid = ridge(
    g,
    cam,
    0.2,
    0.2,
    levelH,
    110,
    [
      [0.0043, 1.1, 34],
      [0.011, 0.3, 12],
    ],
    midFill,
  );
  const span = 64;
  const lx0 = (0 - cw / 2) / s + cam.cx * 0.2;
  const lx1 = (cw - cw / 2) / s + cam.cx * 0.2;
  for (let i = Math.floor(lx0 / span) - 1; i <= Math.ceil(lx1 / span) + 1; i++) {
    if (hash(i + 500) < 0.4) continue;
    const sx = bx(cam, i * span + hash(i + 900) * 30, 0.2);
    const sy = mid(sx) + 3 * s;
    const r = (9 + hash(i + 77) * 8) * s;
    g.fillStyle = "#8f8f5e";
    g.fillRect(sx - 1.2 * s, sy - r * 0.6, 2.4 * s, r * 0.9);
    disc(g, sx, sy - r * 1.05, r, "#9c9c66");
    disc(g, sx - r * 0.25, sy - r * 1.3, r * 0.55, "#b2ad75");
  }

  // The great tree: trunks rising out of frame, with the treehouse world in their branches.
  for (let i = -1; i < 4; i++) {
    const lx = i * 1500 + 300 + hash(i + 7) * 400;
    const sx = bx(cam, lx, 0.38);
    const w = (110 + hash(i + 8) * 50) * s;
    if (sx + w * 3 < 0 || sx - w * 3 > cw) continue;
    const foot = by(cam, 300, 0.3, levelH);
    const trunk = g.createLinearGradient(sx - w / 2, 0, sx + w / 2, 0);
    trunk.addColorStop(0, "#a77f68");
    trunk.addColorStop(0.55, "#b98f74");
    trunk.addColorStop(1, "#8f6a58");
    g.fillStyle = trunk;
    g.beginPath();
    g.moveTo(sx - w * 0.5, -20);
    g.bezierCurveTo(sx - w * 0.45, foot * 0.5, sx - w * 0.6, foot - 40 * s, sx - w * 1.1, foot + 10 * s);
    g.lineTo(sx + w * 1.1, foot + 10 * s);
    g.bezierCurveTo(sx + w * 0.6, foot - 40 * s, sx + w * 0.45, foot * 0.5, sx + w * 0.5, -20);
    g.closePath();
    g.fill();
    // Bark lines.
    g.strokeStyle = "rgba(110, 76, 60, 0.3)";
    g.lineWidth = 2 * s;
    for (let k = 0; k < 4; k++) {
      const ox = (k / 3 - 0.5) * w * 0.7;
      g.beginPath();
      g.moveTo(sx + ox, -10);
      g.bezierCurveTo(sx + ox + 6 * s, foot * 0.4, sx + ox - 6 * s, foot * 0.7, sx + ox * 1.3, foot);
      g.stroke();
    }
    // A branch with a far treehouse on it.
    const side = hash(i + 9) < 0.5 ? -1 : 1;
    const ty = by(cam, -150 - hash(i + 10) * 80, 0.3, levelH);
    g.strokeStyle = "#a07a64";
    g.lineCap = "round";
    g.lineWidth = 22 * s;
    g.beginPath();
    g.moveTo(sx, ty + 30 * s);
    g.quadraticCurveTo(sx + side * w * 1.4, ty + 10 * s, sx + side * w * 2.6, ty - 30 * s);
    g.stroke();
    const hx = sx + side * w * 1.7;
    const hy = ty + 2 * s;
    g.fillStyle = "#b48f74";
    g.fillRect(hx - 34 * s, hy - 46 * s, 68 * s, 46 * s);
    g.fillStyle = "#9a6e5b";
    g.beginPath();
    g.moveTo(hx - 44 * s, hy - 44 * s);
    g.lineTo(hx, hy - 78 * s);
    g.lineTo(hx + 44 * s, hy - 44 * s);
    g.closePath();
    g.fill();
    g.fillStyle = "rgba(255, 214, 140, 0.95)";
    g.fillRect(hx - 9 * s, hy - 34 * s, 18 * s, 16 * s);
  }

  // Near bushes, darker and warmer, rounded.
  const nearFill = g.createLinearGradient(0, by(cam, 200, 0.42, levelH) - 40 * s, 0, ch);
  nearFill.addColorStop(0, "#8fa064");
  nearFill.addColorStop(1, "#6f824f");
  const near = ridge(
    g,
    cam,
    0.42,
    0.42,
    levelH,
    230,
    [
      [0.006, 2.2, 22],
      [0.017, 0.7, 9],
      [0.041, 1.3, 4],
    ],
    nearFill,
  );
  for (let i = -40; i < 80; i++) {
    const sx = bx(cam, i * 90 + hash(i + 300) * 50, 0.42);
    if (sx < -60 || sx > cw + 60 || hash(i + 301) < 0.35) continue;
    const r = (14 + hash(i + 302) * 16) * s;
    disc(g, sx, near(sx) + r * 0.3, r, "#879a5c");
    disc(g, sx - r * 0.3, near(sx) - r * 0.1, r * 0.55, "#9db16c");
  }

  // Lanterns on strings from above, swaying gently, each in its own pool of light.
  for (let i = -6; i < 30; i++) {
    const lx = i * 380 + hash(i + 60) * 160;
    const sx0 = bx(cam, lx, 0.62);
    if (sx0 < -80 || sx0 > cw + 80) continue;
    const len = (70 + hash(i + 61) * 110) * s;
    const top = by(cam, -420, 0.55, levelH);
    const sway = Math.sin(t * 0.9 + i * 1.7) * 0.06;
    const lxS = sx0 + Math.sin(sway) * len;
    const lyS = top + Math.cos(sway) * len;
    if (lyS < -40) continue;
    g.strokeStyle = "rgba(90, 64, 50, 0.55)";
    g.lineWidth = 1.2 * s;
    g.beginPath();
    g.moveTo(sx0, Math.min(top, -10));
    g.lineTo(lxS, lyS);
    g.stroke();
    const lr = 70 * s;
    const pool = g.createRadialGradient(lxS, lyS + 12 * s, 0, lxS, lyS + 12 * s, lr);
    const flick = 0.85 + Math.sin(t * 3.1 + i) * 0.05 + Math.sin(t * 7.3 + i * 2) * 0.03;
    pool.addColorStop(0, `rgba(255, 210, 120, ${0.55 * flick})`);
    pool.addColorStop(1, "rgba(255, 210, 120, 0)");
    g.fillStyle = pool;
    g.fillRect(lxS - lr, lyS + 12 * s - lr, lr * 2, lr * 2);
    // The lantern: a little cap, a glowing paper body, a tassel.
    g.save();
    g.translate(lxS, lyS);
    g.rotate(-sway);
    g.scale(s, s);
    g.fillStyle = "#6d4a3a";
    g.fillRect(-5, 0, 10, 4);
    ellipse(g, 0, 13, 10, 11, "#ffb764");
    ellipse(g, 0, 13, 6.5, 9, "#ffe1a3");
    g.strokeStyle = "rgba(170, 90, 40, 0.5)";
    g.lineWidth = 1;
    g.beginPath();
    g.ellipse(0, 13, 10, 11, 0, 0, Math.PI * 2);
    g.moveTo(0, 2);
    g.lineTo(0, 24);
    g.stroke();
    g.fillStyle = "#6d4a3a";
    g.fillRect(-4, 23, 8, 3);
    g.strokeStyle = "#c0603a";
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(0, 26);
    g.lineTo(0, 32);
    g.stroke();
    g.restore();
  }

  // Big quiet leaves drooping in from the top of the frame.
  for (let i = -6; i < 30; i++) {
    const sx = bx(cam, i * 520 + hash(i + 120) * 260, 0.8);
    if (sx < -260 || sx > cw + 260) continue;
    const topY = by(cam, -480, 0.7, levelH);
    if (topY < -300 * s) continue;
    const sway = Math.sin(t * 0.5 + i * 2.3) * 0.04;
    leafCluster(g, sx, topY, s, i, sway);
  }

  // Motes of dust drifting in the light, fixed to the screen.
  const n = Math.round(clamp((cw * ch) / 26000, 14, 40));
  for (let i = 0; i < n; i++) {
    const px = (hash(i * 3 + 1) * cw + t * (6 + hash(i) * 10) + Math.sin(t * 0.7 + i) * 14) % (cw + 20);
    const py = (hash(i * 3 + 2) * ch - t * (4 + hash(i + 5) * 6) + ch * 4) % ch;
    const a = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(t * 1.3 + i * 2.1));
    disc(g, px, py, 1 + hash(i * 3 + 3) * 1.6, `rgba(255, 246, 214, ${a})`);
  }
}

/** A hanging spray of big soft leaves, from a point at the top of the frame. */
function leafCluster(g: Ctx, x: number, y: number, s: number, seed: number, sway: number): void {
  g.save();
  g.translate(x, y);
  g.rotate(sway);
  g.scale(s, s);
  const count = 3 + Math.floor(hash(seed + 130) * 3);
  g.strokeStyle = "rgba(74, 92, 52, 0.55)";
  g.lineWidth = 5;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(0, -60);
  g.quadraticCurveTo(10, 60, -10, 150);
  g.stroke();
  for (let k = 0; k < count; k++) {
    const along = 40 + k * 34;
    const side = k % 2 ? 1 : -1;
    const ang = side * (0.6 + hash(seed * 7 + k) * 0.5) + 1.5708;
    const len = 90 + hash(seed * 5 + k) * 60;
    const px = Math.sin(along / 60) * 6;
    leaf(g, px, along, ang, len, k % 2 ? "#5f7a45" : "#6d8a4e");
  }
  g.restore();
}

function leaf(g: Ctx, x: number, y: number, ang: number, len: number, color: string): void {
  g.save();
  g.translate(x, y);
  g.rotate(ang - 1.5708);
  const w = len * 0.36;
  g.beginPath();
  g.moveTo(0, 0);
  g.bezierCurveTo(w, len * 0.25, w * 0.9, len * 0.75, 0, len);
  g.bezierCurveTo(-w * 0.9, len * 0.75, -w, len * 0.25, 0, 0);
  g.fillStyle = rgba(color, 0.92);
  g.fill();
  g.strokeStyle = "rgba(220, 230, 170, 0.35)";
  g.lineWidth = 1.6;
  g.beginPath();
  g.moveTo(0, 2);
  g.quadraticCurveTo(w * 0.12, len * 0.5, 0, len * 0.95);
  g.stroke();
  g.restore();
}
