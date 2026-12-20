// Draws a `World` on a 2D canvas: the golden-hour backdrop, the level's still parts (cached once
// per level in one offscreen layer), its moving parts, the characters, effects, and on top, in
// screen pixels, name tags, pings and arrows to teammates off screen. It knows nothing of the
// network: it draws whatever world it's handed, works out characters' poses from their fields,
// and notices changes (someone out, back, home, a plate down, the level done) from one world to
// the next, so it copes with worlds that jump, are swapped, or arrive without their events.
import { rgba } from "@warrick/kit/client/color";
import { PLAYER_COLORS } from "../shared/constants";
import {
  EV_BACK,
  EV_BOX_BACK,
  EV_BUMP,
  EV_CHECKPOINT,
  EV_CLIMB,
  EV_DONE,
  EV_GRAB,
  EV_HOME,
  EV_JUMP,
  EV_LAND,
  EV_LET_GO,
  EV_OUT,
  EV_PLATE,
} from "../shared/sim";
import type { Char, Level, SimEvent, World } from "../shared/types";
import { H_BOX, H_CHAR } from "../shared/types";
import { drawBackdrop, type Cam } from "./draw/backdrop";
import { HEAD_TOP, type Memory, drawCritter, gripPoint, newMemory, pose } from "./draw/critter";
import { paintStatic } from "./draw/terrain";
import {
  Sprites,
  boxKey,
  drawSprite,
  exitFront,
  flag,
  moverKey,
  paintBox,
  paintMover,
  platePad,
  rope,
  water,
} from "./draw/things";
import { type Ctx, FONT, clamp, disc, fillRR, offscreen, tint } from "./draw/util";
import { Particles } from "./particles";

export interface Cast {
  slot: number;
  name: string;
  color: string;
  mine: boolean;
}

/** How much of the canvas is covered at each edge, in CSS pixels. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * The camera. The play area is sized to the canvas's height: about 520 world units tall on a
 * phone held sideways (390 CSS px: a character is about 33 px tall) growing to 760 on a tall
 * desktop window, and never narrower than 820 units across. It never zooms out past
 * `MIN_ZOOM` of that (framing several characters), nor past the whole level.
 */
const VIEW_H_MIN = 520;
const VIEW_H_MAX = 760;
const VIEW_W_MIN = 820;
const MIN_ZOOM = 0.55;
/** Look-ahead: this many seconds of running speed, at most `AHEAD_MAX` units. */
const AHEAD_S = 0.35;
const AHEAD_MAX = 150;
/** The cached still layer is at most this many device pixels (memory on phones). */
const MAX_LAYER_PX = 10_000_000;
/** Room round the level in the still layer, for overhangs, roofs and signs. */
const LAYER_MARGIN = 80;
const PING_MS = 2500;

export class View {
  readonly canvas: HTMLCanvasElement;
  private ctx: Ctx;
  private cw = 1;
  private ch = 1;
  private dpr = 1;
  private level: Level | null = null;
  private cast: Cast[] = [];
  /** The still layer: a canvas, its resolution, and the level it's of. */
  private layer: { c: HTMLCanvasElement; res: number; level: Level; fonts: boolean } | null = null;
  private fontsReady = false;
  private sprites = new Sprites();
  private parts = new Particles();
  private mem: Memory[] = [];
  private cam = { cx: 0, cy: 0, s: 1, ahead: 0, ty: 0, init: false };
  private last = 0;
  private plateDown: number[] = [];
  private flagUp: number[] = [];
  private doneGlow = 0;
  private prev: {
    dead: number[];
    air: number[];
    cp: number[];
    home: boolean[];
    plates: boolean[];
    done: boolean;
    /** Each box's `dead`, and where it was. */
    boxes: number[][];
  } | null = null;
  private pings = new Map<number, number>();
  private gate = new Map<string, number>();
  private bg: { c: HTMLCanvasElement; g: Ctx } | null = null;
  private worldRef: World | null = null;
  /** How much of the canvas, in CSS pixels, is covered at each edge (touch controls, the HUD). */
  private insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  /** Frame the whole level rather than the characters (the home screen's little scene). */
  fitLevel = false;
  /** A multiplier on the camera's zoom (the gallery's + and − keys). */
  zoom = 1;
  /** Draw names over the characters. */
  tags = true;
  /** How long the last `draw` took, in milliseconds. */
  lastDrawMs = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    if (typeof document !== "undefined" && document.fonts) {
      this.fontsReady = document.fonts.check(`800 19px Nunito`);
      if (!this.fontsReady)
        document.fonts.load(`800 19px Nunito`).then(() => {
          this.fontsReady = true;
        });
    }
    this.resize();
  }

  /** A new run: build the static layers for this level, and who plays which character. */
  setLevel(level: Level, cast: Cast[]): void {
    const same = this.level && this.level.id === level.id && this.level.count === level.count;
    this.level = level;
    this.cast = cast;
    this.mem = Array.from({ length: level.count }, () => newMemory());
    this.parts.clear();
    this.pings.clear();
    this.prev = null;
    this.plateDown = level.plates.map(() => 0);
    this.flagUp = level.checkpoints.map(() => 0);
    this.doneGlow = 0;
    this.cam.init = false;
    if (!same) {
      this.layer = null;
      this.sprites.clear();
    }
  }

  /** Who plays which character changed (a name, or which is yours), mid-run: nothing else resets. */
  setCast(cast: Cast[]): void {
    this.cast = cast;
  }

  /** The canvas changed size. */
  resize(): void {
    const cw = Math.max(1, this.canvas.clientWidth || this.canvas.width);
    const ch = Math.max(1, this.canvas.clientHeight || this.canvas.height);
    const dpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 2);
    const w = Math.round(cw * dpr);
    const h = Math.round(ch * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.cw = cw;
    this.ch = ch;
    this.dpr = dpr;
  }

  /**
   * How much of the canvas is covered at each edge, in CSS pixels. The camera keeps what it follows
   * in the uncovered middle, the level's edge may scroll in under a covered edge, and the edge
   * arrows sit inside the middle. All zeros (the default) is the whole canvas.
   */
  setInsets(insets: Partial<Insets>): void {
    const n = (v: number | undefined) => (Number.isFinite(v) ? Math.max(0, v!) : 0);
    this.insets = { top: n(insets.top), right: n(insets.right), bottom: n(insets.bottom), left: n(insets.left) };
  }

  /** The uncovered middle of the canvas, in CSS pixels: never less than a third of it each way. */
  private open(): { x0: number; y0: number; x1: number; y1: number } {
    const { top, right, bottom, left } = this.insets;
    const fit = (a: number, b: number, size: number) => {
      const k = a + b > (size * 2) / 3 ? (size * 2) / 3 / (a + b) : 1;
      return [a * k, size - b * k];
    };
    const [x0, x1] = fit(left, right, this.cw);
    const [y0, y1] = fit(top, bottom, this.ch);
    return { x0, y0, x1, y1 };
  }

  /** "Over here!" from the character in this slot. */
  ping(slot: number): void {
    this.pings.set(slot, performance.now());
    const c = this.worldRef?.chars[slot];
    if (c && !c.dead) this.parts.ring(c.x, c.y, this.colorOf(slot), 10, 70, 0.6);
  }

  /** Sim events, as they happen: dust, sparkles, the exit lighting up. */
  events(events: readonly SimEvent[], world: World): void {
    this.worldRef = world;
    for (const e of events) {
      const c = world.chars[e[1]];
      switch (e[0]) {
        case EV_JUMP:
          if (c && this.once(`jump${c.slot}`)) this.parts.dust(c.x, c.y + c.hh, 4, 0.7);
          break;
        case EV_LAND:
          if (c && this.once(`land${c.slot}`)) this.parts.dust(c.x, c.y + c.hh, 6, clamp(Math.abs(e[2] ?? 600) / 700, 0.6, 1.6));
          break;
        case EV_GRAB: {
          if (!c) break;
          const at = gripPoint(world, c);
          if (at) this.parts.sparkle(at[0], at[1], 4, "#fff3c4", 10);
          break;
        }
        case EV_LET_GO:
          if (c && e[3]) this.parts.ring(c.x, c.y - 10, "#fffaf0", 8, 34, 0.3);
          break;
        case EV_PLATE: {
          const p = world.level.plates[e[1]];
          if (p && this.once(`plate${e[1]}:${e[2]}`)) this.parts.dust(p.x + p.w / 2, p.y, 5, 0.6);
          break;
        }
        case EV_OUT:
          if (c && this.once(`out${c.slot}`)) this.outFx(c, e[2] ?? 0);
          break;
        case EV_CLIMB:
          // A hop up over the lip or the teammate: a little dust off the hands.
          if (c && this.once(`climb${c.slot}`)) this.parts.dust(c.x + c.face * c.hw, c.y - c.hh, 4, 0.6);
          break;
        case EV_BOX_BACK: {
          const b = world.boxes[e[1]];
          if (b && this.once(`boxback${e[1]}`)) this.boxBackFx(b);
          break;
        }
        case EV_BACK:
          if (c && this.once(`back${c.slot}`)) this.backFx(c);
          break;
        case EV_CHECKPOINT: {
          const cp = world.level.checkpoints[e[2]];
          if (cp && this.once(`cp${e[1]}:${e[2]}`)) this.parts.sparkle(cp.x + 18, cp.y - 70, 10, this.colorOf(e[1]));
          break;
        }
        case EV_HOME:
          if (c && e[2] && this.once(`home${c.slot}`)) this.parts.sparkle(c.x, c.y - 10, 8, "#fff3c4");
          break;
        case EV_DONE:
          if (this.once("done", 5000)) this.doneFx(world);
          break;
        case EV_BUMP:
          if ((e[3] ?? 0) > 120) this.parts.dust(e[1], e[2], 4, clamp(e[3] / 500, 0.4, 1.2), "#e6d3b3");
          break;
      }
    }
  }

  /** True the first time it's asked for a key within `ms`: effects from events and from changes don't double up. */
  private once(key: string, ms = 300): boolean {
    const now = performance.now();
    const at = this.gate.get(key);
    if (at !== undefined && now - at < ms) return false;
    this.gate.set(key, now);
    return true;
  }

  private colorOf(slot: number): string {
    return this.cast.find((c) => c.slot === slot)?.color ?? PLAYER_COLORS[slot % PLAYER_COLORS.length];
  }

  /** Out: a puff in their colour; tied to one who went out (cause 3), a tug of the rope as well. */
  private outFx(c: Char, cause: number): void {
    this.parts.puff(c.x, c.y, tint(this.colorOf(c.slot), 0.3));
    if (cause === 3) this.parts.ring(c.x, c.y, "#d9b98a", 6, 30, 0.35);
  }

  /** A box back where the level has it: a pop. */
  private boxBackFx(b: { x: number; y: number; hw: number; hh: number }): void {
    this.parts.ring(b.x, b.y, "#fff3c4", Math.max(b.hw, b.hh) * 0.5, Math.max(b.hw, b.hh) + 24, 0.4);
    this.parts.sparkle(b.x, b.y, 8, "#fff3c4", Math.max(b.hw, b.hh));
  }

  private backFx(c: Char): void {
    const color = this.colorOf(c.slot);
    this.parts.ring(c.x, c.y, color, 4, 36, 0.4);
    this.parts.sparkle(c.x, c.y, 8, tint(color, 0.5), 20);
  }

  private doneFx(world: World): void {
    const e = world.level.exit;
    const colors = [...world.chars.map((c) => this.colorOf(c.slot)), "#fff3c4", "#ffffff"];
    this.parts.confetti(e.x + e.w * 0.25, e.y + e.h * 0.3, colors, 50);
    this.parts.confetti(e.x + e.w * 0.75, e.y + e.h * 0.3, colors, 50);
    this.parts.sparkle(e.x + e.w / 2, e.y + e.h / 2, 16, "#fff3c4", 60);
  }

  /** Effects from what changed since the last world drawn, for whatever events didn't bring. */
  private notice(world: World): void {
    const p = this.prev;
    const cur = {
      dead: world.chars.map((c) => c.dead),
      air: world.chars.map((c) => c.air),
      cp: world.chars.map((c) => c.cp),
      home: world.chars.map((c) => c.home),
      plates: world.plates.map((s) => s.on),
      done: world.done !== null,
      boxes: world.boxes.map((b) => [b.dead ?? 0, b.x, b.y]),
    };
    this.prev = cur;
    if (!p || p.dead.length !== cur.dead.length || p.plates.length !== cur.plates.length) return;
    // Boxes going (a puff where they were last seen) and coming back (a pop).
    if (p.boxes.length === cur.boxes.length) {
      world.boxes.forEach((b, i) => {
        const [was, px, py] = p.boxes[i];
        const dead = b.dead ?? 0;
        if (dead > 0 && was === 0 && this.once(`boxout${i}`)) this.parts.puff(px, py, "#e9dcc4");
        if (dead === 0 && was > 0 && this.once(`boxback${i}`)) this.boxBackFx(b);
      });
    }
    for (const c of world.chars) {
      const i = c.slot;
      if (c.dead > 0 && p.dead[i] === 0 && this.once(`out${i}`)) this.outFx(c, 0);
      if (c.dead === 0 && p.dead[i] > 0 && this.once(`back${i}`)) this.backFx(c);
      if (c.dead === 0 && c.air > 0 && p.air[i] === 0 && c.vy < -150 && this.once(`jump${i}`))
        this.parts.dust(c.x, c.y + c.hh, 4, 0.7);
      if (c.cp > p.cp[i] && this.once(`cp${i}:${c.cp}`)) {
        const cp = world.level.checkpoints[c.cp];
        if (cp) this.parts.sparkle(cp.x + 18, cp.y - 70, 10, this.colorOf(i));
      }
      if (c.home && !p.home[i] && this.once(`home${i}`)) this.parts.sparkle(c.x, c.y - 10, 8, "#fff3c4");
    }
    world.plates.forEach((s, i) => {
      const pl = world.level.plates[i];
      if (s.on !== p.plates[i] && pl && this.once(`plate${i}:${s.on ? 1 : 0}`)) this.parts.dust(pl.x + pl.w / 2, pl.y, 5, 0.6);
    });
    if (cur.done && !p.done && this.once("done", 5000)) this.doneFx(world);
  }

  // -------------------------------------------------------------------------------------------
  // The camera.

  /** World units to CSS pixels, before any zooming out. */
  private baseScale(): number {
    const vh = clamp(VIEW_H_MIN + (this.ch - 390) * 0.35, VIEW_H_MIN, VIEW_H_MAX);
    return Math.min(this.ch / vh, this.cw / VIEW_W_MIN) * this.zoom;
  }

  private moveCamera(world: World, focus: number[], dt: number): void {
    const level = world.level;
    const base = this.baseScale();
    // What the camera frames is the uncovered middle; with no insets, the whole canvas.
    const o = this.open();
    const ow = o.x1 - o.x0;
    const oh = o.y1 - o.y0;
    const fit = Math.min(ow / level.w, oh / level.h);
    const cam = this.cam;
    let tx: number;
    let ty: number;
    let ts = base;
    const live = (cs: Char[]) => cs.filter((c) => c && c.dead === 0);
    if (this.fitLevel) {
      tx = level.w / 2;
      ty = level.h / 2;
      ts = fit;
    } else {
      const chosen = focus.length ? live(focus.map((s) => world.chars[s])) : live(world.chars);
      const who = chosen.length ? chosen : focus.length ? focus.map((s) => world.chars[s]).filter(Boolean) : world.chars;
      if (who.length === 1) {
        const c = who[0];
        const k = 1 - Math.exp(-dt * 2.5);
        cam.ahead += (clamp(c.vx * AHEAD_S, -AHEAD_MAX, AHEAD_MAX) - cam.ahead) * k;
        tx = c.x + cam.ahead;
        // Up and down: follow the ground they stand on, and the air only once it's far off.
        const want = c.y - 30;
        if (c.air === 0 || Math.abs(want - cam.ty) > 130 || !cam.init) cam.ty = want;
        ty = cam.ty;
      } else {
        let x0 = Infinity;
        let x1 = -Infinity;
        let y0 = Infinity;
        let y1 = -Infinity;
        for (const c of who) {
          x0 = Math.min(x0, c.x);
          x1 = Math.max(x1, c.x);
          y0 = Math.min(y0, c.y);
          y1 = Math.max(y1, c.y);
        }
        if (!who.length) {
          x0 = x1 = level.w / 2;
          y0 = y1 = level.h / 2;
        }
        tx = (x0 + x1) / 2;
        ty = (y0 + y1) / 2 - 30;
        ts = Math.min(base, ow / (x1 - x0 + 380), oh / (y1 - y0 + 300));
        ts = Math.max(ts, base * MIN_ZOOM, Math.min(fit, base));
        cam.ahead = 0;
      }
    }
    // The camera's centre is the middle of the uncovered part, so that's where the focus goes.
    if (!cam.init) {
      cam.cx = tx;
      cam.cy = ty;
      cam.s = ts;
      cam.init = true;
    } else {
      const kx = 1 - Math.exp(-dt * 5);
      const ky = 1 - Math.exp(-dt * 3.5);
      const ks = 1 - Math.exp(-dt * 2.5);
      cam.s += (ts - cam.s) * ks;
      cam.cx += (tx - cam.cx) * kx;
      cam.cy += (ty - cam.cy) * ky;
    }
    // Keep the uncovered middle inside the level (a covered edge may show past it), or centred
    // across it where the level is the narrower.
    const hw = ow / 2 / cam.s;
    const hh = oh / 2 / cam.s;
    cam.cx = level.w <= hw * 2 ? level.w / 2 : clamp(cam.cx, hw, level.w - hw);
    // Taller than the level: keep its foot at the bottom of the middle, with sky above.
    cam.cy = level.h <= hh * 2 ? level.h - hh : clamp(cam.cy, hh, level.h - hh);
  }

  /** Where on the canvas, in CSS pixels, the camera's centre is drawn: the uncovered middle's. */
  private eye(): { x: number; y: number } {
    const o = this.open();
    return { x: (o.x0 + o.x1) / 2, y: (o.y0 + o.y1) / 2 };
  }

  /** A world point in CSS pixels of the canvas. */
  toScreen(x: number, y: number): { x: number; y: number } {
    const { cx, cy, s } = this.cam;
    const e = this.eye();
    return { x: e.x + (x - cx) * s, y: e.y + (y - cy) * s };
  }

  // -------------------------------------------------------------------------------------------
  // The still layer.

  private ensureLayer(level: Level): void {
    const area = (level.w + LAYER_MARGIN * 2) * (level.h + LAYER_MARGIN * 2);
    const res = Math.min(this.baseScale() * this.dpr, Math.sqrt(MAX_LAYER_PX / area));
    this.sprites.setRes(this.baseScale() * this.dpr);
    const l = this.layer;
    if (l && l.level === level && Math.abs(l.res - res) / res < 0.08 && (l.fonts || !this.fontsReady)) return;
    if (
      l &&
      l.level.id === level.id &&
      l.level.count === level.count &&
      Math.abs(l.res - res) / res < 0.08 &&
      (l.fonts || !this.fontsReady)
    ) {
      l.level = level;
      return;
    }
    const { c, g } = offscreen((level.w + LAYER_MARGIN * 2) * res, (level.h + LAYER_MARGIN * 2) * res);
    g.setTransform(res, 0, 0, res, LAYER_MARGIN * res, LAYER_MARGIN * res);
    paintStatic(g, level);
    this.layer = { c, res, level, fonts: this.fontsReady };
  }

  // -------------------------------------------------------------------------------------------
  // A frame.

  /** Draw one frame. */
  draw(world: World, opts: { focus: number[]; dim?: number[]; now: number }): void {
    const t0 = performance.now();
    const now = opts.now;
    const dt = this.last ? clamp((now - this.last) / 1000, 0, 0.1) : 1 / 60;
    this.last = now;
    if (this.canvas.clientWidth !== this.cw || this.canvas.clientHeight !== this.ch) this.resize();
    const level0 = this.level;
    if (!level0 || level0.id !== world.level.id || level0.count !== world.level.count) this.setLevel(world.level, this.cast);
    this.level = world.level;
    const level = world.level;
    if (this.mem.length < world.chars.length)
      for (let i = this.mem.length; i < world.chars.length; i++) this.mem.push(newMemory());
    this.worldRef = world;
    this.notice(world);
    this.ensureLayer(level);
    this.moveCamera(world, opts.focus, dt);
    this.parts.step(dt);

    const g = this.ctx;
    const { dpr, cw, ch } = this;
    const { cx, cy, s } = this.cam;
    // The camera's centre is drawn at the uncovered middle's, which is the canvas's without insets.
    const e = this.eye();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
    this.backdrop({ cx: cx + (cw / 2 - e.x) / s, cy: cy + (ch / 2 - e.y) / s, s, cw, ch }, level.h, now);

    // World space.
    g.setTransform(dpr * s, 0, 0, dpr * s, dpr * (e.x - cx * s), dpr * (e.y - cy * s));
    const vx0 = cx - e.x / s;
    const vy0 = cy - e.y / s;
    const vx1 = cx + (cw - e.x) / s;
    const vy1 = cy + (ch - e.y) / s;
    // The underground below the level, so a camera past its foot (under the touch controls, say)
    // shows earth under the ground rather than sky: as deep as the ground's own colour at its foot,
    // and darker further down.
    if (vy1 > level.h) {
      const under = g.createLinearGradient(0, level.h - 40, 0, level.h + 260);
      under.addColorStop(0, "rgba(108, 69, 47, 0)");
      under.addColorStop(40 / 300, "rgba(108, 69, 47, 1)");
      under.addColorStop(1, "rgba(59, 37, 25, 1)");
      g.fillStyle = under;
      g.fillRect(vx0, level.h - 40, vx1 - vx0, vy1 - level.h + 40);
    }
    const L = this.layer!;
    {
      const r = L.res;
      const lx0 = Math.max(vx0, -LAYER_MARGIN);
      const ly0 = Math.max(vy0, -LAYER_MARGIN);
      const lx1 = Math.min(vx1, level.w + LAYER_MARGIN);
      const ly1 = Math.min(vy1, level.h + LAYER_MARGIN);
      if (lx1 > lx0 && ly1 > ly0) {
        const sx = (lx0 + LAYER_MARGIN) * r;
        const sy = (ly0 + LAYER_MARGIN) * r;
        g.drawImage(
          L.c,
          sx,
          sy,
          Math.min((lx1 - lx0) * r, L.c.width - sx),
          Math.min((ly1 - ly0) * r, L.c.height - sy),
          lx0,
          ly0,
          lx1 - lx0,
          ly1 - ly0,
        );
      }
    }

    // The exit's light and lamps.
    const colors = world.chars.map((c) => this.colorOf(c.slot));
    const homeCount = world.chars.filter((c) => c.home).length;
    this.doneGlow += ((world.done !== null ? 1 : 0) - this.doneGlow) * (1 - Math.exp(-dt * 3));
    let fill = world.chars.length ? homeCount / world.chars.length : 0;
    if (world.tick < 90 && world.done === null) fill = Math.max(fill, 0.25 + 0.2 * Math.sin(now / 220));
    exitFront(
      g,
      level,
      world.chars.map((c) => (c.home ? colors[c.slot] : null)),
      fill,
      this.doneGlow,
      now,
    );

    // Checkpoint flags.
    for (let i = 1; i < level.checkpoints.length; i++) {
      const cp = level.checkpoints[i];
      if (cp.x < vx0 - 60 || cp.x > vx1 + 60) continue;
      const touched = world.chars.filter((c) => c.cp >= i).map((c) => colors[c.slot]);
      this.flagUp[i] = (this.flagUp[i] ?? 0) + ((touched.length ? 1 : 0) - (this.flagUp[i] ?? 0)) * (1 - Math.exp(-dt * 4));
      flag(g, cp.x, cp.y, this.flagUp[i], touched, now, i * 1.7);
    }

    // Plates.
    level.plates.forEach((p, i) => {
      const st = world.plates[i];
      if (!st) return;
      this.plateDown[i] = (this.plateDown[i] ?? 0) + ((st.on ? 1 : 0) - (this.plateDown[i] ?? 0)) * (1 - Math.exp(-dt * 16));
      if (p.x + p.w < vx0 - 20 || p.x > vx1 + 20) return;
      platePad(g, p.x, p.y, p.w, i, this.plateDown[i], p.need, st.load, p.latch, now);
    });

    // Movers.
    world.movers.forEach((m, i) => {
      const def = level.movers[i];
      if (!def || m.x + m.hw < vx0 - 20 || m.x - m.hw > vx1 + 20) return;
      const sp = this.sprites.get(moverKey(level, i), def.w, def.h, (sg) => paintMover(sg, level, def));
      drawSprite(g, sp, m.x, m.y, m.a);
    });

    // Boxes and seesaws.
    for (const b of world.boxes) {
      const def = level.boxes[b.def];
      // A box that fell out or was squashed is gone until it's back.
      if (!def || (b.dead ?? 0) > 0) continue;
      const r = Math.max(b.hw, b.hh);
      if (b.x + r < vx0 - 20 || b.x - r > vx1 + 20 || b.y + r < vy0 - 20 || b.y - r > vy1 + 20) continue;
      const sp = this.sprites.get(boxKey(def), def.w, def.h, (sg) => paintBox(sg, def));
      drawSprite(g, sp, b.x, b.y, b.a);
    }

    // Ropes, behind the characters.
    for (const r of level.ropes) {
      const a = world.chars[r.a];
      const b = world.chars[r.b];
      if (!a || !b || a.dead || b.dead) continue;
      rope(g, a.x, a.y + 2, b.x, b.y + 2, r.len);
    }

    // The characters: those carried after their carriers, yours on top.
    const dim = new Set(opts.dim ?? []);
    const order = world.chars.filter((c) => c.dead === 0).sort((a, b) => this.rank(a) - this.rank(b));
    const poses = new Map<number, { x: number; top: number }>();
    for (const c of order) {
      const m = this.mem[c.slot];
      const p = pose(world, c, m, colors[c.slot], now, dt);
      if (dim.has(c.slot)) p.alpha = 0.55;
      drawCritter(g, p);
      let top = c.y + c.hh - HEAD_TOP * p.sy + p.bob;
      // Over a load carried overhead, not in it.
      if (c.hk === H_BOX && level.boxes[world.boxes[c.hi]?.def]?.carry)
        top = Math.min(top, world.boxes[c.hi].y - world.boxes[c.hi].hh - 4);
      if (c.hk === H_CHAR && world.chars[c.hi] && !world.chars[c.hi].dead) {
        const t = world.chars[c.hi];
        top = Math.min(top, t.y + t.hh - HEAD_TOP - 1);
      }
      poses.set(c.slot, { x: c.x, top });
      if (m.landAt === now && this.once(`land${c.slot}`)) this.parts.dust(c.x, c.y + c.hh, 6, m.landAmp * 5);
    }
    // Remember chars that are out, so the pop happens when they're back.
    for (const c of world.chars) if (c.dead > 0) this.mem[c.slot].dead = c.dead;

    // Water, over what's in it.
    for (const h of level.hazards) if (h.look === "water" && h.x + h.w > vx0 && h.x < vx1) water(g, h.x, h.y, h.w, h.h, now);

    // Pings: rings rising off the character.
    const tnow = performance.now();
    for (const [slot, at] of this.pings) {
      const age = tnow - at;
      if (age > PING_MS) {
        this.pings.delete(slot);
        continue;
      }
      const c = world.chars[slot];
      if (!c || c.dead) continue;
      for (let k = 0; k < 3; k++) {
        const u = (age / 1000 - k * 0.35) / 0.9;
        if (u < 0 || u > 1) continue;
        g.globalAlpha = (1 - u) * 0.9;
        g.strokeStyle = colors[slot];
        g.lineWidth = 4 * (1 - u) + 1;
        g.beginPath();
        g.arc(c.x, c.y, 20 + u * 60, 0, Math.PI * 2);
        g.stroke();
      }
      g.globalAlpha = 1;
    }

    this.parts.draw(g);

    // Screen space: tags and arrows.
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (this.tags) {
      // Lowest first, so a tag that would cover another's moves up above it.
      const placed: number[][] = [];
      const byTop = [...order].sort((a, b) => poses.get(b.slot)!.top - poses.get(a.slot)!.top);
      for (const c of byTop) this.tag(c, poses.get(c.slot)!, dim.has(c.slot), now, placed);
    }
    for (const c of world.chars) if (c.dead === 0) this.edgeArrow(c, tnow, now);

    this.lastDrawMs = performance.now() - t0;
  }

  /**
   * The backdrop, painted at a reduced resolution into its own canvas (it's all soft shapes, and
   * filling the whole screen several times over is the frame's biggest cost on a phone), with a
   * soft vignette, then laid under everything in one stretch.
   */
  private backdrop(cam: Cam, levelH: number, now: number): void {
    const res = Math.max(0.75, this.dpr * 0.5);
    const w = Math.ceil(cam.cw * res);
    const h = Math.ceil(cam.ch * res);
    if (!this.bg || this.bg.c.width !== w || this.bg.c.height !== h) this.bg = offscreen(w, h);
    const b = this.bg.g;
    b.setTransform(res, 0, 0, res, 0, 0);
    drawBackdrop(b, cam, levelH, now);
    const vig = b.createRadialGradient(
      cam.cw / 2,
      cam.ch * 0.45,
      Math.min(cam.cw, cam.ch) * 0.4,
      cam.cw / 2,
      cam.ch / 2,
      Math.max(cam.cw, cam.ch) * 0.75,
    );
    vig.addColorStop(0, "rgba(90, 50, 30, 0)");
    vig.addColorStop(1, "rgba(90, 50, 30, 0.25)");
    b.fillStyle = vig;
    b.fillRect(0, 0, cam.cw, cam.ch);
    this.ctx.drawImage(this.bg.c, 0, 0, cam.cw, cam.ch);
  }

  private rank(c: Char): number {
    const me = this.cast.find((x) => x.slot === c.slot)?.mine ? 1 : 0;
    return (c.by >= 0 ? 4 : 0) + me;
  }

  /** A name tag over a character, and a bobbing marker over yours. */
  private tag(c: Char, p: { x: number; top: number }, dim: boolean, now: number, placed: number[][]): void {
    const who = this.cast.find((x) => x.slot === c.slot);
    if (!who) return;
    const g = this.ctx;
    const at = this.toScreen(p.x, p.top);
    if (at.x < -60 || at.x > this.cw + 60 || at.y < -40 || at.y > this.ch + 60) return;
    const color = this.colorOf(c.slot);
    const fs = clamp(this.cam.s * 10, 10, 13);
    let y = at.y - 6;
    g.globalAlpha = dim ? 0.6 : 1;
    g.font = `800 ${fs}px ${FONT}`;
    const name = who.name.length > 14 ? `${who.name.slice(0, 13)}…` : who.name;
    const pw = name ? g.measureText(name).width + fs * 1.1 : 18;
    const ph = name ? fs * 1.55 : 0;
    const full = ph + (who.mine && !dim ? 18 : 0);
    // Kept whole on the canvas, for a character at its very edge.
    const x = clamp(at.x, pw / 2 + 4, this.cw - pw / 2 - 4);
    // Move up past any tag already placed that this one would cover.
    for (let moved = true, n = 0; moved && n < 6; n++) {
      moved = false;
      for (const [x0, x1, y0, y1] of placed) {
        if (x + pw / 2 > x0 && x - pw / 2 < x1 && y > y0 && y - full < y1) {
          y = y0 - 2;
          moved = true;
        }
      }
    }
    placed.push([x - pw / 2, x + pw / 2, y - full, y]);
    if (name) {
      fillRR(g, x - pw / 2, y - ph, pw, ph, ph / 2, rgba(tint(color, -0.42), 0.88), "rgba(255, 250, 240, 0.85)", 1.5);
      g.fillStyle = "#fffaf0";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(name, x, y - ph / 2 + 0.5);
      y -= ph + 3;
    }
    if (who.mine && !dim) {
      const bob = Math.sin(now / 260) * 2.5;
      const ty = y - 4 + bob;
      g.beginPath();
      g.moveTo(x - 9, ty - 11);
      g.lineTo(x + 9, ty - 11);
      g.lineTo(x, ty);
      g.closePath();
      g.fillStyle = color;
      g.fill();
      g.strokeStyle = "#fffaf0";
      g.lineWidth = 2.5;
      g.lineJoin = "round";
      g.stroke();
      g.fill();
      g.lineJoin = "miter";
    }
    g.globalAlpha = 1;
  }

  /** An arrow at the screen's edge for a teammate who's off it: bigger, and with a "!", while they ping. */
  private edgeArrow(c: Char, tnow: number, now: number): void {
    const at = this.toScreen(c.x, c.y);
    // Off screen means out of the uncovered middle: one under the touch controls can't be seen.
    const o = this.open();
    const m = 14;
    if (at.x > o.x0 - m && at.x < o.x1 + m && at.y > o.y0 - m && at.y < o.y1 + m) return;
    const who = this.cast.find((x) => x.slot === c.slot);
    const pingAt = this.pings.get(c.slot);
    const pinging = pingAt !== undefined && tnow - pingAt < PING_MS;
    const g = this.ctx;
    const color = this.colorOf(c.slot);
    const pad = 26;
    const ex = clamp(at.x, o.x0 + pad, o.x1 - pad);
    const ey = clamp(at.y, o.y0 + pad + 8, o.y1 - pad);
    const ang = Math.atan2(at.y - ey, at.x - ex);
    const r = pinging ? 15 + Math.sin(now / 90) * 2 : 12;
    g.save();
    g.translate(ex, ey);
    g.save();
    g.rotate(ang);
    g.beginPath();
    g.moveTo(r + 9, 0);
    g.lineTo(r - 2, -8);
    g.lineTo(r - 2, 8);
    g.closePath();
    g.fillStyle = color;
    g.fill();
    g.strokeStyle = "#fffaf0";
    g.lineWidth = 2;
    g.stroke();
    g.restore();
    disc(g, 0, 0, r + 2, "#fffaf0");
    disc(g, 0, 0, r, color);
    g.fillStyle = "#fffaf0";
    g.font = `900 ${Math.round(r * 1.1)}px ${FONT}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(pinging ? "!" : (who?.name?.trim()[0] ?? `${c.slot + 1}`).toUpperCase(), 0, 1);
    g.restore();
  }
}
