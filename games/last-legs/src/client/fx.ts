/**
 * Effects: a fixed pool of particles (dust, stars, puffs, rings, splash drops, sparks, bunting,
 * confetti, foam), stepped by the clock and drawn in world units. Nothing is allocated once the
 * pool exists: a particle that dies is swapped with the last live one.
 */

const CAP = 720;

export const FX_DUST = 0;
export const FX_STAR = 1;
export const FX_PUFF = 2;
export const FX_RING = 3;
export const FX_DROP = 4;
export const FX_SPARK = 5;
export const FX_BUNT = 6;
export const FX_CONFETTI = 7;
export const FX_FOAM = 8;

/** Fixed colours, after the eight slot colours (0–7, set by the view as runners are seen). */
export const C_CREAM = 8;
export const C_CORAL = 9;
export const C_SUN = 10;
export const C_TEAL = 11;
export const C_WHITE = 12;
export const C_DUST = 13;
export const C_MINT = 14;
export const C_LILAC = 15;
export const C_SKY = 16;
export const C_FOAM = 17;

/** Confetti and bunting pick from these. */
export const PARTY = [C_CORAL, C_SUN, C_CREAM, C_TEAL, C_MINT, C_LILAC, C_SKY];

/** A unit five-pointed star (outer radius 1), shared by the effects and the dizzy stars. */
export const STAR = (() => {
  const p = new Path2D();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 0.45 : 1;
    const t = -Math.PI / 2 + (i * Math.PI) / 5;
    if (i) p.lineTo(Math.cos(t) * r, Math.sin(t) * r);
    else p.moveTo(Math.cos(t) * r, Math.sin(t) * r);
  }
  p.closePath();
  return p;
})();

/** The world transform the particles are drawn under: device pixels per unit, and the offset. */
export interface WorldXf {
  k: number;
  e: number;
  f: number;
}

export class Fx {
  n = 0;
  readonly colors: string[] = [
    "#ff5d73",
    "#3fb8ff",
    "#ffcf3f",
    "#55d68b",
    "#ff934f",
    "#b490ff",
    "#35d9cf",
    "#ff8fd0",
    "#fff3dc",
    "#ff6b5b",
    "#ffc93c",
    "#2fb3b0",
    "#ffffff",
    "#e7d6b9",
    "#7fe0a8",
    "#c3a6ff",
    "#7fd0ff",
    "#effcfb",
  ];
  /** Where the sea's surface is: drops that reach it are gone. */
  seaY = 382;
  private readonly x = new Float32Array(CAP);
  private readonly y = new Float32Array(CAP);
  private readonly vx = new Float32Array(CAP);
  private readonly vy = new Float32Array(CAP);
  private readonly age = new Float32Array(CAP);
  private readonly life = new Float32Array(CAP);
  private readonly size = new Float32Array(CAP);
  private readonly rot = new Float32Array(CAP);
  private readonly spin = new Float32Array(CAP);
  private readonly grav = new Float32Array(CAP);
  private readonly drag = new Float32Array(CAP);
  private readonly kind = new Uint8Array(CAP);
  private readonly col = new Uint8Array(CAP);

  clear(): void {
    this.n = 0;
  }

  /** One particle. `life` in seconds; `grav` units/s²; `drag` the share of speed lost a second. */
  spawn(
    kind: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    life: number,
    size: number,
    col: number,
    grav = 0,
    drag = 0,
    spin = 0,
  ): void {
    if (this.n >= CAP) return;
    const i = this.n++;
    this.kind[i] = kind;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.age[i] = 0;
    this.life[i] = life;
    this.size[i] = size;
    this.col[i] = col;
    this.grav[i] = grav;
    this.drag[i] = drag;
    this.rot[i] = Math.random() * Math.PI * 2;
    this.spin[i] = spin;
  }

  step(dt: number): void {
    let i = 0;
    while (i < this.n) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i] || (this.kind[i] === FX_DROP && this.vy[i] > 0 && this.y[i] > this.seaY)) {
        this.kill(i);
        continue;
      }
      const d = Math.max(0, 1 - this.drag[i] * dt);
      this.vx[i] *= d;
      this.vy[i] = this.vy[i] * d + this.grav[i] * dt;
      this.x[i] += this.vx[i] * dt;
      this.y[i] += this.vy[i] * dt;
      this.rot[i] += this.spin[i] * dt;
      i++;
    }
  }

  private kill(i: number): void {
    const j = --this.n;
    if (i === j) return;
    this.kind[i] = this.kind[j];
    this.x[i] = this.x[j];
    this.y[i] = this.y[j];
    this.vx[i] = this.vx[j];
    this.vy[i] = this.vy[j];
    this.age[i] = this.age[j];
    this.life[i] = this.life[j];
    this.size[i] = this.size[j];
    this.col[i] = this.col[j];
    this.grav[i] = this.grav[j];
    this.drag[i] = this.drag[j];
    this.rot[i] = this.rot[j];
    this.spin[i] = this.spin[j];
  }

  /** Draws every particle between x0 and x1 under the world transform `w`, and leaves `w` set. */
  draw(ctx: CanvasRenderingContext2D, w: WorldXf, x0: number, x1: number): void {
    const { k, e, f } = w;
    ctx.setTransform(k, 0, 0, k, e, f);
    for (let i = 0; i < this.n; i++) {
      const x = this.x[i];
      if (x < x0 || x > x1) continue;
      const y = this.y[i];
      const t = this.age[i] / this.life[i];
      const s = this.size[i];
      const kind = this.kind[i];
      ctx.fillStyle = this.colors[this.col[i]];
      switch (kind) {
        case FX_DUST:
        case FX_PUFF: {
          ctx.globalAlpha = (1 - t) * (kind === FX_DUST ? 0.55 : 0.8);
          ctx.beginPath();
          ctx.arc(x, y, s * (0.55 + 0.9 * t), 0, Math.PI * 2);
          ctx.fill();
          break;
        }
        case FX_FOAM: {
          ctx.globalAlpha = (1 - t) * 0.85;
          ctx.beginPath();
          ctx.ellipse(x, y, s * (0.5 + 1.2 * t), s * 0.28 * (1 - 0.5 * t), 0, 0, Math.PI * 2);
          ctx.fill();
          break;
        }
        case FX_RING: {
          ctx.globalAlpha = 1 - t;
          ctx.strokeStyle = ctx.fillStyle;
          ctx.lineWidth = 4 * (1 - t) + 0.5;
          ctx.beginPath();
          ctx.ellipse(x, y, s * (0.35 + t), s * (0.35 + t) * 0.45, 0, 0, Math.PI * 2);
          ctx.stroke();
          break;
        }
        case FX_DROP:
        case FX_SPARK: {
          ctx.globalAlpha = kind === FX_DROP ? 0.9 : 1 - t * t;
          ctx.beginPath();
          ctx.arc(x, y, s * (kind === FX_SPARK ? 1 - 0.6 * t : 1), 0, Math.PI * 2);
          ctx.fill();
          break;
        }
        case FX_STAR: {
          ctx.globalAlpha = t < 0.7 ? 1 : (1 - t) / 0.3;
          const r = this.rot[i];
          const sz = s * (t < 0.15 ? t / 0.15 : 1);
          const c = Math.cos(r) * sz * k;
          const sn = Math.sin(r) * sz * k;
          ctx.setTransform(c, sn, -sn, c, e + x * k, f + y * k);
          ctx.fill(STAR);
          ctx.setTransform(k, 0, 0, k, e, f);
          break;
        }
        case FX_BUNT:
        case FX_CONFETTI: {
          ctx.globalAlpha = t < 0.75 ? 1 : (1 - t) / 0.25;
          const r = this.rot[i];
          const c = Math.cos(r) * s * k;
          const sn = Math.sin(r) * s * k;
          // A flat piece turning over: squash it across its width as it flips.
          const flip = Math.cos(r * 1.7);
          ctx.setTransform(c, sn, -sn * flip, c * flip, e + x * k, f + y * k);
          if (kind === FX_CONFETTI) ctx.fillRect(-0.5, -0.32, 1, 0.64);
          else {
            ctx.beginPath();
            ctx.moveTo(-0.6, -0.45);
            ctx.lineTo(0.6, -0.45);
            ctx.lineTo(0, 0.6);
            ctx.closePath();
            ctx.fill();
          }
          ctx.setTransform(k, 0, 0, k, e, f);
          break;
        }
      }
    }
    ctx.globalAlpha = 1;
  }
}
