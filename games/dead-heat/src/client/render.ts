/**
 * The course on the canvas: "The Ashworks", a foundry on the night shift. A 480 × 270 canvas
 * the page scales up without smoothing. Back to front: far furnaces glowing, girders, chains and
 * drifting sparks (each layer slower than the last), the riveted plate you run on, the obstacles
 * (`sprites.ts`), the finish, pickups, drops falling, ghosts, your runner, and speed lines.
 */

import { rgba } from "@warrick/kit/client/color";
import { GROUND_Y, RUNNER_H, RUNNER_SCREEN_X, RUNNER_W, VIEW_H, VIEW_W } from "../shared/constants";
import { speedAt, xAt, type Course, type Obstacle } from "../shared/course";
import { AIR, type RunnerState } from "../shared/runner";
import { drawText, textWidth } from "./font";
import { PAL, drawObstacle, drawPickup, drawRunner, noise, sx, type DrawRunner, type View } from "./sprites";

/** A dropped obstacle is down this many ticks before the pack reaches it... */
export const DROP_DOWN_LEAD = 60;
/** ...and falls for this long before that. */
const DROP_FALL = 30;

export interface SceneDrop {
  o: Obstacle;
  /** It's for this screen's runner (a warning), or only for others (drawn faintly). */
  mine: boolean;
}

export interface Scene {
  course: Course;
  /** The round's clock being drawn: your runner (or the camera) is at xAt(tick). */
  tick: number;
  runners: DrawRunner[];
  drops: SceneDrop[];
  pickups: { x: number; y: number }[];
  /** Wall-clock ms (for flicker). */
  now: number;
}

/** A runner's look at a fractional tick, from a lookup of its states by tick. */
export function poseAt(
  lookup: (tick: number) => Readonly<RunnerState> | undefined,
  tick: number,
  camX: number,
  look: { color: string; ghost: boolean; name?: string; initials?: string },
): DrawRunner | null {
  const t0 = Math.floor(tick);
  const a = lookup(t0);
  if (!a) return null;
  const b = lookup(t0 + 1);
  const f = tick - t0;
  const y = b && b.phase === a.phase && !(a.phase === "blink" && b.pt === 0) ? a.y + (b.y - a.y) * f : a.y;
  // Just landed: squashed for a few ticks.
  let squash = 0;
  if (a.on !== AIR && a.phase !== "down") {
    for (let k = 0; k < 6; k++) {
      const s = lookup(t0 - k - 1);
      if (!s) break;
      if (s.on === AIR) {
        if (s.phase === "run" || s.phase === "blink") squash = 1 - (k + f) / 6;
        break;
      }
    }
  }
  const x = xAt(tick);
  return {
    x: RUNNER_SCREEN_X + x - camX,
    y,
    color: look.color,
    phase: a.phase,
    pt: a.phase === "down" || a.phase === "blink" ? a.pt + f : a.pt,
    grounded: a.on !== AIR,
    vy: a.vy,
    dist: x,
    squash: Math.max(0, squash),
    ghost: look.ghost,
    name: look.name,
    initials: look.initials,
    outFor: a.phase === "out" && a.outAt >= 0 ? tick - a.outAt : -1,
  };
}

export class Renderer {
  readonly ctx: CanvasRenderingContext2D;

  constructor(readonly canvas: HTMLCanvasElement) {
    canvas.width = VIEW_W;
    canvas.height = VIEW_H;
    this.ctx = canvas.getContext("2d")!;
    this.ctx.imageSmoothingEnabled = false;
  }

  /** The course x at your runner's place on screen, for a tick. */
  static camX(tick: number): number {
    return xAt(tick);
  }

  draw(scene: Scene): void {
    const ctx = this.ctx;
    const camX = xAt(scene.tick);
    const v: View = { ctx, camX, tick: scene.tick, t: scene.now / 1000 };
    this.background(v);
    this.ground(v);
    const lo = camX - RUNNER_SCREEN_X - 40;
    const hi = camX + VIEW_W;
    for (const o of scene.course.obstacles) if (o.x + o.w > lo && o.x < hi) drawObstacle(v, o);
    this.finish(v, scene.course);
    for (const p of scene.pickups) if (p.x > lo && p.x < hi) drawPickup(v, p.x, p.y);
    for (const d of scene.drops) if (d.o.x + d.o.w > lo && d.o.x < hi + 40) this.drop(v, d);
    for (const r of scene.runners) drawRunner(v, r);
    drawTags(ctx, scene.runners);
    this.speedLines(v);
  }

  // ------------------------------------------------------------------ the foundry behind

  private background(v: View): void {
    const { ctx, camX, t } = v;
    const sky = ctx.createLinearGradient(0, 0, 0, GROUND_Y);
    sky.addColorStop(0, "#090605");
    sky.addColorStop(0.7, "#160d0a");
    sky.addColorStop(1, "#2a140c");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, VIEW_W, GROUND_Y);

    // Far furnaces, glowing through the haze.
    const far = camX * 0.12;
    for (let i = Math.floor(far / 150) - 1; i < Math.floor(far / 150) + 5; i++) {
      const n = noise(i);
      const x = Math.round(i * 150 - far + n * 40);
      const w = 50 + Math.round(n * 40);
      const h = 70 + Math.round(noise(i + 99) * 60);
      const top = GROUND_Y - h;
      const pulse = 0.55 + 0.2 * Math.sin(t * (0.8 + n) + i);
      const g = ctx.createRadialGradient(x + w / 2, top + h * 0.55, 0, x + w / 2, top + h * 0.55, w * 1.4);
      g.addColorStop(0, rgba("#ff6a1a", 0.28 * pulse));
      g.addColorStop(1, rgba("#ff6a1a", 0));
      ctx.fillStyle = g;
      ctx.fillRect(x - w, top - w * 0.5, w * 3, h + w);
      ctx.fillStyle = "#120a08";
      ctx.beginPath();
      ctx.moveTo(x, GROUND_Y);
      ctx.lineTo(x + w * 0.15, top);
      ctx.lineTo(x + w * 0.85, top);
      ctx.lineTo(x + w, GROUND_Y);
      ctx.closePath();
      ctx.fill();
      // Its chimney, and the fire in its arched mouth.
      ctx.fillRect(x + Math.round(w * 0.4), top - 30, Math.round(w * 0.2), 31);
      const mx = x + Math.round(w * 0.32);
      const mw = Math.round(w * 0.36);
      const my = GROUND_Y - 18;
      // An arched firebox: a hot glow spilling out, brightest at the bottom.
      const cx = mx + mw / 2;
      const spill = ctx.createRadialGradient(cx, GROUND_Y, 0, cx, GROUND_Y, mw * 1.6);
      spill.addColorStop(0, rgba("#ff7a2a", 0.35 * pulse));
      spill.addColorStop(1, rgba("#ff7a2a", 0));
      ctx.fillStyle = spill;
      ctx.fillRect(cx - mw * 1.6, GROUND_Y - mw * 1.6, mw * 3.2, mw * 1.6);
      const fire = ctx.createLinearGradient(0, my, 0, GROUND_Y);
      fire.addColorStop(0, rgba("#ff5a1f", 0.5 * pulse));
      fire.addColorStop(1, rgba("#ffd27a", 0.85 * pulse));
      ctx.fillStyle = fire;
      ctx.fillRect(mx + 3, my, mw - 6, 1);
      ctx.fillRect(mx + 1, my + 1, mw - 2, 2);
      ctx.fillRect(mx, my + 3, mw, GROUND_Y - my - 3);
    }

    // Girders: a truss across the top, columns down to the floor.
    const mid = camX * 0.35;
    ctx.fillStyle = "#1f1512";
    ctx.fillRect(0, 26, VIEW_W, 3);
    ctx.fillRect(0, 40, VIEW_W, 3);
    for (let i = Math.floor(mid / 16) - 1; i < Math.floor(mid / 16) + 32; i++) {
      const x = Math.round(i * 16 - mid);
      ctx.fillStyle = "#1a110e";
      for (let k = 0; k < 14; k++) {
        ctx.fillRect(x + k, 29 + k * (11 / 14), 1, 1);
        ctx.fillRect(x + 15 - k, 29 + k * (11 / 14), 1, 1);
      }
    }
    for (let i = Math.floor(mid / 190) - 1; i < Math.floor(mid / 190) + 4; i++) {
      const x = Math.round(i * 190 - mid);
      ctx.fillStyle = "#1c1310";
      ctx.fillRect(x, 43, 10, GROUND_Y - 43);
      ctx.fillStyle = "#2b1e19";
      ctx.fillRect(x + 1, 43, 1, GROUND_Y - 43);
      ctx.fillStyle = "#3a2a22";
      for (let y = 50; y < GROUND_Y; y += 14) ctx.fillRect(x + 4, y, 2, 2);
    }

    // Chains and hooks hanging from the truss.
    const near = camX * 0.55;
    for (let i = Math.floor(near / 70) - 1; i < Math.floor(near / 70) + 9; i++) {
      const n = noise(i * 7 + 3);
      if (n < 0.35) continue;
      const x = Math.round(i * 70 - near + n * 30);
      const len = 30 + Math.round(n * 70);
      const sway = Math.sin(t * 0.9 + i) * 1.5;
      for (let y = 43; y < 43 + len; y += 3) {
        ctx.fillStyle = (y / 3) & 1 ? "#2a211d" : "#3a2e28";
        ctx.fillRect(Math.round(x + (sway * (y - 43)) / len), y, 1 + ((y / 3) & 1), 3);
      }
      ctx.fillStyle = "#3a2e28";
      const hx = Math.round(x + sway);
      ctx.fillRect(hx - 1, 43 + len, 4, 1);
      ctx.fillRect(hx + 2, 41 + len, 1, 3);
      ctx.fillRect(hx - 2, 40 + len, 1, 3);
    }

    // Sparks drifting up.
    const sp = camX * 0.8;
    for (let i = 0; i < 26; i++) {
      const n = noise(i * 31 + 5);
      const life = (t * (0.1 + n * 0.15) + n) % 1;
      const x = ((((n * 997 - sp) % 520) + 520) % 520) - 20 + Math.sin(t * 2 + i) * 4;
      const y = GROUND_Y - life * (GROUND_Y - 20);
      ctx.fillStyle = rgba(n > 0.5 ? "#ffb347" : "#ff6a1a", (1 - life) * (0.6 + 0.4 * Math.sin(t * 13 + i)));
      ctx.fillRect(Math.round(x), Math.round(y), 1, 1);
    }

    // A warm haze at the floor.
    const haze = ctx.createLinearGradient(0, GROUND_Y - 40, 0, GROUND_Y);
    haze.addColorStop(0, "rgba(255, 90, 30, 0)");
    haze.addColorStop(1, "rgba(255, 90, 30, 0.12)");
    ctx.fillStyle = haze;
    ctx.fillRect(0, GROUND_Y - 40, VIEW_W, 40);
  }

  /** The running line: riveted plate, cool to the touch. */
  private ground(v: View): void {
    const { ctx, camX } = v;
    ctx.fillStyle = PAL.plate;
    ctx.fillRect(0, GROUND_Y, VIEW_W, VIEW_H - GROUND_Y);
    const under = ctx.createLinearGradient(0, GROUND_Y + 6, 0, VIEW_H);
    under.addColorStop(0, "rgba(0, 0, 0, 0)");
    under.addColorStop(1, "rgba(0, 0, 0, 0.55)");
    ctx.fillStyle = under;
    ctx.fillRect(0, GROUND_Y + 6, VIEW_W, VIEW_H - GROUND_Y - 6);
    ctx.fillStyle = PAL.plateEdge;
    ctx.fillRect(0, GROUND_Y, VIEW_W, 1);
    ctx.fillStyle = "#56504c";
    ctx.fillRect(0, GROUND_Y + 1, VIEW_W, 1);
    ctx.fillStyle = PAL.plateDark;
    ctx.fillRect(0, GROUND_Y + 18, VIEW_W, 1);
    const seam = 32;
    for (let i = Math.floor((camX - RUNNER_SCREEN_X) / seam) - 1; i < Math.floor((camX - RUNNER_SCREEN_X) / seam) + 17; i++) {
      const x = sx(v, i * seam);
      ctx.fillStyle = PAL.plateDark;
      ctx.fillRect(x, GROUND_Y + 2, 1, VIEW_H - GROUND_Y);
      ctx.fillStyle = PAL.rivet;
      ctx.fillRect(x + 3, GROUND_Y + 5, 2, 2);
      ctx.fillRect(x + 3, GROUND_Y + 13, 2, 2);
      ctx.fillRect(x - 4, GROUND_Y + 5, 2, 2);
      ctx.fillRect(x - 4, GROUND_Y + 13, 2, 2);
      ctx.fillStyle = "#24201f";
      ctx.fillRect(x + 4, GROUND_Y + 7, 1, 1);
      ctx.fillRect(x - 3, GROUND_Y + 15, 1, 1);
    }
  }

  /** The finish: a pour gate of two posts, a row of lamps and a chequered plate. */
  private finish(v: View, course: Course): void {
    const { ctx } = v;
    const x = sx(v, course.finishX);
    if (x < -40 || x > VIEW_W + 40) return;
    for (let k = 0; k < 4; k++) {
      for (let j = 0; j < 2; j++) {
        ctx.fillStyle = (k + j) & 1 ? "#d9d2c6" : "#1a1412";
        ctx.fillRect(x - 8 + k * 4, GROUND_Y + 1 + j * 4, 4, 4);
      }
    }
    ctx.fillStyle = PAL.coolDark;
    ctx.fillRect(x - 10, 50, 3, GROUND_Y - 50);
    ctx.fillRect(x + 8, 50, 3, GROUND_Y - 50);
    ctx.fillStyle = PAL.cool;
    ctx.fillRect(x - 10, 50, 1, GROUND_Y - 50);
    ctx.fillRect(x + 8, 50, 1, GROUND_Y - 50);
    ctx.fillRect(x - 12, 48, 25, 3);
    for (let i = 0; i < 5; i++) {
      const on = Math.floor(v.t * 4 + i) % 2 === 0;
      ctx.fillStyle = on ? PAL.hotHi : PAL.hotDeep;
      ctx.fillRect(x - 8 + i * 4, 52, 2, 3);
    }
    ctx.font = "8px 'Press Start 2P', monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = PAL.hotHi;
    ctx.fillText("END", x + 1, 46);
  }

  /** A dropped obstacle: a warning mark and shadow at its slot, then it falls onto it. */
  private drop(v: View, d: SceneDrop): void {
    const { ctx } = v;
    const o = d.o;
    const ticksTo = o.at - v.tick;
    const a = sx(v, o.x);
    const w = Math.max(6, sx(v, o.x + o.w) - a);
    const fallEnd = DROP_DOWN_LEAD;
    const fallStart = DROP_DOWN_LEAD + DROP_FALL;
    if (!d.mine) ctx.globalAlpha = 0.35;
    if (ticksTo > fallEnd) {
      // Not down yet: the shadow grows as it comes, and a mark where it'll land.
      const k = Math.max(0, Math.min(1, 1 - (ticksTo - fallEnd) / (DROP_FALL + 60)));
      ctx.fillStyle = rgba("#000000", 0.25 + 0.35 * k);
      const sw = Math.round(w * (0.5 + 0.6 * k));
      ctx.fillRect(a + Math.round((w - sw) / 2), GROUND_Y - 1, sw, 2);
      if (d.mine) {
        const blink = Math.floor(v.t * 6) % 2 === 0;
        const cx = a + Math.round(w / 2);
        ctx.fillStyle = blink ? PAL.hotHi : PAL.hot;
        // A warning triangle with a "!" in it, standing on the slot.
        for (let r = 0; r < 9; r++) ctx.fillRect(cx - Math.floor(r / 2) - 1, GROUND_Y - 22 + r, Math.floor(r / 2) * 2 + 2, 1);
        ctx.fillStyle = "#1a0a04";
        ctx.fillRect(cx - 1, GROUND_Y - 19, 1, 3);
        ctx.fillRect(cx - 1, GROUND_Y - 15, 1, 1);
        // Hatched ground.
        ctx.fillStyle = rgba(PAL.hotHi, blink ? 0.6 : 0.3);
        for (let x = a - 4; x < a + w + 4; x += 4) ctx.fillRect(x, GROUND_Y + 1, 2, 1);
      }
      if (ticksTo < fallStart) {
        const k2 = (ticksTo - fallEnd) / DROP_FALL;
        ctx.save();
        ctx.translate(0, -Math.round((GROUND_Y + 30) * k2 * k2));
        drawObstacle(v, o);
        ctx.restore();
      }
    } else {
      drawObstacle(v, o);
      const since = fallEnd - ticksTo;
      if (since < 14) {
        // Landed: a burst of soot and embers.
        for (let i = 0; i < 8; i++) {
          const n = noise(i + o.id * 9);
          ctx.fillStyle = rgba(i & 1 ? PAL.hotHi : "#5a4d47", 1 - since / 14);
          ctx.fillRect(
            Math.round(a + w / 2 + (n - 0.5) * (w + since * 4)),
            Math.round(GROUND_Y - 2 - since * (0.5 + n) + since * since * 0.04),
            2,
            1,
          );
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Speed lines once the pack gets fast. */
  private speedLines(v: View): void {
    const speed = speedAt(Math.floor(v.tick));
    const k = Math.max(0, Math.min(1, (speed - 3.6) / 1.2));
    if (k <= 0) return;
    const { ctx } = v;
    const n = Math.round(4 + k * 10);
    for (let i = 0; i < n; i++) {
      const r = noise(i * 13 + 1);
      const len = 12 + Math.round(r * 30 * k);
      const x = ((((r * 1301 - v.camX * 2.2) % 560) + 560) % 560) - 40;
      const y = 50 + Math.round(noise(i * 5 + 2) * (GROUND_Y - 60));
      ctx.fillStyle = rgba("#ffe2b0", 0.08 + 0.14 * k);
      ctx.fillRect(Math.round(x), y, len, 1);
    }
  }
}

/** Ghosts this close (px) are a crowd: more than three in one and they're tagged by initials. */
const CROWD_PX = 14;
const CROWD_MAX = 3;

/**
 * The ghosts' tags: tiny, dim, one short word each over its runner. They never overlap each other
 * (a tag that can't find room within a few rows up is left out) and never cover your own runner
 * (they're kept to its left: ghosts run behind you).
 */
function drawTags(ctx: CanvasRenderingContext2D, runners: readonly DrawRunner[]): void {
  const me = runners.find((r) => !r.ghost);
  const meX0 = me ? Math.round(me.x) - 2 : Infinity;
  const tagged = runners
    .filter((r) => r.ghost && r.name && r.phase !== "out" && r.phase !== "down")
    .map((r) => ({ r, cx: Math.round(r.x + RUNNER_W / 2), head: Math.round(GROUND_Y - r.y - RUNNER_H) }))
    .sort((a, b) => a.cx - b.cx);
  // Crowds: runs of ghosts each within CROWD_PX of the next.
  const crowd = new Array<number>(tagged.length).fill(1);
  for (let i = 0; i < tagged.length;) {
    let j = i;
    while (j + 1 < tagged.length && tagged[j + 1].cx - tagged[j].cx <= CROWD_PX) j++;
    for (let k = i; k <= j; k++) crowd[k] = j - i + 1;
    i = j + 1;
  }
  const placed: [number, number, number, number][] = [];
  const free = (x0: number, y0: number, x1: number, y1: number) =>
    placed.every(([a0, b0, a1, b1]) => x1 + 1 < a0 || x0 > a1 + 1 || y1 + 1 < b0 || y0 > b1 + 1);
  tagged.forEach(({ r, cx, head }, i) => {
    const text = crowd[i] > CROWD_MAX ? (r.initials ?? r.name!) : r.name!;
    const w = textWidth(text);
    let x0 = cx - Math.floor(w / 2);
    if (x0 + w >= meX0) x0 = meX0 - 1 - w;
    const y0 = Math.min(head - 8, GROUND_Y - RUNNER_H - 8);
    // Over its runner if there's room; else beside the tags already there (back, away from you),
    // then a row up. A crowd's tags make a row or two behind it, each in its runner's colour.
    let spot: [number, number] | null = null;
    for (let row = 0; row < 3 && !spot; row++) {
      for (let k = 0; k < 8 && !spot; k++) {
        const x = x0 - k * (w + 3);
        const y = y0 - row * 7;
        if (x >= 0 && y >= 48 && free(x, y, x + w, y + 4)) spot = [x, y];
      }
    }
    if (!spot) return;
    const [x, y] = spot;
    placed.push([x, y, x + w, y + 4]);
    ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
    drawText(ctx, text, x + 1, y + 1);
    ctx.fillStyle = rgba(r.color, r.phase === "blink" ? 0.45 : 0.7);
    drawText(ctx, text, x, y);
  });
}
