// Everything in a level that never moves, painted once into the view's cached layer in world
// units: the ground, timber and stone; spikes; the housings plates sit in; the faint tracks movers
// run along; the stands under seesaws; signs on their boards; and the exit's doorway.
import type { Level, Solid } from "../../shared/types";
import { badge, markColor, moverMarks } from "./marks";
import { type Ctx, FONT, disc, ellipse, fillRR, hash, hash2, rrect, tint } from "./util";

/** Paints the level's still parts. `g` is set so one unit is one world unit. */
export function paintStatic(g: Ctx, level: Level): void {
  for (const m of level.movers) moverTrack(g, level, m);
  for (const s of level.signs) sign(g, level, s.x, s.y, s.text);
  exitBack(g, level);
  level.boxes.forEach((b) => {
    if (b.pivot) seesawStand(g, level, b.x + b.w / 2, b.y + b.h / 2);
  });
  level.solids.forEach((s, i) => solid(g, level, s, i));
  for (const h of level.hazards) if (h.look === "spikes") spikes(g, h.x, h.y, h.w, h.h);
  level.plates.forEach((p, i) => plateHousing(g, p.x, p.y, p.w, i));
}

// ---------------------------------------------------------------------------------------------
// Solids.

/** The parts of a solid's top (in its own x, 0 to w) that nothing else covers: where grass grows. */
function openTop(level: Level, s: Solid, i: number): [number, number][] {
  if (s.a !== 0) return [[0, s.w]];
  const runs: [number, number][] = [];
  let start = -1;
  const step = 6;
  for (let x = 0; x <= s.w; x += step) {
    const wx = s.x + Math.min(x, s.w - 0.5);
    const wy = s.y - 3;
    const covered = level.solids.some((o, j) => j !== i && o.a === 0 && wx > o.x && wx < o.x + o.w && wy > o.y && wy < o.y + o.h);
    if (!covered && start < 0) start = x;
    if (covered && start >= 0) {
      runs.push([start, x]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start, s.w]);
  return runs;
}

function solid(g: Ctx, level: Level, s: Solid, i: number): void {
  g.save();
  g.translate(s.x + s.w / 2, s.y + s.h / 2);
  if (s.a) g.rotate(s.a);
  g.translate(-s.w / 2, -s.h / 2);
  const top = openTop(level, s, i);
  if (s.look === "wood") wood(g, s.w, s.h, i);
  else if (s.look === "stone") stone(g, s.w, s.h, i, top);
  else ground(g, s.w, s.h, i, top);
  g.restore();
}

function ground(g: Ctx, w: number, h: number, seed: number, top: [number, number][]): void {
  const r = Math.min(14, w / 2, h / 2);
  g.save();
  g.beginPath();
  rrect(g, 0, 0, w, h, r);
  const earth = g.createLinearGradient(0, 0, 0, Math.min(h, 260));
  earth.addColorStop(0, "#a8744a");
  earth.addColorStop(0.5, "#8c5c3b");
  earth.addColorStop(1, "#6c452f");
  g.fillStyle = earth;
  g.fill();
  g.clip();
  // Layered earth: soft wavy bands, alternately darker and lighter.
  for (let k = 0, y = 26; y < h + 20; k++, y += 30 + hash2(seed, k) * 22) {
    g.beginPath();
    g.moveTo(-5, y);
    for (let x = 0; x <= w + 20; x += 20) g.lineTo(x, y + Math.sin(x * 0.03 + k * 1.7 + seed) * 4);
    g.lineTo(w + 20, y + 14);
    for (let x = w + 20; x >= -5; x -= 20) g.lineTo(x, y + 14 + Math.sin(x * 0.025 + k) * 3);
    g.closePath();
    g.fillStyle = k % 2 ? "rgba(70, 40, 24, 0.16)" : "rgba(255, 214, 160, 0.09)";
    g.fill();
  }
  // Pebbles and the odd root.
  for (let gx = 0; gx < w; gx += 26) {
    for (let gy = 18; gy < h; gy += 24) {
      const v = hash2(gx + seed * 977, gy);
      if (v > 0.32) continue;
      const px = gx + hash2(gx, gy + 1) * 20;
      const py = gy + hash2(gx + 3, gy) * 18;
      ellipse(g, px, py + 1, 2.5 + v * 8, 1.8 + v * 5, "rgba(50, 28, 18, 0.18)");
      ellipse(g, px, py, 2.2 + v * 8, 1.6 + v * 5, v < 0.1 ? "rgba(236, 214, 186, 0.5)" : "rgba(196, 160, 120, 0.45)");
    }
  }
  g.strokeStyle = "rgba(76, 46, 30, 0.45)";
  g.lineWidth = 1.6;
  g.lineCap = "round";
  for (let x = 30; x < w - 20; x += 70) {
    if (hash2(x, seed + 5) < 0.55) continue;
    g.beginPath();
    g.moveTo(x, 10);
    g.bezierCurveTo(x + 8, 22, x - 6, 30, x + 5, 44);
    g.stroke();
  }
  // A soft shade along the sides and bottom, for roundness.
  const side = g.createLinearGradient(0, 0, w, 0);
  const e = Math.min(0.5, 16 / w);
  side.addColorStop(0, "rgba(60, 34, 20, 0.28)");
  side.addColorStop(e, "rgba(60, 34, 20, 0)");
  side.addColorStop(1 - e, "rgba(60, 34, 20, 0)");
  side.addColorStop(1, "rgba(60, 34, 20, 0.28)");
  g.fillStyle = side;
  g.fillRect(0, 0, w, h);
  g.restore();
  g.beginPath();
  rrect(g, 0, 0, w, h, r);
  g.strokeStyle = "rgba(66, 40, 26, 0.6)";
  g.lineWidth = 2;
  g.stroke();
  for (const [a, b] of top) grass(g, a, b, w, seed);
}

/** A grassy lip along the top from `a` to `b`, overhanging a little at the solid's own ends. */
function grass(g: Ctx, a: number, b: number, w: number, seed: number): void {
  const x0 = a <= 0 ? -4 : a;
  const x1 = b >= w ? w + 4 : b;
  const len = x1 - x0;
  if (len < 4) return;
  // The turf: a band with a scalloped lower edge.
  g.beginPath();
  g.moveTo(x0, 2);
  g.quadraticCurveTo(x0, -3, x0 + 4, -3);
  g.lineTo(x1 - 4, -3);
  g.quadraticCurveTo(x1, -3, x1, 2);
  const n = Math.max(1, Math.round(len / 30));
  const step = len / n;
  for (let k = n; k > 0; k--) {
    const xa = x0 + k * step;
    const xb = xa - step;
    const dip = 8 + hash2(k + Math.round(x0), seed) * 6;
    const lean = (hash2(k, seed + 3) - 0.5) * step * 0.4;
    g.quadraticCurveTo((xa + xb) / 2 + lean, dip + 3, xb, 6);
  }
  g.closePath();
  const turf = g.createLinearGradient(0, -3, 0, 12);
  turf.addColorStop(0, "#9fd05e");
  turf.addColorStop(0.5, "#7fb24a");
  turf.addColorStop(1, "#5f9238");
  g.fillStyle = turf;
  g.fill();
  g.strokeStyle = "rgba(52, 86, 30, 0.55)";
  g.lineWidth = 1.4;
  g.stroke();
  g.fillStyle = "rgba(220, 245, 160, 0.55)";
  g.fillRect(x0 + 3, -2.5, len - 6, 1.6);
  // Blades and the odd flower.
  g.strokeStyle = "#6fa242";
  g.lineWidth = 1.5;
  g.lineCap = "round";
  for (let x = x0 + 4; x < x1 - 3; x += 7) {
    const v = hash2(Math.round(x), seed + 11);
    if (v < 0.45) continue;
    const hgt = 3 + v * 5;
    g.beginPath();
    g.moveTo(x, -2);
    g.quadraticCurveTo(x + 1, -2 - hgt * 0.6, x + (v - 0.7) * 6, -2 - hgt);
    g.stroke();
    if (v > 0.94) {
      disc(g, x + (v - 0.7) * 6, -3 - hgt, 2.2, hash(x) < 0.5 ? "#fff3d6" : "#ffb3a7");
      disc(g, x + (v - 0.7) * 6, -3 - hgt, 0.9, "#f2b33d");
    }
  }
}

function wood(g: Ctx, w: number, h: number, seed: number): void {
  const across = w >= h;
  const span = across ? h : w;
  const n = Math.max(1, Math.round(span / 18));
  const p = span / n;
  g.save();
  g.beginPath();
  rrect(g, 0, 0, w, h, 5);
  g.fillStyle = "#b98251";
  g.fill();
  g.clip();
  for (let k = 0; k < n; k++) {
    const tone = hash2(seed, k);
    const fill = tone < 0.33 ? "#c48d5a" : tone < 0.66 ? "#b77f4d" : "#ad7544";
    g.fillStyle = fill;
    if (across) g.fillRect(0, k * p, w, p);
    else g.fillRect(k * p, 0, p, h);
    // Grain: thin wavy lines along the plank.
    g.strokeStyle = "rgba(110, 62, 28, 0.22)";
    g.lineWidth = 1;
    for (let q = 1; q <= 2; q++) {
      g.beginPath();
      const off = (q / 3) * p + (hash2(k, q + seed) - 0.5) * 3;
      const len = across ? w : h;
      for (let t = 0; t <= len; t += 14) {
        const wob = Math.sin(t * 0.045 + k * 2 + q) * 1.6;
        if (across) g.lineTo(t, k * p + off + wob);
        else g.lineTo(k * p + off + wob, t);
      }
      g.stroke();
    }
    // A knot, sometimes.
    if (hash2(k + 9, seed) < 0.5) {
      const along = (0.2 + hash2(k, seed + 4) * 0.6) * (across ? w : h);
      const kx = across ? along : k * p + p / 2;
      const ky = across ? k * p + p / 2 : along;
      ellipse(g, kx, ky, across ? 4.5 : 2.4, across ? 2.4 : 4.5, "rgba(110, 62, 28, 0.35)");
    }
    // The seam to the next plank and a highlight on its near edge.
    g.fillStyle = "rgba(80, 44, 20, 0.45)";
    if (across) g.fillRect(0, (k + 1) * p - 1, w, 1.4);
    else g.fillRect((k + 1) * p - 1, 0, 1.4, h);
    g.fillStyle = "rgba(255, 226, 180, 0.28)";
    if (across) g.fillRect(0, k * p + 0.5, w, 1.2);
    else g.fillRect(k * p + 0.5, 0, 1.2, h);
    // Nails near each end.
    const ends = across ? [5, w - 5] : [5, h - 5];
    for (const e of ends) {
      const nx = across ? e : k * p + p / 2;
      const ny = across ? k * p + p / 2 : e;
      disc(g, nx, ny, 1.7, "#5a4636");
      disc(g, nx - 0.5, ny - 0.5, 0.7, "rgba(255, 240, 220, 0.6)");
    }
  }
  g.restore();
  g.beginPath();
  rrect(g, 0, 0, w, h, 5);
  g.strokeStyle = "#6d4426";
  g.lineWidth = 2;
  g.stroke();
}

function stone(g: Ctx, w: number, h: number, seed: number, top: [number, number][]): void {
  g.save();
  g.beginPath();
  rrect(g, 0, 0, w, h, 6);
  g.fillStyle = "#a59886";
  g.fill();
  g.clip();
  const rowH = Math.min(h, 24);
  const rows = Math.max(1, Math.round(h / rowH));
  const rh = h / rows;
  for (let r = 0; r < rows; r++) {
    let x = r % 2 ? -22 : 0;
    let k = 0;
    while (x < w) {
      const bw = 38 + hash2(r * 31 + k, seed) * 22;
      const tone = hash2(r + seed * 7, k * 3);
      const fill = tone < 0.3 ? "#e6dfd1" : tone < 0.7 ? "#dcd3c3" : "#d0c6b4";
      fillRR(g, x + 1.2, r * rh + 1.2, bw - 2.4, rh - 2.4, 4, fill);
      g.fillStyle = "rgba(255, 255, 250, 0.45)";
      g.fillRect(x + 4, r * rh + 2, bw - 8, 1.4);
      g.fillStyle = "rgba(90, 76, 60, 0.18)";
      g.fillRect(x + 3, r * rh + rh - 3.2, bw - 6, 1.4);
      if (tone > 0.85) {
        g.strokeStyle = "rgba(110, 96, 80, 0.35)";
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(x + bw * 0.3, r * rh + 4);
        g.lineTo(x + bw * 0.4, r * rh + rh * 0.5);
        g.lineTo(x + bw * 0.35, r * rh + rh - 4);
        g.stroke();
      }
      x += bw;
      k++;
    }
  }
  g.restore();
  g.beginPath();
  rrect(g, 0, 0, w, h, 6);
  g.strokeStyle = "rgba(96, 84, 70, 0.7)";
  g.lineWidth = 2;
  g.stroke();
  // Moss creeping over the open top.
  for (const [a, b] of top) {
    for (let x = a + 6; x < b - 6; x += 9) {
      const v = hash2(Math.round(x), seed + 21);
      if (v < 0.55) continue;
      ellipse(g, x, 0.5, 5 + v * 5, 2.6 + v * 1.5, "#8db25a");
      ellipse(g, x - 1, -0.5, 3 + v * 3, 1.5, "#a9cc70");
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Hazards.

function spikes(g: Ctx, x: number, y: number, w: number, h: number): void {
  const base = Math.min(8, h * 0.35);
  fillRR(g, x, y + h - base, w, base, 3, "#6e4a33", "#4a3022", 1.5);
  const n = Math.max(1, Math.round(w / 14));
  const sw = w / n;
  for (let k = 0; k < n; k++) {
    const sx = x + k * sw;
    const tipY = y + (k % 2 ? 2 : 0);
    const grad = g.createLinearGradient(sx, 0, sx + sw, 0);
    grad.addColorStop(0, "#f1f3f6");
    grad.addColorStop(0.5, "#b8c0cc");
    grad.addColorStop(1, "#7e8796");
    g.beginPath();
    g.moveTo(sx + 1, y + h - base + 1);
    g.lineTo(sx + sw / 2, tipY);
    g.lineTo(sx + sw - 1, y + h - base + 1);
    g.closePath();
    g.fillStyle = grad;
    g.fill();
    g.strokeStyle = "#4d5562";
    g.lineWidth = 1.3;
    g.lineJoin = "round";
    g.stroke();
  }
  g.lineJoin = "miter";
}

// ---------------------------------------------------------------------------------------------
// Plates, movers' tracks and seesaw stands.

/** The slot a plate sits in, set into the ground, with its badge on the ground's face below it. */
function plateHousing(g: Ctx, x: number, y: number, w: number, i: number): void {
  fillRR(g, x - 4, y - 1, w + 8, 10, 3, "#4b3428");
  fillRR(g, x - 6, y - 2, w + 12, 3.5, 1.5, "#cfa65c", "#8a6a34", 1);
  const bx = x + w / 2;
  fillRR(g, bx - 11, y + 8, 22, 18, 5, "rgba(60, 38, 26, 0.55)");
  badge(g, i, bx, y + 17, 7);
}

function moverTrack(g: Ctx, level: Level, m: Level["movers"][number]): void {
  const marks = moverMarks(level, m.when);
  const color = marks.plates.length ? markColor(marks.plates[0]) : "#8a7a6a";
  const cx = m.x + m.w / 2;
  const cy = m.y + m.h / 2;
  g.save();
  // The ghost of where it goes.
  g.globalAlpha = 0.22;
  fillRR(g, m.x + m.dx, m.y + m.dy, m.w, m.h, 5, color);
  g.globalAlpha = 0.5;
  g.setLineDash([7, 6]);
  g.beginPath();
  rrect(g, m.x + m.dx + 1, m.y + m.dy + 1, m.w - 2, m.h - 2, 5);
  g.strokeStyle = color;
  g.lineWidth = 2;
  g.stroke();
  // The rail between, from middle to middle.
  g.setLineDash([3, 7]);
  g.lineCap = "round";
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(cx, cy);
  g.lineTo(cx + m.dx, cy + m.dy);
  g.stroke();
  g.setLineDash([]);
  g.globalAlpha = 0.6;
  disc(g, cx, cy, 3.5, color);
  disc(g, cx + m.dx, cy + m.dy, 3.5, color);
  g.restore();
}

/** The top of the first upright solid under a point, or null if there's none within `max`. */
function groundBelow(level: Level, x: number, y: number, max: number): number | null {
  let best = Infinity;
  for (const s of level.solids) {
    if (s.a !== 0 || x < s.x || x > s.x + s.w || s.y < y) continue;
    if (s.y < best) best = s.y;
  }
  return best - y <= max ? best : null;
}

/** An A-frame of timber from a seesaw's pin down to the ground under it. */
function seesawStand(g: Ctx, level: Level, px: number, py: number): void {
  const ground = (groundBelow(level, px, py, 400) ?? py + 58) + 2;
  const hgt = ground - py;
  const half = Math.max(16, Math.min(34, hgt * 0.45));
  g.beginPath();
  g.moveTo(px - 5, py);
  g.lineTo(px + 5, py);
  g.lineTo(px + half, ground);
  g.lineTo(px - half, ground);
  g.closePath();
  const grad = g.createLinearGradient(px - half, 0, px + half, 0);
  grad.addColorStop(0, "#9c6a40");
  grad.addColorStop(0.5, "#b98251");
  grad.addColorStop(1, "#8c5d37");
  g.fillStyle = grad;
  g.fill();
  g.strokeStyle = "#5f3c22";
  g.lineWidth = 2;
  g.stroke();
  g.strokeStyle = "rgba(95, 60, 34, 0.6)";
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(px - half * 0.6, py + hgt * 0.6);
  g.lineTo(px + half * 0.6, py + hgt * 0.6);
  g.stroke();
  fillRR(g, px - half - 6, ground - 6, half * 2 + 12, 7, 3, "#a89a86", "#6f6252", 1.5);
}

// ---------------------------------------------------------------------------------------------
// Signs and the exit.

/** A hint painted on a little board on posts. */
function sign(g: Ctx, level: Level, x: number, y: number, text: string): void {
  const lines = text.split("\n");
  const size = 19;
  g.font = `800 ${size}px ${FONT}`;
  const tw = Math.max(...lines.map((l) => g.measureText(l).width));
  const bw = tw + 34;
  const bh = lines.length * size * 1.2 + 18;
  const bx = x - bw / 2;
  const by = y - bh / 2;
  // Posts down behind the board to the ground below it (or a short way, if it's far).
  for (const px of [bx + 16, bx + bw - 22]) {
    const foot = groundBelow(level, px + 3, by + bh, 500) ?? by + bh + 50;
    fillRR(g, px, by + 6, 6, foot - by - 4, 2, "#8a5d3a", "#5a3a22", 1.2);
  }
  g.save();
  g.shadowColor = "rgba(60, 36, 22, 0.25)";
  g.shadowBlur = 8;
  g.shadowOffsetY = 3;
  const wood = g.createLinearGradient(0, by, 0, by + bh);
  wood.addColorStop(0, "#d4a26c");
  wood.addColorStop(1, "#b98451");
  fillRR(g, bx, by, bw, bh, 8, wood);
  g.restore();
  g.beginPath();
  rrect(g, bx, by, bw, bh, 8);
  g.strokeStyle = "#7a5030";
  g.lineWidth = 2;
  g.stroke();
  g.fillStyle = "rgba(120, 72, 38, 0.3)";
  g.fillRect(bx + 4, by + bh / 2, bw - 8, 1.2);
  for (const [nx, ny] of [
    [bx + 7, by + 7],
    [bx + bw - 7, by + 7],
    [bx + 7, by + bh - 7],
    [bx + bw - 7, by + bh - 7],
  ])
    disc(g, nx, ny, 1.8, "#5b4433");
  g.textAlign = "center";
  g.textBaseline = "middle";
  lines.forEach((l, k) => {
    const ly = y + (k - (lines.length - 1) / 2) * size * 1.2 + 1;
    g.fillStyle = "rgba(90, 52, 26, 0.55)";
    g.fillText(l, x, ly + 1.5);
    g.fillStyle = "#fff4dc";
    g.fillText(l, x, ly);
  });
}

/** The exit's doorway: a timber frame, a little shingled roof, and a dark warm inside. */
function exitBack(g: Ctx, level: Level): void {
  const e = level.exit;
  if (e.w <= 0) return;
  const arch = Math.min(26, e.w * 0.2, e.h * 0.35);
  // The inside.
  const inside = g.createLinearGradient(0, e.y, 0, e.y + e.h);
  inside.addColorStop(0, "#3a2219");
  inside.addColorStop(1, "#5c3725");
  g.beginPath();
  g.moveTo(e.x, e.y + e.h);
  g.lineTo(e.x, e.y + arch);
  g.quadraticCurveTo(e.x, e.y, e.x + arch, e.y);
  g.lineTo(e.x + e.w - arch, e.y);
  g.quadraticCurveTo(e.x + e.w, e.y, e.x + e.w, e.y + arch);
  g.lineTo(e.x + e.w, e.y + e.h);
  g.closePath();
  g.fillStyle = inside;
  g.fill();
  // Back-wall boards, barely there.
  g.save();
  g.clip();
  g.fillStyle = "rgba(255, 200, 140, 0.06)";
  for (let x = e.x + 18; x < e.x + e.w; x += 22) g.fillRect(x, e.y, 2, e.h);
  g.restore();
  // Posts and the lintel.
  const post = "#9a6a42";
  fillRR(g, e.x - 12, e.y - 4, 12, e.h + 4, 3, post, "#5f3c22", 1.8);
  fillRR(g, e.x + e.w, e.y - 4, 12, e.h + 4, 3, post, "#5f3c22", 1.8);
  fillRR(g, e.x - 20, e.y - 24, e.w + 40, 20, 5, "#b07a4b", "#5f3c22", 2);
  // The roof.
  const peak = Math.min(54, e.w * 0.3);
  g.beginPath();
  g.moveTo(e.x - 30, e.y - 20);
  g.lineTo(e.x + e.w / 2, e.y - 22 - peak);
  g.lineTo(e.x + e.w + 30, e.y - 20);
  g.closePath();
  const roof = g.createLinearGradient(0, e.y - 22 - peak, 0, e.y - 20);
  roof.addColorStop(0, "#d16a4a");
  roof.addColorStop(1, "#a94b35");
  g.fillStyle = roof;
  g.fill();
  g.save();
  g.clip();
  g.strokeStyle = "rgba(90, 30, 20, 0.35)";
  g.lineWidth = 1.4;
  for (let y = e.y - 20 - 10; y > e.y - 22 - peak; y -= 10) {
    g.beginPath();
    g.moveTo(e.x - 30, y);
    g.lineTo(e.x + e.w + 30, y);
    g.stroke();
    for (let x = e.x - 30 + ((y / 10) % 2 ? 0 : 8); x < e.x + e.w + 30; x += 16) {
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x, y + 10);
      g.stroke();
    }
  }
  g.restore();
  g.beginPath();
  g.moveTo(e.x - 30, e.y - 20);
  g.lineTo(e.x + e.w / 2, e.y - 22 - peak);
  g.lineTo(e.x + e.w + 30, e.y - 20);
  g.strokeStyle = "#6e2a1c";
  g.lineWidth = 2.5;
  g.lineJoin = "round";
  g.stroke();
  g.lineJoin = "miter";
  // A welcome mat.
  fillRR(g, e.x + e.w * 0.2, e.y + e.h - 4, e.w * 0.6, 5, 2, tint("#c0603a", 0.1));
}
