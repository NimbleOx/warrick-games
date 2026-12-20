/**
 * The juice: particles (dust, splinters, sparks, confetti, crate planks), rings, and words that
 * pop up where something happened, plus the screen's shake. All in world units; the renderer
 * draws them. They're only for show: stepped on animation frames, and capped, so a tab that comes
 * back from the background doesn't drown in them.
 */

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Seconds lived, and how long it lasts. */
  t: number;
  life: number;
  size: number;
  color: string;
  /** Gravity on it (units/s²), and its drag (fraction of speed kept a second). */
  g: number;
  drag: number;
  /** How it's drawn: a round puff, a spinning chip, or a streak along its speed. */
  shape: "puff" | "chip" | "streak";
  spin: number;
  ang: number;
}

export interface Ring {
  x: number;
  y: number;
  t: number;
  life: number;
  r0: number;
  r1: number;
  color: string;
  width: number;
}

export interface Pop {
  x: number;
  y: number;
  t: number;
  life: number;
  text: string;
  color: string;
  /** Size in world units (the renderer keeps it readable on small screens). */
  size: number;
  rise: number;
}

const MAX_PARTS = 420;
const MAX_POPS = 14;

export class Fx {
  parts: Particle[] = [];
  rings: Ring[] = [];
  pops: Pop[] = [];
  /** How hard the screen shakes now (world units), easing off by itself. */
  shake = 0;

  clear(): void {
    this.parts = [];
    this.rings = [];
    this.pops = [];
    this.shake = 0;
  }

  update(dt: number): void {
    if (dt <= 0) return;
    let n = 0;
    for (const p of this.parts) {
      p.t += dt;
      if (p.t >= p.life) continue;
      const keep = Math.pow(p.drag, dt);
      p.vx *= keep;
      p.vy = p.vy * keep + p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.ang += p.spin * dt;
      this.parts[n++] = p;
    }
    this.parts.length = n;
    this.rings = this.rings.filter((r) => (r.t += dt) < r.life);
    this.pops = this.pops.filter((p) => (p.t += dt) < p.life);
    this.shake = Math.max(0, this.shake - dt * Math.max(14, this.shake * 6));
  }

  private add(p: Omit<Particle, "t" | "ang" | "spin"> & { spin?: number }): void {
    if (this.parts.length >= MAX_PARTS) this.parts.shift();
    this.parts.push({ t: 0, ang: Math.random() * Math.PI * 2, spin: 0, ...p });
  }

  kick(amount: number): void {
    this.shake = Math.min(22, Math.max(this.shake, amount));
  }

  ring(x: number, y: number, r0: number, r1: number, color: string, life = 0.35, width = 4): void {
    this.rings.push({ x, y, t: 0, life, r0, r1, color, width });
  }

  pop(x: number, y: number, text: string, color: string, size = 30, life = 0.9, rise = 70): void {
    if (this.pops.length >= MAX_POPS) this.pops.shift();
    // Don't stack words on words: a new one near a fresh one goes above it.
    for (let i = 0; i < 6; i++) {
      const near = this.pops.find((p) => p.t < 0.5 && Math.abs(p.x - x) < 130 && Math.abs(p.y - y) < (p.size + size) / 2 + 6);
      if (!near) break;
      y = Math.min(y, near.y) - (near.size + size) / 2 - 6;
    }
    this.pops.push({ x, y, t: 0, life, text, color, size, rise });
  }

  /** A puff of dust from feet or a landing body, spreading along the ground. */
  dust(x: number, y: number, n = 10, color = "rgba(235, 225, 205, 0.85)"): void {
    for (let i = 0; i < n; i++) {
      const dir = i % 2 ? 1 : -1;
      this.add({
        x: x + (Math.random() - 0.5) * 16,
        y: y - Math.random() * 4,
        vx: dir * (40 + Math.random() * 120),
        vy: -20 - Math.random() * 50,
        life: 0.45 + Math.random() * 0.35,
        size: 7 + Math.random() * 9,
        color,
        g: 60,
        drag: 0.08,
        shape: "puff",
      });
    }
  }

  /** Chips off wood or stone where an arrow sticks: thrown back the way it came. */
  splinters(x: number, y: number, ang: number, color: string, n = 6): void {
    for (let i = 0; i < n; i++) {
      const a = ang + Math.PI + (Math.random() - 0.5) * 1.6;
      const v = 120 + Math.random() * 200;
      this.add({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - 60,
        life: 0.5 + Math.random() * 0.3,
        size: 3 + Math.random() * 4,
        color,
        g: 900,
        drag: 0.4,
        shape: "chip",
        spin: (Math.random() - 0.5) * 20,
      });
    }
  }

  /** A burst of streaks (a hit) or chips (confetti) in all directions. */
  burst(x: number, y: number, colors: readonly string[], n: number, speed = 260, shape: Particle["shape"] = "streak"): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.4 + Math.random() * 0.8);
      this.add({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - (shape === "chip" ? 120 : 0),
        life: shape === "chip" ? 0.9 + Math.random() * 0.6 : 0.3 + Math.random() * 0.2,
        size: shape === "chip" ? 4 + Math.random() * 5 : 3 + Math.random() * 2,
        color: colors[i % colors.length],
        g: shape === "chip" ? 700 : 200,
        drag: shape === "chip" ? 0.3 : 0.05,
        shape,
        spin: (Math.random() - 0.5) * 16,
      });
    }
  }
}
