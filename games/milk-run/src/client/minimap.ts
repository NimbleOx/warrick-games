/**
 * The map in the HUD: the track's centre line as a thick rounded stroke, fitted to the canvas,
 * north up, with the start line marked, and a dot per float in its colour (yours larger, with a
 * ring). The track is drawn once into an offscreen canvas for each size and pixel ratio, so a
 * frame is one image and a few dots. Crisp on high-DPI screens.
 */

import type { Track } from "../shared/tracks";

export interface MapDot {
  x: number;
  y: number;
  color: string;
  /** Yours: larger, with a ring. */
  me: boolean;
  /** Finished: faded. */
  ghost: boolean;
}

/** Room round the track, in CSS pixels. */
const PAD = 7;

export class Minimap {
  private outline: HTMLCanvasElement | null = null;
  private key = "";
  /** The track's units to the canvas's (device) pixels: x' = x × scale + ox. */
  private scale = 1;
  private ox = 0;
  private oy = 0;
  private dpr = 1;
  private track: Track | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {}

  /** Show this track: the canvas takes its shape (within reason). */
  setTrack(track: Track): void {
    if (this.track === track) return;
    this.track = track;
    const w = track.maxX - track.minX;
    const h = track.maxY - track.minY;
    this.canvas.style.aspectRatio = String(Math.max(0.75, Math.min(1.6, w / h)));
    this.key = "";
  }

  draw(dots: readonly MapDot[]): void {
    const track = this.track;
    const c = this.canvas;
    const cw = c.clientWidth;
    const ch = c.clientHeight;
    if (!track || cw < 4 || ch < 4) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const W = Math.round(cw * dpr);
    const H = Math.round(ch * dpr);
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    const key = `${track.id}:${W}x${H}`;
    if (key !== this.key) {
      this.key = key;
      this.dpr = dpr;
      this.outline = this.drawOutline(track, W, H, dpr);
    }
    const g = c.getContext("2d");
    if (!g || !this.outline) return;
    g.clearRect(0, 0, W, H);
    g.drawImage(this.outline, 0, 0);
    // Theirs, then yours on top.
    for (const pass of [false, true])
      for (const d of dots) {
        if (d.me !== pass) continue;
        const x = d.x * this.scale + this.ox;
        const y = d.y * this.scale + this.oy;
        const r = (d.me ? 5 : 3.6) * this.dpr;
        g.globalAlpha = d.ghost ? 0.45 : 1;
        g.beginPath();
        g.arc(x, y, r + (d.me ? 2.2 : 1.2) * this.dpr, 0, Math.PI * 2);
        g.fillStyle = d.me ? "#ffffff" : "rgba(20, 24, 40, 0.85)";
        g.fill();
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fillStyle = d.color;
        g.fill();
      }
    g.globalAlpha = 1;
  }

  private drawOutline(t: Track, W: number, H: number, dpr: number): HTMLCanvasElement {
    const pad = PAD * dpr;
    const bw = t.maxX - t.minX;
    const bh = t.maxY - t.minY;
    const s = Math.min((W - 2 * pad) / bw, (H - 2 * pad) / bh);
    this.scale = s;
    this.ox = (W - bw * s) / 2 - t.minX * s;
    this.oy = (H - bh * s) / 2 - t.minY * s;
    const off = document.createElement("canvas");
    off.width = W;
    off.height = H;
    const g = off.getContext("2d")!;
    g.lineJoin = "round";
    g.lineCap = "round";
    const path = new Path2D();
    for (let i = 0; i < t.n; i++) {
      const x = t.px[i] * s + this.ox;
      const y = t.py[i] * s + this.oy;
      if (i === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    }
    path.closePath();
    // The road at least 4 px wide, whatever the scale, with a dark edge.
    const road = Math.max(4 * dpr, 2 * t.half * s);
    g.strokeStyle = "rgba(20, 24, 40, 0.7)";
    g.lineWidth = road + 3 * dpr;
    g.stroke(path);
    g.strokeStyle = "rgba(255, 248, 232, 0.92)";
    g.lineWidth = road;
    g.stroke(path);
    // The start line across the road.
    const x0 = t.px[0] * s + this.ox;
    const y0 = t.py[0] * s + this.oy;
    const nx = -t.ty[0];
    const ny = t.tx[0];
    const half = road / 2 + 2.5 * dpr;
    g.strokeStyle = "#1a1d2e";
    g.lineCap = "butt";
    g.lineWidth = 3.5 * dpr;
    g.beginPath();
    g.moveTo(x0 - nx * half, y0 - ny * half);
    g.lineTo(x0 + nx * half, y0 + ny * half);
    g.stroke();
    g.strokeStyle = "#f2b630";
    g.lineWidth = 1.8 * dpr;
    g.stroke();
    return off;
  }
}
