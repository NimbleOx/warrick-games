// Which plate works which mover: every plate gets a colour and a glyph from its index, and every
// mover that reads it wears a badge with the same colour and glyph. Colour alone isn't enough (a
// colour-blind player, or a dim phone), so the glyph always comes with it.
import type { Cond, Level } from "../../shared/types";
import { type Ctx, disc } from "./util";

/** Plate colours: rich and well apart, and not the characters' own bright colours. */
const MARK_COLORS = ["#1f9e8f", "#7b5ce0", "#e0702a", "#d64f8e", "#2f6fd6", "#7aa526", "#b5462f", "#5e7e8f"];

export const markColor = (i: number): string => MARK_COLORS[i % MARK_COLORS.length];

/** Draws plate `i`'s glyph, `r` across from its middle, in `color`. */
export function glyph(g: Ctx, i: number, x: number, y: number, r: number, color: string): void {
  g.fillStyle = color;
  g.strokeStyle = color;
  g.beginPath();
  switch (i % 8) {
    case 0: // a dot
      g.arc(x, y, r * 0.62, 0, Math.PI * 2);
      break;
    case 1: // a triangle
      g.moveTo(x, y - r * 0.8);
      g.lineTo(x + r * 0.78, y + r * 0.58);
      g.lineTo(x - r * 0.78, y + r * 0.58);
      break;
    case 2: // a square
      g.rect(x - r * 0.58, y - r * 0.58, r * 1.16, r * 1.16);
      break;
    case 3: // a diamond
      g.moveTo(x, y - r * 0.85);
      g.lineTo(x + r * 0.7, y);
      g.lineTo(x, y + r * 0.85);
      g.lineTo(x - r * 0.7, y);
      break;
    case 4: // a star
      for (let k = 0; k < 10; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 5;
        const rr = k % 2 ? r * 0.38 : r * 0.85;
        g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
      }
      break;
    case 5: // a heart-ish drop
      g.moveTo(x, y + r * 0.75);
      g.bezierCurveTo(x - r * 1.1, y - r * 0.1, x - r * 0.5, y - r * 0.95, x, y - r * 0.35);
      g.bezierCurveTo(x + r * 0.5, y - r * 0.95, x + r * 1.1, y - r * 0.1, x, y + r * 0.75);
      break;
    case 6: // a cross
      for (const [dx, dy] of [
        [-0.25, -0.8],
        [0.25, -0.8],
        [0.25, -0.25],
        [0.8, -0.25],
        [0.8, 0.25],
        [0.25, 0.25],
        [0.25, 0.8],
        [-0.25, 0.8],
        [-0.25, 0.25],
        [-0.8, 0.25],
        [-0.8, -0.25],
        [-0.25, -0.25],
      ])
        g.lineTo(x + dx * r, y + dy * r);
      break;
    default: // a ring
      g.arc(x, y, r * 0.7, 0, Math.PI * 2);
      g.arc(x, y, r * 0.35, 0, Math.PI * 2, true);
      break;
  }
  g.closePath();
  g.fill();
}

/** A round badge: the mark's colour, a white glyph, a pale rim. */
export function badge(g: Ctx, i: number, x: number, y: number, r: number, crossed = false): void {
  disc(g, x, y, r + 1.6, "rgba(255, 248, 232, 0.95)");
  disc(g, x, y, r, markColor(i));
  glyph(g, i, x, y, r * 0.62, "#fffaf0");
  if (crossed) {
    // "Not": the badge struck through.
    g.strokeStyle = "#fffaf0";
    g.lineWidth = Math.max(1.5, r * 0.28);
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(x - r * 0.75, y + r * 0.75);
    g.lineTo(x + r * 0.75, y - r * 0.75);
    g.stroke();
    g.strokeStyle = markColor(i);
    g.lineWidth = Math.max(0.8, r * 0.12);
    g.stroke();
  }
}

/** The plates a mover reads, as plate indices, and whether the condition is a "not". */
export function moverMarks(level: Level, when: Cond): { plates: number[]; not: boolean; any: boolean } {
  const ids = typeof when === "string" ? [when] : "all" in when ? when.all : "any" in when ? when.any : [when.not];
  const plates = ids.map((id) => level.plates.findIndex((p) => p.id === id)).filter((i) => i >= 0);
  return { plates, not: typeof when !== "string" && "not" in when, any: typeof when !== "string" && "any" in when };
}

/**
 * A row of badges for a mover's condition, centred on `x`, `y`: joined by a little "+" when every
 * one is needed, by a slash when any one will do.
 */
export function badgeRow(g: Ctx, level: Level, when: Cond, x: number, y: number, r: number): void {
  const m = moverMarks(level, when);
  const n = m.plates.length;
  if (!n) return;
  const gap = r * 2.9;
  const x0 = x - ((n - 1) * gap) / 2;
  for (let k = 0; k < n; k++) {
    badge(g, m.plates[k], x0 + k * gap, y, r, m.not);
    if (k < n - 1) {
      const jx = x0 + k * gap + gap / 2;
      g.strokeStyle = "rgba(255, 248, 232, 0.95)";
      g.lineWidth = Math.max(1.4, r * 0.25);
      g.lineCap = "round";
      g.beginPath();
      if (m.any) {
        g.moveTo(jx - r * 0.25, y + r * 0.45);
        g.lineTo(jx + r * 0.25, y - r * 0.45);
      } else {
        g.moveTo(jx - r * 0.32, y);
        g.lineTo(jx + r * 0.32, y);
        g.moveTo(jx, y - r * 0.32);
        g.lineTo(jx, y + r * 0.32);
      }
      g.stroke();
    }
  }
}
