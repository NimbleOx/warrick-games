// The view's little effects, in world units: dust from feet, puffs when a character is out, pops
// and sparkles when they're back or reach something, rings, and confetti when the level is done.
// They're only for show, aged by the time between draws (capped, so a tab that comes back from
// the background doesn't replay a burst), and there are never more than a few hundred.
import { type Ctx, disc } from "./draw/util";

type Shape = "dust" | "puff" | "spark" | "confetti" | "ring";

interface Bit {
  shape: Shape;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Seconds lived and the whole life. */
  t: number;
  life: number;
  size: number;
  color: string;
  /** Pull down (units/s²), and the share of speed kept each second. */
  g: number;
  drag: number;
  ang: number;
  spin: number;
}

const MAX = 360;

export class Particles {
  private bits: Bit[] = [];

  clear(): void {
    this.bits.length = 0;
  }

  get count(): number {
    return this.bits.length;
  }

  private add(b: Partial<Bit> & { shape: Shape; x: number; y: number }): void {
    if (this.bits.length >= MAX) this.bits.shift();
    this.bits.push({ vx: 0, vy: 0, t: 0, life: 0.5, size: 4, color: "#fff", g: 0, drag: 1, ang: 0, spin: 0, ...b });
  }

  /** Dust kicked up at feet: `n` puffs spreading sideways. */
  dust(x: number, y: number, n: number, power = 1, color = "#e8d6b8"): void {
    for (let i = 0; i < n; i++) {
      const side = i % 2 ? 1 : -1;
      this.add({
        shape: "dust",
        x: x + side * (3 + Math.random() * 6),
        y: y - 2,
        vx: side * (30 + Math.random() * 60) * power,
        vy: -(10 + Math.random() * 40) * power,
        life: 0.35 + Math.random() * 0.25,
        size: 3 + Math.random() * 3 * power,
        color,
        drag: 0.05,
        g: 60,
      });
    }
  }

  /** A character gone in a puff of their own colour. */
  puff(x: number, y: number, color: string): void {
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + Math.random() * 0.3;
      const sp = 50 + Math.random() * 90;
      this.add({
        shape: "puff",
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 20,
        life: 0.5 + Math.random() * 0.3,
        size: 6 + Math.random() * 6,
        color,
        drag: 0.04,
        g: -40,
      });
    }
    this.ring(x, y, color, 6, 40, 0.35);
  }

  /** Little four-point stars. */
  sparkle(x: number, y: number, n: number, color = "#fff3c4", spread = 24): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 30 + Math.random() * 80;
      this.add({
        shape: "spark",
        x: x + Math.cos(a) * Math.random() * spread * 0.4,
        y: y + Math.sin(a) * Math.random() * spread * 0.4,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 30,
        life: 0.5 + Math.random() * 0.4,
        size: 3 + Math.random() * 3,
        color,
        drag: 0.08,
        g: 50,
        ang: Math.random(),
        spin: (Math.random() - 0.5) * 6,
      });
    }
  }

  ring(x: number, y: number, color: string, r0: number, r1: number, life: number): void {
    this.add({ shape: "ring", x, y, vx: r0, vy: r1, life, size: 3, color });
  }

  /** Confetti thrown up from a point, in these colours. */
  confetti(x: number, y: number, colors: string[], n = 70): void {
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 1.8;
      const sp = 260 + Math.random() * 380;
      this.add({
        shape: "confetti",
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 1.8 + Math.random() * 1.4,
        size: 4 + Math.random() * 3,
        color: colors[i % colors.length],
        drag: 0.25,
        g: 520,
        ang: Math.random() * 6,
        spin: (Math.random() - 0.5) * 14,
      });
    }
  }

  /** Ages everything by `dt` seconds. */
  step(dt: number): void {
    const d = Math.min(dt, 0.05);
    let w = 0;
    for (const b of this.bits) {
      b.t += d;
      if (b.t >= b.life) continue;
      if (b.shape !== "ring") {
        const k = Math.pow(b.drag, d);
        b.vx *= k;
        b.vy = b.vy * k + b.g * d;
        b.x += b.vx * d;
        b.y += b.vy * d;
        b.ang += b.spin * d;
      }
      this.bits[w++] = b;
    }
    this.bits.length = w;
  }

  /** Draws everything; `g` is in world units. */
  draw(g: Ctx): void {
    for (const b of this.bits) {
      const u = b.t / b.life;
      const fade = 1 - u;
      switch (b.shape) {
        case "dust":
          g.globalAlpha = 0.7 * fade;
          disc(g, b.x, b.y, b.size * (1 + u * 0.8), b.color);
          break;
        case "puff":
          g.globalAlpha = 0.85 * fade;
          disc(g, b.x, b.y, b.size * (0.6 + u * 0.9), b.color);
          break;
        case "spark": {
          g.globalAlpha = Math.min(1, fade * 1.6);
          const s = b.size * (u < 0.2 ? u / 0.2 : 1);
          g.save();
          g.translate(b.x, b.y);
          g.rotate(b.ang);
          g.beginPath();
          g.moveTo(0, -s);
          g.quadraticCurveTo(0, 0, s, 0);
          g.quadraticCurveTo(0, 0, 0, s);
          g.quadraticCurveTo(0, 0, -s, 0);
          g.quadraticCurveTo(0, 0, 0, -s);
          g.fillStyle = b.color;
          g.fill();
          g.restore();
          break;
        }
        case "confetti":
          g.globalAlpha = Math.min(1, fade * 3);
          g.save();
          g.translate(b.x, b.y);
          g.rotate(b.ang);
          g.scale(1, Math.cos(b.ang * 1.7));
          g.fillStyle = b.color;
          g.fillRect(-b.size / 2, -b.size * 0.3, b.size, b.size * 0.6);
          g.restore();
          break;
        case "ring":
          g.globalAlpha = 0.8 * fade;
          g.strokeStyle = b.color;
          g.lineWidth = b.size * fade + 0.5;
          g.beginPath();
          g.arc(b.x, b.y, b.vx + (b.vy - b.vx) * (1 - (1 - u) * (1 - u)), 0, Math.PI * 2);
          g.stroke();
          break;
      }
    }
    g.globalAlpha = 1;
  }
}
