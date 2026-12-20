/**
 * Tee Off's effects: particles (droplets, sand, dust, sparks, confetti), rings (splashes, bumper
 * kicks, landings, swirls at tunnel mouths, the shimmer of a lip-out, the marker where a ball is
 * put back) and pops (the "+1" of a penalty stroke). All in world units and seconds, stepped by
 * the time since the last draw (never by frame count), and capped, so a tab that comes back from
 * the background doesn't drown in them. The renderer starts them from the scene's events and
 * draws them; pops are drawn upright in screen space.
 */

export const P_DOT = 0;
export const P_DROP = 1;
export const P_SPARK = 2;
export const P_CONFETTI = 3;

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Height above the felt and its speed (droplets arc up and fall back). */
  z: number;
  vz: number;
  t: number;
  life: number;
  size: number;
  color: string;
  /** Speed kept a second (0–1). */
  drag: number;
  kind: number;
  spin: number;
  ang: number;
}

export const R_RING = 0;
/** Arcs turning about the centre: a tunnel's swirl. */
export const R_SWIRL = 1;
/** A ring that shrinks onto its spot: a ball put back. */
export const R_MARK = 2;
/** Sparkles dancing round a ring: the shimmer of a lip-out. */
export const R_SHIMMER = 3;

export interface Ring {
  x: number;
  y: number;
  t: number;
  life: number;
  r0: number;
  r1: number;
  color: string;
  /** Line width in world units. */
  width: number;
  kind: number;
  /** Below the rails (splashes, landings, marks) or above the balls. */
  low: boolean;
}

export interface Pop {
  x: number;
  y: number;
  t: number;
  life: number;
  text: string;
  color: string;
}

const MAX_PARTS = 360;
const MAX_RINGS = 48;
const MAX_POPS = 10;

const rnd = Math.random;

export class Fx {
  parts: Particle[] = [];
  rings: Ring[] = [];
  pops: Pop[] = [];

  clear(): void {
    this.parts.length = 0;
    this.rings.length = 0;
    this.pops.length = 0;
  }

  /** Moves everything on by `dt` seconds and drops what's done. */
  update(dt: number): void {
    if (dt <= 0) return;
    let n = 0;
    for (const p of this.parts) {
      p.t += dt;
      if (p.t >= p.life) continue;
      const k = Math.pow(p.drag, dt);
      p.vx *= k;
      p.vy *= k;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === P_DROP) {
        p.vz -= 900 * dt;
        p.z += p.vz * dt;
        if (p.z < 0) p.t = p.life;
      }
      p.ang += p.spin * dt;
      this.parts[n++] = p;
    }
    this.parts.length = n;
    n = 0;
    for (const r of this.rings) if ((r.t += dt) < r.life) this.rings[n++] = r;
    this.rings.length = n;
    n = 0;
    for (const p of this.pops) if ((p.t += dt) < p.life) this.pops[n++] = p;
    this.pops.length = n;
  }

  private part(p: Omit<Particle, "t" | "ang" | "z" | "vz"> & { z?: number; vz?: number }): void {
    if (this.parts.length >= MAX_PARTS) this.parts.shift();
    this.parts.push({ z: 0, vz: 0, ...p, t: 0, ang: rnd() * 6.28 });
  }

  ring(
    x: number,
    y: number,
    r0: number,
    r1: number,
    life: number,
    color: string,
    width: number,
    kind = R_RING,
    low = true,
  ): void {
    if (this.rings.length >= MAX_RINGS) this.rings.shift();
    this.rings.push({ x, y, r0, r1, life, color, width, kind, low, t: 0 });
  }

  pop(x: number, y: number, text: string, color: string): void {
    if (this.pops.length >= MAX_POPS) this.pops.shift();
    this.pops.push({ x, y, text, color, t: 0, life: 1.3 });
  }

  /** Particles thrown out round (x, y): `n` of them at `speed` (± half), all directions or round `dir`. */
  private burst(
    x: number,
    y: number,
    n: number,
    speed: number,
    life: number,
    size: number,
    colors: readonly string[],
    kind: number,
    drag: number,
    dir?: number,
    spread = Math.PI * 2,
  ): void {
    for (let i = 0; i < n; i++) {
      const a = dir === undefined ? rnd() * Math.PI * 2 : dir + (rnd() - 0.5) * spread;
      const v = speed * (0.5 + rnd());
      this.part({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life: life * (0.7 + rnd() * 0.6),
        size: size * (0.7 + rnd() * 0.6),
        color: colors[i % colors.length],
        drag,
        kind,
        spin: (rnd() - 0.5) * 14,
        vz: kind === P_DROP ? 160 + rnd() * 220 : 0,
      });
    }
  }

  // -------------------------------------------------------------------------------------------
  // The effects, one per thing that happens.

  splash(x: number, y: number): void {
    this.ring(x, y, 10, 60, 0.9, "#f2fbff", 5);
    this.ring(x, y, 6, 38, 0.7, "#cdeeff", 3.5);
    this.ring(x, y, 4, 84, 1.4, "#a8dcf5", 2.5);
    this.burst(x, y, 24, 130, 0.7, 4.2, ["#ffffff", "#e2f5ff", "#9fd6f2"], P_DROP, 0.4);
  }

  sand(x: number, y: number): void {
    this.burst(x, y, 12, 70, 0.7, 5, ["#f3e2b0", "#e0c88a", "#fff3cf"], P_DOT, 0.08);
  }

  /** Off the green: a puff of dust and a dull ring. */
  out(x: number, y: number): void {
    this.burst(x, y, 12, 90, 0.8, 6, ["#c9c2a8", "#a39d86", "#e6e0c8"], P_DOT, 0.08);
    this.ring(x, y, 8, 34, 0.6, "#e6e0c8", 2.5);
  }

  /** A hard knock on a rail or block: sparks off the contact point, away from the rail. */
  knock(x: number, y: number, nx: number, ny: number, power: number): void {
    const n = Math.round(3 + power * 7);
    this.burst(x, y, n, 120 + power * 200, 0.28, 2.2, ["#fff8e0", "#ffe39a", "#ffffff"], P_SPARK, 0.02, Math.atan2(ny, nx), 2.2);
    this.ring(x, y, 2, 10 + power * 12, 0.25, "#fff6dc", 2, R_RING, false);
  }

  bumper(x: number, y: number, r: number): void {
    this.ring(x, y, r, r + 26, 0.45, "#fff2b8", 4, R_RING, false);
    this.ring(x, y, r, r + 14, 0.3, "#ffffff", 2, R_RING, false);
  }

  /** Two balls meet. */
  click(x: number, y: number, power: number): void {
    this.burst(x, y, Math.round(2 + power * 5), 80 + power * 140, 0.22, 1.8, ["#ffffff", "#fff2c2"], P_SPARK, 0.02);
  }

  boost(x: number, y: number, dir: number): void {
    this.burst(x, y, 12, 260, 0.45, 2.6, ["#fff3a8", "#ffd23f", "#ff9a3d"], P_SPARK, 0.05, dir, 0.9);
    this.ring(x, y, 6, 30, 0.35, "#ffe27a", 3, R_RING, false);
  }

  swirl(x: number, y: number, color: string): void {
    this.ring(x, y, 30, 8, 0.55, color, 3, R_SWIRL);
    this.ring(x, y, 22, 4, 0.45, "#ffffff", 1.5, R_SWIRL);
  }

  /** Out of a tunnel's exit, along its direction. */
  spout(x: number, y: number, dir: number, color: string): void {
    this.ring(x, y, 6, 30, 0.45, color, 3);
    this.burst(x, y, 8, 160, 0.35, 2.4, [color, "#ffffff"], P_SPARK, 0.04, dir, 0.9);
  }

  /** A ball takes off: a few streaks off the lip. */
  jump(x: number, y: number, dir: number): void {
    this.burst(x, y, 6, 140, 0.3, 2, ["#ffffff", "#fff2c2"], P_SPARK, 0.05, dir + Math.PI, 1.4);
  }

  land(x: number, y: number): void {
    this.ring(x, y, 8, 32, 0.5, "#fff8e6", 3);
    this.burst(x, y, 10, 70, 0.5, 3.5, ["#e8f5d8", "#d2e8c0", "#ffffff"], P_DOT, 0.06);
  }

  lip(x: number, y: number, r: number): void {
    this.ring(x, y, r + 2, r + 14, 0.7, "#ffe7a0", 2.5, R_SHIMMER, false);
    this.ring(x, y, r, r + 6, 0.45, "#ffffff", 2, R_RING, false);
  }

  /** Into the cup: confetti and a sparkle; more for the viewer's own ball. */
  holed(x: number, y: number, color: string, big: boolean): void {
    const colors = [color, "#ffffff", "#ffd34d", "#7ff0c0", "#ff8fb0", "#8fc8ff"];
    this.burst(x, y, big ? 46 : 16, big ? 260 : 170, big ? 1.6 : 1.1, big ? 5 : 4, colors, P_CONFETTI, 0.12);
    this.ring(x, y, 10, big ? 70 : 44, big ? 0.8 : 0.6, "#fff6c8", big ? 4 : 3, R_RING, false);
    if (big) this.ring(x, y, 6, 110, 1.1, color, 2.5, R_RING, false);
  }

  putt(x: number, y: number, power: number): void {
    this.ring(x, y, 10, 16 + power * 14, 0.3, "#ffffff", 2);
  }

  /** Where a ball is put back: a ring in its colour closing onto the spot. */
  back(x: number, y: number, color: string): void {
    this.ring(x, y, 34, 11, 0.7, color, 3, R_MARK);
    this.ring(x, y, 44, 12, 0.9, "#ffffff", 1.5, R_MARK);
  }

  // -------------------------------------------------------------------------------------------
  // Drawing (in world units: the renderer has set the world transform).

  /** Rings below the rails (`low`) or above the balls. `px` is a CSS pixel in world units. */
  drawRings(ctx: CanvasRenderingContext2D, low: boolean, px: number): void {
    for (const r of this.rings) {
      if (r.low !== low) continue;
      const u = r.t / r.life;
      const e = 1 - (1 - u) * (1 - u);
      const rad = r.r0 + (r.r1 - r.r0) * (r.kind === R_MARK ? u * u * (3 - 2 * u) : e);
      const a = r.kind === R_MARK ? Math.sin(u * Math.PI) : 1 - u;
      ctx.globalAlpha = Math.max(0, a);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = Math.max(r.width * (1 - u * 0.5), px * 1.2);
      if (r.kind === R_SWIRL) {
        const spin = u * 7;
        ctx.lineCap = "round";
        for (let k = 0; k < 3; k++) {
          ctx.beginPath();
          ctx.arc(r.x, r.y, Math.max(1, rad), spin + (k * Math.PI * 2) / 3, spin + (k * Math.PI * 2) / 3 + 1.2);
          ctx.stroke();
        }
      } else if (r.kind === R_SHIMMER) {
        ctx.fillStyle = r.color;
        const spin = u * 4;
        for (let k = 0; k < 8; k++) {
          const ang = spin + (k * Math.PI) / 4;
          const s = (1.5 + Math.sin(u * 20 + k) * 1.2) * (1 - u) + px;
          star(ctx, r.x + Math.cos(ang) * rad, r.y + Math.sin(ang) * rad, s * 1.8);
        }
      } else {
        ctx.beginPath();
        ctx.arc(r.x, r.y, Math.max(1, rad), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  drawParts(ctx: CanvasRenderingContext2D, px: number, shadowX: number, shadowY: number): void {
    for (const p of this.parts) {
      const u = p.t / p.life;
      const a = u < 0.7 ? 1 : (1 - u) / 0.3;
      const s = Math.max(p.size * (p.kind === P_DOT ? 0.6 + u * 0.8 : 1 - u * 0.3), px * 1.2);
      if (p.kind === P_DOT) {
        ctx.globalAlpha = a * 0.75;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, s, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === P_DROP) {
        // A droplet arcing up: its shadow on the water, and itself raised towards the light.
        ctx.globalAlpha = a * 0.25;
        ctx.fillStyle = "#06243f";
        ctx.beginPath();
        ctx.arc(p.x, p.y, s * 0.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = a;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x - shadowX * p.z * 0.25, p.y - shadowY * p.z * 0.25, s, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === P_SPARK) {
        ctx.globalAlpha = a;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = s;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
        ctx.stroke();
      } else {
        ctx.globalAlpha = a;
        ctx.fillStyle = p.color;
        const w = s * 1.4;
        const h = s * 0.7 * Math.abs(Math.cos(p.ang * 1.7)) + px * 0.5;
        const c = Math.cos(p.ang);
        const si = Math.sin(p.ang);
        ctx.save();
        ctx.transform(c, si, -si, c, p.x, p.y);
        ctx.fillRect(-w / 2, -h / 2, w, h);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
  }
}

/** A four-pointed sparkle. */
export function star(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  const k = r * 0.28;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + k, y - k, x + r, y);
  ctx.quadraticCurveTo(x + k, y + k, x, y + r);
  ctx.quadraticCurveTo(x - k, y + k, x - r, y);
  ctx.quadraticCurveTo(x - k, y - k, x, y - r);
  ctx.fill();
}
