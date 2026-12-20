// Small drawing helpers shared by the view's parts: repeatable noise for scenery, colour blends
// as hex, rounded shapes and an offscreen canvas maker.
import { hexToRgb, mix } from "@warrick/kit/client/color";

export type Ctx = CanvasRenderingContext2D;

/** A cheap repeatable hash of an integer to 0–1, so scenery is the same on every frame and screen. */
export function hash(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/** Two numbers hashed together, for things placed on a grid. */
export const hash2 = (a: number, b: number): number => hash(Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663));

const hex2 = (n: number) =>
  Math.round(Math.max(0, Math.min(255, n)))
    .toString(16)
    .padStart(2, "0");

/** Part way from one "#rrggbb" colour to another, as "#rrggbb" (so it can be blended again). */
export function blend(a: string, b: string, t: number): string {
  const c = mix(hexToRgb(a), hexToRgb(b), t);
  return `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}`;
}

/** A colour lightened towards white (`amt` > 0) or darkened towards black (`amt` < 0), as "#rrggbb". */
export const tint = (hex: string, amt: number): string => blend(hex, amt < 0 ? "#000000" : "#ffffff", Math.abs(amt));

/** Adds a rounded rectangle to the current path. */
export function rrect(g: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const k = Math.max(0, Math.min(r, w / 2, h / 2));
  g.moveTo(x + k, y);
  g.arcTo(x + w, y, x + w, y + h, k);
  g.arcTo(x + w, y + h, x, y + h, k);
  g.arcTo(x, y + h, x, y, k);
  g.arcTo(x, y, x + w, y, k);
  g.closePath();
}

/** Fills (and optionally strokes) a rounded rectangle. */
export function fillRR(
  g: Ctx,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string | CanvasGradient,
  line?: string,
  lw = 2,
): void {
  g.beginPath();
  rrect(g, x, y, w, h, r);
  g.fillStyle = fill;
  g.fill();
  if (line) {
    g.strokeStyle = line;
    g.lineWidth = lw;
    g.stroke();
  }
}

export function disc(g: Ctx, x: number, y: number, r: number, fill: string): void {
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fillStyle = fill;
  g.fill();
}

export function ellipse(g: Ctx, x: number, y: number, rx: number, ry: number, fill: string, rot = 0): void {
  g.beginPath();
  g.ellipse(x, y, Math.max(0.01, rx), Math.max(0.01, ry), rot, 0, Math.PI * 2);
  g.fillStyle = fill;
  g.fill();
}

/** A new offscreen canvas of a size, in device pixels, and its context. */
export function offscreen(w: number, h: number): { c: HTMLCanvasElement; g: Ctx } {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return { c, g: c.getContext("2d")! };
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** The UI typeface: Nunito, with a rounded system face behind it until it loads. */
export const FONT = `Nunito, "Avenir Next", "Segoe UI", system-ui, sans-serif`;

/** Ink for text and outlines: a deep warm brown rather than black, so everything stays soft. */
export const INK = "#3b2a22";
