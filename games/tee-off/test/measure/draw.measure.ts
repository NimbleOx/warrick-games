import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { it } from "vitest";
import { CUP_RADIUS, TEE_PAD, TICK_HZ } from "../../src/shared/constants";
import { COURSE, holeAt } from "../../src/shared/course";
import {
  moverArms,
  poseOf,
  SEG_BLOCK,
  SEG_WALL,
  ZONE_BOOST,
  ZONE_SAND,
  ZONE_SLOPE,
  ZONE_WATER,
  type CShape,
  type Hole,
} from "../../src/shared/hole";
import { after, CELL, distMap, holeOut, oneBall, trace, type Trial } from "../courseTools";

// Draws every hole of the course to a PNG, to look at while designing: the green, rails (low thin,
// tall thick), blocks, zones with their directions, ramps, tunnels (mouth to exit), the area each
// mover sweeps, the tee pad and the cup, and in red any green a ball can't get to the cup from.
// `TEE_OFF_DRAW=<dir> npm run measure -w games/tee-off -- draw` (default: a folder in the temp dir).

const shapePath = (s: CShape): string => {
  if (s.circle) return `M${s.cx - s.r},${s.cy}a${s.r},${s.r} 0 1,0 ${s.r * 2},0a${s.r},${s.r} 0 1,0 ${-s.r * 2},0Z`;
  let d = "";
  for (let i = 0; i < s.pts.length; i += 2) d += `${i ? "L" : "M"}${s.pts[i].toFixed(1)},${s.pts[i + 1].toFixed(1)}`;
  return d + "Z";
};

const arrow = (x: number, y: number, ux: number, uy: number, len: number, color: string): string => {
  const bx = x - (ux * len) / 2;
  const by = y - (uy * len) / 2;
  const tx = x + (ux * len) / 2;
  const ty = y + (uy * len) / 2;
  const hx = tx - ux * 10;
  const hy = ty - uy * 10;
  return (
    `<line x1="${bx}" y1="${by}" x2="${tx}" y2="${ty}" stroke="${color}" stroke-width="3"/>` +
    `<path d="M${tx},${ty}L${hx - uy * 6},${hy + ux * 6}L${hx + uy * 6},${hy - ux * 6}Z" fill="${color}"/>`
  );
};

export function drawHole(hole: Hole, paths: number[][][] = []): string {
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="760" viewBox="0 0 1200 760">`);
  out.push(`<rect width="1200" height="760" fill="#24323d"/>`);
  for (let x = 0; x <= 1200; x += 100) out.push(`<line x1="${x}" y1="0" x2="${x}" y2="720" stroke="#33444f"/>`);
  for (let y = 0; y <= 720; y += 100) out.push(`<line x1="0" y1="${y}" x2="1200" y2="${y}" stroke="#33444f"/>`);
  for (const g of hole.greens) out.push(`<path d="${shapePath(g)}" fill="#3f9a4a"/>`);
  // Unreachable green: red cells.
  const map = distMap(hole);
  for (let i = 0; i < map.d.length; i++) {
    const x = (i % 120) * CELL + CELL / 2;
    const y = Math.floor(i / 120) * CELL + CELL / 2;
    if (map.d[i] === Infinity) continue;
    const v = Math.min(1, map.d[i] / 2000);
    out.push(
      `<rect x="${x - 5}" y="${y - 5}" width="10" height="10" fill="rgb(255,255,255)" opacity="${(0.12 * (1 - v)).toFixed(3)}"/>`,
    );
  }
  for (const z of hole.zones) {
    const fill =
      z.kind === ZONE_SAND ? "#e3cf8f" : z.kind === ZONE_WATER ? "#3a7bd5" : z.kind === ZONE_SLOPE ? "#7fbf6a" : "#ff9b30";
    out.push(`<path d="${shapePath(z.shape)}" fill="${fill}" opacity="${z.kind === ZONE_SLOPE ? 0.6 : 0.9}"/>`);
    if (z.kind === ZONE_SLOPE || z.kind === ZONE_BOOST) {
      out.push(arrow(z.shape.cx, z.shape.cy, z.ux, z.uy, 60, z.kind === ZONE_SLOPE ? "#1f5a22" : "#7a3300"));
      out.push(`<text x="${z.shape.cx + 8}" y="${z.shape.cy - 14}" font-size="14" fill="#102010">${z.strength}</text>`);
    }
  }
  for (const r of hole.ramps) {
    out.push(`<path d="${shapePath(r.shape)}" fill="#b98a5a" stroke="#6b4a2a" stroke-width="2"/>`);
    out.push(arrow(r.cx, r.cy, r.ux, r.uy, r.hl * 1.6, "#4a2f14"));
  }
  for (const s of hole.blockShapes) out.push(`<path d="${shapePath(s)}" fill="#8b8f96" stroke="#5b5f66" stroke-width="2"/>`);
  for (const s of hole.segs) {
    if (s.kind === SEG_BLOCK) continue;
    const color = s.kind === SEG_WALL ? (s.h === Infinity ? "#555" : "#e8d9b0") : "#d9c08a";
    out.push(
      `<line x1="${s.ax}" y1="${s.ay}" x2="${s.bx}" y2="${s.by}" stroke="${color}" stroke-width="${s.hw * 2}" stroke-linecap="round"/>`,
    );
  }
  for (const p of hole.posts) {
    out.push(
      `<circle cx="${p.x}" cy="${p.y}" r="${p.r}" fill="${p.bumper ? "#e0465a" : "#8b8f96"}" stroke="#fff" stroke-width="2"/>`,
    );
  }
  hole.tunnels.forEach((t, i) => {
    out.push(`<line x1="${t.ix}" y1="${t.iy}" x2="${t.ox}" y2="${t.oy}" stroke="#222" stroke-width="2" stroke-dasharray="8 6"/>`);
    out.push(`<circle cx="${t.ix}" cy="${t.iy}" r="18" fill="#111" stroke="#c8a0ff" stroke-width="3"/>`);
    out.push(`<circle cx="${t.ox}" cy="${t.oy}" r="14" fill="none" stroke="#c8a0ff" stroke-width="3"/>`);
    out.push(arrow(t.ox + t.ux * 30, t.oy + t.uy * 30, t.ux, t.uy, 40, "#c8a0ff"));
    out.push(`<text x="${t.ix + 20}" y="${t.iy - 10}" font-size="14" fill="#fff">T${i}</text>`);
  });
  for (const m of hole.movers) {
    const pose = { x: 0, y: 0, a: 0, vx: 0, vy: 0, w: 0 };
    const ticks = Math.abs(m.period) * TICK_HZ;
    for (let k = 0; k < 48; k++) {
      poseOf(m, (k / 48) * ticks, pose);
      for (const [ax, ay, bx, by] of moverArms(m, pose)) {
        out.push(
          `<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" stroke="#c03030" stroke-opacity="0.12" stroke-width="${m.hw * 2}" stroke-linecap="round"/>`,
        );
      }
    }
    poseOf(m, 0, pose);
    for (const [ax, ay, bx, by] of moverArms(m, pose)) {
      out.push(
        `<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" stroke="#802020" stroke-width="${m.hw * 2}" stroke-linecap="round"/>`,
      );
    }
    out.push(`<circle cx="${pose.x}" cy="${pose.y}" r="4" fill="#fff"/>`);
  }
  const colors = ["#ffe14d", "#4de1ff", "#ff7ad9", "#a0ff6b"];
  paths.forEach((p, i) => {
    // Rolling solid, flying dashed.
    for (let k = 1; k < p.length; k++) {
      const air = p[k][2] === 3;
      out.push(
        `<line x1="${p[k - 1][0].toFixed(1)}" y1="${p[k - 1][1].toFixed(1)}" x2="${p[k][0].toFixed(1)}" y2="${p[k][1].toFixed(1)}" stroke="${colors[i % 4]}" stroke-width="${air ? 2 : 3}" ${air ? 'stroke-dasharray="4 4"' : ""}/>`,
      );
    }
    const last = p[p.length - 1];
    out.push(`<circle cx="${last[0]}" cy="${last[1]}" r="10" fill="none" stroke="${colors[i % 4]}" stroke-width="2"/>`);
  });
  out.push(`<circle cx="${hole.tee.x}" cy="${hole.tee.y}" r="${TEE_PAD}" fill="#ffffff" opacity="0.35"/>`);
  out.push(`<circle cx="${hole.tee.x}" cy="${hole.tee.y}" r="10" fill="#fff"/>`);
  out.push(`<circle cx="${hole.cup.x}" cy="${hole.cup.y}" r="${CUP_RADIUS}" fill="#111" stroke="#fff" stroke-width="2"/>`);
  out.push(
    `<text x="10" y="748" font-size="20" fill="#fff" font-family="sans-serif">${hole.index + 1}. ${hole.name} — par ${hole.par}, limit ${hole.strokeLimit}, ${hole.timeTicks / TICK_HZ} s, difficulty ${hole.difficulty}</text>`,
  );
  out.push(`</svg>`);
  return out.join("\n");
}

it("draws every hole", () => {
  const dir = process.env.TEE_OFF_DRAW ?? join(tmpdir(), "tee-off-holes");
  mkdirSync(dir, { recursive: true });
  const tiles: string[] = [];
  for (let i = 0; i < COURSE.holes.length; i++) {
    const hole = holeAt(i);
    // The fewest putts the search finds, drawn one colour a putt.
    const best: Trial[] = holeOut(oneBall(hole), hole.par) ?? [];
    let w = oneBall(hole);
    const paths: number[][][] = [];
    for (const t of best) {
      paths.push(trace(w, t.angle, t.power).filter((pt) => pt.length < 3 || pt[2] <= 3));
      w = after(w, t);
    }
    const svg = drawHole(hole, paths);
    const png = new Resvg(svg, { font: { loadSystemFonts: true } }).render().asPng();
    const file = join(dir, `hole-${i + 1}-${hole.id}.png`);
    writeFileSync(file, png);
    console.log(file);
    const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
    tiles.push(`<g transform="translate(${(i % 3) * 1200},${Math.floor(i / 3) * 760})">${inner}</g>`);
  }
  // The whole course on one sheet.
  const rows = Math.ceil(COURSE.holes.length / 3);
  const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="3600" height="${rows * 760}">${tiles.join("")}</svg>`;
  const png = new Resvg(sheet, { fitTo: { mode: "width", value: 1800 }, font: { loadSystemFonts: true } }).render().asPng();
  writeFileSync(join(dir, "course.png"), png);
  console.log(join(dir, "course.png"));
});
