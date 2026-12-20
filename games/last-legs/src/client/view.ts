/**
 * Draws Last Legs on one 2D canvas from a `DrawFrame` alone: the camera, the pier and its
 * hazards (scene.ts), the runners (runner-art.ts), the effects (fx.ts) and the name tags. It
 * keeps nothing of the round but what it animates: the camera, each slot's wobble, particles.
 *
 * The camera is side-on. It follows the focus runner, looking ahead of where it's going, eased;
 * about 1,000 units across on a desktop and 620 on a phone held upright, with the deck about two
 * thirds of the way down. With no focus it frames the front of the field, pulled back. The canvas
 * is sharp on high-DPI screens (the pixel ratio capped at 2).
 */

import { MAX_RUNNERS } from "../shared/constants";
import type { Course } from "../shared/course";
import {
  DONE,
  EV_BOUNCE,
  EV_BUMP,
  EV_CHECKPOINT,
  EV_DIVE,
  EV_FALL,
  EV_FINISH,
  EV_GETUP,
  EV_JUMP,
  EV_KNOCK,
  EV_LAND,
  EV_RESPAWN,
  EV_SHOVE,
  OUT,
  R,
  type SimEvent,
} from "../shared/sim";
import {
  C_CREAM,
  C_DUST,
  C_FOAM,
  C_SUN,
  C_TEAL,
  C_WHITE,
  FX_BUNT,
  FX_CONFETTI,
  FX_DROP,
  FX_DUST,
  FX_FOAM,
  FX_PUFF,
  FX_RING,
  FX_SPARK,
  FX_STAR,
  Fx,
  PARTY,
  type WorldXf,
} from "./fx";
import { drawRunner, headTop, newAnim, resetAnim, updateAnim, type Anim } from "./runner-art";
import { CORAL, Scene, roundRect, type Cam } from "./scene";
import type { DrawFrame, DrawRunner, ViewApi } from "./view-api";

/** World units across the screen: a desktop, and a phone held upright. */
const ACROSS = 1000;
const ACROSS_TALL = 620;
/** At least this much of the world shows top to bottom. */
const MIN_TALL = 560;
/** Where the deck sits, down the screen. */
const ANCHOR = 0.64;
/** Pulled back this much when showing the field. */
const FIELD_ZOOM = 0.8;

const TAG_FONT = "700 11px Nunito, ui-rounded, system-ui, sans-serif";
const TAG_FONT_ME = "900 13px Nunito, ui-rounded, system-ui, sans-serif";
const TAG_FONT_AWAY = "700 10px Nunito, ui-rounded, system-ui, sans-serif";

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const rand = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);

export class View implements ViewApi {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly scene: Scene;
  private readonly fx = new Fx();
  private readonly anims: Anim[] = Array.from({ length: MAX_RUNNERS }, newAnim);
  private course: Course | null = null;
  private parent: HTMLElement | null = null;
  private observer: ResizeObserver | null = null;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;

  // The camera: where it looks, how far ahead, its zoom, and its shake.
  private camX = 0;
  private camY = 0;
  private zoom = 1;
  private ahead = 0;
  private tx = 0;
  private ty = 0;
  private shake = 0;
  private snapNext = true;
  private lastNow = 0;
  private focus = -1;
  private readonly cam: Cam = { x: 0, y: 0, s: 1, W: 1, H: 1, ay: 1, dpr: 1, x0: 0, x1: 0, y0: 0, y1: 0 };
  private readonly xf: WorldXf = { k: 1, e: 0, f: 0 };

  /** Where each slot was last drawn, for events that name only a slot. */
  private readonly lastX = new Float64Array(MAX_RUNNERS);
  private readonly lastY = new Float64Array(MAX_RUNNERS);

  // Name tags, laid out each frame without allocating.
  private readonly widths = new Map<string, number>();
  private readonly widthsMe = new Map<string, number>();
  private awayW = 0;
  private readonly tagX = new Float64Array(MAX_RUNNERS);
  private readonly tagY = new Float64Array(MAX_RUNNERS);
  private readonly tagW = new Float64Array(MAX_RUNNERS);
  private readonly tagH = new Float64Array(MAX_RUNNERS);
  private readonly tagRun: (DrawRunner | null)[] = Array<DrawRunner | null>(MAX_RUNNERS).fill(null);
  private readonly order = new Int8Array(MAX_RUNNERS);

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "ll-view";
    this.canvas.style.display = "block";
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    const ctx = this.canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("No 2D canvas");
    this.ctx = ctx;
    this.scene = new Scene(ctx);
    // Text is measured once; measure again when the font arrives.
    document.fonts?.addEventListener?.("loadingdone", () => {
      this.widths.clear();
      this.widthsMe.clear();
      this.awayW = 0;
      if (this.course) this.scene.setCourse(this.course);
    });
  }

  mount(parent: HTMLElement, before?: Element | null): void {
    if (before && before.parentNode === parent) parent.insertBefore(this.canvas, before);
    else parent.insertBefore(this.canvas, parent.firstChild);
    if (this.parent !== parent) {
      this.observer?.disconnect();
      this.parent = parent;
      if (typeof ResizeObserver !== "undefined") {
        this.observer = new ResizeObserver(() => this.resize());
        this.observer.observe(parent);
      }
    }
    this.resize();
  }

  resize(): void {
    const p = this.parent;
    const w = Math.max(1, (p ? p.clientWidth : 0) || this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, (p ? p.clientHeight : 0) || this.canvas.clientHeight || window.innerHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w === this.cssW && h === this.cssH && dpr === this.dpr) return;
    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
  }

  setCourse(course: Course): void {
    this.course = course;
    this.scene.setCourse(course);
    this.fx.seaY = course.killY - 18;
    for (const an of this.anims) resetAnim(an);
    this.snapNext = true;
  }

  clearEffects(): void {
    this.fx.clear();
    this.scene.clear();
    this.shake = 0;
  }

  snap(): void {
    this.snapNext = true;
  }

  rest(): void {
    this.lastNow = 0;
    this.snapNext = true;
  }

  // -------------------------------------------------------------------------------------------
  // Effects.

  events(events: readonly SimEvent[]): void {
    const c = this.course;
    if (!c) return;
    const fx = this.fx;
    for (const ev of events) {
      const kind = ev[0];
      const slot = ev[1];
      const x = this.lastX[slot] ?? 0;
      const y = this.lastY[slot] ?? 0;
      switch (kind) {
        case EV_JUMP:
          this.dust(x, y + R, 5, 50);
          break;
        case EV_DIVE:
          this.dust(x, y + R, 4, 40);
          break;
        case EV_LAND:
          this.dust(x, y + R, Math.min(10, 3 + Math.round(ev[2] / 120)), 40 + ev[2] * 0.12);
          break;
        case EV_GETUP:
          this.dust(x, y + R, 3, 30);
          break;
        case EV_KNOCK: {
          this.stars(ev[3], ev[4], Math.min(12, 5 + Math.round(ev[2] / 90)), 1);
          fx.spawn(FX_PUFF, ev[3], ev[4], 0, 0, 0.35, 16, C_WHITE);
          if (slot === this.focus) this.shake = Math.min(1, this.shake + 0.45 + ev[2] / 900);
          break;
        }
        case EV_SHOVE: {
          this.stars(ev[4], ev[5], Math.min(9, 4 + Math.round(ev[3] / 100)), 0.8);
          fx.spawn(FX_PUFF, ev[4], ev[5], 0, 0, 0.3, 14, C_WHITE);
          if (ev[2] === this.focus) this.shake = Math.min(1, this.shake + 0.4);
          else if (slot === this.focus) this.shake = Math.min(1, this.shake + 0.15);
          break;
        }
        case EV_BUMP: {
          const bx = ev[4];
          const by = ev[5];
          for (let i = 0; i < 3; i++)
            fx.spawn(FX_PUFF, bx + rand(-6, 6), by + rand(-6, 6), rand(-40, 40), rand(-50, -10), 0.32, rand(5, 8), C_WHITE, 0, 3);
          const a = this.anims[ev[1]];
          const b = this.anims[ev[2]];
          if (a) a.wobV += (this.lastX[ev[1]] < this.lastX[ev[2]] ? -1 : 1) * 60;
          if (b) b.wobV += (this.lastX[ev[2]] < this.lastX[ev[1]] ? -1 : 1) * 60;
          break;
        }
        case EV_BOUNCE: {
          fx.spawn(FX_RING, ev[2], ev[3] + R, 0, 0, 0.45, 40, C_CREAM);
          for (let i = 0; i < 4; i++)
            fx.spawn(FX_SPARK, ev[2] + rand(-14, 14), ev[3] + R, rand(-80, 80), rand(-160, -60), 0.45, 2.2, C_SUN, 400);
          this.scene.bounce(ev[2], ev[3]);
          const an = this.anims[slot];
          if (an) an.sqV += 9;
          break;
        }
        case EV_FALL: {
          const sx = ev[2];
          const sy = c.killY - 18;
          fx.spawn(FX_RING, sx, sy + 2, 0, 0, 0.7, 46, C_WHITE);
          fx.spawn(FX_FOAM, sx, sy + 3, 0, 0, 1.1, 34, C_FOAM);
          for (let i = 0; i < 16; i++) {
            fx.spawn(
              FX_DROP,
              sx + rand(-12, 12),
              sy,
              rand(-140, 140),
              rand(-460, -180),
              1.2,
              rand(2.2, 4.6),
              i % 3 ? C_FOAM : C_TEAL,
              1300,
            );
          }
          break;
        }
        case EV_RESPAWN: {
          const cp = c.checkpoints[ev[2]] ?? c.checkpoints[0];
          const px = cp.x + (slot - (MAX_RUNNERS - 1) / 2) * 10;
          const py = cp.y - R - 46;
          this.lastX[slot] = px;
          this.lastY[slot] = py;
          const an = this.anims[slot];
          if (an) resetAnim(an);
          fx.spawn(FX_RING, px, py, 0, 0, 0.5, 44, slot);
          fx.spawn(FX_PUFF, px, py, 0, 0, 0.3, 18, C_WHITE);
          for (let i = 0; i < 10; i++) {
            const t = (i / 10) * Math.PI * 2;
            fx.spawn(FX_SPARK, px, py, Math.cos(t) * 160, Math.sin(t) * 160, 0.45, 2.6, i % 2 ? slot : C_WHITE, 0, 4);
          }
          break;
        }
        case EV_CHECKPOINT: {
          const cp = c.checkpoints[ev[2]];
          if (!cp) break;
          const n = slot === this.focus ? 12 : 4;
          for (let i = 0; i < n; i++) {
            fx.spawn(
              FX_BUNT,
              cp.x - 40 + rand(0, 30),
              cp.y - 96 + rand(-6, 6),
              rand(-90, 90),
              rand(-170, -60),
              1.5,
              rand(5, 7),
              PARTY[i % PARTY.length],
              260,
              1.4,
              rand(-6, 6),
            );
          }
          break;
        }
        case EV_FINISH: {
          const n = ev[2] === 1 ? 60 : 30;
          const fxx = c.finishX;
          for (let i = 0; i < n; i++) {
            fx.spawn(
              FX_CONFETTI,
              fxx + rand(-80, 80),
              -250 + rand(-10, 10),
              rand(-220, 220),
              rand(-320, -80),
              2.4,
              rand(6, 9),
              PARTY[i % PARTY.length],
              380,
              1.6,
              rand(-10, 10),
            );
          }
          for (let i = 0; i < 14; i++) {
            fx.spawn(
              FX_CONFETTI,
              x,
              y - 10,
              rand(-160, 160),
              rand(-360, -160),
              1.8,
              rand(5, 7),
              i % 2 ? slot : PARTY[i % PARTY.length],
              420,
              1.6,
              rand(-10, 10),
            );
          }
          break;
        }
      }
    }
  }

  private dust(x: number, y: number, n: number, spread: number): void {
    for (let i = 0; i < n; i++) {
      const s = i % 2 ? 1 : -1;
      this.fx.spawn(
        FX_DUST,
        x + s * rand(2, 10),
        y - 2,
        s * rand(spread * 0.4, spread),
        rand(-40, -10),
        rand(0.35, 0.55),
        rand(4, 7),
        C_DUST,
        0,
        3,
      );
    }
  }

  private stars(x: number, y: number, n: number, power: number): void {
    for (let i = 0; i < n; i++) {
      const t = (i / n) * Math.PI * 2 + rand(-0.3, 0.3);
      const sp = rand(120, 260) * power;
      this.fx.spawn(
        FX_STAR,
        x,
        y,
        Math.cos(t) * sp,
        Math.sin(t) * sp - 60,
        rand(0.55, 0.85),
        rand(5, 8),
        i % 3 ? C_SUN : C_WHITE,
        320,
        1.8,
        rand(-7, 7),
      );
    }
  }

  // -------------------------------------------------------------------------------------------
  // A frame.

  draw(frame: DrawFrame, now: number): void {
    if (frame.course !== this.course) this.setCourse(frame.course);
    const course = frame.course;
    const dt = this.lastNow ? clamp((now - this.lastNow) / 1000, 0, 0.1) : 0;
    this.lastNow = now;
    const snap = this.snapNext;
    this.snapNext = false;
    this.focus = frame.focus;

    // Each runner's animation, and where it was drawn.
    let focus: DrawRunner | null = null;
    let lead: DrawRunner | null = null;
    let leadAll: DrawRunner | null = null;
    let maxCp = 0;
    for (const d of frame.runners) {
      const slot = d.slot;
      if (slot < 0 || slot >= MAX_RUNNERS) continue;
      if (this.fx.colors[slot] !== d.color) this.fx.colors[slot] = d.color;
      const an = this.anims[slot];
      if (d.r.mode === OUT) {
        if (an.seen) resetAnim(an);
      } else {
        updateAnim(an, d, dt, now);
        this.lastX[slot] = d.x;
        this.lastY[slot] = d.y;
      }
      if (slot === frame.focus) focus = d;
      if (d.r.mode !== OUT) {
        if (!leadAll || d.x > leadAll.x) leadAll = d;
        if (d.r.mode !== DONE && (!lead || d.x > lead.x)) lead = d;
      }
      if (d.r.cp > maxCp) maxCp = d.r.cp;
    }

    // The camera's target.
    const W = this.cssW;
    const H = this.cssH;
    const base = Math.min(W / (W < H ? ACROSS_TALL : ACROSS), H / MIN_TALL);
    let wantZoom = 1;
    if (focus) {
      if (focus.r.mode !== OUT) {
        const want = clamp(focus.r.vx * 0.32, -110, 110) + focus.r.face * 60;
        this.ahead = snap ? want : this.ahead + (want - this.ahead) * (1 - Math.exp(-dt * 1.8));
        this.tx = focus.x + this.ahead;
        this.ty = clamp(focus.y + R, -320, 300) * 0.8;
      }
      this.scene.flagUpTo = focus.r.cp;
      this.scene.flagColor = focus.color;
    } else {
      wantZoom = FIELD_ZOOM;
      const front = lead ?? leadAll;
      if (front) {
        this.tx = front.x - (W / (base * FIELD_ZOOM)) * 0.16;
        this.ty = clamp(front.y + R, -200, 120) * 0.5 - 30;
      } else if (!this.tx) this.tx = course.startX;
      this.scene.flagUpTo = maxCp;
      this.scene.flagColor = CORAL;
    }
    if (snap || !dt) {
      this.camX = this.tx;
      this.camY = this.ty;
      this.zoom = wantZoom;
    } else {
      this.camX += (this.tx - this.camX) * (1 - Math.exp(-dt * 4.2));
      this.camY += (this.ty - this.camY) * (1 - Math.exp(-dt * 3));
      this.zoom += (wantZoom - this.zoom) * (1 - Math.exp(-dt * 2.5));
    }
    const s = base * this.zoom;
    const halfW = W / 2 / s;
    // Keep the course in the picture: no more than a little past either end.
    const minX = -120 - 80 + halfW;
    const maxX = course.endX + 120 + 80 - halfW;
    if (minX < maxX) this.camX = clamp(this.camX, minX, maxX);
    this.shake *= Math.exp(-dt * 5);
    const sh = this.shake * this.shake;
    const cam = this.cam;
    cam.x = this.camX + (Math.sin(now * 0.071) * 6 + Math.sin(now * 0.113) * 3) * sh;
    cam.y = this.camY + (Math.cos(now * 0.083) * 5 + Math.sin(now * 0.131) * 2) * sh;
    cam.s = s;
    cam.W = W;
    cam.H = H;
    cam.ay = H * ANCHOR;
    cam.dpr = this.dpr;
    cam.x0 = cam.x - halfW;
    cam.x1 = cam.x + halfW;
    cam.y0 = cam.y - cam.ay / s;
    cam.y1 = cam.y + (H - cam.ay) / s;
    const xf = this.xf;
    xf.k = s * this.dpr;
    xf.e = (W / 2 - cam.x * s) * this.dpr;
    xf.f = (cam.ay - cam.y * s) * this.dpr;

    this.scene.goTick = frame.go;
    this.scene.step(dt);
    this.fx.step(dt);

    // The picture, back to front.
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    this.scene.backdrop(cam, now);
    ctx.setTransform(xf.k, 0, 0, xf.k, xf.e, xf.f);
    const scene = this.scene;
    scene.back(cam, frame.tick);
    scene.sweepers(cam, frame.tick);
    scene.faces(cam, frame.tick);
    scene.saws(cam, frame.saws);
    scene.hammers(cam, frame.tick);
    scene.cannons(cam, frame.tick);

    // Runners: everyone else, then the one followed, then your own on top.
    let mine: DrawRunner | null = null;
    for (const d of frame.runners) {
      if (d.me) mine = d;
      else if (d !== focus) this.runner(d, now, cam);
    }
    if (focus && focus !== mine) this.runner(focus, now, cam);
    if (mine) this.runner(mine, now, cam);

    ctx.setTransform(xf.k, 0, 0, xf.k, xf.e, xf.f);
    scene.sea(cam, now);
    this.fx.draw(ctx, xf, cam.x0 - 40, cam.x1 + 40);
    this.tags(frame.runners);
  }

  private runner(d: DrawRunner, now: number, cam: Cam): void {
    const r = d.r;
    if (r.mode === OUT) return;
    if (d.x + 50 < cam.x0 || d.x - 50 > cam.x1 || d.y - 70 > cam.y1 || d.y + 50 < cam.y0) return;
    const alpha = r.safe > 0 ? (Math.floor(now / 110) % 2 ? 0.32 : 0.72) : 1;
    drawRunner(this.ctx, this.xf, d, this.anims[d.slot], now, alpha);
  }

  // -------------------------------------------------------------------------------------------
  // Name tags, in screen space: your own stands out, and they stack where runners bunch up.

  private width(text: string, me: boolean): number {
    const map = me ? this.widthsMe : this.widths;
    let w = map.get(text);
    if (w === undefined) {
      this.ctx.font = me ? TAG_FONT_ME : TAG_FONT;
      w = this.ctx.measureText(text).width;
      map.set(text, w);
    }
    return w;
  }

  private tags(runners: readonly DrawRunner[]): void {
    const ctx = this.ctx;
    const dpr = this.dpr;
    const xf = this.xf;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!this.awayW) {
      ctx.font = TAG_FONT_AWAY;
      this.awayW = ctx.measureText("away").width;
    }
    let n = 0;
    for (const d of runners) {
      if (!d.name || d.r.mode === OUT || n >= MAX_RUNNERS) continue;
      const sx = (xf.e + d.x * xf.k) / dpr;
      const sy = (xf.f + headTop(d) * xf.k) / dpr;
      if (sx < -60 || sx > this.cssW + 60 || sy < -30 || sy > this.cssH + 30) continue;
      const me = d.me;
      const w = this.width(d.name, me) + (me ? 16 : 12) + (d.away ? this.awayW + 9 : 0) + (me ? 0 : 9);
      const h = me ? 20 : 16;
      this.tagRun[n] = d;
      this.tagW[n] = w;
      this.tagH[n] = h;
      this.tagX[n] = sx;
      this.tagY[n] = sy - h - 5;
      this.order[n] = n;
      n++;
    }
    // Your own first, then from the front of the pack back: each later one moves up out of the way.
    for (let i = 1; i < n; i++) {
      const v = this.order[i];
      let j = i - 1;
      while (j >= 0 && this.before(v, this.order[j])) {
        this.order[j + 1] = this.order[j];
        j--;
      }
      this.order[j + 1] = v;
    }
    for (let i = 1; i < n; i++) {
      const a = this.order[i];
      for (let guard = 0; guard < MAX_RUNNERS; guard++) {
        let moved = false;
        for (let j = 0; j < i; j++) {
          const b = this.order[j];
          if (Math.abs(this.tagX[a] - this.tagX[b]) * 2 >= this.tagW[a] + this.tagW[b] + 4) continue;
          const top = this.tagY[b] - this.tagH[a] - 3;
          if (this.tagY[a] > top && this.tagY[a] < this.tagY[b] + this.tagH[b] + 3) {
            this.tagY[a] = top;
            moved = true;
          }
        }
        if (!moved) break;
      }
    }
    // Draw from the back of the order, so your own is on top.
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    for (let i = n - 1; i >= 0; i--) {
      const t = this.order[i];
      const d = this.tagRun[t]!;
      this.tag(d, this.tagX[t], this.tagY[t], this.tagW[t], this.tagH[t]);
      this.tagRun[t] = null;
    }
  }

  private before(a: number, b: number): boolean {
    const ra = this.tagRun[a]!;
    const rb = this.tagRun[b]!;
    if (ra.me !== rb.me) return ra.me;
    return ra.x > rb.x;
  }

  private tag(d: DrawRunner, cx: number, y: number, w: number, h: number): void {
    const ctx = this.ctx;
    const x = Math.round(cx - w / 2);
    y = Math.round(y);
    const raised = (this.xf.f + headTop(d) * this.xf.k) / this.dpr - 5 - (y + h);
    if (raised > 4) {
      // A thread down to its runner.
      ctx.strokeStyle = "rgba(40, 30, 50, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, y + h);
      ctx.lineTo(cx, y + h + raised);
      ctx.stroke();
    }
    ctx.globalAlpha = d.away ? 0.75 : 1;
    if (d.me) {
      ctx.fillStyle = d.color;
      roundRect(ctx, x - 2, y - 2, w + 4, h + 4, (h + 4) / 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      roundRect(ctx, x, y, w, h, h / 2);
      ctx.fill();
      // A little pointer down.
      ctx.fillStyle = d.color;
      ctx.beginPath();
      ctx.moveTo(cx - 5, y + h + 1);
      ctx.lineTo(cx + 5, y + h + 1);
      ctx.lineTo(cx, y + h + 7);
      ctx.fill();
      ctx.font = TAG_FONT_ME;
      ctx.fillStyle = "#2a2030";
      ctx.fillText(d.name, x + 8, y + h / 2 + 0.5);
    } else {
      ctx.fillStyle = "rgba(34, 26, 44, 0.62)";
      roundRect(ctx, x, y, w, h, h / 2);
      ctx.fill();
      ctx.fillStyle = d.color;
      ctx.beginPath();
      ctx.arc(x + 8, y + h / 2, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = TAG_FONT;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(d.name, x + 15, y + h / 2 + 0.5);
    }
    if (d.away) {
      const ax = x + w - this.awayW - 8;
      ctx.fillStyle = d.me ? "#efe6f2" : "rgba(255, 255, 255, 0.22)";
      roundRect(ctx, ax - 3, y + 3, this.awayW + 6, h - 6, (h - 6) / 2);
      ctx.fill();
      ctx.font = TAG_FONT_AWAY;
      ctx.fillStyle = d.me ? "#6a5a72" : "#f3ecf7";
      ctx.fillText("away", ax, y + h / 2 + 0.5);
    }
    ctx.globalAlpha = 1;
  }
}
