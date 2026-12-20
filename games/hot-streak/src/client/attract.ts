import { drawDie } from "./dice";

const W = 384;
const H = 216;
/** The canvas has this many pixels to each unit drawn, so the dice are smooth at any screen size. */
const SCALE = 4;
const FLOOR = H - 26;

interface Die {
  x: number;
  face: number;
  /** When it was thrown (ms). */
  at: number;
  size: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
}

/**
 * Behind the home card: six dice slide across a charcoal table in a row, land, and the ones
 * that score glow while embers rise off them. It's only decoration, so it runs on the frames
 * the page gets.
 */
export class Attract {
  private ctx: CanvasRenderingContext2D;
  private dice: Die[] = [];
  private sparks: Spark[] = [];
  private throwAt = 0;
  private last = 0;

  constructor(canvas: HTMLCanvasElement) {
    canvas.width = W * SCALE;
    canvas.height = H * SCALE;
    this.ctx = canvas.getContext("2d")!;
    this.ctx.scale(SCALE, SCALE);
  }

  frame(now: number): void {
    const dt = Math.min(50, now - (this.last || now)) / 16.67;
    this.last = now;
    if (now > this.throwAt) this.throw(now);
    for (const s of this.sparks) {
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vy -= 0.01 * dt;
      s.life -= 0.012 * dt;
    }
    this.sparks = this.sparks.filter((s) => s.life > 0);
    this.draw(now);
  }

  private throw(now: number): void {
    this.throwAt = now + 4200;
    const size = 22;
    this.dice = Array.from({ length: 6 }, (_, i) => ({
      x: 52 + i * 56 + (Math.random() - 0.5) * 10,
      face: 1 + Math.floor(Math.random() * 6),
      at: now + i * 70,
      size,
    }));
  }

  private draw(now: number): void {
    const c = this.ctx;
    const g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#120d0b");
    g.addColorStop(1, "#231511");
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    // The table edge, lit from below by whatever is burning on it.
    c.fillStyle = "#2e1c15";
    c.fillRect(0, FLOOR, W, H - FLOOR);
    c.fillStyle = "#5a2c14";
    c.fillRect(0, FLOOR, W, 2);
    for (const d of this.dice) {
      const t = (now - d.at) / 700;
      if (t < 0) continue;
      const landed = t >= 1;
      // Slide in from the left with a hop, then sit square.
      const p = Math.min(1, t);
      const x = -30 + (d.x + 30) * (1 - (1 - p) ** 3);
      const hop = landed ? 0 : Math.abs(Math.sin(p * Math.PI * 2.5)) * 26 * (1 - p);
      const y = FLOOR - d.size / 2 - hop;
      const face = landed ? d.face : 1 + (Math.floor(now / 70 + d.x) % 6);
      const scores = d.face === 1 || d.face === 5;
      const glow = landed && scores ? 0.6 + 0.4 * Math.sin(now / 160) : 0;
      if (glow && Math.random() < 0.25)
        this.sparks.push({
          x: x + (Math.random() - 0.5) * d.size,
          y: y - d.size / 2,
          vx: (Math.random() - 0.5) * 0.4,
          vy: -0.4 - Math.random() * 0.6,
          life: 1,
        });
      const fade = Math.max(0, Math.min(1, (this.throwAt - now) / 500));
      c.globalAlpha = 0.6 * fade;
      drawDie(c, x, y, d.size, landed ? 0 : p * 6, face, glow);
      c.globalAlpha = 1;
    }
    for (const s of this.sparks) {
      c.fillStyle = s.life > 0.6 ? "#ffe08a" : s.life > 0.3 ? "#ff8a2a" : "#b8361a";
      c.globalAlpha = Math.min(1, s.life * 1.4) * 0.8;
      c.beginPath();
      c.arc(s.x, s.y, 1.1, 0, Math.PI * 2);
      c.fill();
    }
    c.globalAlpha = 1;
  }
}
