/**
 * Lining up a shot: aiming, the pull-back power meter, fine aim, spin and ball in hand, by mouse,
 * touch and keys.
 *
 * - Aim: press on the table and drag. With a mouse the cue points where you point. On touch a
 *   finger would hide what it points at, so a drag anywhere turns the aim by how far the finger
 *   swings round the cue ball: the farther from the ball you drag, the finer it turns. The ⟲ ⟳
 *   buttons (hold to repeat) and ← → nudge it a touch.
 * - Power: draw the meter down and let go to shoot; let go at the top to call it off. Or set the
 *   power with ↑ ↓ and shoot with Space or Enter.
 * - Spin: the cue-ball button opens a pad; touch where the tip should strike.
 * - Ball in hand: drag the cue ball; it sticks to the nearest place it's allowed.
 */

import { BALL_R } from "../shared/constants";
import { canPlaceCue, nearestCuePlace } from "../shared/rules";
import type { Point, Rack } from "../shared/types";
import type { TableView } from "./table";

export interface AimHost {
  view: TableView;
  /** You may line up a shot now. */
  canAim(): boolean;
  rack(): Rack | null;
  /** The shot's been set: take it. */
  shoot(power: number): void;
  /** Anything about the aim changed (to redraw and relay it). */
  changed(): void;
}

const NUDGE = (0.15 * Math.PI) / 180;
const KEY_STEP = (0.25 * Math.PI) / 180;

export class AimControls {
  angle = 0;
  /** This turn's aim was set by hand (not chosen for you), and where the cue ball was then. */
  handAimed = false;
  aimCue: Point | null = null;
  /** The power the meter is drawn back to right now (0 while not pulling). */
  pull = 0;
  /** The power set with the keys, shown as a mark on the meter. */
  keyPower = 0.55;
  spinX = 0;
  spinY = 0;
  /** Where you're holding the cue ball, with ball in hand (null: where it lies). */
  cue: Point | null = null;
  pulling = false;
  placing = false;
  /** A touch has been seen: the hints talk about fingers. */
  touched = false;

  private drag: {
    id: number;
    kind: "aim" | "place";
    touch: boolean;
    startAngle: number;
    startPointer: number;
  } | null = null;
  private pullDrag: { id: number; y0: number; h: number } | null = null;
  private nudgeTimer = 0;
  private nudgeStart = 0;

  constructor(
    private readonly host: AimHost,
    private readonly el: {
      canvas: HTMLCanvasElement;
      track: HTMLElement;
      left: HTMLElement;
      right: HTMLElement;
      spinBtn: HTMLElement;
      spinPad: HTMLElement;
      spinBall: HTMLElement;
      spinReset: HTMLElement;
      spinDone: HTMLElement;
    },
  ) {
    this.wireTable();
    this.wireMeter();
    this.wireNudges();
    this.wireSpin();
    this.wireKeys();
  }

  /** A new turn: spin back to the middle, the cue ball where it lies, nothing being pulled. */
  reset(angle: number): void {
    this.angle = angle;
    this.handAimed = false;
    this.aimCue = null;
    this.spinX = 0;
    this.spinY = 0;
    this.cue = null;
    this.pull = 0;
    this.pulling = false;
    this.placing = false;
    this.drag = null;
    this.pullDrag = null;
    this.showSpin(false);
    this.paintSpin();
  }

  /** Stop whatever's in hand (the turn went, a shot came in). */
  cancel(): void {
    this.drag = null;
    this.pullDrag = null;
    this.pull = 0;
    this.pulling = false;
    this.placing = false;
    this.stopNudge();
    this.showSpin(false);
  }

  /** Where the cue ball is for this shot. */
  /** A finger or the mouse is turning the aim right now. */
  get turning(): boolean {
    return this.drag?.kind === "aim";
  }

  private byHand(): void {
    this.handAimed = true;
    const rack = this.host.rack();
    this.aimCue = rack ? { ...this.cueAt(rack) } : null;
  }

  cueAt(rack: Rack): Point {
    return this.cue ?? rack.balls[0];
  }

  // ------------------------------------------------------------------ the table

  private tablePoint(e: PointerEvent): Point {
    const r = this.el.canvas.getBoundingClientRect();
    return this.host.view.toTable(e.clientX - r.left, e.clientY - r.top);
  }

  private wireTable(): void {
    const c = this.el.canvas;
    c.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") this.touched = true;
      const rack = this.host.rack();
      if (!rack || !this.host.canAim() || this.drag || this.pulling) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      this.showSpin(false);
      const p = this.tablePoint(e);
      const cue = this.cueAt(rack);
      const touch = e.pointerType !== "mouse";
      const near = Math.hypot(p.x - cue.x, p.y - cue.y) < BALL_R * (touch ? 3.2 : 2);
      if (rack.ballInHand && near) {
        this.drag = { id: e.pointerId, kind: "place", touch, startAngle: 0, startPointer: 0 };
        this.placing = true;
        this.place(rack, p);
      } else {
        this.drag = {
          id: e.pointerId,
          kind: "aim",
          touch,
          startAngle: this.angle,
          startPointer: Math.atan2(p.y - cue.y, p.x - cue.x),
        };
        if (!touch) {
          this.angle = this.drag.startPointer;
          this.byHand();
        }
        this.host.changed();
      }
      capture(c, e.pointerId);
      e.preventDefault();
    });
    c.addEventListener("pointermove", (e) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      const rack = this.host.rack();
      if (!rack || !this.host.canAim()) return this.cancel();
      const p = this.tablePoint(e);
      if (d.kind === "place") return this.place(rack, p);
      const cue = this.cueAt(rack);
      const a = Math.atan2(p.y - cue.y, p.x - cue.x);
      if (!d.touch) this.angle = a;
      else {
        // Relative: the aim turns as far as the finger swings round the cue ball.
        let delta = a - d.startPointer;
        delta = Math.atan2(Math.sin(delta), Math.cos(delta));
        this.angle = d.startAngle + delta;
      }
      this.byHand();
      this.host.changed();
    });
    const end = (e: PointerEvent) => {
      if (this.drag?.id !== e.pointerId) return;
      this.drag = null;
      this.placing = false;
      this.host.changed();
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
  }

  private place(rack: Rack, p: Point): void {
    const at = canPlaceCue(rack, p) ? p : nearestCuePlace(rack, p);
    this.cue = { x: at.x, y: at.y };
    this.host.changed();
  }

  // ------------------------------------------------------------------ the power meter

  private wireMeter(): void {
    const t = this.el.track;
    t.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") this.touched = true;
      if (!this.host.canAim() || this.pullDrag) return;
      this.showSpin(false);
      this.pullDrag = { id: e.pointerId, y0: e.clientY, h: t.getBoundingClientRect().height };
      this.pulling = true;
      this.pull = 0;
      capture(t, e.pointerId);
      e.preventDefault();
      this.host.changed();
    });
    t.addEventListener("pointermove", (e) => {
      const d = this.pullDrag;
      if (!d || d.id !== e.pointerId) return;
      if (!this.host.canAim()) return this.cancel();
      this.pull = Math.min(1, Math.max(0, (e.clientY - d.y0) / (d.h * 0.92)));
      this.host.changed();
    });
    t.addEventListener("pointerup", (e) => {
      const d = this.pullDrag;
      if (!d || d.id !== e.pointerId) return;
      const power = this.pull;
      this.pullDrag = null;
      this.pulling = false;
      this.pull = 0;
      // Let go at the top: called off.
      if (power >= 0.01 && this.host.canAim()) this.host.shoot(power);
      this.host.changed();
    });
    t.addEventListener("pointercancel", () => {
      this.pullDrag = null;
      this.pulling = false;
      this.pull = 0;
      this.host.changed();
    });
  }

  // ------------------------------------------------------------------ fine aim

  nudge(dir: number, step = NUDGE): void {
    if (!this.host.canAim()) return;
    this.angle += dir * step;
    this.byHand();
    this.host.changed();
  }

  private wireNudges(): void {
    for (const [btn, dir] of [
      [this.el.left, -1],
      [this.el.right, 1],
    ] as const) {
      btn.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "touch") this.touched = true;
        e.preventDefault();
        this.stopNudge();
        this.nudge(dir);
        this.nudgeStart = performance.now();
        // Held: repeats, faster the longer it's held.
        this.nudgeTimer = window.setInterval(() => {
          const held = performance.now() - this.nudgeStart;
          if (held < 320) return;
          this.nudge(dir, held > 1500 ? NUDGE * 4 : NUDGE);
        }, 45);
        capture(btn, e.pointerId);
      });
      for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) btn.addEventListener(ev, () => this.stopNudge());
      btn.addEventListener("click", (e) => e.preventDefault());
    }
  }

  private stopNudge(): void {
    if (this.nudgeTimer) clearInterval(this.nudgeTimer);
    this.nudgeTimer = 0;
  }

  // ------------------------------------------------------------------ spin

  private wireSpin(): void {
    this.el.spinBtn.addEventListener("click", () => this.showSpin(!!this.el.spinPad.hidden));
    this.el.spinDone.addEventListener("click", () => this.showSpin(false));
    this.el.spinReset.addEventListener("click", () => {
      this.spinX = 0;
      this.spinY = 0;
      this.paintSpin();
      this.host.changed();
    });
    const ball = this.el.spinBall;
    let id = -1;
    const set = (e: PointerEvent) => {
      const r = ball.getBoundingClientRect();
      let x = ((e.clientX - r.left) / r.width) * 2 - 1;
      let y = -(((e.clientY - r.top) / r.height) * 2 - 1);
      const d = Math.hypot(x, y);
      // Strike no nearer the edge than this, or the tip would slip off.
      const MAX = 0.8;
      if (d > MAX) {
        x *= MAX / d;
        y *= MAX / d;
      }
      this.spinX = Math.round(x * 100) / 100;
      this.spinY = Math.round(y * 100) / 100;
      this.paintSpin();
      this.host.changed();
    };
    ball.addEventListener("pointerdown", (e) => {
      id = e.pointerId;
      capture(ball, e.pointerId);
      set(e);
      e.preventDefault();
    });
    ball.addEventListener("pointermove", (e) => {
      if (e.pointerId === id) set(e);
    });
    for (const ev of ["pointerup", "pointercancel"]) ball.addEventListener(ev, () => (id = -1));
  }

  showSpin(open: boolean): void {
    if (open && !this.host.canAim()) open = false;
    this.el.spinPad.hidden = !open;
    this.el.spinBtn.setAttribute("aria-expanded", String(open));
  }

  paintSpin(): void {
    const pct = (v: number) => `${50 + v * 50}%`;
    for (const [dot, k] of [
      [document.getElementById("spin-dot"), 1],
      [document.getElementById("spin-dot-mini"), 1],
    ] as const) {
      if (!dot) continue;
      dot.style.left = pct(this.spinX * k);
      dot.style.top = pct(-this.spinY * k);
    }
    const what = document.getElementById("spin-what");
    if (what) what.textContent = spinWords(this.spinX, this.spinY);
  }

  // ------------------------------------------------------------------ keys

  private wireKeys(): void {
    window.addEventListener("keydown", (e) => {
      const a = document.activeElement;
      // A focused button owns Space and Enter; a field owns every key.
      if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement) return;
      const onButton = a instanceof HTMLButtonElement;
      if (e.key === "Escape") {
        if (this.pulling || this.drag) {
          this.cancel();
          this.host.changed();
        }
        this.showSpin(false);
        return;
      }
      if (!this.host.canAim() || e.metaKey || e.ctrlKey) return;
      const step = e.shiftKey ? KEY_STEP * 8 : e.altKey ? KEY_STEP / 5 : KEY_STEP;
      switch (e.key) {
        case "ArrowLeft":
          this.nudge(-1, step);
          break;
        case "ArrowRight":
          this.nudge(1, step);
          break;
        case "ArrowUp":
          this.keyPower = Math.min(1, Math.round((this.keyPower + (e.shiftKey ? 0.1 : 0.02)) * 100) / 100);
          this.host.changed();
          break;
        case "ArrowDown":
          this.keyPower = Math.max(0.02, Math.round((this.keyPower - (e.shiftKey ? 0.1 : 0.02)) * 100) / 100);
          this.host.changed();
          break;
        case " ":
        case "Enter":
          if (onButton || e.repeat) return;
          this.host.shoot(this.keyPower);
          break;
        default:
          return;
      }
      e.preventDefault();
    });
  }
}

/** Keeps a pointer's moves coming to `el` (a pointer the browser doesn't know, from a script, is let be). */
function capture(el: Element, id: number): void {
  try {
    el.setPointerCapture(id);
  } catch {
    // Not a live pointer: its events come here anyway.
  }
}

export function spinWords(x: number, y: number): string {
  if (Math.hypot(x, y) < 0.08) return "centre ball";
  const parts: string[] = [];
  if (y > 0.12) parts.push("follow");
  if (y < -0.12) parts.push("draw");
  if (x > 0.12) parts.push("right");
  if (x < -0.12) parts.push("left");
  return parts.join(" + ") || "a touch";
}
