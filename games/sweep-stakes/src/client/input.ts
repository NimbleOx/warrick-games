// Pointer input on the player's own board. Mouse: left opens (on release, so a press can be
// dragged off to cancel), right (or Ctrl+click) flags at once. Touch and pen: a tap opens, a long press flags.
// Pointer Events only, so the mouse events a browser fakes after a touch are never seen.
import { LONG_PRESS_MS } from "../shared/constants";

export interface InputHooks {
  /** Whether the board takes input now (the game screen is up, nothing covers it). */
  active(): boolean;
  cellAt(clientX: number, clientY: number): number;
  /** A left click, or a tap, on a cell. */
  primary(c: number): void;
  /** A right click, or a long press (LONG_PRESS_MS), on a cell. */
  secondary(c: number): void;
  /** The cell under a held press, for the pressed look; -1 when there's none. */
  press(c: number): void;
}

/** How far (CSS px) a finger may wander before a tap becomes a scroll. */
const SLOP = 10;

interface Held {
  id: number;
  mouse: boolean;
  x: number;
  y: number;
  /** The cell under it now (mouse) or where it went down (touch). */
  cell: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** The long press already flagged: lifting the finger does nothing. */
  long: boolean;
}

export class Input {
  private held: Held | null = null;

  constructor(
    el: HTMLElement,
    private hooks: InputHooks,
  ) {
    // Taps without the double-tap zoom, scrolling still allowed, and no callout or selection on a long press.
    el.style.touchAction = "manipulation";
    el.style.userSelect = "none";
    el.style.setProperty("-webkit-user-select", "none");
    el.style.setProperty("-webkit-touch-callout", "none");
    el.style.setProperty("-webkit-tap-highlight-color", "transparent");
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    el.addEventListener("selectstart", (e) => e.preventDefault());
    el.addEventListener("dragstart", (e) => e.preventDefault());

    el.addEventListener("pointerdown", (e) => this.down(e));
    el.addEventListener("pointermove", (e) => this.move(e));
    el.addEventListener("pointerup", (e) => this.up(e));
    el.addEventListener("pointercancel", (e) => this.drop(e.pointerId));
    el.addEventListener("pointerleave", (e) => {
      // A held mouse button may come back onto the board; a finger that leaves is gone.
      const h = this.held;
      if (!h || h.id !== e.pointerId) return;
      if (h.mouse) {
        h.cell = -1;
        this.hooks.press(-1);
      } else this.drop(e.pointerId);
    });
    // A mouse button let go off the board: forget the press, without opening anything.
    window.addEventListener("pointerup", (e) => {
      if (this.held?.id === e.pointerId && e.target !== el && !el.contains(e.target as Node)) this.drop(e.pointerId);
    });
    window.addEventListener("blur", () => this.held && this.drop(this.held.id));
  }

  private down(e: PointerEvent): void {
    if (!this.hooks.active()) return;
    const c = this.hooks.cellAt(e.clientX, e.clientY);
    if (e.pointerType === "mouse") {
      // Right click, or Ctrl+click (a Mac's right click): the secondary action, never a dig.
      if (e.button === 2 || (e.button === 0 && e.ctrlKey)) {
        e.preventDefault();
        if (c >= 0) this.hooks.secondary(c);
        return;
      }
      if (e.button === 1) {
        // Middle click: the same as a left click, for chording on numbers.
        e.preventDefault();
        if (c >= 0) this.hooks.primary(c);
        return;
      }
      if (e.button !== 0) return;
      if (this.held) this.drop(this.held.id);
      this.held = { id: e.pointerId, mouse: true, x: e.clientX, y: e.clientY, cell: c, timer: null, long: false };
      this.hooks.press(c);
      return;
    }
    // Touch or pen. A second finger means a pinch or a scroll: cancel the first.
    if (this.held) {
      this.drop(this.held.id);
      return;
    }
    if (c < 0) return;
    const h: Held = { id: e.pointerId, mouse: false, x: e.clientX, y: e.clientY, cell: c, timer: null, long: false };
    h.timer = setTimeout(() => {
      if (this.held !== h) return;
      h.timer = null;
      h.long = true;
      this.hooks.press(-1);
      if (!this.hooks.active()) return;
      this.hooks.secondary(h.cell);
      navigator.vibrate?.(10);
    }, LONG_PRESS_MS);
    this.held = h;
    this.hooks.press(c);
  }

  private move(e: PointerEvent): void {
    const h = this.held;
    if (!h || h.id !== e.pointerId) return;
    if (h.mouse) {
      const c = this.hooks.cellAt(e.clientX, e.clientY);
      if (c !== h.cell) {
        h.cell = c;
        this.hooks.press(c);
      }
      return;
    }
    if (!h.long && Math.hypot(e.clientX - h.x, e.clientY - h.y) > SLOP) this.drop(h.id);
  }

  private up(e: PointerEvent): void {
    const h = this.held;
    if (!h || h.id !== e.pointerId) return;
    this.drop(h.id);
    if (h.long || !this.hooks.active()) return;
    if (h.mouse && e.button !== 0) return;
    const c = h.mouse ? this.hooks.cellAt(e.clientX, e.clientY) : h.cell;
    if (c >= 0) this.hooks.primary(c);
  }

  /** Forget a press without acting on it. */
  private drop(id: number): void {
    const h = this.held;
    if (!h || h.id !== id) return;
    if (h.timer) clearTimeout(h.timer);
    this.held = null;
    this.hooks.press(-1);
  }
}
