/**
 * Running, jumping and diving, from the keyboard, the touch controls or a gamepad, read once per
 * `advance` (`bits`) as the sim's input bits.
 *
 * - Keyboard: ←/→ or A/D run; Space, ↑ or W jump (held, it jumps higher); ↓, S or Shift dive.
 * - Touch, shown from the first touch on: ◀ and ▶ on the left (one pointer; sliding the thumb
 *   from one to the other switches), a big Jump and a smaller Dive on the right, each its own
 *   pointer, so they all work together.
 * - A gamepad: the left stick or the pad runs, A jumps, B or X dives.
 *
 * While you're watching (not running), ←/→ and the pad switch whom you follow (`onWatch`).
 * A focused button or field owns its keys. Keys clear when the window loses focus or the tab
 * hides. A jump or dive pressed and released between two reads still counts, once.
 */

import { IN_DIVE, IN_JUMP, IN_LEFT, IN_RIGHT } from "../shared/sim";

const LEFT = ["ArrowLeft", "KeyA"];
const RIGHT = ["ArrowRight", "KeyD"];
const JUMP = ["Space", "ArrowUp", "KeyW"];
const DIVE = ["ArrowDown", "KeyS", "ShiftLeft", "ShiftRight"];
const ALL = [...LEFT, ...RIGHT, ...JUMP, ...DIVE];

export type ControlMode = "run" | "watch" | "off";

export interface TouchEls {
  root: HTMLElement;
  dpad: HTMLElement;
  left: HTMLElement;
  right: HTMLElement;
  jump: HTMLElement;
  dive: HTMLElement;
}

export class Controls {
  private readonly keys = new Set<string>();
  /** The ◀ ▶ pad's pointer, and which half it's on (−1, 1, or 0 off both). */
  private pad: { id: number; dir: number } | null = null;
  private readonly jumps = new Set<number>();
  private readonly dives = new Set<number>();
  /** Jump and dive pressed since the last read (so a quick tap between two reads counts). */
  private latch = 0;
  /** The gamepad's stick as last read, so a new push is told from a hold. */
  private padDir = 0;
  /** Held from a script (`__ll.hold`). */
  private scripted = 0;
  /** Show the touch controls: on a phone or tablet from the start, elsewhere from the first touch on. */
  touched = matchMedia("(pointer: coarse)").matches;
  /** What was used last, so the hints name the right buttons. */
  last: "keys" | "touch" | "pad" = matchMedia("(pointer: coarse)").matches ? "touch" : "keys";

  constructor(
    private readonly mode: () => ControlMode,
    private readonly onChange: () => void,
    private readonly onWatch: (dir: number) => void,
    private readonly els: TouchEls,
  ) {
    addEventListener("keydown", (e) => {
      const mode = this.gameKey(e);
      if (!mode) return;
      e.preventDefault();
      if (e.repeat) return;
      this.last = "keys";
      const code = codeOf(e);
      if (mode === "watch") {
        if (LEFT.includes(code)) this.onWatch(-1);
        else if (RIGHT.includes(code)) this.onWatch(1);
        return;
      }
      this.keys.add(code);
      if (JUMP.includes(code)) this.latch |= IN_JUMP;
      if (DIVE.includes(code)) this.latch |= IN_DIVE;
      this.onChange();
    });
    addEventListener("keyup", (e) => {
      if (this.keys.delete(codeOf(e))) this.onChange();
    });
    addEventListener("blur", () => this.clear());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.clear();
    });

    // The first touch anywhere shows the touch controls.
    addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType !== "touch") return;
        this.last = "touch";
        if (!this.touched) {
          this.touched = true;
          this.onChange();
        }
      },
      { capture: true },
    );

    // ◀ ▶: one pointer, and which half it's over decides the way (so a thumb can slide across).
    const dpad = els.dpad;
    const dirAt = (x: number) => {
      const r = dpad.getBoundingClientRect();
      return x < r.left + r.width / 2 ? -1 : 1;
    };
    dpad.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (this.pad) return;
      this.touched = true;
      capture(dpad, e);
      this.pad = { id: e.pointerId, dir: dirAt(e.clientX) };
      this.paintPad();
      if (this.mode() === "watch") this.onWatch(this.pad.dir);
      this.onChange();
    });
    dpad.addEventListener("pointermove", (e) => {
      const p = this.pad;
      if (!p || p.id !== e.pointerId) return;
      const r = dpad.getBoundingClientRect();
      // Well off the pad (up or down), it lets go of both.
      const off = e.clientY < r.top - 50 || e.clientY > r.bottom + 50 || e.clientX < r.left - 40 || e.clientX > r.right + 40;
      const dir = off ? 0 : dirAt(e.clientX);
      if (dir === p.dir) return;
      p.dir = dir;
      this.paintPad();
      this.onChange();
    });
    const padUp = (e: PointerEvent) => {
      if (this.pad?.id !== e.pointerId) return;
      this.pad = null;
      this.paintPad();
      this.onChange();
    };
    dpad.addEventListener("pointerup", padUp);
    dpad.addEventListener("pointercancel", padUp);
    dpad.addEventListener("lostpointercapture", padUp);
    dpad.addEventListener("contextmenu", (e) => e.preventDefault());

    for (const [el, set, bit] of [
      [els.jump, this.jumps, IN_JUMP],
      [els.dive, this.dives, IN_DIVE],
    ] as const) {
      el.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        this.touched = true;
        capture(el, e);
        set.add(e.pointerId);
        this.latch |= bit;
        el.classList.add("down");
        this.onChange();
      });
      const up = (e: PointerEvent) => {
        if (!set.delete(e.pointerId)) return;
        el.classList.toggle("down", set.size > 0);
        this.onChange();
      };
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
      el.addEventListener("lostpointercapture", up);
      el.addEventListener("contextmenu", (e) => e.preventDefault());
    }
  }

  private paintPad(): void {
    const dir = this.pad?.dir ?? 0;
    this.els.left.classList.toggle("down", dir < 0);
    this.els.right.classList.toggle("down", dir > 0);
  }

  /** The mode a key event is for, or null: not ours (a field or button has it, or it's not a game key). */
  private gameKey(e: KeyboardEvent): ControlMode | null {
    const mode = this.mode();
    if (mode === "off" || e.metaKey || e.ctrlKey || e.altKey) return null;
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "BUTTON" ||
        t.tagName === "SELECT" ||
        t.tagName === "A" ||
        t.isContentEditable)
    )
      return null;
    const code = codeOf(e);
    if (mode === "watch") return LEFT.includes(code) || RIGHT.includes(code) ? mode : null;
    return ALL.includes(code) ? mode : null;
  }

  private has(codes: string[]): boolean {
    for (const c of codes) if (this.keys.has(c)) return true;
    return false;
  }

  /** The input bits now. Reading them uses up a quick press of jump or dive. */
  bits(): number {
    if (this.scripted) return this.scripted;
    let left = this.has(LEFT) || (this.pad?.dir ?? 0) < 0;
    let right = this.has(RIGHT) || (this.pad?.dir ?? 0) > 0;
    let b = this.latch;
    this.latch = 0;
    if (this.has(JUMP) || this.jumps.size) b |= IN_JUMP;
    if (this.has(DIVE) || this.dives.size) b |= IN_DIVE;
    const g = this.gamepad();
    if (g) {
      left ||= g.dir < 0;
      right ||= g.dir > 0;
      b |= g.bits;
    }
    // Both ways at once: neither.
    if (left && !right) b |= IN_LEFT;
    if (right && !left) b |= IN_RIGHT;
    return b;
  }

  /** The first gamepad's run direction and buttons; a new push of the stick switches whom you watch. */
  private gamepad(): { dir: number; bits: number } | null {
    const pads = navigator.getGamepads?.() ?? [];
    for (const p of pads) {
      if (!p) continue;
      const btn = (i: number) => (p.buttons[i]?.value ?? 0) > 0.3;
      const x = p.axes[0] ?? 0;
      let dir = Math.abs(x) > 0.35 ? Math.sign(x) : 0;
      if (btn(14)) dir = -1;
      if (btn(15)) dir = 1;
      let bits = 0;
      if (btn(0)) bits |= IN_JUMP;
      if (btn(1) || btn(2)) bits |= IN_DIVE;
      if (dir || bits) this.last = "pad";
      if (this.mode() === "watch" && dir && dir !== this.padDir) this.onWatch(dir);
      this.padDir = dir;
      return { dir, bits };
    }
    return null;
  }

  /** Read the gamepad while nothing else does (watching), so it can switch whom you follow. */
  poll(): void {
    if (this.mode() === "watch") this.gamepad();
  }

  hold(bits: number): void {
    this.scripted = bits;
    this.onChange();
  }

  clear(): void {
    this.keys.clear();
    this.jumps.clear();
    this.dives.clear();
    this.latch = 0;
    this.pad = null;
    this.els.jump.classList.remove("down");
    this.els.dive.classList.remove("down");
    this.paintPad();
  }
}

/** The key's code, or one made from its key when it comes without one (some virtual keyboards). */
function codeOf(e: KeyboardEvent): string {
  if (e.code) return e.code;
  if (e.key === "Shift") return "ShiftLeft";
  if (e.key === " ") return "Space";
  if (e.key.startsWith("Arrow")) return e.key;
  return e.key.length === 1 ? `Key${e.key.toUpperCase()}` : "";
}

function capture(el: HTMLElement, e: PointerEvent): void {
  try {
    el.setPointerCapture(e.pointerId);
  } catch {
    // A pointer the browser doesn't know (a synthetic one): it still counts.
  }
}
