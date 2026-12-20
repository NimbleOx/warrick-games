/**
 * Tee Off's renderer: the whole hole, top-down, drawn in code on one 2D canvas.
 *
 * - **Fit and turn.** The hole's content (greens, walls, water, a margin) is fitted to the canvas.
 *   On a canvas taller than wide the hole is turned a quarter turn, whichever way puts the tee
 *   lower than the cup, so the player putts up the screen. One affine transform (`a`…`f`, CSS
 *   pixels) maps the world to the canvas; `toWorld`/`toScreen` use it and its inverse. Text
 *   (name tags, "+1") is drawn upright in screen space.
 * - **Light.** It's fixed on the screen: shadows fall down and a little right whichever way the
 *   hole is turned (`lx`, `ly` is that direction in world units).
 * - **Layers.** What doesn't move is drawn once per hole, size and turn into two offscreen
 *   canvases: `under` (the garden, the felt, sand, water, slopes, boost pads, ramps, tunnels, the
 *   tee mat, the cup, mover tracks) and `over` (rails, walls and blocks, with their shadows).
 *   Each frame: `under`, the water's glints and the boost pads' arrows, the low effects, `over`,
 *   bumpers, movers, the flag, trails, balls, the aim guide, the high effects, then name tags
 *   and pops in screen space.
 * - It keeps nothing of the match: only its effects, each ball's last position and speed (for
 *   trails, tags and the drop into the cup) and when each bumper and mover was last hit.
 */
import { hexToRgb, mix, rgba, shade } from "@warrick/kit/client/color";
import { mulberry32 } from "@warrick/kit/shared/rng";
import { BALL_RADIUS, CUP_RADIUS, TEE_PAD } from "../shared/constants";
import {
  cellAt,
  moverArms,
  moverPose,
  MOVER_SPINNER,
  MOVER_SLIDER,
  ZONE_BOOST,
  ZONE_SAND,
  ZONE_SLOPE,
  ZONE_WATER,
  type CShape,
  type Hole,
  type Pose,
  type Pt,
} from "../shared/hole";
import {
  EV_BACK,
  EV_BALL,
  EV_BLOCK,
  EV_BOOST,
  EV_BUMPER,
  EV_HOLED,
  EV_JUMP,
  EV_LAND,
  EV_LIP,
  EV_MOVER,
  EV_OOB,
  EV_PUTT,
  EV_SAND,
  EV_SPLASH,
  EV_TUNNEL_IN,
  EV_TUNNEL_OUT,
  EV_WALL,
  ST_AIR,
  ST_HOLED,
  ST_OUT,
  ST_ROLL,
  ST_REST,
  ST_TEE,
  ST_TUNNEL,
  ST_WAIT,
  TUNE,
} from "../shared/sim";
import { Fx } from "./fx";
import type { Renderer, Scene, SceneBall } from "./scene";

// ---------------------------------------------------------------------------------------------
// The palette.

export const PALETTE = {
  /** The garden round the course: deep, calm, a soft pattern of ground cover. */
  ground: "#24443a",
  groundHi: "#2d5245",
  groundDot: "#35604f",
  felt: "#4fbf78",
  feltDeep: "#2f8e52",
  rail: "#f3e8cf",
  railEdge: "#806b4c",
  railHi: "#fffaf0",
  wallTall: "#e4d6bb",
  block: "#d0714f",
  blockTop: "#e88c68",
  blockSide: "#9c4b31",
  sand: "#eed9a2",
  sandDot: "#d2b878",
  sandHi: "#fbefcb",
  water: "#1f73b6",
  waterDeep: "#124a80",
  waterRim: "#bde6f8",
  boostPad: "#2b3240",
  boost: "#ffd23f",
  rampLow: "#b4702f",
  rampHigh: "#f3b85c",
  rampSide: "#7b4a22",
  mover: "#33407a",
  moverStripe: "#ffd34d",
  bumperRing: "#232c47",
  bumperBand: "#ffcf3f",
  tee: "#378f59",
  cupLiner: "#f4f3ec",
  pennant: "#fdfcf6",
  pennantStripe: "#ff6a4d",
  aimSoft: "#e9fff1",
  aimMid: "#ffd34d",
  aimFull: "#ff5a3c",
} as const;

/** Each tunnel's mouth and exit share one of these (and its count of dots). */
const TUNNEL_COLORS = ["#3fe0cf", "#ff7ad9", "#c3f25a", "#ffa64d"];

/** The light, as a direction on the screen: shadows fall this way. */
const LIGHT_X = 0.42;
const LIGHT_Y = 0.91;

/** CSS pixels kept clear round the hole's content, and the content's margin in world units. */
const PAD_PX = 6;
const MARGIN = 26;

/** Device pixels on the canvas at most: a big screen at 2× would crawl. */
const MAX_PIXELS = 4_400_000;

/** A ball faster than this (units/s) leaves a trail and hides its name tag. */
const FAST = 320;

interface Track {
  x: number;
  y: number;
  /** Speed on screen, units/s, smoothed. */
  v: number;
  state: number;
  /** Where it last lay at rest on screen: a putt's ring belongs there, not where a late frame shows the ball. */
  rx: number;
  ry: number;
  trail: { x: number; y: number; t: number }[];
}

interface Sink {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  color: string;
  t: number;
  life: number;
}

interface Glint {
  x: number;
  y: number;
  ph: number;
  sp: number;
  len: number;
}

export function createRenderer(canvas: HTMLCanvasElement): Renderer {
  return new HoleRenderer(canvas);
}

class HoleRenderer implements Renderer {
  private ctx: CanvasRenderingContext2D;
  private hole: Hole | null = null;
  private cw = 1;
  private ch = 1;
  private dpr = 1;
  private s = 1;
  /** World → CSS pixels: x' = a·x + c·y + e, y' = b·x + d·y + f. */
  private a = 1;
  private b = 0;
  private c = 0;
  private d = 1;
  private e = 0;
  private f = 0;
  /** The hole is shown turned (a portrait canvas). */
  turned = false;
  /** The light's direction in world units (shadows fall along it), and screen up and right. */
  private lx = 0;
  private ly = 1;
  private ux = 0;
  private uy = -1;
  private rx = 1;
  private ry = 0;
  private under = document.createElement("canvas");
  private over = document.createElement("canvas");
  private cacheKey = "";
  private fx = new Fx();
  private tracks: (Track | null)[] = [];
  private sinks: Sink[] = [];
  private bumpHit: number[] = [];
  private moverHit: number[] = [];
  private glints: Glint[][] = [];
  private flagLift = 0;
  private lastNow = 0;
  private pose: Pose = { x: 0, y: 0, a: 0, vx: 0, vy: 0, w: 0 };
  private grain: CanvasPattern | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
  }

  get scale(): number {
    return this.s;
  }

  setHole(hole: Hole | null): void {
    if (hole === this.hole) return;
    this.hole = hole;
    this.fx.clear();
    this.tracks = [];
    this.sinks = [];
    this.bumpHit = [];
    this.moverHit = [];
    this.flagLift = 0;
    this.cacheKey = "";
    this.glints = hole ? hole.zones.map((z) => (z.kind === ZONE_WATER ? glintsFor(z.shape, z.feature) : [])) : [];
    this.resize();
  }

  resize(): void {
    const cw = Math.max(1, this.canvas.clientWidth);
    const ch = Math.max(1, this.canvas.clientHeight);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cw * ch * dpr * dpr > MAX_PIXELS) dpr = Math.max(1, Math.sqrt(MAX_PIXELS / (cw * ch)));
    const w = Math.round(cw * dpr);
    const h = Math.round(ch * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.cw = cw;
    this.ch = ch;
    this.dpr = dpr;
    this.fit();
  }

  private fit(): void {
    const hole = this.hole;
    const [x0, y0, x1, y1] = hole ? boundsOf(hole) : [0, 0, 1200, 720];
    const bw = x1 - x0;
    const bh = y1 - y0;
    const wcx = (x0 + x1) / 2;
    const wcy = (y0 + y1) / 2;
    const aw = Math.max(1, this.cw - PAD_PX * 2);
    const ah = Math.max(1, this.ch - PAD_PX * 2);
    this.turned = this.ch > this.cw * 1.05;
    const cx = this.cw / 2;
    const cy = this.ch / 2;
    if (!this.turned) {
      const s = Math.min(aw / bw, ah / bh);
      this.s = s;
      [this.a, this.b, this.c, this.d] = [s, 0, 0, s];
      this.e = cx - s * wcx;
      this.f = cy - s * wcy;
    } else {
      const s = Math.min(aw / bh, ah / bw);
      this.s = s;
      // Whichever quarter turn puts the tee below the cup.
      const ccw = !hole || hole.tee.x <= hole.cup.x;
      if (ccw) {
        [this.a, this.b, this.c, this.d] = [0, -s, s, 0];
        this.e = cx - s * wcy;
        this.f = cy + s * wcx;
      } else {
        [this.a, this.b, this.c, this.d] = [0, s, -s, 0];
        this.e = cx + s * wcy;
        this.f = cy - s * wcx;
      }
    }
    const s = this.s;
    this.lx = (this.a * LIGHT_X + this.b * LIGHT_Y) / s;
    this.ly = (this.c * LIGHT_X + this.d * LIGHT_Y) / s;
    this.ux = -this.b / s;
    this.uy = -this.d / s;
    this.rx = this.a / s;
    this.ry = this.c / s;
  }

  toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    const sx = (clientX - r.left) * (r.width ? this.cw / r.width : 1);
    const sy = (clientY - r.top) * (r.height ? this.ch / r.height : 1);
    const det = this.a * this.d - this.b * this.c || 1;
    const px = sx - this.e;
    const py = sy - this.f;
    return { x: (this.d * px - this.c * py) / det, y: (-this.b * px + this.a * py) / det };
  }

  toScreen(x: number, y: number): { x: number; y: number } {
    return { x: this.a * x + this.c * y + this.e, y: this.b * x + this.d * y + this.f };
  }

  private world(ctx: CanvasRenderingContext2D): void {
    const k = this.dpr;
    ctx.setTransform(this.a * k, this.b * k, this.c * k, this.d * k, this.e * k, this.f * k);
  }

  private screen(ctx: CanvasRenderingContext2D): void {
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  // -------------------------------------------------------------------------------------------
  // Each frame.

  draw(scene: Scene): void {
    if (scene.hole !== this.hole) this.setHole(scene.hole);
    if (this.canvas.clientWidth !== this.cw || this.canvas.clientHeight !== this.ch) this.resize();
    const hole = this.hole;
    const ctx = this.ctx;
    const now = performance.now() / 1000;
    const dt = this.lastNow ? Math.min(0.1, Math.max(0, now - this.lastNow)) : 0;
    this.lastNow = now;
    if (!hole) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = PALETTE.ground;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
      return;
    }
    const key = `${hole.id}|${hole.index}|${this.canvas.width}|${this.canvas.height}|${this.a}|${this.b}`;
    if (key !== this.cacheKey) {
      this.cacheKey = key;
      this.buildLayers(hole);
    }

    this.track(scene, now, dt);
    this.startEffects(scene, now);
    this.fx.update(dt);
    for (const s of this.sinks) s.t += dt;
    this.sinks = this.sinks.filter((s) => s.t < s.life);

    const px = 1 / this.s;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(this.under, 0, 0);
    this.world(ctx);
    this.drawWater(ctx, hole, now, px);
    this.drawBoosts(ctx, hole, now, px);
    this.drawTunnels(ctx, hole, now, px);
    this.fx.drawRings(ctx, true, px);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.over, 0, 0);
    this.world(ctx);
    this.drawBumpers(ctx, hole, now);
    this.drawMovers(ctx, hole, scene.tick, now);
    this.drawFlag(ctx, hole, scene, now, dt, px);

    // Others' balls, the aim guide, my ball on top.
    let mine: SceneBall | null = null;
    for (const b of scene.balls) {
      if (b.mine) mine = b;
      else this.drawSceneBall(ctx, b, false, scene, now, px);
    }
    for (const s of this.sinks) this.drawSink(ctx, s);
    if (mine) {
      if (scene.aim && visible(mine.state)) this.drawAim(ctx, mine, scene, now, px);
      this.drawSceneBall(ctx, mine, true, scene, now, px);
    }
    this.fx.drawParts(ctx, px, this.lx, this.ly);
    this.fx.drawRings(ctx, false, px);

    this.screen(ctx);
    this.drawTags(ctx, scene);
    this.drawPops(ctx);
  }

  /** Each ball's last position and speed on screen, and its trail. */
  private track(scene: Scene, now: number, dt: number): void {
    const seen = new Set<number>();
    for (const b of scene.balls) {
      seen.add(b.slot);
      let t = this.tracks[b.slot];
      if (!t) {
        t = { x: b.x, y: b.y, v: 0, state: b.state, rx: b.x, ry: b.y, trail: [] };
        this.tracks[b.slot] = t;
      }
      const d = Math.hypot(b.x - t.x, b.y - t.y);
      if (d > 90 || !visible(b.state) || !visible(t.state)) {
        t.v = 0;
        t.trail.length = 0;
      } else if (dt > 0) {
        t.v = t.v * 0.55 + (d / dt) * 0.45;
      }
      t.x = b.x;
      t.y = b.y;
      t.state = b.state;
      if (b.state === ST_REST || b.state === ST_TEE) {
        t.rx = b.x;
        t.ry = b.y;
      }
      if ((b.state === ST_ROLL || b.state === ST_AIR) && t.v > FAST) t.trail.push({ x: b.x, y: b.y, t: now });
      while (t.trail.length && now - t.trail[0].t > 0.11) t.trail.shift();
    }
    for (let i = 0; i < this.tracks.length; i++) if (!seen.has(i)) this.tracks[i] = null;
  }

  // -------------------------------------------------------------------------------------------
  // Effects from events.

  private startEffects(scene: Scene, now: number): void {
    const hole = this.hole!;
    if (!scene.events.length) return;
    const byslot = new Map<number, SceneBall>();
    for (const b of scene.balls) byslot.set(b.slot, b);
    const fx = this.fx;
    for (const ev of scene.events) {
      const kind = ev[0];
      const b = byslot.get(ev[1]);
      const color = b?.color ?? "#ffffff";
      switch (kind) {
        case EV_PUTT:
          if (b) {
            const t = this.tracks[b.slot];
            fx.putt(t ? t.rx : b.x, t ? t.ry : b.y, ev[2]);
          }
          break;
        case EV_WALL:
        case EV_BLOCK:
          if (b && ev[2] > 120) {
            const c = this.contact(hole, b.x, b.y);
            if (c) fx.knock(c[0], c[1], c[2], c[3], Math.min(1, ev[2] / 900));
          }
          break;
        case EV_MOVER: {
          this.moverHit[ev[2]] = now;
          if (b && ev[3] > 100) {
            const c = this.moverContact(hole, ev[2], scene.tick, b.x, b.y);
            if (c) fx.knock(c[0], c[1], c[2], c[3], Math.min(1, ev[3] / 900));
          }
          break;
        }
        case EV_BUMPER: {
          const p = hole.posts[ev[2]];
          this.bumpHit[ev[2]] = now;
          if (p) fx.bumper(p.x, p.y, p.r);
          break;
        }
        case EV_BALL: {
          const o = byslot.get(ev[2]);
          if (b && o) fx.click((b.x + o.x) / 2, (b.y + o.y) / 2, Math.min(1, ev[3] / 800));
          break;
        }
        case EV_SAND:
          if (b) fx.sand(b.x, b.y);
          break;
        case EV_SPLASH:
          fx.splash(ev[2], ev[3]);
          if (ev[4]) fx.pop(ev[2], ev[3], "+1", "#ffffff");
          break;
        case EV_OOB:
          fx.out(ev[2], ev[3]);
          if (ev[4]) fx.pop(ev[2], ev[3], "+1", "#ffffff");
          break;
        case EV_BOOST: {
          const z = hole.zones[ev[2]];
          if (b && z) fx.boost(b.x, b.y, Math.atan2(z.uy, z.ux));
          break;
        }
        case EV_TUNNEL_IN: {
          const t = hole.tunnels[ev[2]];
          if (!t) break;
          const tc = TUNNEL_COLORS[ev[2] % TUNNEL_COLORS.length];
          fx.swirl(t.ix, t.iy, tc);
          const last = this.tracks[ev[1]];
          if (last) this.sinks.push({ x0: last.x, y0: last.y, x1: t.ix, y1: t.iy, color, t: 0, life: 0.22 });
          break;
        }
        case EV_TUNNEL_OUT: {
          const t = hole.tunnels[ev[2]];
          if (t) fx.spout(t.ox, t.oy, Math.atan2(t.uy, t.ux), TUNNEL_COLORS[ev[2] % TUNNEL_COLORS.length]);
          break;
        }
        case EV_JUMP:
          if (b) {
            const tr = this.tracks[b.slot]?.trail;
            const p0 = tr && tr.length > 1 ? tr[0] : null;
            fx.jump(b.x, b.y, p0 ? Math.atan2(b.y - p0.y, b.x - p0.x) : 0);
          }
          break;
        case EV_LAND:
          fx.land(ev[2], ev[3]);
          break;
        case EV_LIP:
          fx.lip(hole.cup.x, hole.cup.y, CUP_RADIUS);
          break;
        case EV_HOLED: {
          const last = this.tracks[ev[1]];
          const x0 = last && visible(last.state) ? last.x : (b?.x ?? hole.cup.x);
          const y0 = last && visible(last.state) ? last.y : (b?.y ?? hole.cup.y);
          this.sinks.push({ x0, y0, x1: hole.cup.x, y1: hole.cup.y, color, t: 0, life: 0.32 });
          fx.holed(hole.cup.x, hole.cup.y, color, !!b?.mine);
          break;
        }
        case EV_BACK:
          fx.back(ev[2], ev[3], color);
          break;
      }
    }
  }

  /** The nearest rail or block surface to a ball: the point and the way out of it. */
  private contact(hole: Hole, x: number, y: number): [number, number, number, number] | null {
    let best = Infinity;
    let out: [number, number, number, number] | null = null;
    for (const i of cellAt(hole.grid, x, y)) {
      const s = hole.segs[i];
      let u = s.len2 > 0 ? ((x - s.ax) * s.dx + (y - s.ay) * s.dy) / s.len2 : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const qx = s.ax + u * s.dx;
      const qy = s.ay + u * s.dy;
      const d = Math.hypot(x - qx, y - qy) - s.hw;
      if (d < best) {
        best = d;
        const n = Math.hypot(x - qx, y - qy) || 1;
        const nx = (x - qx) / n;
        const ny = (y - qy) / n;
        out = [qx + nx * s.hw, qy + ny * s.hw, nx, ny];
      }
    }
    for (const p of hole.posts) {
      if (p.bumper) continue;
      const n = Math.hypot(x - p.x, y - p.y) || 1;
      const d = n - p.r;
      if (d < best) {
        best = d;
        out = [p.x + ((x - p.x) / n) * p.r, p.y + ((y - p.y) / n) * p.r, (x - p.x) / n, (y - p.y) / n];
      }
    }
    return best < BALL_RADIUS * 2.5 ? out : null;
  }

  private moverContact(hole: Hole, i: number, tick: number, x: number, y: number): [number, number, number, number] | null {
    const m = hole.movers[i];
    if (!m) return null;
    moverPose(hole, i, tick, this.pose);
    let best = Infinity;
    let out: [number, number, number, number] | null = null;
    for (const [ax, ay, bx, by] of moverArms(m, this.pose)) {
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      let u = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const qx = ax + u * dx;
      const qy = ay + u * dy;
      const n = Math.hypot(x - qx, y - qy) || 1;
      if (n < best) {
        best = n;
        out = [qx + ((x - qx) / n) * m.hw, qy + ((y - qy) / n) * m.hw, (x - qx) / n, (y - qy) / n];
      }
    }
    return out;
  }

  // -------------------------------------------------------------------------------------------
  // The cached layers.

  private buildLayers(hole: Hole): void {
    for (const cv of [this.under, this.over]) {
      cv.width = this.canvas.width;
      cv.height = this.canvas.height;
    }
    const u = this.under.getContext("2d")!;
    const o = this.over.getContext("2d")!;
    u.clearRect(0, 0, this.under.width, this.under.height);
    o.clearRect(0, 0, this.over.width, this.over.height);
    this.paintGround(u);
    this.paintGreens(u, hole);
    this.world(u);
    this.paintTracks(u, hole);
    for (const kind of [ZONE_SLOPE, ZONE_SAND, ZONE_WATER, ZONE_BOOST]) {
      for (const z of hole.zones)
        if (z.kind === kind) this.paintZone(u, hole, z.kind, z.shape, z.ux, z.uy, z.strength, z.feature);
    }
    for (const r of hole.ramps) this.paintRamp(u, r.cx, r.cy, r.ux, r.uy, r.hl, r.hw);
    this.paintTee(u, hole);
    this.paintCup(u, hole);
    hole.tunnels.forEach((t, i) => this.paintTunnel(u, t.ix, t.iy, t.ox, t.oy, t.ux, t.uy, i));
    this.paintRails(o, hole);
    this.paintBlocks(o, hole);
  }

  /** Shadows from the light, `h` world units high, as a canvas shadow (device pixels). */
  private shadow(ctx: CanvasRenderingContext2D, h: number, blur: number, alpha: number): void {
    const k = this.s * this.dpr;
    ctx.shadowColor = `rgba(6, 20, 14, ${alpha})`;
    ctx.shadowBlur = blur * k;
    ctx.shadowOffsetX = LIGHT_X * h * k;
    ctx.shadowOffsetY = LIGHT_Y * h * k;
  }

  private noShadow(ctx: CanvasRenderingContext2D): void {
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }

  private paintGround(ctx: CanvasRenderingContext2D): void {
    const w = this.under.width;
    const h = this.under.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.1, w / 2, h / 2, Math.max(w, h) * 0.75);
    g.addColorStop(0, PALETTE.groundHi);
    g.addColorStop(1, PALETTE.ground);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // Ground cover: soft round leaves in clusters, low contrast, in screen space.
    const rng = mulberry32(7);
    const k = this.dpr * Math.max(0.6, this.s);
    ctx.fillStyle = PALETTE.groundDot;
    const n = Math.round((w * h) / (5200 * k * k));
    for (let i = 0; i < n; i++) {
      const x = rng() * w;
      const y = rng() * h;
      ctx.globalAlpha = 0.18 + rng() * 0.22;
      for (let j = 0; j < 3; j++) {
        const a = rng() * Math.PI * 2;
        ctx.beginPath();
        ctx.ellipse(x + Math.cos(a) * 4 * k, y + Math.sin(a) * 4 * k, 4 * k, 2.4 * k, a, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  private greensPath(ctx: CanvasRenderingContext2D, hole: Hole): void {
    ctx.beginPath();
    for (const g of hole.def.green) polyPath(ctx, g);
  }

  private paintGreens(ctx: CanvasRenderingContext2D, hole: Hole): void {
    this.world(ctx);
    // The course stands a little proud of the garden.
    this.greensPath(ctx, hole);
    this.shadow(ctx, 9, 16, 0.55);
    ctx.fillStyle = PALETTE.feltDeep;
    ctx.fill();
    this.noShadow(ctx);
    ctx.fillStyle = PALETTE.felt;
    ctx.fill();

    ctx.save();
    this.greensPath(ctx, hole);
    ctx.clip();
    // Mown in a checker of wide bands, laid along the way from tee to cup.
    const ang = Math.atan2(hole.cup.y - hole.tee.y, hole.cup.x - hole.tee.x);
    const band = 46;
    for (let pass = 0; pass < 2; pass++) {
      ctx.save();
      ctx.translate(hole.tee.x, hole.tee.y);
      ctx.rotate(ang + (pass ? Math.PI / 2 : 0));
      ctx.fillStyle = pass ? "rgba(10, 60, 30, 0.05)" : "rgba(255, 255, 255, 0.06)";
      for (let i = -40; i < 40; i += 2) ctx.fillRect(i * band, -2000, band, 4000);
      ctx.restore();
    }
    // Grain: fine speckle, in device pixels so it stays fine.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.grainPattern(ctx);
    ctx.globalAlpha = 0.5;
    ctx.fillRect(0, 0, this.under.width, this.under.height);
    ctx.globalAlpha = 1;
    // Shade the felt in towards the rails.
    this.world(ctx);
    this.greensPath(ctx, hole);
    ctx.strokeStyle = "rgba(12, 60, 32, 0.16)";
    ctx.lineWidth = 34;
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.strokeStyle = "rgba(12, 60, 32, 0.14)";
    ctx.lineWidth = 16;
    ctx.stroke();
    ctx.restore();
  }

  private grainPattern(ctx: CanvasRenderingContext2D): CanvasPattern {
    if (this.grain) return this.grain;
    const cv = document.createElement("canvas");
    cv.width = cv.height = 96;
    const g = cv.getContext("2d")!;
    const rng = mulberry32(31);
    for (let i = 0; i < 900; i++) {
      const light = rng() < 0.5;
      g.fillStyle = light ? `rgba(255, 255, 240, ${0.05 + rng() * 0.08})` : `rgba(0, 40, 10, ${0.05 + rng() * 0.09})`;
      g.fillRect(Math.floor(rng() * 96), Math.floor(rng() * 96), 1, 1 + Math.floor(rng() * 2));
    }
    this.grain = ctx.createPattern(cv, "repeat")!;
    return this.grain;
  }

  /** Faint marks of where the movers go: a slider's track, a spinner's sweep. */
  private paintTracks(ctx: CanvasRenderingContext2D, hole: Hole): void {
    for (const m of hole.movers) {
      ctx.save();
      if (m.kind === MOVER_SLIDER) {
        const ang = m.angle;
        const cx = Math.cos(ang) * m.reach;
        const cy = Math.sin(ang) * m.reach;
        // The swept band, and the centre line with its end stops.
        ctx.fillStyle = "rgba(20, 70, 40, 0.13)";
        ctx.beginPath();
        ctx.moveTo(m.fx - cx, m.fy - cy);
        ctx.lineTo(m.fx + cx, m.fy + cy);
        ctx.lineTo(m.tx + cx, m.ty + cy);
        ctx.lineTo(m.tx - cx, m.ty - cy);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 8]);
        ctx.beginPath();
        ctx.moveTo(m.fx, m.fy);
        ctx.lineTo(m.tx, m.ty);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        for (const [x, y] of [
          [m.fx, m.fy],
          [m.tx, m.ty],
        ]) {
          ctx.beginPath();
          ctx.moveTo(x - cx, y - cy);
          ctx.lineTo(x + cx, y + cy);
          ctx.stroke();
        }
      } else {
        const r = m.reach + m.hw;
        ctx.fillStyle = "rgba(20, 70, 40, 0.11)";
        ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 9]);
        ctx.beginPath();
        if (m.swing > 0) {
          for (let k = 0; k < m.arms; k++) {
            const base = m.angle + Math.atan2(m.armSin[k], m.armCos[k]);
            ctx.moveTo(m.fx, m.fy);
            ctx.arc(m.fx, m.fy, r, base - m.swing, base + m.swing);
            ctx.closePath();
          }
        } else {
          ctx.arc(m.fx, m.fy, r, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }
  }

  private paintZone(
    ctx: CanvasRenderingContext2D,
    hole: Hole,
    kind: number,
    shape: CShape,
    ux: number,
    uy: number,
    strength: number,
    feature: number,
  ): void {
    ctx.save();
    if (kind === ZONE_SAND) {
      shapePath(ctx, shape, 12);
      ctx.fillStyle = PALETTE.sand;
      ctx.fill();
      ctx.save();
      ctx.clip();
      const rng = mulberry32(1000 + feature);
      const area = (shape.maxX - shape.minX) * (shape.maxY - shape.minY);
      for (let i = 0; i < area / 22; i++) {
        const x = shape.minX + rng() * (shape.maxX - shape.minX);
        const y = shape.minY + rng() * (shape.maxY - shape.minY);
        ctx.fillStyle = rng() < 0.6 ? PALETTE.sandDot : PALETTE.sandHi;
        ctx.globalAlpha = 0.35 + rng() * 0.45;
        ctx.beginPath();
        ctx.arc(x, y, 0.8 + rng() * 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      // A raked swirl or two.
      ctx.strokeStyle = "rgba(170, 135, 70, 0.18)";
      ctx.lineWidth = 1.5;
      for (let k = 1; k <= 3; k++) {
        ctx.beginPath();
        ctx.arc(shape.cx + 8, shape.cy - 6, k * 14, 0.2, 2.6);
        ctx.stroke();
      }
      // The soft inner edge: a bunker sits a little lower than the felt.
      shapePath(ctx, shape, 12);
      ctx.strokeStyle = "rgba(140, 100, 40, 0.22)";
      ctx.lineWidth = 14;
      ctx.stroke();
      ctx.strokeStyle = "rgba(140, 100, 40, 0.25)";
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.restore();
      shapePath(ctx, shape, 12);
      ctx.strokeStyle = "rgba(255, 250, 225, 0.55)";
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (kind === ZONE_WATER) {
      shapePath(ctx, shape, 16);
      const r = Math.max(shape.maxX - shape.minX, shape.maxY - shape.minY) / 2;
      const g = ctx.createRadialGradient(shape.cx, shape.cy, r * 0.1, shape.cx, shape.cy, r * 1.1);
      g.addColorStop(0, PALETTE.water);
      g.addColorStop(1, PALETTE.waterDeep);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.save();
      ctx.clip();
      // Deep in the middle, a dark band under the bank, a lighter shallow line just inside it.
      ctx.strokeStyle = "rgba(4, 22, 48, 0.4)";
      ctx.lineWidth = 22;
      shapePath(ctx, shape, 16);
      ctx.stroke();
      ctx.strokeStyle = "rgba(140, 210, 245, 0.25)";
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = PALETTE.waterRim;
      ctx.lineWidth = 3;
      shapePath(ctx, shape, 16);
      ctx.stroke();
      ctx.strokeStyle = "rgba(10, 40, 70, 0.35)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (kind === ZONE_SLOPE) {
      // Shaded lighter uphill and darker downhill, with chevrons pointing down it: more, and
      // brighter, the steeper it is; doubled when it can't hold a ball.
      const steep = Math.min(1, strength / 500);
      const [lo, hi] = project(shape, ux, uy);
      shapePath(ctx, shape, 0);
      const g = ctx.createLinearGradient(
        shape.cx + ux * (lo - dot(shape.cx, shape.cy, ux, uy)),
        shape.cy + uy * (lo - dot(shape.cx, shape.cy, ux, uy)),
        shape.cx + ux * (hi - dot(shape.cx, shape.cy, ux, uy)),
        shape.cy + uy * (hi - dot(shape.cx, shape.cy, ux, uy)),
      );
      g.addColorStop(0, `rgba(255, 255, 225, ${0.1 + steep * 0.12})`);
      g.addColorStop(1, `rgba(0, 50, 20, ${0.12 + steep * 0.2})`);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.translate(shape.cx, shape.cy);
      ctx.rotate(Math.atan2(uy, ux));
      const gap = 44 - steep * 16;
      const across = 36;
      const ext = Math.hypot(shape.maxX - shape.minX, shape.maxY - shape.minY) / 2 + gap;
      const double = strength > TUNE.rollDecel;
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.2 + steep * 0.25})`;
      ctx.lineWidth = 3.5;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      let row = 0;
      for (let y = -ext; y <= ext; y += across, row++) {
        for (let x = -ext + (row % 2) * (gap / 2); x <= ext; x += gap) {
          for (let k = 0; k < (double ? 2 : 1); k++) {
            const xx = x + k * 9;
            ctx.beginPath();
            ctx.moveTo(xx - 6, y - 9);
            ctx.lineTo(xx + 3, y);
            ctx.lineTo(xx - 6, y + 9);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
      shapePath(ctx, shape, 0);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (kind === ZONE_BOOST) {
      shapePath(ctx, shape, 10);
      this.shadow(ctx, -1.5, 3, 0.4);
      ctx.fillStyle = PALETTE.boostPad;
      ctx.fill();
      this.noShadow(ctx);
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = "rgba(0, 0, 0, 0.4)";
      ctx.lineWidth = 8;
      shapePath(ctx, shape, 10);
      ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = PALETTE.boost;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 2.5;
      shapePath(ctx, shape, 10);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    void hole;
  }

  /** A jump: a wedge rising along (ux, uy) to a bright lip, its drop shadowed beyond. */
  private paintRamp(ctx: CanvasRenderingContext2D, cx: number, cy: number, ux: number, uy: number, hl: number, hw: number): void {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.atan2(uy, ux));
    // The drop beyond the lip.
    const sh = ctx.createLinearGradient(hl, 0, hl + 26, 0);
    sh.addColorStop(0, "rgba(5, 25, 12, 0.45)");
    sh.addColorStop(1, "rgba(5, 25, 12, 0)");
    ctx.fillStyle = sh;
    ctx.beginPath();
    ctx.moveTo(hl, -hw - 6);
    ctx.lineTo(hl + 26, -hw + 2);
    ctx.lineTo(hl + 26, hw - 2);
    ctx.lineTo(hl, hw + 6);
    ctx.closePath();
    ctx.fill();
    // The sides, thickening towards the lip.
    ctx.fillStyle = PALETTE.rampSide;
    for (const sgn of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(-hl, sgn * hw);
      ctx.lineTo(hl, sgn * hw);
      ctx.lineTo(hl, sgn * (hw + 7));
      ctx.closePath();
      ctx.fill();
    }
    // The deck.
    const g = ctx.createLinearGradient(-hl, 0, hl, 0);
    g.addColorStop(0, PALETTE.rampLow);
    g.addColorStop(1, PALETTE.rampHigh);
    ctx.fillStyle = g;
    roundRect(ctx, -hl, -hw, hl * 2, hw * 2, 3);
    ctx.fill();
    ctx.strokeStyle = "rgba(90, 50, 15, 0.28)";
    ctx.lineWidth = 1.5;
    for (let x = -hl + 10; x < hl - 6; x += 11) {
      ctx.beginPath();
      ctx.moveTo(x, -hw + 2);
      ctx.lineTo(x, hw - 2);
      ctx.stroke();
    }
    // The lip.
    ctx.fillStyle = "#fff1cf";
    ctx.fillRect(hl - 5, -hw, 5, hw * 2);
    // An arrow up the deck.
    ctx.fillStyle = "rgba(255, 255, 255, 0.75)";
    const aw = Math.min(hw * 0.55, 16);
    ctx.beginPath();
    ctx.moveTo(aw * 0.9, 0);
    ctx.lineTo(-aw * 0.5, -aw);
    ctx.lineTo(-aw * 0.2, 0);
    ctx.lineTo(-aw * 0.5, aw);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private paintTee(ctx: CanvasRenderingContext2D, hole: Hole): void {
    const { x, y } = hole.tee;
    ctx.save();
    ctx.translate(x, y);
    // Square to the hole, facing the cup's side.
    const toCup = Math.atan2(hole.cup.y - y, hole.cup.x - x);
    ctx.rotate(Math.round(toCup / (Math.PI / 2)) * (Math.PI / 2));
    const w = TEE_PAD * 2 + 14;
    const h = TEE_PAD * 2 + 4;
    this.shadow(ctx, -1, 2, 0.35);
    ctx.fillStyle = PALETTE.tee;
    roundRect(ctx, -w / 2, -h / 2, w, h, 10);
    ctx.fill();
    this.noShadow(ctx);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.5)";
    ctx.lineWidth = 2;
    roundRect(ctx, -w / 2 + 4, -h / 2 + 4, w - 8, h - 8, 7);
    ctx.stroke();
    // The markers.
    ctx.fillStyle = "#fffdf4";
    for (const sgn of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(-w / 2 + 11, sgn * (h / 2 - 11), 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private paintCup(ctx: CanvasRenderingContext2D, hole: Hole): void {
    const { x, y } = hole.cup;
    ctx.fillStyle = "rgba(255, 255, 255, 0.1)";
    ctx.beginPath();
    ctx.arc(x, y, CUP_RADIUS + 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    ctx.beginPath();
    ctx.arc(x, y, CUP_RADIUS + 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = PALETTE.cupLiner;
    ctx.beginPath();
    ctx.arc(x, y, CUP_RADIUS - 1, 0, Math.PI * 2);
    ctx.fill();
    const r = CUP_RADIUS - 3.5;
    const g = ctx.createRadialGradient(x + this.lx * 4, y + this.ly * 4, 1, x, y, r);
    g.addColorStop(0, "#2a3a31");
    g.addColorStop(0.6, "#121c17");
    g.addColorStop(1, "#060a08");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  /**
   * A tunnel's mouth and exit: a pair of six-sided plates in the tunnel's colour (round things
   * are the cup's and the bumpers'), each with the same count of dots. The mouth is a deep hole
   * (its swirl turns on top, each frame); the exit is shallow, with arrows the way it sends a ball.
   */
  private paintTunnel(
    ctx: CanvasRenderingContext2D,
    ix: number,
    iy: number,
    ox: number,
    oy: number,
    ux: number,
    uy: number,
    i: number,
  ): void {
    const color = TUNNEL_COLORS[i % TUNNEL_COLORS.length];
    const dots = (i % 3) + 1;
    const up = Math.atan2(this.uy, this.ux);
    const plate = (x: number, y: number, r: number, turn: number): void => {
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = turn + (k * Math.PI) / 3;
        if (k) ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
        else ctx.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      }
      ctx.closePath();
    };
    const base = (x: number, y: number, turn: number): void => {
      ctx.lineJoin = "round";
      plate(x, y, 29, turn);
      this.shadow(ctx, 3, 4, 0.45);
      ctx.fillStyle = shade(color, -0.45);
      ctx.fill();
      this.noShadow(ctx);
      plate(x, y, 26.5, turn);
      ctx.fillStyle = color;
      ctx.fill();
      plate(x - this.lx * 1.2, y - this.ly * 1.2, 24, turn);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      for (let k = 0; k < dots; k++) {
        const a = up + (k - (dots - 1) / 2) * 0.36;
        ctx.beginPath();
        ctx.arc(x + Math.cos(a) * 21.5, y + Math.sin(a) * 21.5, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    // The mouth: deep.
    base(ix, iy, up + Math.PI / 6);
    const g = ctx.createRadialGradient(ix + this.lx * 4, iy + this.ly * 4, 1, ix, iy, 16);
    g.addColorStop(0, "#000000");
    g.addColorStop(0.65, shade(color, -0.88));
    g.addColorStop(1, shade(color, -0.6));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(ix, iy, 16, 0, Math.PI * 2);
    ctx.fill();

    // The exit: shallow, with arrows out.
    const a = Math.atan2(uy, ux);
    base(ox, oy, a);
    ctx.fillStyle = shade(color, -0.7);
    ctx.beginPath();
    ctx.arc(ox, oy, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = shade(color, -0.35);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.save();
    ctx.translate(ox, oy);
    ctx.rotate(a);
    ctx.lineJoin = "round";
    for (let k = 0; k < 3; k++) {
      const x = 38 + k * 15;
      ctx.globalAlpha = 1 - k * 0.25;
      ctx.beginPath();
      ctx.moveTo(x + 10, 0);
      ctx.lineTo(x - 4, -10);
      ctx.lineTo(x, 0);
      ctx.lineTo(x - 4, 10);
      ctx.closePath();
      ctx.strokeStyle = shade(color, -0.55);
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  /** The swirl turning in each tunnel's mouth. */
  private drawTunnels(ctx: CanvasRenderingContext2D, hole: Hole, now: number, px: number): void {
    hole.tunnels.forEach((t, i) => {
      const color = TUNNEL_COLORS[i % TUNNEL_COLORS.length];
      ctx.strokeStyle = rgba(color, 0.55);
      ctx.lineWidth = Math.max(1.6, px * 1.4);
      ctx.lineCap = "round";
      const spin = now * 2.2;
      for (let k = 0; k < 3; k++) {
        const a0 = spin + (k * Math.PI * 2) / 3;
        ctx.beginPath();
        for (let s = 0; s <= 8; s++) {
          const u = s / 8;
          const r = 14 - u * 11;
          const a = a0 + u * 2.4;
          if (s) ctx.lineTo(t.ix + Math.cos(a) * r, t.iy + Math.sin(a) * r);
          else ctx.moveTo(t.ix + Math.cos(a) * r, t.iy + Math.sin(a) * r);
        }
        ctx.stroke();
      }
    });
  }

  /** Rails along every green's outline and every wall: bevelled, rounded, casting a shadow. */
  private paintRails(ctx: CanvasRenderingContext2D, hole: Hole): void {
    this.world(ctx);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const lines: { pts: readonly Pt[]; closed: boolean; w: number; tall: boolean }[] = [];
    for (const g of hole.def.green) lines.push({ pts: g, closed: true, w: 8, tall: false });
    for (const w of hole.def.walls ?? []) lines.push({ pts: w.points, closed: !!w.closed, w: w.width ?? 8, tall: !!w.tall });
    const path = (l: (typeof lines)[number], dx = 0, dy = 0): void => {
      ctx.beginPath();
      l.pts.forEach((p, i) => (i ? ctx.lineTo(p[0] + dx, p[1] + dy) : ctx.moveTo(p[0] + dx, p[1] + dy)));
      if (l.closed) ctx.closePath();
    };
    for (const l of lines) {
      const w = l.w + 3;
      path(l);
      this.shadow(ctx, l.tall ? 10 : 5, l.tall ? 7 : 4, 0.5);
      ctx.strokeStyle = PALETTE.railEdge;
      ctx.lineWidth = w + 1.5;
      ctx.stroke();
      this.noShadow(ctx);
    }
    for (const l of lines) {
      const w = l.w + 3;
      path(l);
      ctx.strokeStyle = l.tall ? PALETTE.wallTall : PALETTE.rail;
      ctx.lineWidth = w - 1;
      ctx.stroke();
      // The bevel: dark on the shadow side, a bright line on the lit side.
      path(l, this.lx * w * 0.22, this.ly * w * 0.22);
      ctx.strokeStyle = "rgba(120, 95, 60, 0.35)";
      ctx.lineWidth = w * 0.3;
      ctx.stroke();
      path(l, -this.lx * w * 0.18, -this.ly * w * 0.18);
      ctx.strokeStyle = PALETTE.railHi;
      ctx.lineWidth = w * 0.26;
      ctx.stroke();
    }
  }

  /** Blocks: tall, solid, their side showing towards the shadow. */
  private paintBlocks(ctx: CanvasRenderingContext2D, hole: Hole): void {
    const H = 9;
    ctx.lineJoin = "round";
    for (const s of hole.blockShapes) {
      const path = (dx: number, dy: number): void => {
        ctx.beginPath();
        if (s.circle) ctx.arc(s.cx + dx, s.cy + dy, s.r, 0, Math.PI * 2);
        else {
          for (let i = 0; i < s.pts.length; i += 2) {
            if (i) ctx.lineTo(s.pts[i] + dx, s.pts[i + 1] + dy);
            else ctx.moveTo(s.pts[i] + dx, s.pts[i + 1] + dy);
          }
          ctx.closePath();
        }
      };
      path(this.lx * H, this.ly * H);
      this.shadow(ctx, 6, 10, 0.5);
      ctx.fillStyle = PALETTE.blockSide;
      ctx.fill();
      this.noShadow(ctx);
      for (let k = H; k > 0; k -= 1) {
        path(this.lx * k, this.ly * k);
        ctx.fill();
      }
      path(0, 0);
      const ext = Math.max(s.maxX - s.minX, s.maxY - s.minY) / 2;
      const g = ctx.createLinearGradient(s.cx - this.lx * ext, s.cy - this.ly * ext, s.cx + this.lx * ext, s.cy + this.ly * ext);
      g.addColorStop(0, shade(PALETTE.blockTop, 0.12));
      g.addColorStop(1, PALETTE.block);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 230, 210, 0.6)";
      ctx.lineWidth = 2;
      ctx.stroke();
      // Laid in courses of brick, with a darker inset so the top reads as a face.
      ctx.save();
      path(0, 0);
      ctx.clip();
      ctx.strokeStyle = "rgba(140, 55, 30, 0.16)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let y = Math.floor(s.minY / 18) * 18, row = 0; y < s.maxY; y += 18, row++) {
        ctx.moveTo(s.minX, y);
        ctx.lineTo(s.maxX, y);
        for (let x = Math.floor(s.minX / 36) * 36 + (row % 2) * 18; x < s.maxX; x += 36) {
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + 18);
        }
      }
      ctx.stroke();
      path(-this.lx * 6, -this.ly * 6);
      ctx.strokeStyle = "rgba(160, 70, 40, 0.25)";
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.restore();
    }
  }

  // -------------------------------------------------------------------------------------------
  // What moves.

  private drawWater(ctx: CanvasRenderingContext2D, hole: Hole, now: number, px: number): void {
    hole.zones.forEach((z, i) => {
      if (z.kind !== ZONE_WATER) return;
      const gl = this.glints[i];
      if (!gl?.length) return;
      ctx.save();
      shapePath(ctx, z.shape, 16);
      ctx.clip();
      ctx.lineCap = "round";
      ctx.lineWidth = Math.max(2, px * 1.5);
      for (const g of gl) {
        const v = Math.sin(now * g.sp + g.ph);
        if (v <= 0) continue;
        const drift = Math.sin(now * 0.3 + g.ph * 2) * 8;
        const x = g.x + drift * this.rx;
        const y = g.y + drift * this.ry;
        ctx.strokeStyle = `rgba(225, 245, 255, ${v * v * 0.55})`;
        const l = g.len * (0.6 + v * 0.4);
        ctx.beginPath();
        ctx.moveTo(x - this.rx * l, y - this.ry * l);
        ctx.quadraticCurveTo(x + this.ux * 3, y + this.uy * 3, x + this.rx * l, y + this.ry * l);
        ctx.stroke();
      }
      ctx.restore();
    });
  }

  private drawBoosts(ctx: CanvasRenderingContext2D, hole: Hole, now: number, px: number): void {
    for (const z of hole.zones) {
      if (z.kind !== ZONE_BOOST) continue;
      const s = z.shape;
      const [lo, hi] = project(s, z.ux, z.uy);
      const [alo, ahi] = project(s, -z.uy, z.ux);
      const c0 = dot(s.cx, s.cy, z.ux, z.uy);
      const a0 = dot(s.cx, s.cy, -z.uy, z.ux);
      const len = hi - lo;
      const wid = ahi - alo;
      const size = Math.min(16, wid * 0.32, len * 0.3);
      const lanes = Math.max(1, Math.floor(wid / (size * 3.2)));
      const gap = size * 2.1;
      ctx.save();
      shapePath(ctx, s, 10);
      ctx.clip();
      ctx.translate(s.cx, s.cy);
      ctx.rotate(Math.atan2(z.uy, z.ux));
      ctx.lineWidth = Math.max(size * 0.38, px * 2);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const off = (now * 70) % gap;
      for (let l = 0; l < lanes; l++) {
        const y = alo - a0 + (wid * (l + 0.5)) / lanes;
        for (let x = lo - c0 - gap + off; x < hi - c0 + gap; x += gap) {
          const u = (x - (lo - c0)) / len;
          const a = Math.max(0, Math.min(1, u * 1.4)) * Math.max(0, Math.min(1, (1 - u) * 5));
          if (a <= 0) continue;
          ctx.strokeStyle = `rgba(255, 214, 70, ${0.25 + a * 0.75})`;
          ctx.beginPath();
          ctx.moveTo(x - size * 0.55, y - size * 0.75);
          ctx.lineTo(x + size * 0.35, y);
          ctx.lineTo(x - size * 0.55, y + size * 0.75);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  private drawBumpers(ctx: CanvasRenderingContext2D, hole: Hole, now: number): void {
    hole.posts.forEach((p, i) => {
      if (!p.bumper) return;
      const h = now - (this.bumpHit[i] ?? -10);
      const spring = h < 0.6 ? Math.exp(-h * 7) * Math.sin(h * 38) * 0.16 : 0;
      const flash = h < 0.5 ? Math.exp(-h * 7) : 0;
      const r = p.r * (1 + spring);
      // Shadow.
      ctx.fillStyle = "rgba(6, 20, 14, 0.3)";
      ctx.beginPath();
      ctx.arc(p.x + this.lx * 5, p.y + this.ly * 5, r * 1.02, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(6, 20, 14, 0.18)";
      ctx.beginPath();
      ctx.arc(p.x + this.lx * 7, p.y + this.ly * 7, r * 1.08, 0, Math.PI * 2);
      ctx.fill();
      // Rubber ring, gold band, a bright cap.
      ctx.fillStyle = PALETTE.bumperRing;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = flash > 0 ? mixHex(PALETTE.bumperBand, "#ffffff", flash) : PALETTE.bumperBand;
      ctx.lineWidth = r * 0.17;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.74, 0, Math.PI * 2);
      ctx.stroke();
      const g = ctx.createRadialGradient(p.x - this.lx * r * 0.25, p.y - this.ly * r * 0.25, 1, p.x, p.y, r * 0.55);
      g.addColorStop(0, "#ffffff");
      g.addColorStop(1, "#d7deea");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.52, 0, Math.PI * 2);
      ctx.fill();
      if (flash > 0) {
        ctx.fillStyle = `rgba(255, 246, 200, ${flash * 0.55})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * (1.15 + (1 - flash) * 0.3), 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }

  private drawMovers(ctx: CanvasRenderingContext2D, hole: Hole, tick: number, now: number): void {
    ctx.lineCap = "round";
    hole.movers.forEach((m, i) => {
      const pose = moverPose(hole, i, tick, this.pose);
      const arms = moverArms(m, pose);
      const w = m.hw * 2;
      const flash = Math.max(0, 1 - (now - (this.moverHit[i] ?? -10)) * 5);
      const stroke = (dx: number, dy: number, color: string, lw: number, inset = 0): void => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.beginPath();
        for (const [ax, ay, bx, by] of arms) {
          const l = Math.hypot(bx - ax, by - ay) || 1;
          const k = inset / l;
          ctx.moveTo(ax + dx + (m.kind === MOVER_SLIDER ? 0 : 0), ay + dy);
          ctx.lineTo(bx + dx - (bx - ax) * k, by + dy - (by - ay) * k);
        }
        ctx.stroke();
      };
      // Sliders are two arms from their centre: draw each as one bar end to end.
      stroke(this.lx * 7, this.ly * 7, "rgba(6, 20, 14, 0.22)", w + 3);
      stroke(this.lx * 5, this.ly * 5, "rgba(6, 20, 14, 0.25)", w);
      stroke(0, 0, "#1c2447", w + 1.5);
      stroke(0, 0, flash > 0 ? mixHex(PALETTE.mover, "#ffffff", flash * 0.5) : PALETTE.mover, w - 1.5);
      stroke(-this.lx * w * 0.16, -this.ly * w * 0.16, "rgba(255, 255, 255, 0.22)", w * 0.28);
      stroke(0, 0, PALETTE.moverStripe, Math.max(2, w * 0.2), w * 0.45);
      if (m.kind === MOVER_SPINNER) {
        ctx.fillStyle = "#1c2447";
        ctx.beginPath();
        ctx.arc(pose.x, pose.y, m.hw + 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#e9edf7";
        ctx.beginPath();
        ctx.arc(pose.x, pose.y, m.hw * 0.55, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }

  /** The flag: it leans up the screen from the cup, and lifts away while a ball is near. */
  private drawFlag(ctx: CanvasRenderingContext2D, hole: Hole, scene: Scene, now: number, dt: number, px: number): void {
    const { x, y } = hole.cup;
    let near = false;
    for (const b of scene.balls) {
      if (visible(b.state) && Math.hypot(b.x - x, b.y - y) < 95) near = true;
    }
    for (const s of this.sinks) if (s.x1 === x && s.y1 === y) near = true;
    const target = near ? 1 : 0;
    this.flagLift += (target - this.flagLift) * Math.min(1, dt * 7);
    const lift = this.flagLift;
    const alpha = 1 - lift * 0.8;
    if (alpha <= 0.02) return;
    const L = 58;
    const up = 10 + lift * 34;
    const bx = x + this.ux * up;
    const by = y + this.uy * up;
    const tx = x + this.ux * (L + up);
    const ty = y + this.uy * (L + up);
    ctx.globalAlpha = alpha;
    // The pole's shadow across the felt.
    ctx.strokeStyle = "rgba(6, 20, 14, 0.22)";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x + this.lx * (4 + lift * 20), y + this.ly * (4 + lift * 20));
    ctx.lineTo(x + this.lx * (L * 0.7 + lift * 20), y + this.ly * (L * 0.7 + lift * 20));
    ctx.stroke();
    // Pole.
    ctx.strokeStyle = "#5d5547";
    ctx.lineWidth = Math.max(3.4, px * 2.5);
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    ctx.strokeStyle = "#f7f3e8";
    ctx.lineWidth = Math.max(2, px * 1.5);
    ctx.stroke();
    // Pennant, waving.
    const wave = Math.sin(now * 3.2) * 4;
    const fl = 34;
    const fh = 20;
    const p = (a: number, b: number): [number, number] => [tx + this.rx * a + this.ux * -b, ty + this.ry * a + this.uy * -b];
    const [p1x, p1y] = p(0, 0);
    const [p2x, p2y] = p(fl, fh * 0.45 + wave * 0.4);
    const [pcx, pcy] = p(fl * 0.5, fh * 0.2 + wave);
    const [p3x, p3y] = p(0, fh);
    ctx.fillStyle = "rgba(6, 20, 14, 0.2)";
    ctx.beginPath();
    ctx.moveTo(p1x + this.lx * 6, p1y + this.ly * 6);
    ctx.quadraticCurveTo(pcx + this.lx * 6, pcy + this.ly * 6, p2x + this.lx * 6, p2y + this.ly * 6);
    ctx.lineTo(p3x + this.lx * 6, p3y + this.ly * 6);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = PALETTE.pennant;
    ctx.beginPath();
    ctx.moveTo(p1x, p1y);
    ctx.quadraticCurveTo(pcx, pcy, p2x, p2y);
    ctx.lineTo(p3x, p3y);
    ctx.closePath();
    ctx.fill();
    ctx.save();
    ctx.clip();
    const [s1x, s1y] = p(0, fh * 0.38);
    const [s2x, s2y] = p(fl, fh * 0.45 + wave * 0.4 + 6);
    ctx.strokeStyle = PALETTE.pennantStripe;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(s1x, s1y);
    ctx.lineTo(s2x, s2y);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = "#ffd34d";
    ctx.beginPath();
    ctx.arc(tx, ty, Math.max(3, px * 2.5), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  private drawSceneBall(ctx: CanvasRenderingContext2D, b: SceneBall, mine: boolean, scene: Scene, now: number, px: number): void {
    if (!visible(b.state)) return;
    const t = this.tracks[b.slot];
    const alpha = b.away ? 0.42 : b.state === ST_TEE && !mine ? 0.85 : 1;
    // A faint short trail when it's fast.
    if (t && t.trail.length > 1) {
      ctx.lineCap = "round";
      const n = t.trail.length;
      for (let i = 1; i < n; i++) {
        ctx.strokeStyle = rgba(b.color, (i / n) * 0.3 * alpha);
        ctx.lineWidth = BALL_RADIUS * (0.5 + (i / n) * 1.1);
        ctx.beginPath();
        ctx.moveTo(t.trail[i - 1].x, t.trail[i - 1].y);
        ctx.lineTo(i === n - 1 ? b.x : t.trail[i].x, i === n - 1 ? b.y : t.trail[i].y);
        ctx.stroke();
      }
    }
    if (mine) {
      // My ring: it breathes while I can putt.
      const r = BALL_RADIUS + 6;
      if (scene.canPutt) {
        const k = 0.5 + 0.5 * Math.sin(now * 4.2);
        ctx.fillStyle = `rgba(255, 255, 255, ${0.1 + k * 0.1})`;
        ctx.beginPath();
        ctx.arc(b.x, b.y, r + 4 + k * 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 255, 255, ${0.55 + k * 0.4})`;
        ctx.lineWidth = Math.max(2.5, px * 2);
        ctx.beginPath();
        ctx.arc(b.x, b.y, r + k * 3, 0, Math.PI * 2);
        ctx.stroke();
      } else if (b.state !== ST_AIR) {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
        ctx.lineWidth = Math.max(2, px * 1.5);
        ctx.beginPath();
        ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    this.drawBall(ctx, b.x, b.y, b.z, b.color, alpha, 1);
  }

  /** A ball: contact shadow, body with a highlight from the light. In the air: bigger, shadow apart. */
  private drawBall(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    z: number,
    color: string,
    alpha: number,
    size: number,
  ): void {
    const h = Math.max(0, z);
    const r = BALL_RADIUS * (1 + h * 0.012) * size;
    const so = 2 + h * 0.75;
    const sr = BALL_RADIUS * size * (1 + h * 0.01);
    const sa = Math.max(0.12, 0.42 - h * 0.006) * alpha;
    const sx = x + this.lx * so;
    const sy = y + this.ly * so;
    const sg = ctx.createRadialGradient(sx, sy, sr * 0.2, sx, sy, sr * 1.25);
    sg.addColorStop(0, `rgba(6, 20, 14, ${sa})`);
    sg.addColorStop(1, "rgba(6, 20, 14, 0)");
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(sx, sy, sr * 1.25, 0, Math.PI * 2);
    ctx.fill();
    const hx = x - this.lx * r * 0.38 - this.rx * r * 0.12;
    const hy = y - this.ly * r * 0.38 - this.ry * r * 0.12;
    const g = ctx.createRadialGradient(hx, hy, r * 0.08, x, y, r);
    g.addColorStop(0, "#ffffff");
    g.addColorStop(0.28, shade(color, 0.25));
    g.addColorStop(0.75, color);
    g.addColorStop(1, shade(color, -0.3));
    ctx.globalAlpha = alpha;
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = shade(color, -0.45);
    ctx.lineWidth = Math.max(0.8, 0.9 / this.s);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  private drawSink(ctx: CanvasRenderingContext2D, s: Sink): void {
    const u = Math.min(1, s.t / s.life);
    const e = u * u;
    const x = s.x0 + (s.x1 - s.x0) * Math.min(1, u * 1.6);
    const y = s.y0 + (s.y1 - s.y0) * Math.min(1, u * 1.6);
    ctx.save();
    ctx.beginPath();
    ctx.arc(s.x1, s.y1, CUP_RADIUS + BALL_RADIUS * 3, 0, Math.PI * 2);
    ctx.clip();
    this.drawBall(ctx, x, y, 0, s.color, 1 - e * 0.6, 1 - e * 0.6);
    ctx.restore();
  }

  /**
   * The aim guide: a dotted line from my ball the way the putt goes, its length the power (not
   * the roll), growing and warming from soft to full, with the pull-back shown behind the ball.
   */
  private drawAim(ctx: CanvasRenderingContext2D, b: SceneBall, scene: Scene, now: number, px: number): void {
    const aim = scene.aim!;
    const p = Math.max(0, Math.min(1, aim.power));
    const soft = p < TUNE.minPower;
    const fade = aim.ready ? 1 : 0.35;
    const cx = Math.cos(aim.angle);
    const cy = Math.sin(aim.angle);
    const color = soft
      ? "#c9d3cc"
      : mixHex(
          p < 0.5 ? PALETTE.aimSoft : PALETTE.aimMid,
          p < 0.5 ? PALETTE.aimMid : PALETTE.aimFull,
          p < 0.5 ? p * 2 : (p - 0.5) * 2,
        );
    // Pull-back: a line behind the ball to a grip.
    const back = BALL_RADIUS + 6 + p * 60;
    ctx.globalAlpha = fade * 0.6;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
    ctx.lineWidth = Math.max(2, px * 1.5);
    ctx.setLineDash([Math.max(3, px * 3), Math.max(4, px * 4)]);
    ctx.beginPath();
    ctx.moveTo(b.x - cx * (BALL_RADIUS + 3), b.y - cy * (BALL_RADIUS + 3));
    ctx.lineTo(b.x - cx * back, b.y - cy * back);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.beginPath();
    ctx.arc(b.x - cx * back, b.y - cy * back, Math.max(4, px * 3.5), 0, Math.PI * 2);
    ctx.fill();

    if (soft) {
      // Too soft to count: a dashed ring round the ball and a crossed-out stub, no arrow.
      ctx.globalAlpha = fade;
      ctx.lineWidth = Math.max(2.5, px * 2);
      ctx.setLineDash([Math.max(4, px * 4), Math.max(4, px * 3.5)]);
      ctx.strokeStyle = "rgba(10, 30, 20, 0.35)";
      ctx.beginPath();
      ctx.arc(b.x + this.lx * 1.5, b.y + this.ly * 1.5, BALL_RADIUS + 13, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
      ctx.beginPath();
      ctx.arc(b.x, b.y, BALL_RADIUS + 13, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      const sx = b.x + cx * (BALL_RADIUS + 26);
      const sy = b.y + cy * (BALL_RADIUS + 26);
      const k = Math.max(5, px * 5);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(sx - k, sy - k);
      ctx.lineTo(sx + k, sy + k);
      ctx.moveTo(sx + k, sy - k);
      ctx.lineTo(sx - k, sy + k);
      ctx.stroke();
      ctx.globalAlpha = 1;
      return;
    }
    // Dots out to the length the power gives, then an arrowhead; each with a soft shadow so a
    // pale guide still reads on the felt.
    const len = 34 + p * 150;
    const start = BALL_RADIUS + 9;
    const step = Math.max(11, px * 9);
    const pulse = (now * 40) % step;
    const hs = Math.max(9 + p * 6, px * 9);
    const tx = b.x + cx * len;
    const ty = b.y + cy * len;
    const head = (dx: number, dy: number): void => {
      ctx.beginPath();
      ctx.moveTo(tx + dx + cx * hs, ty + dy + cy * hs);
      ctx.lineTo(tx + dx - cy * hs * 0.75, ty + dy + cx * hs * 0.75);
      ctx.lineTo(tx + dx + cx * hs * 0.1, ty + dy + cy * hs * 0.1);
      ctx.lineTo(tx + dx + cy * hs * 0.75, ty + dy - cx * hs * 0.75);
      ctx.closePath();
    };
    for (let pass = 0; pass < 2; pass++) {
      const ox = pass ? 0 : this.lx * 1.6;
      const oy = pass ? 0 : this.ly * 1.6;
      ctx.fillStyle = pass ? color : "rgba(8, 30, 18, 0.4)";
      for (let d = start + pulse; d < len - 4; d += step) {
        const u = (d - start) / (len - start);
        ctx.globalAlpha = fade * (0.55 + u * 0.45);
        const r = Math.max(2.2 + u * (1.4 + p * 1.6), px * (1.8 + u * 1.4));
        ctx.beginPath();
        ctx.arc(b.x + cx * d + ox, b.y + cy * d + oy, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = fade;
      head(ox, oy);
      ctx.fill();
    }
    ctx.strokeStyle = "rgba(20, 40, 30, 0.35)";
    ctx.lineWidth = Math.max(1, px);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // -------------------------------------------------------------------------------------------
  // Screen space: name tags and pops, always upright.

  private drawTags(ctx: CanvasRenderingContext2D, scene: Scene): void {
    const placed: [number, number, number, number][] = [];
    ctx.font = "700 11px Nunito, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    // Every ball on screen, so a tag never covers one.
    const br = BALL_RADIUS * this.s + 2;
    const balls = scene.balls
      .filter((b) => visible(b.state))
      .map((b) => {
        const q = this.toScreen(b.x, b.y);
        return [q.x, q.y] as const;
      });
    for (const b of scene.balls) {
      // Balls waiting on the tee pad lie on one spot: tags there would only pile up.
      if (b.mine || !b.name || !visible(b.state) || b.state === ST_TEE) continue;
      const t = this.tracks[b.slot];
      if (t && t.v > FAST) continue;
      const p = this.toScreen(b.x, b.y);
      const name = b.name.length > 14 ? `${b.name.slice(0, 13)}…` : b.name;
      const w = ctx.measureText(name).width + 22;
      const h = 18;
      const r = BALL_RADIUS * this.s;
      // Above the ball, else below, right or left of it; none free (a crowd): no tag.
      const gap = r + 6;
      const spots: [number, number][] = [
        [p.x - w / 2, p.y - gap - h],
        [p.x - w / 2, p.y + gap],
        [p.x + gap, p.y - h / 2],
        [p.x - gap - w, p.y - h / 2],
      ];
      const free = spots.find(([sx, sy]) => {
        if (sx < 2 || sy < 2 || sx + w > this.cw - 2 || sy + h > this.ch - 2) return false;
        if (balls.some(([bx, by]) => bx + br > sx && bx - br < sx + w && by + br > sy && by - br < sy + h)) return false;
        return !placed.some(([px, py, pw, ph]) => sx < px + pw && sx + w > px && sy < py + ph && sy + h > py);
      });
      if (!free) continue;
      const [x, y] = free;
      placed.push([x, y, w, h]);
      ctx.globalAlpha = b.away ? 0.5 : 0.92;
      ctx.fillStyle = "rgba(16, 30, 26, 0.78)";
      roundRect(ctx, x, y, w, h, 9);
      ctx.fill();
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(x + 9, y + h / 2, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#f4f7f2";
      ctx.fillText(name, x + 16, y + h / 2 + 0.5);
    }
    ctx.globalAlpha = 1;
  }

  private drawPops(ctx: CanvasRenderingContext2D): void {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const p of this.fx.pops) {
      const u = p.t / p.life;
      const s = this.toScreen(p.x, p.y);
      const pop = u < 0.15 ? 0.6 + (u / 0.15) * 0.55 : 1.15 - Math.min(0.15, (u - 0.15) * 0.6);
      const size = Math.round(26 * pop);
      ctx.font = `800 ${size}px Nunito, system-ui, sans-serif`;
      ctx.globalAlpha = u < 0.75 ? 1 : (1 - u) / 0.25;
      const y = s.y - 18 - u * 30;
      ctx.lineWidth = 4;
      ctx.strokeStyle = "rgba(120, 20, 20, 0.85)";
      ctx.strokeText(p.text, s.x, y);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, s.x, y);
    }
    ctx.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------------------------------------
// Helpers.

const visible = (state: number): boolean => state !== ST_TUNNEL && state !== ST_WAIT && state !== ST_HOLED && state !== ST_OUT;

const dot = (x: number, y: number, ux: number, uy: number): number => x * ux + y * uy;

function mixHex(a: string, b: string, t: number): string {
  const c = mix(hexToRgb(a), hexToRgb(b), t);
  return `rgb(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])})`;
}

/** The extent of a shape along a unit direction. */
function project(s: CShape, ux: number, uy: number): [number, number] {
  if (s.circle) {
    const c = dot(s.cx, s.cy, ux, uy);
    return [c - s.r, c + s.r];
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < s.pts.length; i += 2) {
    const d = dot(s.pts[i], s.pts[i + 1], ux, uy);
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  return [lo, hi];
}

/** What a hole covers: its greens, walls, blocks and zones, with a margin. */
function boundsOf(hole: Hole): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (x: number, y: number, r = 0): void => {
    x0 = Math.min(x0, x - r);
    y0 = Math.min(y0, y - r);
    x1 = Math.max(x1, x + r);
    y1 = Math.max(y1, y + r);
  };
  for (const g of hole.greens) {
    add(g.minX, g.minY);
    add(g.maxX, g.maxY);
  }
  for (const s of hole.segs) {
    add(s.ax, s.ay, s.hw);
    add(s.bx, s.by, s.hw);
  }
  for (const z of hole.zones) {
    add(z.shape.minX, z.shape.minY);
    add(z.shape.maxX, z.shape.maxY);
  }
  for (const p of hole.posts) add(p.x, p.y, p.r);
  if (!Number.isFinite(x0)) return [0, 0, 1200, 720];
  return [x0 - MARGIN, y0 - MARGIN, x1 + MARGIN, y1 + MARGIN];
}

function polyPath(ctx: CanvasRenderingContext2D, pts: readonly Pt[]): void {
  pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
}

/** A compiled shape as a path; polygons with their corners rounded by up to `r`. */
function shapePath(ctx: CanvasRenderingContext2D, s: CShape, r: number): void {
  ctx.beginPath();
  if (s.circle) {
    ctx.arc(s.cx, s.cy, s.r, 0, Math.PI * 2);
    return;
  }
  const p = s.pts;
  const n = p.length / 2;
  if (r <= 0) {
    for (let i = 0; i < n; i++) (i ? ctx.lineTo : ctx.moveTo).call(ctx, p[i * 2], p[i * 2 + 1]);
    ctx.closePath();
    return;
  }
  const px = (i: number): number => p[((i + n) % n) * 2];
  const py = (i: number): number => p[((i + n) % n) * 2 + 1];
  ctx.moveTo((px(0) + px(1)) / 2, (py(0) + py(1)) / 2);
  for (let i = 1; i <= n; i++) {
    const la = Math.hypot(px(i) - px(i - 1), py(i) - py(i - 1));
    const lb = Math.hypot(px(i + 1) - px(i), py(i + 1) - py(i));
    ctx.arcTo(px(i), py(i), (px(i) + px(i + 1)) / 2, (py(i) + py(i + 1)) / 2, Math.min(r, la / 2, lb / 2));
  }
  ctx.closePath();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const k = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.arcTo(x + w, y, x + w, y + h, k);
  ctx.arcTo(x + w, y + h, x, y + h, k);
  ctx.arcTo(x, y + h, x, y, k);
  ctx.arcTo(x, y, x + w, y, k);
  ctx.closePath();
}

/** Glints scattered over a water zone (seeded by the feature, so they're the same each time). */
function glintsFor(s: CShape, feature: number): Glint[] {
  const rng = mulberry32(500 + feature);
  const area = s.circle ? Math.PI * s.r * s.r : (s.maxX - s.minX) * (s.maxY - s.minY);
  const n = Math.max(5, Math.min(36, Math.round(area / 1600)));
  const out: Glint[] = [];
  for (let tries = 0; out.length < n && tries < n * 20; tries++) {
    const x = s.minX + rng() * (s.maxX - s.minX);
    const y = s.minY + rng() * (s.maxY - s.minY);
    if (!inside(s, x, y)) continue;
    out.push({ x, y, ph: rng() * Math.PI * 2, sp: 0.6 + rng() * 0.9, len: 4 + rng() * 7 });
  }
  return out;
}

function inside(s: CShape, x: number, y: number): boolean {
  if (s.circle) return (x - s.cx) ** 2 + (y - s.cy) ** 2 < (s.r - 12) ** 2;
  const p = s.pts;
  let c = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    if (p[i + 1] > y !== p[j + 1] > y && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c;
  }
  return c;
}
