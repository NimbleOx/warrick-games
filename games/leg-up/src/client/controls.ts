/**
 * The player's input: the keyboard, and on touch screens a pad for the left thumb and buttons for
 * the right. `bits()` is the input to hold now (`IN_*`), read on every step; one-off actions
 * (ping, and in solo swap and both) arrive through callbacks.
 *
 * A focused field or button owns its keys: game keys count only when nothing that takes keys has
 * the focus, and only while `active()` (the game screen is up and no dialog is open). Keys are let
 * go when the window loses focus or the tab is hidden, so nothing stays held down.
 */

import { IN_DOWN, IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT, IN_UP } from "../shared/constants";

/** Which keys hold which bits. W and ↑ are both jump and up (up aims a throw). */
const KEY_BITS: Record<string, number> = {
  ArrowLeft: IN_LEFT,
  KeyA: IN_LEFT,
  ArrowRight: IN_RIGHT,
  KeyD: IN_RIGHT,
  Space: IN_JUMP,
  KeyW: IN_JUMP | IN_UP,
  ArrowUp: IN_JUMP | IN_UP,
  KeyS: IN_DOWN,
  ArrowDown: IN_DOWN,
  ShiftLeft: IN_GRAB,
  ShiftRight: IN_GRAB,
  KeyE: IN_GRAB,
  KeyK: IN_GRAB,
};

/** Keys for one-off actions: they fire once per press. */
const KEY_ACTIONS: Record<string, "ping" | "swap" | "both"> = {
  KeyF: "ping",
  KeyQ: "swap",
  Tab: "swap",
  KeyT: "both",
};

export interface ControlHooks {
  /** Whether game keys and touches count now. */
  active(): boolean;
  /** "Over here!" */
  ping(): void;
  /** Solo: switch to the other character. */
  swap(): void;
  /** Solo: move both characters together (or stop, back to the one last played). */
  both(): void;
  /** Solo is on: Swap and Both work, and their keys too. */
  solo(): boolean;
  /** The held input changed (to send it at once rather than on the next step). */
  change?(): void;
  /** Touch controls were turned on (a touch was seen) or off. */
  touchChanged?(on: boolean): void;
}

/** The touch controls' elements (all inside `root`). */
export interface TouchEls {
  root: HTMLElement;
  pad: HTMLElement;
  jump: HTMLElement;
  grab: HTMLElement;
  ping: HTMLElement;
  swap: HTMLElement;
  both: HTMLElement;
}

/** The pad's bits from where the thumb is, as a fraction of the pad's radius from its centre. */
function padBits(fx: number, fy: number): number {
  let b = 0;
  if (fx < -0.22) b |= IN_LEFT;
  else if (fx > 0.22) b |= IN_RIGHT;
  if (fy < -0.48) b |= IN_UP;
  else if (fy > 0.48) b |= IN_DOWN;
  return b;
}

export class Controls {
  /** Keys held now, by `KeyboardEvent.code`. */
  private readonly keys = new Set<string>();
  /** Keys held from the console (`__lu.hold`). */
  private scripted = new Set<string>();
  /** Touch buttons held, by pointer: the bit each holds. */
  private readonly held = new Map<number, number>();
  /** The pointer on the pad, and the bits where it is. */
  private padPointer: number | null = null;
  private padHeld = 0;
  /** Bits pressed since the last `take`: a tap shorter than a tick still counts for one. */
  private tapped = 0;
  private last = 0;
  /** Touch controls are showing: a touch screen, or a touch was seen. */
  touch: boolean;

  constructor(
    private readonly hooks: ControlHooks,
    private readonly els: TouchEls,
  ) {
    this.touch = matchMedia("(pointer: coarse)").matches;
    addEventListener("keydown", (e) => this.keyDown(e));
    addEventListener("keyup", (e) => {
      if (this.keys.delete(e.code)) this.changed();
    });
    addEventListener("blur", () => this.clear());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.clear();
    });
    // The first touch anywhere shows the touch controls (a laptop with a touch screen, say).
    addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType === "touch") this.setTouch(true);
      },
      { capture: true, passive: true },
    );
    this.wireTouch();
    this.paintTouch();
  }

  /** The input bits to hold now: 0 while the controls aren't active. */
  bits(): number {
    if (!this.hooks.active()) {
      if (this.keys.size || this.held.size || this.padPointer !== null) this.clear();
      return this.scriptedBits();
    }
    let b = this.scriptedBits();
    for (const k of this.keys) b |= KEY_BITS[k] ?? 0;
    for (const v of this.held.values()) b |= v;
    b |= this.padHeld;
    return b;
  }

  /**
   * The bits for the next step: what's held now, and anything pressed since the last call even if
   * it was let go already (a quick tap between two steps still jumps). Read once per step.
   */
  take(): number {
    const b = this.bits() | (this.hooks.active() ? this.tapped : 0);
    this.tapped = 0;
    return b;
  }

  /** Hold these keys (by `KeyboardEvent.code`) until the next call; `hold([])` lets go. A console aid. */
  hold(codes: string[]): void {
    this.scripted = new Set(codes);
    this.changed();
  }

  /** Let go of everything. */
  clear(): void {
    this.keys.clear();
    this.held.clear();
    this.padPointer = null;
    this.padHeld = 0;
    this.tapped = 0;
    this.paintTouch();
    this.changed();
  }

  /** Show or hide the touch controls. */
  setTouch(on: boolean): void {
    if (this.touch === on) return;
    this.touch = on;
    this.hooks.touchChanged?.(on);
  }

  // ------------------------------------------------------------------ keyboard

  private scriptedBits(): number {
    let b = 0;
    for (const k of this.scripted) b |= KEY_BITS[k] ?? 0;
    return b;
  }

  private keyDown(e: KeyboardEvent): void {
    if (!this.hooks.active() || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    // A focused field or button owns its keys (Tab too: it moves the focus on from there).
    if (
      t &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT" ||
        t.tagName === "BUTTON" ||
        t.isContentEditable)
    )
      return;
    const bit = KEY_BITS[e.code];
    const action = KEY_ACTIONS[e.code];
    if (!bit && !action) return;
    // Swap and both are solo keys: elsewhere Tab keeps moving the focus as usual.
    if (action && action !== "ping" && !this.hooks.solo()) return;
    e.preventDefault();
    if (e.repeat) return;
    if (bit) {
      this.keys.add(e.code);
      this.tapped |= bit;
      this.changed();
    }
    if (action) this.hooks[action]();
  }

  private changed(): void {
    const b = this.bits();
    if (b === this.last) return;
    this.last = b;
    this.hooks.change?.();
  }

  // ------------------------------------------------------------------ touch

  private wireTouch(): void {
    const { root, pad, jump, grab, ping, swap, both } = this.els;
    for (const el of [root, pad, jump, grab, ping, swap, both]) {
      el.addEventListener("contextmenu", (e) => e.preventDefault());
    }
    // Nothing on the controls scrolls, zooms or selects (CSS `touch-action: none` does most of it).
    root.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });

    // The pad: wherever the thumb is on it, sliding from left to right without lifting.
    pad.addEventListener("pointerdown", (e) => {
      if (!this.hooks.active()) return;
      e.preventDefault();
      this.setTouch(true);
      this.padPointer = e.pointerId;
      capture(pad, e.pointerId);
      this.padMove(e);
    });
    pad.addEventListener("pointermove", (e) => {
      if (e.pointerId === this.padPointer) this.padMove(e);
    });
    const padUp = (e: PointerEvent) => {
      if (e.pointerId !== this.padPointer) return;
      this.padPointer = null;
      this.padHeld = 0;
      this.paintTouch();
      this.changed();
    };
    pad.addEventListener("pointerup", padUp);
    pad.addEventListener("pointercancel", padUp);
    pad.addEventListener("lostpointercapture", padUp);

    // Held buttons: Jump and Grab.
    for (const [el, bit] of [
      [jump, IN_JUMP],
      [grab, IN_GRAB],
    ] as const) {
      el.addEventListener("pointerdown", (e) => {
        if (!this.hooks.active()) return;
        e.preventDefault();
        this.setTouch(true);
        capture(el, e.pointerId);
        this.held.set(e.pointerId, bit);
        this.tapped |= bit;
        this.paintTouch();
        this.changed();
      });
      const up = (e: PointerEvent) => {
        if (!this.held.delete(e.pointerId)) return;
        this.paintTouch();
        this.changed();
      };
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
      el.addEventListener("lostpointercapture", up);
    }

    // Tapped buttons: Ping, Swap, Both. They fire on the press, for a quick answer.
    for (const [el, action] of [
      [ping, "ping"],
      [swap, "swap"],
      [both, "both"],
    ] as const) {
      el.addEventListener("pointerdown", (e) => {
        if (!this.hooks.active()) return;
        e.preventDefault();
        this.setTouch(true);
        el.classList.add("down");
        this.hooks[action]();
      });
      const up = () => el.classList.remove("down");
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
      el.addEventListener("pointerleave", up);
    }
  }

  private padMove(e: PointerEvent): void {
    const r = this.els.pad.getBoundingClientRect();
    const radius = Math.max(1, r.width / 2);
    const fx = (e.clientX - (r.left + r.width / 2)) / radius;
    const fy = (e.clientY - (r.top + r.height / 2)) / radius;
    const b = padBits(fx, fy);
    // The knob follows the thumb, kept inside the pad.
    const len = Math.hypot(fx, fy);
    const k = len > 0.62 ? 0.62 / len : 1;
    this.els.pad.style.setProperty("--kx", `${(fx * k * radius).toFixed(1)}px`);
    this.els.pad.style.setProperty("--ky", `${(fy * k * radius).toFixed(1)}px`);
    if (b === this.padHeld) return;
    this.padHeld = b;
    this.paintTouch();
    this.changed();
  }

  /** Light up what's held on the touch controls. */
  private paintTouch(): void {
    const { pad, jump, grab } = this.els;
    const b = this.padHeld;
    pad.classList.toggle("on", this.padPointer !== null);
    pad.classList.toggle("l", (b & IN_LEFT) !== 0);
    pad.classList.toggle("r", (b & IN_RIGHT) !== 0);
    pad.classList.toggle("u", (b & IN_UP) !== 0);
    pad.classList.toggle("d", (b & IN_DOWN) !== 0);
    if (this.padPointer === null) {
      pad.style.setProperty("--kx", "0px");
      pad.style.setProperty("--ky", "0px");
    }
    const vals = [...this.held.values()];
    jump.classList.toggle("down", vals.includes(IN_JUMP));
    grab.classList.toggle("down", vals.includes(IN_GRAB));
  }
}

function capture(el: HTMLElement, id: number): void {
  try {
    el.setPointerCapture(id);
  } catch {
    // A pointer the browser doesn't know (a synthetic one): it still counts.
  }
}
