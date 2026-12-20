import { hexToRgb, mix, rgba, shade } from "@warrick/kit/client/color";
import { COS, SIN, rad, turnTo } from "../shared/angles";
import { ARENA, BALL_R, BRICKS, CELL, CORE, HOLD_MAX, KEEP, PADDLE_R, QUARTER, SEATS } from "../shared/constants";
import { cornerHeading, cornerX, cornerY, type Seat } from "../shared/sim";
import { toView, type DrawState } from "./predict";

/** How a seat's keep is drawn; null for a corner nobody has. */
export interface SeatLook {
  color: string;
  name: string;
}

export interface DrawOpts {
  state: DrawState;
  looks: (SeatLook | null)[];
  /** Quarter turns clockwise the arena is drawn at (see `turnsFor`). */
  turns: number;
  /** The viewer's seat, or −1. */
  me: number;
  /** Write each player's name by their keep. */
  names: boolean;
  /** Pulse a ring round the viewer's own corner (start of a round). */
  findMe: boolean;
}

/** What the renderer noticed changing between two draws, for the game's sounds. */
export interface RenderHooks {
  brick(): void;
  fall(): void;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
  life: number;
  size: number;
  color: string;
}

/** Arena units of margin round the arena, for its outer wall. */
const PAD = 14;
const FLOOR = "#0f1226";
const FLOOR_LINE = "rgba(255, 255, 255, 0.035)";
const WALL = "#39426b";
const WALL_HI = "#5a6699";
const RUBBLE = ["#2a2f48", "#353b58", "#22263b"];
const TRAIL = 9;
/** How far along each wall from its corner a keep's name is written. */
const NAME_AT = 262;

/** Draws the arena and everything in it onto a canvas, scaled to fit. */
export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private scale = 1;
  private dpr = 1;
  /** Where the arena's top left sits on the canvas, in CSS pixels. */
  private ox = 0;
  private oy = 0;
  private particles: Particle[] = [];
  private trails = new Map<number, { x: number; y: number }[]>();
  /** The bricks and keeps as last drawn, to notice what broke. */
  private prev: { alive: boolean; bricks: number }[] | null = null;
  /** Breaks already shown this round ("seat:brick", "seat"), so a correction can't replay one. */
  private gone = new Set<string>();
  /** Nothing has been drawn since the canvas was last laid out, which clears it. */
  blank = true;

  constructor(
    readonly canvas: HTMLCanvasElement,
    private hooks: RenderHooks | null = null,
  ) {
    this.ctx = canvas.getContext("2d")!;
  }

  /** Size the canvas to the largest square that fits the box. */
  fit(w: number, h: number): void {
    const size = Math.max(120, Math.floor(Math.min(w, h)));
    this.layout(size, size, size / (ARENA + 2 * PAD));
  }

  /**
   * Fill the box with the canvas, and centre the whole arena in it (the home screen's demo). The
   * arena isn't cropped to cover the box: everything that happens, happens in its corners.
   */
  fitCentred(w: number, h: number): void {
    this.layout(w, h, Math.min(w, h) / (ARENA + 2 * PAD));
  }

  private layout(w: number, h: number, scale: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.round(w * dpr);
    const ch = Math.round(h * dpr);
    this.scale = scale;
    this.ox = (w - ARENA * scale) / 2;
    this.oy = (h - ARENA * scale) / 2;
    if (this.canvas.width === cw && this.canvas.height === ch && this.dpr === dpr) return;
    this.dpr = dpr;
    this.canvas.width = cw;
    this.canvas.height = ch;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.blank = true;
  }

  /** A point on the page as a point on the arena as drawn (before undoing the view's turn). */
  pagePoint(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    const sx = r.width ? this.canvas.width / this.dpr / r.width : 1;
    return { x: ((clientX - r.left) * sx - this.ox) / this.scale, y: ((clientY - r.top) * sx - this.oy) / this.scale };
  }

  /** A new round: forget the last one's sparks, trails and breaks. */
  reset(): void {
    this.particles = [];
    this.trails.clear();
    this.prev = null;
    this.gone.clear();
  }

  // ---------------------------------------------------------------- effects

  /** Bits flying off a point. */
  burst(x: number, y: number, color: string, count: number, speed: number, now: number): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.35 + Math.random() * 0.65);
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        born: now,
        life: 350 + Math.random() * 450,
        size: 5 + Math.random() * 7,
        color,
      });
    }
    if (this.particles.length > 400) this.particles.splice(0, this.particles.length - 400);
  }

  /** A few sparks where a ball came off a paddle or a wall. */
  spark(x: number, y: number, color: string, now: number): void {
    this.burst(x, y, color, 5, 0.16, now);
  }

  private noticeBreaks(seats: Seat[], looks: (SeatLook | null)[], now: number): void {
    const prev = this.prev;
    this.prev = seats.map((s) => ({ alive: s.alive, bricks: s.bricks }));
    if (!prev) return;
    for (let seat = 0; seat < SEATS; seat++) {
      const look = looks[seat];
      const was = prev[seat];
      const is = seats[seat];
      if (!look || !was?.alive) continue;
      if (!is.alive) {
        if (this.gone.has(`${seat}`)) continue;
        this.gone.add(`${seat}`);
        const x = cornerX(seat, CORE / 2);
        const y = cornerY(seat, CORE / 2);
        this.burst(x, y, look.color, 60, 0.55, now);
        this.burst(x, y, "#ffffff", 24, 0.4, now);
        this.hooks?.fall();
        continue;
      }
      const lost = was.bricks & ~is.bricks;
      if (!lost) continue;
      for (let i = 0; i < BRICKS.length; i++) {
        if (!(lost & (1 << i)) || this.gone.has(`${seat}:${i}`)) continue;
        this.gone.add(`${seat}:${i}`);
        const x = cornerX(seat, BRICKS[i].x + CELL / 2);
        const y = cornerY(seat, BRICKS[i].y + CELL / 2);
        this.burst(x, y, shade(look.color, -0.2), 12, 0.28, now);
        this.hooks?.brick();
      }
    }
  }

  // ---------------------------------------------------------------- drawing

  draw(o: DrawOpts, now: number): void {
    const { ctx } = this;
    const { state, looks } = o;
    this.noticeBreaks(state.seats, looks, now);
    this.blank = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#070810";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const k = this.scale * this.dpr;
    ctx.setTransform(k, 0, 0, k, this.ox * this.dpr, this.oy * this.dpr);
    ctx.save();
    ctx.translate(ARENA / 2, ARENA / 2);
    ctx.rotate((o.turns * Math.PI) / 2);
    ctx.translate(-ARENA / 2, -ARENA / 2);

    this.drawFloor();
    for (let seat = 0; seat < SEATS; seat++) {
      const look = looks[seat];
      if (look) this.drawKeep(seat, state.seats[seat], look, state.half, seat === o.me, o.findMe && seat === o.me, now);
    }
    this.drawBalls(state, looks, now);
    this.drawParticles(now);
    ctx.restore();

    if (o.names) this.drawNames(o);
  }

  private drawFloor(): void {
    const { ctx } = this;
    ctx.fillStyle = WALL;
    ctx.fillRect(-PAD, -PAD, ARENA + 2 * PAD, ARENA + 2 * PAD);
    ctx.fillStyle = WALL_HI;
    ctx.fillRect(-PAD, -PAD, ARENA + 2 * PAD, 4);
    ctx.fillRect(-PAD, -PAD, 4, ARENA + 2 * PAD);
    ctx.fillStyle = FLOOR;
    ctx.fillRect(0, 0, ARENA, ARENA);
    // Flagstones.
    ctx.fillStyle = FLOOR_LINE;
    for (let i = 100; i < ARENA; i += 100) {
      ctx.fillRect(i - 1, 0, 2, ARENA);
      ctx.fillRect(0, i - 1, ARENA, 2);
    }
    ctx.strokeStyle = "rgba(255, 255, 255, 0.07)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(ARENA / 2, ARENA / 2, 46, 0, Math.PI * 2);
    ctx.stroke();
  }

  /** A rectangle given in a seat's own corner units. */
  private rect(seat: number, lx: number, ly: number, w: number, h: number): void {
    const x0 = cornerX(seat, lx);
    const x1 = cornerX(seat, lx + w);
    const y0 = cornerY(seat, ly);
    const y1 = cornerY(seat, ly + h);
    this.ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
  }

  /** Part of the circle round a seat's corner, between two of its own angles. */
  private arc(seat: number, r: number, from: number, to: number): void {
    const a0 = cornerHeading(seat, Math.round(from));
    const a1 = cornerHeading(seat, Math.round(to));
    this.ctx.beginPath();
    this.ctx.arc(cornerX(seat, 0), cornerY(seat, 0), r, rad(a0), rad(a1), turnTo(a0, a1) < 0);
    this.ctx.stroke();
  }

  private drawKeep(seat: number, s: Seat, look: SeatLook, half: number, mine: boolean, find: boolean, now: number): void {
    const { ctx } = this;
    const color = look.color;
    // The paddle's track.
    ctx.lineCap = "butt";
    ctx.strokeStyle = rgba(color, s.alive ? 0.13 : 0.05);
    ctx.lineWidth = 4;
    this.arc(seat, PADDLE_R, 0, QUARTER);

    if (!s.alive) {
      // What's left of a keep that fell.
      for (let i = 0; i < 14; i++) {
        const n = hash(seat * 31 + i);
        ctx.fillStyle = RUBBLE[i % RUBBLE.length];
        const size = 14 + (n % 22);
        this.rect(seat, (n >> 4) % (KEEP - 30), (n >> 12) % (KEEP - 30), size, size);
      }
      ctx.fillStyle = rgba(color, 0.18);
      this.rect(seat, 0, 0, CORE * 0.6, CORE * 0.6);
      return;
    }

    if (find) {
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.25 + 0.25 * Math.sin(now / 130)})`;
      ctx.lineWidth = 6;
      this.arc(seat, PADDLE_R + 34 + 8 * Math.sin(now / 130), 0, QUARTER);
    }

    // Bricks: a dark block with a lit face.
    for (let i = 0; i < BRICKS.length; i++) {
      if (!(s.bricks & (1 << i))) continue;
      const b = BRICKS[i];
      ctx.fillStyle = shade(color, -0.55);
      this.rect(seat, b.x + 1, b.y + 1, CELL - 2, CELL - 2);
      ctx.fillStyle = shade(color, -0.22);
      this.rect(seat, b.x + 4, b.y + 4, CELL - 8, CELL - 8);
      ctx.fillStyle = shade(color, 0.12);
      this.rect(seat, b.x + 4, b.y + 4, CELL - 8, 5);
    }

    // The core: the thing to keep.
    const pulse = 0.5 + 0.5 * Math.sin(now / 260 + seat);
    ctx.fillStyle = shade(color, -0.6);
    this.rect(seat, 0, 0, CORE - 2, CORE - 2);
    ctx.fillStyle = shade(color, -0.1 + 0.15 * pulse);
    this.rect(seat, 10, 10, CORE - 22, CORE - 22);
    ctx.fillStyle = shade(color, 0.55 + 0.25 * pulse);
    this.rect(seat, CORE / 2 - 22, CORE / 2 - 22, 32, 32);
    ctx.fillStyle = shade(color, -0.45);
    this.rect(seat, CORE / 2 - 13, CORE / 2 - 13, 14, 14);

    if (half <= 0) return;
    // The paddle. White-edged while it's set to catch; faint while it can't.
    const armed = s.catch && s.cool === 0;
    if (armed || mine) {
      ctx.strokeStyle = armed ? "#ffffff" : "rgba(255, 255, 255, 0.35)";
      ctx.lineWidth = armed ? 26 : 22;
      this.arc(seat, PADDLE_R, s.a - half, s.a + half);
    }
    ctx.strokeStyle = s.cool > 0 && !armed ? shade(color, -0.25) : color;
    ctx.lineWidth = 16;
    this.arc(seat, PADDLE_R, s.a - half, s.a + half);
    ctx.strokeStyle = shade(color, 0.45);
    ctx.lineWidth = 4;
    this.arc(seat, PADDLE_R + 6, s.a - half, s.a + half);
  }

  private drawBalls(state: DrawState, looks: (SeatLook | null)[], now: number): void {
    const { ctx } = this;
    const r = Math.max(BALL_R, 3.2 / this.scale);
    const live = new Set<number>();
    for (const b of state.balls) {
      live.add(b.id);
      const owner = b.o >= 0 ? looks[b.o] : null;
      const tint = owner ? mix(hexToRgb(owner.color), [255, 255, 255], 0.5) : ([255, 255, 255] as [number, number, number]);
      const css = `rgb(${Math.round(tint[0])}, ${Math.round(tint[1])}, ${Math.round(tint[2])})`;

      // Its tail: where it has just been.
      let trail = this.trails.get(b.id);
      const last = trail?.at(-1);
      if (!trail || (last && Math.abs(last.x - b.x) + Math.abs(last.y - b.y) > 160)) {
        trail = [];
        this.trails.set(b.id, trail);
      }
      if (b.held < 0 && b.wait === 0) {
        trail.push({ x: b.x, y: b.y });
        if (trail.length > (b.hot ? TRAIL * 2 : TRAIL)) trail.shift();
      } else {
        trail.length = 0;
      }
      for (let i = 0; i < trail.length; i++) {
        const f = (i + 1) / (trail.length + 1);
        ctx.fillStyle = b.hot ? `rgba(255, 150, 60, ${f * 0.5})` : `rgba(${tint[0]}, ${tint[1]}, ${tint[2]}, ${f * 0.3})`;
        const size = r * 2 * (0.35 + 0.6 * f);
        ctx.fillRect(trail[i].x - size / 2, trail[i].y - size / 2, size, size);
      }

      if (b.wait > 0) {
        // A new ball: a ring closing in on it, and a tick showing which way it will go.
        const t = (now / 400) % 1;
        ctx.strokeStyle = `rgba(255, 255, 255, ${0.7 * (1 - t)})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(b.x, b.y, r + 34 * (1 - t), 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.5)";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(b.x + COS[b.h] * (r + 8), b.y + SIN[b.h] * (r + 8));
        ctx.lineTo(b.x + COS[b.h] * (r + 34), b.y + SIN[b.h] * (r + 34));
        ctx.stroke();
      }
      if (b.hot) {
        ctx.fillStyle = "rgba(255, 140, 50, 0.35)";
        ctx.beginPath();
        ctx.arc(b.x, b.y, r * 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = b.hot ? "#ffd9a0" : css;
      ctx.beginPath();
      ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
      ctx.beginPath();
      ctx.arc(b.x - r * 0.25, b.y - r * 0.25, r * 0.4, 0, Math.PI * 2);
      ctx.fill();

      if (b.held >= 0) {
        // A caught ball: the ring runs down to when it flies off by itself.
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(b.x, b.y, r + 9, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0, 1 - b.hold / HOLD_MAX));
        ctx.stroke();
      }
    }
    for (const id of this.trails.keys()) if (!live.has(id)) this.trails.delete(id);
  }

  private drawParticles(now: number): void {
    const { ctx } = this;
    let kept = 0;
    for (const p of this.particles) {
      const t = now - p.born;
      if (t >= p.life) continue;
      this.particles[kept++] = p;
      const f = 1 - t / p.life;
      ctx.globalAlpha = f;
      ctx.fillStyle = p.color;
      const size = p.size * (0.4 + 0.6 * f);
      ctx.fillRect(p.x + p.vx * t - size / 2, p.y + p.vy * t - size / 2, size, size);
    }
    this.particles.length = kept;
    ctx.globalAlpha = 1;
  }

  private drawNames(o: DrawOpts): void {
    const { ctx } = this;
    const px = Math.max(11, Math.min(18, 30 * this.scale)) / this.scale;
    ctx.font = `600 ${px}px "IBM Plex Mono", ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let seat = 0; seat < SEATS; seat++) {
      const look = o.looks[seat];
      if (!look) continue;
      // Just outside the paddle's arc, on the corner's diagonal.
      const at = toView(o.turns, cornerX(seat, NAME_AT), cornerY(seat, NAME_AT));
      const text = seat === o.me ? "YOU" : look.name;
      const w = ctx.measureText(text).width + px;
      const x = Math.max(w / 2 + 6, Math.min(ARENA - w / 2 - 6, at.x));
      ctx.fillStyle = "rgba(7, 8, 16, 0.8)";
      ctx.fillRect(x - w / 2, at.y - px * 0.8, w, px * 1.6);
      ctx.fillStyle = o.state.seats[seat].alive ? look.color : shade(look.color, -0.45);
      ctx.fillText(text, x, at.y + px * 0.05);
    }
  }
}

/** A fixed scramble of a small number, for rubble that looks the same every frame. */
function hash(n: number): number {
  let t = Math.imul(n + 0x9e3779b9, 0x85ebca6b);
  t ^= t >>> 13;
  t = Math.imul(t, 0xc2b2ae35);
  return (t ^ (t >>> 16)) >>> 0;
}
