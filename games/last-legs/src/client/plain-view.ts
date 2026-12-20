/**
 * A plain stand-in for the view (`?plain`, a dev aid): the course as flat shapes on a 2D canvas,
 * good enough to play on. Boxes are blocks, bars are rods, seesaws are planks, balls are balls,
 * runners are a circle in their colour on two stick legs. It follows `ViewApi` as `View` does,
 * so the app can't tell them apart.
 */

import { ballsAt, barAngle, boxAt, type Box, type Course } from "../shared/course";
import { DIVE, DOWN, EV_BOUNCE, EV_FALL, EV_KNOCK, OUT, R, type SimEvent } from "../shared/sim";
import type { DrawFrame, ViewApi } from "./view-api";

const LOOK: Record<Box["look"], string> = {
  deck: "#b98a5a",
  block: "#d9a066",
  lift: "#f2c14e",
  belt: "#6b6f7a",
  pad: "#ff6b5b",
  wall: "#8a6a4a",
};

/** World units across the narrower way the camera shows. */
const VIEW_W = 1100;
const VIEW_H = 640;

export class PlainView implements ViewApi {
  readonly canvas = document.createElement("canvas");
  private readonly ctx = this.canvas.getContext("2d")!;
  private course: Course | null = null;
  private cam = { x: 0, y: -150 };
  private snapNext = true;
  private dpr = 1;
  private pops: { x: number; y: number; at: number; color: string }[] = [];

  constructor() {
    this.canvas.className = "view";
  }

  mount(parent: HTMLElement, before: Element | null = null): void {
    parent.insertBefore(this.canvas, before ?? parent.firstChild);
    this.resize();
  }

  resize(): void {
    const p = this.canvas.parentElement;
    if (!p) return;
    this.dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.max(1, Math.round(p.clientWidth * this.dpr));
    const h = Math.max(1, Math.round(p.clientHeight * this.dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  setCourse(course: Course): void {
    this.course = course;
    this.snapNext = true;
  }

  clearEffects(): void {
    this.pops = [];
  }

  snap(): void {
    this.snapNext = true;
  }

  rest(): void {}

  events(events: readonly SimEvent[]): void {
    const now = performance.now();
    for (const e of events) {
      const kind = e[0];
      if (kind === EV_KNOCK) this.pops.push({ x: e[3], y: e[4], at: now, color: "#fff4dc" });
      else if (kind === EV_BOUNCE) this.pops.push({ x: e[2], y: e[3], at: now, color: "#ffc93c" });
      else if (kind === EV_FALL) this.pops.push({ x: e[2], y: 60, at: now, color: "#8fd9ff" });
    }
  }

  draw(f: DrawFrame, now: number): void {
    this.resize();
    const { ctx, canvas } = this;
    const W = canvas.width;
    const H = canvas.height;
    const course = f.course;
    if (course !== this.course) this.setCourse(course);

    // The camera: on the one it follows, or the front of the field.
    let tx = course.startX;
    let ty = -140;
    const followed = f.runners.find((d) => d.slot === f.focus && d.r.mode !== OUT);
    if (followed) {
      tx = followed.x + 140 * (followed.r.face || 1);
      ty = Math.min(-120, followed.y - 60);
    } else if (f.runners.length) {
      let front = -Infinity;
      for (const d of f.runners) if (d.r.mode !== OUT && d.x > front) front = d.x;
      if (front > -Infinity) tx = front - 150;
    }
    if (this.snapNext) {
      this.cam.x = tx;
      this.cam.y = ty;
      this.snapNext = false;
    } else {
      this.cam.x += (tx - this.cam.x) * 0.12;
      this.cam.y += (ty - this.cam.y) * 0.08;
    }
    const scale = Math.min(W / VIEW_W, H / VIEW_H) * (W > H ? 1 : 1.35);
    const ox = W / 2 - this.cam.x * scale;
    const oy = H * 0.55 - this.cam.y * scale;

    // Sky and sea.
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#ffd9a8");
    sky.addColorStop(0.55, "#bfe6e8");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    const seaY = oy + 120 * scale;
    ctx.fillStyle = "#1fa3a8";
    ctx.fillRect(0, seaY, W, H - seaY);

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);
    const left = (0 - ox) / scale;
    const right = (W - ox) / scale;

    // The line and the checkpoints.
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.fillRect(course.finishX - 4, -400, 8, 400);
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = i % 2 ? "#222" : "#fff";
      ctx.fillRect(course.finishX - 12, -400 + i * 20, 24, 20);
    }
    ctx.fillStyle = "#ffc93c";
    for (const cp of course.checkpoints) {
      if (cp.x < left - 50 || cp.x > right + 50) continue;
      ctx.fillRect(cp.x - 2, cp.y - 90, 4, 90);
      ctx.beginPath();
      ctx.moveTo(cp.x + 2, cp.y - 90);
      ctx.lineTo(cp.x + 34, cp.y - 78);
      ctx.lineTo(cp.x + 2, cp.y - 66);
      ctx.fill();
    }

    // Boxes, where the tick puts them.
    const v = { x: 0, y: 0 };
    for (const b of course.boxes) {
      boxAt(b, f.tick, v);
      if (v.x + b.w < left - 20 || v.x > right + 20) continue;
      ctx.fillStyle = LOOK[b.look];
      ctx.fillRect(v.x, v.y, b.w, Math.min(b.h, 600));
      ctx.fillStyle = "rgba(255,244,220,0.55)";
      ctx.fillRect(v.x, v.y, b.w, 5);
      if (b.look === "belt") {
        ctx.fillStyle = "#ffc93c";
        const dir = Math.sign(b.belt) || 1;
        const shift = (((f.tick * b.belt) / 60) % 40) + 40;
        for (let x = v.x + (shift % 40); x < v.x + b.w - 10; x += 40) {
          ctx.beginPath();
          ctx.moveTo(x, v.y + 8);
          ctx.lineTo(x + 10 * dir, v.y + 14);
          ctx.lineTo(x, v.y + 20);
          ctx.fill();
        }
      }
    }

    // Seesaws.
    course.saws.forEach((s, i) => {
      const a = f.saws[i * 2] ?? 0;
      ctx.save();
      ctx.translate(s.px, s.py);
      ctx.fillStyle = "#6b4a2e";
      ctx.beginPath();
      ctx.moveTo(-14, s.thick + 40);
      ctx.lineTo(0, 0);
      ctx.lineTo(14, s.thick + 40);
      ctx.fill();
      ctx.rotate(a);
      ctx.fillStyle = "#d9a066";
      ctx.fillRect(-s.half, 0, s.half * 2, s.thick);
      ctx.fillStyle = "#ff6b5b";
      ctx.fillRect(-s.half, 0, s.half * 2, 4);
      ctx.restore();
    });

    // Bars: rods, with a head on a hammer.
    for (const b of course.bars) {
      const a = barAngle(b, f.tick);
      const c = Math.cos(a);
      const s = Math.sin(a);
      const from = b.from;
      ctx.strokeStyle = b.look === "hammer" ? "#8a6a4a" : "#ff6b5b";
      ctx.lineWidth = b.r * 2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(b.px + c * from, b.py + s * from);
      ctx.lineTo(b.px + c * b.to, b.py + s * b.to);
      ctx.stroke();
      if (b.head) {
        ctx.fillStyle = "#ffc93c";
        ctx.beginPath();
        ctx.arc(b.px + c * b.to, b.py + s * b.to, b.head, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "#3a2a1a";
      ctx.beginPath();
      ctx.arc(b.px, b.py, 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Balls.
    ctx.fillStyle = "#3a3f4a";
    for (const ball of ballsAt(course, f.tick)) {
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Runners: legs, then the body, the one followed on top.
    const order = [...f.runners].sort((a, b) => Number(a.slot === f.focus) - Number(b.slot === f.focus));
    for (const d of order) {
      if (d.r.mode === OUT) continue;
      const stride = Math.sin(now / 70 + d.slot) * Math.min(1, Math.abs(d.r.vx) / 200) * 9;
      const down = d.r.mode === DOWN || d.r.mode === DIVE;
      ctx.save();
      ctx.translate(d.x, d.y);
      ctx.rotate(d.a);
      ctx.strokeStyle = "#3a2a1a";
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      if (!down) {
        ctx.beginPath();
        ctx.moveTo(-6, R * 0.6);
        ctx.lineTo(-6 + stride, R + 16);
        ctx.moveTo(6, R * 0.6);
        ctx.lineTo(6 - stride, R + 16);
        ctx.stroke();
      }
      ctx.fillStyle = d.color;
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = d.me ? 4 : 2;
      ctx.strokeStyle = d.me ? "#fff" : "rgba(0,0,0,0.35)";
      ctx.stroke();
      // An eye, looking the way it faces.
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(7 * (d.r.face || 1), -5, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      // Its name.
      ctx.font = `800 ${Math.round(13 / scale)}px Nunito, sans-serif`;
      ctx.textAlign = "center";
      ctx.fillStyle = d.me ? "#ffc93c" : "rgba(10,40,48,0.85)";
      const label = d.away ? `${d.name} (away)` : d.name;
      const tw = ctx.measureText(label).width + 10 / scale;
      ctx.fillRect(d.x - tw / 2, d.y - R - 30 / scale - 6, tw, 18 / scale);
      ctx.fillStyle = d.me ? "#2a0c08" : "#fff4dc";
      ctx.fillText(label, d.x, d.y - R - 14 / scale - 6);
    }

    // Pops: a ring where something happened.
    this.pops = this.pops.filter((p) => now - p.at < 500);
    for (const p of this.pops) {
      const t = (now - p.at) / 500;
      ctx.strokeStyle = p.color;
      ctx.globalAlpha = 1 - t;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 10 + t * 40, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }
}
