/**
 * Aiming with a pointer (mouse, touch or pen): press anywhere on the arena and drag back. The aim
 * is the reverse of the drag and the power its length, full at FULL_PX. Nothing starts until the
 * drag leaves a small dead zone; a release back inside it lets the draw down. A second finger, or
 * `abort` (Escape, or the archer can no longer draw), lets it down too.
 */

/** The drag's length for full power, and the dead zone, in CSS pixels. */
export const FULL_PX = 180;
export const DEAD_PX = 14;

export interface AimHooks {
  /** Whether a press on the arena may begin a draw now. */
  can(): boolean;
  /** The drag left the dead zone, or moved since: the aim (radians, y down) and the power asked (0–1). */
  move(angle: number, power: number): void;
  release(angle: number, power: number): void;
  /** The draw was let down (only after `move`). */
  cancel(): void;
}

interface Drag {
  id: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** It has left the dead zone: the draw has begun. */
  past: boolean;
}

export class Aimer {
  drag: Drag | null = null;
  /** The last pointer type used (for showing touch or keyboard hints). */
  touched = false;

  constructor(
    private readonly el: HTMLElement,
    private readonly hooks: AimHooks,
  ) {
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

  /** The aim and power the drag asks for now. */
  get angle(): number {
    const d = this.drag;
    return d ? Math.atan2(d.y0 - d.y1, d.x0 - d.x1) : 0;
  }

  get power(): number {
    const d = this.drag;
    return d ? Math.min(1, Math.hypot(d.x1 - d.x0, d.y1 - d.y0) / FULL_PX) : 0;
  }

  /** Let the draw down, if there is one. */
  abort(): void {
    const d = this.drag;
    this.drag = null;
    if (d) {
      try {
        if (this.el.hasPointerCapture(d.id)) this.el.releasePointerCapture(d.id);
      } catch {
        // Already gone.
      }
      if (d.past) this.hooks.cancel();
    }
  }

  private at(e: PointerEvent): { x: number; y: number } {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private down(e: PointerEvent): void {
    this.touched = e.pointerType !== "mouse";
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // A second finger lets the draw down.
    if (this.drag) {
      if (e.pointerId !== this.drag.id) this.abort();
      return;
    }
    if (!this.hooks.can()) return;
    e.preventDefault();
    // Keys go back to the game.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
    const p = this.at(e);
    this.drag = { id: e.pointerId, x0: p.x, y0: p.y, x1: p.x, y1: p.y, past: false };
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // Fine without it.
    }
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const p = this.at(e);
    d.x1 = p.x;
    d.y1 = p.y;
    if (!d.past && Math.hypot(d.x1 - d.x0, d.y1 - d.y0) > DEAD_PX) d.past = true;
    if (d.past) this.hooks.move(this.angle, this.power);
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const p = this.at(e);
    d.x1 = p.x;
    d.y1 = p.y;
    this.drag = null;
    if (!d.past) return;
    if (Math.hypot(d.x1 - d.x0, d.y1 - d.y0) <= DEAD_PX) this.hooks.cancel();
    else {
      const angle = Math.atan2(d.y0 - d.y1, d.x0 - d.x1);
      const power = Math.min(1, Math.hypot(d.x1 - d.x0, d.y1 - d.y0) / FULL_PX);
      this.hooks.release(angle, power);
    }
  }
}
