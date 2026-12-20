/**
 * The putt's drag, with a mouse, a finger or a pen alike: press anywhere on the hole and drag back.
 * The putt goes opposite the drag (worked out in the world, through the renderer, as the hole may
 * be shown turned) and its power is the drag's length in CSS pixels over a full-power length that
 * suits the screen, so a phone and a desktop feel the same.
 *
 * A release inside the dead zone, Escape (`abort`), a second finger or a cancelled pointer lets the
 * putt go. A release when the ball can't be putted is the caller's to refuse (the HUD says why).
 */

import type { Renderer } from "./scene";

/** Below this (CSS pixels) a drag is nothing: releasing there cancels. */
export const DEAD_PX = 12;
/** The full-power drag: a third of the stage's shorter side, within these. */
const FULL_MIN_PX = 110;
const FULL_MAX_PX = 280;

export interface PuttHooks {
  /** Whether a drag may begin now (the viewer has a ball on a hole that's on). */
  can(): boolean;
  /** The aim as it is now (null: none, or back inside the dead zone). */
  aim(angle: number, power: number): void;
  /** Let go past the dead zone. */
  release(angle: number, power: number): void;
  /** The drag ended without a putt. */
  cancel(): void;
}

interface Drag {
  id: number;
  /** Client coordinates of the press and of the pointer now. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export class PuttDrag {
  private drag: Drag | null = null;
  /** The last pointer used was a finger or pen (for the hint's wording). */
  touched = false;

  constructor(
    private readonly el: HTMLElement,
    private readonly renderer: Renderer,
    private readonly hooks: PuttHooks,
  ) {
    el.style.touchAction = "none";
    el.addEventListener("pointerdown", (e) => this.down(e));
    el.addEventListener("pointermove", (e) => this.move(e));
    el.addEventListener("pointerup", (e) => this.up(e));
    el.addEventListener("pointercancel", (e) => {
      if (this.drag?.id === e.pointerId) this.abort();
    });
    el.addEventListener("lostpointercapture", (e) => {
      if (this.drag?.id === e.pointerId) this.abort();
    });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  get active(): boolean {
    return this.drag !== null;
  }

  /** The drag's length for full power now, in CSS pixels. */
  fullPx(): number {
    const r = this.el.getBoundingClientRect();
    return Math.max(FULL_MIN_PX, Math.min(FULL_MAX_PX, Math.min(r.width, r.height) / 3));
  }

  /** The aim the drag asks for now: null inside the dead zone. */
  aim(): { angle: number; power: number } | null {
    const d = this.drag;
    if (!d) return null;
    const len = Math.hypot(d.x1 - d.x0, d.y1 - d.y0);
    if (len <= DEAD_PX) return null;
    const a = this.renderer.toWorld(d.x0, d.y0);
    const b = this.renderer.toWorld(d.x1, d.y1);
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx * dx + dy * dy < 1e-9) return null;
    return { angle: Math.atan2(dy, dx), power: Math.min(1, len / this.fullPx()) };
  }

  /** Drop the drag, if there is one, without a putt. */
  abort(): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    try {
      if (this.el.hasPointerCapture(d.id)) this.el.releasePointerCapture(d.id);
    } catch {
      // Already gone.
    }
    this.hooks.cancel();
  }

  private down(e: PointerEvent): void {
    this.touched = e.pointerType !== "mouse";
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // A second finger calls the putt off.
    if (this.drag) {
      if (e.pointerId !== this.drag.id) this.abort();
      return;
    }
    if (!this.hooks.can()) return;
    e.preventDefault();
    // Keys go back to the game.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
    this.drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY };
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // Fine without it.
    }
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    d.x1 = e.clientX;
    d.y1 = e.clientY;
    const a = this.aim();
    if (a) this.hooks.aim(a.angle, a.power);
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    d.x1 = e.clientX;
    d.y1 = e.clientY;
    const a = this.aim();
    this.drag = null;
    if (a) this.hooks.release(a.angle, a.power);
    else this.hooks.cancel();
  }
}
